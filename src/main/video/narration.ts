import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { AudioInput } from './project-input'

export const narrationSchema = {
  type: 'array',
  minItems: 1,
  maxItems: 12,
  description:
    'Locución sintética local. Frases breves en orden, de inicio a hasta en segundos del video. No superponer voces. Si falta la voz local, informa el problema.',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['texto', 'inicio', 'hasta'],
    properties: {
      texto: { type: 'string', minLength: 1, maxLength: 240 },
      inicio: { type: 'number', minimum: 0, maximum: 120 },
      hasta: { type: 'number', minimum: 0.5, maximum: 120 },
      idioma: { type: 'string', enum: ['es', 'en'] }
    }
  }
} as const
export type NarrationLine = { texto: string; inicio: number; hasta: number; idioma: 'es' | 'en' }
export function narrationInputs(raw: unknown, duration: number): NarrationLine[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 12) throw Error('narracion admite de 1 a 12 frases.')
  let end = 0
  return Array.from(raw, (line, i) => {
    if (
      !line ||
      typeof line !== 'object' ||
      Array.isArray(line) ||
      Object.keys(line).some((k) => !Object.hasOwn(narrationSchema.items.properties, k))
    )
      throw Error('Cada frase de narracion requiere texto, inicio y hasta.')
    const { texto, inicio, hasta, idioma = 'es' } = line
    if (
      typeof texto !== 'string' ||
      !texto.trim() ||
      Array.from(texto).length > 240 ||
      /[\u0000-\u001f\u007f-\u009f]|\[\[|\]\]/u.test(texto) ||
      !['es', 'en'].includes(idioma)
    )
      throw Error('Usa texto plano de hasta 240 caracteres y un idioma es o en en la frase ' + (i + 1) + '.')
    if (
      !Number.isFinite(inicio) ||
      !Number.isFinite(hasta) ||
      inicio < end ||
      hasta - inicio < 0.5 - 1e-7 ||
      hasta > duration ||
      hasta > 120
    )
      throw Error('Ordena las frases de narracion sin solaparlas, dentro del video y con al menos medio segundo por frase.')
    end = hasta
    return { texto: texto.trim(), inicio, hasta, idioma }
  })
}

// El texto viaja exclusivamente por stdin. Ningún argumento o ruta depende de la frase.
const speechScript = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
$line = [Console]::In.ReadToEnd() | ConvertFrom-Json
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  $v = $s.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.TwoLetterISOLanguageName -eq $line.idioma } | Select-Object -First 1
  if ($null -eq $v) { throw 'No voice' }
  $s.SelectVoice($v.VoiceInfo.Name)
  $f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo -ArgumentList 22050, ([System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen), ([System.Speech.AudioFormat.AudioChannel]::Mono)
  $s.SetOutputToWaveFile([IO.Path]::Combine([Environment]::CurrentDirectory,'voice.wav'),$f)
  $s.Speak([string]$line.texto)
} finally { $s.Dispose() }
`

export function voiceCommand(platform: NodeJS.Platform, line: NarrationLine) {
  if (platform === 'darwin')
    return {
      exe: '/usr/bin/say',
      args: [
        '-v',
        line.idioma === 'es' ? 'Paulina' : 'Samantha',
        '-r',
        '175',
        '--file-format=WAVE',
        '--data-format=LEI16@22050',
        '-o',
        'voice.wav'
      ],
      input: line.texto
    }
  if (platform === 'win32')
    return {
      exe: join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      args: ['-NoProfile', '-NonInteractive', '-Command', speechScript],
      input: JSON.stringify({ texto: line.texto, idioma: line.idioma })
    }
  throw Error('La narración local requiere macOS o Windows.')
}

async function speak(line: NarrationLine, cwd: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const { exe, args, input } = voiceCommand(process.platform, line)
  await new Promise<void>((ok, fail) => {
    const child = spawn(exe, args, {
      cwd,
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'ignore'],
      signal,
      timeout: 20000,
      killSignal: 'SIGKILL'
    })
    child.stdin.on('error', () => {
      /* un proceso sin voz puede cerrar la entrada antes de leer */
    })
    child.once('error', fail)
    child.once('close', (code) => (code === 0 ? ok() : fail(Error('Voz no disponible.'))))
    child.stdin.end(input, 'utf8')
  })
  signal.throwIfAborted()
  const file = join(cwd, 'voice.wav')
  if ((await stat(file)).size > 12 * 1024 * 1024) throw Error('Voz demasiado larga.')
  return readFile(file)
}

// Ambos sintetizadores entregan PCM mono. No se presupone que la cabecera mida 44 bytes.
export function voiceTrack(bytes: Buffer, line: NarrationLine, index: number): AudioInput & { rate: number } {
  const invalid = () => Error('El sistema no entregó audio de voz válido para la frase ' + (index + 1) + '.')
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') throw invalid()
  let pcm = false,
    first = -1,
    last = -1
  for (let p = 12; p + 8 <= bytes.length;) {
    const id = bytes.toString('ascii', p, p + 4),
      size = bytes.readUInt32LE(p + 4),
      start = p + 8
    if (start + size > bytes.length) throw invalid()
    if (id === 'fmt ' && size >= 16)
      pcm =
        bytes.readUInt16LE(start) === 1 &&
        bytes.readUInt16LE(start + 2) === 1 &&
        bytes.readUInt32LE(start + 4) === 22050 &&
        bytes.readUInt16LE(start + 14) === 16
    if (id === 'data' && pcm) {
      for (let j = 0; j + 2 <= size; j += 2)
        if (Math.abs(bytes.readInt16LE(start + j)) > 65) {
          if (first < 0) first = j
          last = j
        }
      if (first < 0 || last - first < 1000) throw invalid()
      const desde = Math.max(0, first / 44100 - 0.035),
        hasta = Math.min(size / 44100, last / 44100 + 0.085)
      const margin = 0.025
      const maxRate = 1.33
      const available = line.hasta - line.inicio
      const rate = Math.max(1, (hasta - desde) / (available - margin))
      if (rate > maxRate) {
        // Redondear hacia arriba para que el intervalo sugerido siempre sea suficiente.
        const needed = Math.ceil(((hasta - desde) / maxRate + margin) * 100) / 100
        throw Error(
          `Acorta la frase ${index + 1} de narracion o reserva al menos ${needed.toFixed(2)} s. Tiene ${available.toFixed(2)} s. Evita solapar las frases.`
        )
      }
      return {
        origen: 'narracion-' + index,
        inicio: line.inicio,
        desde,
        hasta,
        rate,
        volumen: 1,
        fundidoEntrada: 0.006,
        fundidoSalida: 0.016
      }
    }
    p = start + size + (size % 2)
  }
  throw invalid()
}

export async function synthesizeNarration(lines: NarrationLine[], privateDir: string, signal: AbortSignal) {
  const tracks = []
  for (const [i, line] of lines.entries()) {
    signal.throwIfAborted()
    const cwd = await mkdtemp(join(privateDir, 'voz-'))
    try {
      const bytes = await speak(line, cwd, signal).catch(() => {
        signal.throwIfAborted()
        throw Error('No se pudo sintetizar la frase ' + (i + 1) + '. Comprueba que haya una voz local instalada para ' + line.idioma + '.')
      })
      tracks.push({ track: voiceTrack(bytes, line, i), bytes })
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  }
  return tracks
}

import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { narrationInputs, synthesizeNarration, voiceCommand, voiceTrack, type NarrationLine } from './narration'

const io = vi.hoisted(() => ({ spawn: vi.fn(), mkdtemp: vi.fn(), stat: vi.fn(), readFile: vi.fn(), rm: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn: io.spawn }))
vi.mock('node:fs/promises', () => ({ mkdtemp: io.mkdtemp, stat: io.stat, readFile: io.readFile, rm: io.rm }))

const line: NarrationLine = { texto: 'Una voz.', inicio: 2, hasta: 3, idioma: 'es' }

describe('narracion', () => {
  it('acepta frases contiguas y huecos, recorta espacios y conserva el idioma', () => {
    expect(narrationInputs(undefined, 5)).toEqual([])
    const next = { texto: 'My voice.', inicio: 3, hasta: 3.5, idioma: 'en' }
    expect(narrationInputs([{ texto: '  Una voz. ', inicio: 2, hasta: 3 }, next], 3.5)).toEqual([line, next])
    const maximum = Array.from({ length: 12 }, (_, i) => ({ ...line, texto: '🎵'.repeat(240), inicio: i * 10, hasta: i * 10 + 10 }))
    expect(narrationInputs(maximum, 120)).toEqual(maximum)
  })

  it('rechaza campos ajenos, instrucciones de voz, controles, idioma y extensión inválidos', () => {
    for (const raw of [
      null,
      {},
      [],
      Array(13).fill(line),
      [null],
      [[]],
      [{ ...line, archivo: 'otra.wav' }],
      [{ ...line, idioma: 'de' }],
      ...['', '   ', null, 5, '🎵'.repeat(241), 'texto\nextra', 'dos\u0000partes', '[[rate 400]]hola', 'hola]]'].map((texto) => [
        { ...line, texto }
      ])
    ]) {
      expect(() => narrationInputs(raw, 10)).toThrow()
    }
  })

  it('exige tiempos finitos, ordenados, sin superposiciones y dentro del clip', () => {
    for (const [inicio, hasta] of [
      [-1, 1],
      [0, 0.49],
      [1, 0],
      [2, 3.1],
      [NaN, 3],
      [2, Infinity],
      ['0', 2],
      [1, '2']
    ])
      expect(() => narrationInputs([{ ...line, inicio, hasta }], 3)).toThrow()
    expect(() => narrationInputs([line, { ...line, inicio: 2.99, hasta: 4 }], 5)).toThrow()
    expect(() => narrationInputs([line, { ...line, inicio: 0, hasta: 1 }], 5)).toThrow()
    expect(() => narrationInputs([{ ...line, hasta: 121 }], 130)).toThrow()
  })
})

function chunk(name: string, data: Buffer) {
  const header = Buffer.alloc(8)
  header.write(name)
  header.writeUInt32LE(data.length, 4)
  return Buffer.concat([header, data, Buffer.alloc(data.length % 2)])
}

// Un bloque auxiliar de tamaño impar obliga a recorrer RIFF y su relleno.
function wav(pcm: Buffer, format = 1, channels = 1, hz = 22050, bits = 16) {
  const fmt = Buffer.alloc(16)
  fmt.writeUInt16LE(format)
  fmt.writeUInt16LE(channels, 2)
  fmt.writeUInt32LE(hz, 4)
  fmt.writeUInt32LE((hz * channels * bits) / 8, 8)
  fmt.writeUInt16LE((channels * bits) / 8, 12)
  fmt.writeUInt16LE(bits, 14)
  return chunk('RIFF', Buffer.concat([Buffer.from('WAVE'), chunk('fmt ', fmt), chunk('JUNK', Buffer.of(7)), chunk('data', pcm)]))
}

const sound = (seconds: number) => Buffer.alloc(Math.round(seconds * 22050) * 2, Buffer.of(0xf0, 0xfc, 0x10, 0x03))

describe('voz PCM', () => {
  it('rechaza WAV vacío, silencioso, truncado, de formato incorrecto o con solo un impulso', () => {
    const pcm = sound(0.8)
    const quiet = Buffer.alloc(44100, Buffer.of(65, 0))
    for (const bytes of [
      Buffer.alloc(0),
      wav(Buffer.alloc(0)),
      wav(quiet),
      wav(sound(0.01)),
      wav(pcm).subarray(0, -4),
      wav(pcm, 3),
      wav(pcm, 1, 2),
      wav(pcm, 1, 1, 48000),
      wav(pcm, 1, 1, 22050, 8)
    ]) {
      expect(() => voiceTrack(bytes, line, 1)).toThrow(/frase 2/)
    }
  })

  it('descarta silencios exteriores, conserva pausas internas y nunca ralentiza una frase breve', () => {
    const bytes = wav(Buffer.concat([Buffer.alloc(8820), sound(0.2), Buffer.alloc(4410), sound(0.2), Buffer.alloc(8820)]))
    const track = voiceTrack(bytes, line, 0)
    expect(track.inicio).toBe(line.inicio)
    expect(track.desde).toBeCloseTo(0.165, 4)
    expect(track.hasta).toBeCloseTo(0.785, 3)
    expect(track.rate).toBe(1)
  })

  it('adapta la velocidad al espacio disponible y pide acortar si excede el máximo', () => {
    const track = voiceTrack(wav(sound(1.2)), line, 0)
    expect(track.rate).toBeCloseTo(1.2 / 0.975, 4)
    expect((track.hasta! - track.desde) / track.rate).toBeLessThanOrEqual(line.hasta - line.inicio)
    expect(() => voiceTrack(wav(sound(1.3)), line, 2)).toThrow(/frase 3 .*al menos 1\.01 s\. Tiene 1\.00 s/)
    expect(voiceTrack(wav(sound(1.3)), { ...line, hasta: line.inicio + 1.01 }, 2).rate).toBeLessThanOrEqual(1.33)
  })
})

describe('síntesis simulada', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetAllMocks()
  })

  function mockVoice(platform: NodeJS.Platform, bytes: Buffer) {
    vi.stubGlobal('process', { ...process, platform })
    const cwd = join('privado', 'voz-temporal')
    io.mkdtemp.mockResolvedValue(cwd)
    io.stat.mockResolvedValue({ size: bytes.length })
    io.readFile.mockResolvedValue(bytes)
    const child = new EventEmitter()
    const end = vi.fn(() => queueMicrotask(() => child.emit('close', 0)))
    io.spawn.mockReturnValue(Object.assign(child, { stdin: Object.assign(new EventEmitter(), { end }) }))
    return { end, cwd }
  }

  it.each(['darwin', 'win32'] as const)('en %s la frase solo se transmite por stdin y el WAV es temporal', async (platform) => {
    const bytes = wav(sound(0.6))
    const { end, cwd } = mockVoice(platform, bytes)
    const phrase = { ...line, texto: '-o otra.wav "¿Cómo se oye?"' }
    const ac = new AbortController()
    const tracks = await synthesizeNarration([phrase], 'privado', ac.signal)
    const { exe, args } = voiceCommand(platform, line)
    expect(io.spawn).toHaveBeenCalledWith(
      exe,
      args,
      expect.objectContaining({ cwd, stdio: ['pipe', 'ignore', 'ignore'], signal: ac.signal })
    )
    expect(args.join(' ')).toContain('voice.wav')
    expect(args.join(' ')).not.toContain('otra.wav')
    const input = platform === 'darwin' ? phrase.texto : JSON.stringify({ texto: phrase.texto, idioma: 'es' })
    expect(end).toHaveBeenCalledWith(input, 'utf8')
    expect(io.readFile).toHaveBeenCalledWith(join(cwd, 'voice.wav'))
    expect(tracks[0]!.bytes).toBe(bytes)
    expect(io.rm).toHaveBeenCalledWith(cwd, { recursive: true, force: true })
  })

  it('rechaza el audio excesivo antes de leerlo y retira la carpeta incluso ante un error', async () => {
    const { cwd } = mockVoice('darwin', Buffer.alloc(0))
    io.stat.mockResolvedValue({ size: 12 * 1024 * 1024 + 1 })
    await expect(synthesizeNarration([line], 'privado', new AbortController().signal)).rejects.toThrow(/frase 1/)
    expect(io.readFile).not.toHaveBeenCalled()
    expect(io.rm).toHaveBeenCalledWith(cwd, { recursive: true, force: true })
  })

  it('no crea temporales ni procesos si ya se canceló', async () => {
    await expect(synthesizeNarration([line], 'privado', AbortSignal.abort())).rejects.toThrow()
    expect(io.mkdtemp).not.toHaveBeenCalled()
    expect(io.spawn).not.toHaveBeenCalled()
  })
})

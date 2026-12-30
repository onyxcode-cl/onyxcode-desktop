// Procesos del sistema para las sondas del motor, iguales en macOS, Linux y Windows (donde no hay `ps` ni `pgrep`). Sin dependencias.
import { spawnSync } from 'node:child_process'

const salida = (orden, args) => {
  const r = spawnSync(orden, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 })
  if (r.error) throw new Error(`No se pudo ejecutar ${orden}: ${r.error.message}`)
  return r.stdout.trim()
}

/** KiB de la última columna de `tasklist /FO CSV /NH` ("123.456 KB", "123,456 K"…: el separador depende del idioma). 0 si no hay fila. */
export function kibDeTasklist(texto) {
  const campos = [...(texto.split(/\r?\n/).find((l) => l.startsWith('"')) ?? '').matchAll(/"([^"]*)"/g)]
  return Number((campos.at(-1)?.[1] ?? '').replace(/\D/g, '')) || 0
}

/** Memoria residente del proceso en KiB; 0 si ya no existe. */
export function rssKiB(pid) {
  if (!pid) return 0
  if (process.platform === 'win32') return kibDeTasklist(salida('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']))
  return Number(salida('ps', ['-o', 'rss=', '-p', String(pid)])) || 0
}

/** Las sondas de cierre distinguen «no está» de «no se pudo consultar». */
export function comandoActivo(orden, { platform = process.platform, run = spawnSync } = {}) {
  const win = platform === 'win32'
  // Las únicas órdenes que se observan son los temporizadores del propio banco.
  if (!/^sleep [0-9]+$/.test(orden)) throw new Error('Comando de prueba inesperado')
  const args = win
    ? [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$ErrorActionPreference = 'Stop'; @(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${orden}*' -and $_.ProcessId -ne $PID }).Count`
      ]
    : ['-f', orden]
  const programa = win ? 'powershell' : 'pgrep'
  const r = run(programa, args, { encoding: 'utf8', timeout: 10_000, windowsHide: true })
  const texto = r.stdout?.trim()
  if (!r.error && !r.signal && !r.stderr?.trim()) {
    if (win && r.status === 0 && /^\d+$/.test(texto)) return Number(texto) > 0
    if (!win && r.status === 1 && texto === '') return false
    if (!win && r.status === 0 && /^[1-9]\d*(?:\s+[1-9]\d*)*$/.test(texto)) return true
  }
  throw new Error(`No se pudo comprobar el proceso de prueba con ${programa} (${r.error?.code ?? r.signal ?? r.status})`)
}

/** Todos los procesos: `{ pid, padre, orden }`. */
export function procesos() {
  if (process.platform === 'win32') {
    const consulta =
      '[Console]::OutputEncoding=[Text.Encoding]::UTF8; ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine)'
    return JSON.parse(salida('powershell', ['-NoProfile', '-NonInteractive', '-Command', consulta])).map((p) => ({
      pid: p.ProcessId,
      padre: p.ParentProcessId,
      orden: p.CommandLine ?? ''
    }))
  }
  return salida('ps', ['-A', '-ww', '-o', 'pid=,ppid=,command='])
    .split('\n')
    .map((l) => /^\s*(\d+)\s+(\d+)\s*(.*)$/.exec(l))
    .filter(Boolean)
    .map(([, pid, padre, orden]) => ({ pid: Number(pid), padre: Number(padre), orden }))
}

/** Pids que cuelgan de `raiz`, a cualquier profundidad. */
export function descendientes(raiz, lista = procesos()) {
  const vistos = new Set([raiz])
  const pila = [raiz]
  while (pila.length) {
    const padre = pila.pop()
    for (const p of lista) {
      if (p.padre !== padre || vistos.has(p.pid)) continue
      vistos.add(p.pid)
      pila.push(p.pid)
    }
  }
  vistos.delete(raiz)
  return [...vistos]
}

/**
 * Cierra un motor que lanzó la sonda (con `detached: true`) y todo lo que cuelga de él, y espera a que salga. En Windows no hay grupos de
 * procesos con pid negativo: `taskkill /T /F` mata el árbol (equivale a SIGKILL), y solo mientras el hijo siga vivo, para no tocar un pid ya
 * reutilizado. `false` si no salió dentro del tope.
 */
export async function cerrarArbol(
  child,
  { signal = 'SIGKILL', platform = process.platform, run = spawnSync, kill = process.kill, topeMs = 10_000 } = {}
) {
  if (!child?.pid) return true
  const salio = child.exitCode !== null || child.signalCode !== null
  let tope
  const salida = salio
    ? true
    : new Promise((resolve) => {
        tope = setTimeout(() => resolve(false), topeMs)
        child.once('exit', () => resolve(true))
      })
  try {
    if (platform !== 'win32') kill(-child.pid, signal)
    else if (!salio) run('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  } catch {
    /* ya había terminado */
  }
  const resultado = await salida
  clearTimeout(tope)
  return resultado
}

/**
 * Vigila un motor recién lanzado (con stdout/stderr en tubería). `/global/health` no dice quién contesta: en el mismo puerto puede
 * responder un motor anterior. `escucha()` solo es verdad si ESTE proceso anunció que escucha en `url` y sigue vivo; `salio()` es
 * verdad si ya terminó o no llegó a lanzarse.
 */
export function vigilarMotor(child, url) {
  const anuncio = new RegExp(`listening on ${url.replaceAll('.', '\\.')}(?!\\d)`)
  let anunciado = false
  let fallo = false
  for (const flujo of [child.stdout, child.stderr]) {
    let cola = ''
    flujo?.on('data', (d) => {
      if (anunciado) return
      cola = (cola + d).slice(-4000)
      anunciado = anuncio.test(cola)
    })
  }
  child.on('error', () => (fallo = true))
  const salio = () => fallo || child.exitCode !== null || child.signalCode !== null
  return { salio, escucha: () => anunciado && !salio() }
}

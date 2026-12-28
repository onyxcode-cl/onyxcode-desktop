/** Proceso y grupo propios: ningún render usa el entorno, PATH ni herramientas de la tarea. */
import { spawn, spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import type { VideoPaths } from '@shared/video'
import { parseRenderError } from './render-errors'

export interface RenderJob {
  work: string
  composition: string
  width: number
  height: number
  seconds?: number
  times: number[]
  planEnd?: number
  refinement?: { rhythm: boolean; hidePicker: boolean }
  paths: VideoPaths
  node: string
  audio?: (import('./project-input').AudioInput & { file: string })[]
  /** Medición de latencia encendida: el worker añade `fases`. */
  medir?: true
}
/** `avisos`: los que no caben; `bloqueos`: cuántos de ellos son graves; `datos`: textos con cifras o fechas sin comparar con el pedido. */
export interface ReviewCuts {
  textos?: boolean
  avisos?: number
  bloqueos?: number
  datos?: number
}
export interface RenderOutput {
  duration?: number
  mp4?: string
  images: string[]
  reviewedTimes?: number[]
  imagenesOriginalesBytes?: number[]
  contactSheet?: string
  ajustes?: {
    encuadres: number
    entradas: number
    listas: number
    campos: number
    selectores: number
    acercamientos?: number
    /** Entradas from() que iban de opacidad 0 a 0 y se completaron hacia 1. */
    entradasNulas?: number
  }
  revision?: { oficial: boolean; hojaOficial: boolean; fuentesLocales?: number; alcance: string }
  movimiento?: { porcentajeQuieto: number; tramos: { inicio: number; fin: number }[]; intervalo: number; aviso: string | null }
  audio?: { codec: string; duration: number }
  ownedPids?: number[]
  avisos?: string[]
  /** Lo que se lee en cada instante revisado (acotado). Solo se compara con el pedido; no se devuelve al modelo. */
  textos?: string[]
  /** Lo que el worker dejó fuera para no pasar del tope de la respuesta. Con `textos`, un dato que no está en la lista no se da por ausente. */
  recortes?: ReviewCuts
  cobertura?: { segundo: number; proporcion: number; inferior?: number; textoInferior?: number }[]
  /** Solo con `medir`: final de cada fase. No se devuelve al modelo. */
  fases?: import('../diagnostics/latencia').FasesRender
}
/** Un worker que escribe más que esto está fuera de control. El suyo ajusta la respuesta a este tope (`RESPONSE_LIMIT` en offline-tools.mjs). */
const MAX_RESPONSE = 64 * 1024
export type RenderProcess = (job: RenderJob, signal: AbortSignal) => Promise<RenderOutput>

export function renderEnvironment(work: string, paths: VideoPaths): Record<string, string> {
  return {
    ...(process.platform === 'win32'
      ? { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows', WINDIR: process.env.WINDIR ?? 'C:\\Windows' }
      : {}),
    HOME: work,
    USERPROFILE: work,
    TMPDIR: work,
    TMP: work,
    TEMP: work,
    XDG_CONFIG_HOME: work,
    XDG_CACHE_HOME: work,
    XDG_DATA_HOME: work,
    HYPERFRAMES_BROWSER_PATH: paths.chrome,
    HYPERFRAMES_FFMPEG_PATH: paths.ffmpeg,
    HYPERFRAMES_FFPROBE_PATH: paths.ffprobe,
    HYPERFRAMES_NO_TELEMETRY: '1',
    HYPERFRAMES_NO_UPDATE_CHECK: '1',
    HYPERFRAMES_NO_AUTO_INSTALL: '1',
    HYPERFRAMES_NO_OPTIONAL_INSTALL: '1',
    DO_NOT_TRACK: '1'
  }
}

export type RenderLauncher = (job: RenderJob, worker: string, args: string[]) => { cmd: string; args: string[] }
/** Sin aislamiento propio (Windows): el worker corre con su proxy a la nada. En macOS, index.ts pasa el lanzador de Seatbelt
 *  (`render-seatbelt.ts`, cargado con import() solo en darwin para que Windows no lleve ese código). */
export const plainLauncher: RenderLauncher = (job, _worker, args) => ({ cmd: job.node, args })

export function createRenderProcess(worker: string, launcher: RenderLauncher = plainLauncher): RenderProcess {
  return (job, signal) =>
    new Promise((resolve, reject) => {
      signal.throwIfAborted()
      const launch = launcher(job, worker, [worker, JSON.stringify(job)])
      const child = spawn(launch.cmd, launch.args, {
        cwd: job.work,
        env: renderEnvironment(job.work, job.paths),
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe']
      })
      let stdout = ''
      // Un acento o un emoji puede llegar partido entre dos bloques.
      const decoder = new StringDecoder('utf8')
      let stderr = ''
      let killed = false
      let oversized = false
      const kill = (): void => {
        if (!child.pid || killed) return
        killed = true
        if (process.platform === 'win32')
          spawnSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], {
            windowsHide: true,
            timeout: 15_000
          })
        else {
          try {
            process.kill(-child.pid, 'SIGKILL')
          } catch {
            /* grupo ya terminado */
          }
        }
      }
      const abort = (): void => kill()
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) kill()
      // stdin es la vigía: si main muere, el worker cierra sus hijos y termina.
      child.stdin.on('error', () => undefined)
      child.stdout.on('data', (b: Buffer) => {
        stdout += decoder.write(b)
        if (stdout.length <= MAX_RESPONSE) return
        // Puede terminar antes de que llegue la señal (en Windows `taskkill` tarda): su respuesta se rechaza igual.
        oversized = true
        kill()
      })
      child.stderr.on('data', (b: Buffer) => {
        stderr = (stderr + b.toString()).slice(-4096)
      })
      child.once('error', reject)
      child.once('close', (code) => {
        signal.removeEventListener('abort', abort)
        kill() // también tras éxito: recoge descendientes que no salieron con el worker
        if (signal.aborted) return reject(new Error('El video se canceló.'))
        if (code !== 0 || oversized) {
          console.warn('[video] proceso:', stderr)
          try {
            const error = parseRenderError(JSON.parse(stdout))
            if (error) return reject(error)
          } catch {
            /* un rechazo del sandbox no tiene respuesta del worker */
          }
          return reject(new Error('No se pudo renderizar con el aislamiento de video.'))
        }
        try {
          resolve(JSON.parse(stdout))
        } catch {
          reject(new Error('El render no devolvió un resultado válido.'))
        }
      })
    })
}

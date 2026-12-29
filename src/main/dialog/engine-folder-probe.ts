/**
 * Comprobación de acceso a una carpeta CON LA IDENTIDAD DEL MOTOR (solo macOS).
 *
 * `opencode serve` se lanza con `lazunox-disclaim` (docs/SEGURIDAD.md §3): es responsable de sí mismo ante TCC y NO hereda los
 * permisos de carpetas de Lazunox. Así, aunque el selector dé acceso a Lazunox (y `checkFolderAccess` vea `ok`), el motor puede
 * recibir `EPERM … lstat '<carpeta>'` y la interfaz solo mostraría «Unexpected server error». Esta sonda lanza el MISMO binario,
 * con el MISMO envoltorio y un entorno mínimo, con un subcomando inofensivo que solo lista la carpeta (`opencode debug file list
 * --pure .` con `cwd` = la carpeta: hace `lstat` + `readdir`, como el motor al abrir el proyecto). HOME/XDG temporales (no toca la
 * configuración ni los datos de la persona), sin plugins externos, plazo corto y SIGKILL al vencer (con SETEXEC el PID es el mismo).
 */
import type { ExecFileException } from 'node:child_process'
import { access, constants, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { stripVTControlCharacters } from 'node:util'

/** Una comprobación inconclusa no justifica pedir que se restablezca un permiso del sistema. */
export type EngineProbeResult = 'ok' | 'denied' | 'timeout' | 'unavailable'

export interface RunResult {
  /** Error de `execFile` (o `null` si salió con 0). */
  error: ExecFileException | null
  stdout: string
  stderr: string
}

export interface EngineProbeDeps {
  /** Ruta del binario del motor (la misma que usa `server.ts`) o `null`. */
  binary: () => string | null
  /** Envuelve con `lazunox-disclaim` (la misma función que `server.ts`). */
  wrap: (command: string, args: string[]) => { command: string; args: string[] }
  /** `execFile` sin shell; nunca rechaza: devuelve el error junto a la salida. */
  run: (file: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number }) => Promise<RunResult>
  timeoutMs: number
}

/** Margen para que la persona responda si macOS pregunta por el motor (mismo plazo que la comprobación de Lazunox). */
export const ENGINE_PROBE_TIMEOUT_MS = 20_000

// El motor también prepara su caché al arrancar. Solo un fallo de lectura del directorio
// elegido acredita una denegación. Los errores pueden traer el nombre físico de /tmp o /var.
function folderName(path: string): string {
  return posix
    .normalize(path)
    .normalize('NFC')
    .replace(/\/$/, '')
    .replace(/^\/private\/(tmp|var)(?=\/|$)/, '/$1')
}

function deniedListing(text: string, folder: string): boolean {
  for (const line of text.split('\n')) {
    const comma = line.indexOf(',')
    if (comma < 0 || !/\b(EPERM|EACCES)\b|operation not permitted|permission denied/i.test(line.slice(0, comma))) continue
    const target = /^(?:lstat|stat|scandir|readdir|opendir|open|chdir)\s+(['"])(.*)\1$/i.exec(line.slice(comma + 1).trim())?.[2]
    if (target && (target === '.' || folderName(target) === folderName(folder))) return true
  }
  return false
}

/** Clasifica la salida de la sonda. Exportada para las pruebas. */
export function classifyEngineProbe(r: RunResult, folder = '.'): EngineProbeResult {
  // Al terminar correctamente, un aviso auxiliar de stderr no invalida el listado.
  if (!r.error) {
    if (r.stdout.trimStart().startsWith('[') || !r.stderr) return 'ok'
    return deniedListing(stripVTControlCharacters(r.stderr), folder) ? 'denied' : 'unavailable'
  }
  // Carpeta enorme: el motor la pudo listar (Node lo corta por tamaño de salida, no por plazo).
  if (r.error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return 'ok'
  // Plazo vencido: el aviso de macOS puede estar esperando respuesta; nunca se trata como «denegado».
  if (r.error.killed || r.error.code === 'ETIMEDOUT') return 'timeout'
  // La sonda comprueba antes si falló el permiso para entrar en el cwd o el del ejecutable.
  if (r.error.code === 'EACCES' || r.error.code === 'EPERM') return 'denied'
  if (r.error.code !== 1) return 'unavailable'
  const text = stripVTControlCharacters(r.stderr).trim()
  if (deniedListing(text, folder)) return 'denied'
  // Respuesta exacta observada con TCC en versiones que ocultan el EPERM. La cabecera
  // «Unexpected error» por sí sola también aparece por errores ajenos a la carpeta.
  if (/^(?:error:\s*)?An unknown error occurred \(Unexpected\)$/i.test(text)) return 'denied'
  if (/^(?:Unknown command|Usage:)/i.test(text)) return 'ok'
  return 'unavailable'
}

export async function probeFolderAsEngine(path: string, deps: EngineProbeDeps): Promise<EngineProbeResult> {
  let home: string | undefined
  try {
    const bin = deps.binary()
    if (!bin) return 'unavailable'
    home = await mkdtemp(join(tmpdir(), 'lazunox-probe-'))
    const launch = deps.wrap(bin, ['debug', 'file', 'list', '--pure', '.'])
    const env: NodeJS.ProcessEnv = {
      HOME: home,
      XDG_CONFIG_HOME: join(home, 'config'),
      XDG_DATA_HOME: join(home, 'data'),
      XDG_CACHE_HOME: join(home, 'cache'),
      XDG_STATE_HOME: join(home, 'state'),
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
      TMPDIR: home,
      OPENCODE_DISABLE_AUTOUPDATE: '1',
      OPENCODE_DISABLE_MODELS_FETCH: '1',
      OPENCODE_DISABLE_LSP_DOWNLOAD: '1',
      NO_COLOR: '1'
    }
    const r = await deps.run(launch.command, launch.args, { cwd: path, env, timeoutMs: deps.timeoutMs })
    if (r.error?.code === 'EACCES' || r.error?.code === 'EPERM') {
      // execFile puede fallar antes de arrancar al intentar ejecutar el lanzador.
      try {
        await access(path, constants.X_OK)
        return 'unavailable'
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code !== 'EACCES' && code !== 'EPERM') return 'unavailable'
      }
    }
    return classifyEngineProbe(r, path)
  } catch {
    return 'unavailable'
  } finally {
    if (home) await rm(home, { recursive: true, force: true }).catch(() => undefined)
  }
}

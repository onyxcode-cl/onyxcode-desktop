import { spawn, type SpawnOptions } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { win32 } from 'node:path'

interface Startup {
  exe: string
  args: string[]
  env: NodeJS.ProcessEnv
  exists: (file: string) => boolean
  list: (dir: string) => string[]
  launch: (exe: string, args: string[], options: SpawnOptions) => { pid?: number }
}

const defaultStartup = (): Startup => ({
  exe: process.execPath,
  args: process.argv.slice(1),
  env: process.env,
  exists: existsSync,
  list: (dir) => readdirSync(dir),
  launch: (exe, args, options) => {
    const child = spawn(exe, args, options)
    // Un error de creación puede llegar en el próximo tick, sin PID. Esta instancia sigue arrancando.
    child.once('error', () => {})
    if (child.pid) child.unref()
    return child
  }
})

/**
 * En la primera actualización aún manda el swap.ps1 de la versión saliente. Para cuando se
 * ejecuta JavaScript, Electron ya ha podido conectarse a su consola. Solo en ese arranque
 * entregamos el control al mismo ejecutable sin consola, antes del lock y del marcador de PID.
 * El actualizador nuevo ya fija ELECTRON_NO_ATTACH_CONSOLE antes de abrir la aplicación.
 */
export function handoffLegacyUpdate(userData: string, version: string, ctx: Startup = defaultStartup()): boolean {
  const { env, exe, args } = ctx
  if (env.ELECTRON_NO_ATTACH_CONSOLE || !env.SystemRoot) return false
  const root = env.SystemRoot
  if (env.PATH?.toLowerCase() !== `${root}\\System32;${root}`.toLowerCase()) return false
  if (args.length > 1 || (args.length === 1 && !args[0].startsWith('--user-data-dir='))) return false
  const appDir = win32.dirname(exe)
  if (win32.basename(exe).toLowerCase() !== 'lazunox.exe' || win32.basename(appDir).toLowerCase() !== 'lazunox') return false

  try {
    const markers = win32.join(userData, 'update')
    if (ctx.exists(win32.join(markers, `boot-ok-${version}`))) return false
    const prefix = `swap-${version}-`
    const scripts = ctx.list(win32.join(markers, 'run'))
    if (!scripts.some((s) => s.startsWith(prefix) && /^[0-9a-f]{12}\.ps1$/.test(s.slice(prefix.length)))) return false
    const siblings = ctx.list(win32.dirname(appDir))
    if (!siblings.some((s) => /^\.Lazunox\.bak-\d+\.\d+\.\d+(?:[-+][a-z0-9.-]+)?$/i.test(s))) return false

    // No ejecutar rutas ni argumentos tomados de los archivos de la actualización.
    const child = ctx.launch(exe, args, {
      detached: true,
      stdio: 'ignore',
      cwd: appDir,
      env: { ...env, ELECTRON_NO_ATTACH_CONSOLE: '1' }
    })
    return Boolean(child.pid)
  } catch {
    // No arriesgar el arranque si faltan los marcadores o no se pudo crear el proceso.
    return false
  }
}

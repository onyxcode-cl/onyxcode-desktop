/**
 * Lanzamiento en el anfitrión. Solo el motor nativo incluido en Windows usa el canal de vida.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { spawnWindowsJob } from './windows-job'
import { minimalEnv } from '../../process/child-env'
import { withDisclaim } from '../../process/disclaim'

export function spawnOnHost(
  command: string,
  args: string[],
  folder: string,
  env: Record<string, string>,
  windowsJob = false
): ChildProcess {
  if (windowsJob) {
    if (process.platform !== 'win32' || !process.resourcesPath) throw new Error('No se encuentra el supervisor de Windows')
    return spawnWindowsJob(process.resourcesPath, args, folder, env)
  }
  // Sin heredar los permisos TCC de la app (S6): el lanzador se ejecuta ANTES de sandbox-exec, así
  // que sandbox-exec y opencode (y todo lo que lancen) quedan desvinculados. Entorno mínimo.
  const launch = withDisclaim(command, args)
  return spawn(launch.command, launch.args, {
    cwd: folder,
    env: minimalEnv(env),
    stdio: ['ignore', 'pipe', 'pipe'],
    // Líder de su propio grupo: `killTree` mata también MCP/bash (AUDIT.md B3).
    detached: true,
    // Windows (Control total sin WSL): sin ventana de consola. En macOS el objeto de opciones no cambia.
    ...(process.platform === 'win32' ? { windowsHide: true } : {})
  })
}

import { spawn, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'
import { minimalEnv } from '../../process/child-env'

/** El supervisor incluido crea el Job privado antes de iniciar el motor. Solo sirve al motor del paquete. */
export function spawnWindowsJob(resources: string, args: string[], folder: string, env: Record<string, string>): ChildProcess {
  const child = spawn(join(resources, 'opencode', 'lzx-engine-host.exe'), args, {
    cwd: folder,
    env: minimalEnv(env),
    windowsHide: true,
    detached: false,
    stdio: ['pipe', 'pipe', 'pipe']
  })
  // Un fallo de spawn puede emitir error sin exit, antes de que el backend devuelva el proceso.
  if (!child.pid) {
    child.once('error', () => {})
    throw new Error('Windows no inició el supervisor de tareas')
  }
  // El canal no transporta órdenes. Si el supervisor salió primero, exit confirmará el cierre.
  child.stdin.on('error', () => {})
  return child
}

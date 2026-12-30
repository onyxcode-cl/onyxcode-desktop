/** Sin aislamiento (`noSandbox` de depuración o plataformas sin backend): lanza `opencode serve` directamente. */
import { bundledRipgrepPathEnv } from '../ripgrep-runtime'
import { spawnOnHost } from './spawn'
import type { SandboxBackend } from './types'

export const noneBackend: SandboxBackend = {
  id: 'none',
  async status() {
    return { state: 'unsupported' }
  },
  async launch(spec) {
    const env = { ...spec.baseEnv, ...bundledRipgrepPathEnv(), ...spec.extraEnv }
    const child = spawnOnHost(spec.bin, spec.serveArgs, spec.folder, env, spec.windowsJob)
    return { child, toHostPath: (p) => p, toSandboxPath: (p) => p, dispose: async () => {} }
  }
}

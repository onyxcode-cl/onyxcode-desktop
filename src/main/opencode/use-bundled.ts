/**
 * «Usar el motor incluido» guarda una preferencia explícita y verifica el origen antes del reinicio.
 * Las dependencias se inyectan para poder probarlo sin Electron.
 */
import type { OpencodeInfo, UseBundledEngineResult } from '@shared/types'
import type { ResolvedOpencode } from './binary'

export interface UseBundledDeps {
  /** Motor incluido en la app (null si no hay: app sin empaquetar). */
  bundled: () => string | null
  /** `OPENCODE_BIN` del proceso. */
  envBin: () => string | undefined
  isExecutable: (path: string) => boolean
  /** Olvida la ruta elegida y da prioridad al incluido frente al CLI de PATH. */
  selectBundled: () => void
  /** Resolución con los ajustes ya limpios. */
  resolve: () => Promise<ResolvedOpencode | null>
  describe: (resolved: ResolvedOpencode | null) => Promise<OpencodeInfo>
}

export async function useBundledEngine(d: UseBundledDeps): Promise<UseBundledEngineResult> {
  if (!d.bundled()) return { status: 'unavailable' }
  const env = d.envBin()
  // Una variable de entorno gana a los ajustes: soltar la ruta no cambiaría nada, y decir «listo» sería mentir.
  if (env && d.isExecutable(env)) return { status: 'pinned' }
  d.selectBundled()
  const resolved = await d.resolve()
  if (resolved?.source !== 'bundled') return { status: 'unavailable' }
  return { status: 'ok', info: await d.describe(resolved) }
}

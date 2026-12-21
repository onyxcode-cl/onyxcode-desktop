import type { ComputerScreen, ComputerStatus } from '@shared/ipc-tasks'
import { runHelper } from '../util/exec'

type Grants = Pick<ComputerStatus, 'accessibility' | 'screenRecording'>

async function permissions(bin: string): Promise<Grants | null> {
  try {
    const p = JSON.parse(await runHelper(bin, ['permissions'], 2000))
    if (typeof p?.accessibility !== 'boolean' || typeof p.screenRecording !== 'boolean') return null
    return { accessibility: p.accessibility, screenRecording: p.screenRecording }
  } catch {
    return null
  }
}

/** La lista de monitores es informativa. Un monitor desconectado no cambia las autorizaciones. */
async function displays(bin: string): Promise<ComputerScreen[]> {
  try {
    const rows = JSON.parse(await runHelper(bin, ['screens'], 1500))
    if (!Array.isArray(rows)) return []
    return rows
      .filter((s) => [s?.width, s?.height, s?.scale].every((v) => Number.isFinite(v) && v > 0))
      .map(({ width, height, scale }) => ({ width, height, scale }))
  } catch {
    return []
  }
}

/** Solo lectura. Una segunda instancia breve permite que TCC propague una concesión reciente.
 * Nunca se reutilizan permisos de una consulta anterior, ni se mezclan los de dos procesos. */
export async function macStatus(bin: string | null, client: () => Grants, includeScreens: boolean): Promise<ComputerStatus> {
  const readClient = (): Grants | null => {
    try {
      return client()
    } catch {
      return null
    }
  }
  // Si falla el ayudante, conservar la lectura del cliente solo para diagnóstico. helperOk impide usarla como autorización.
  const unknown = (main: Grants | null): ComputerStatus => ({
    helperOk: false,
    accessibility: main?.accessibility ?? false,
    screenRecording: main?.screenRecording ?? false,
    screens: []
  })
  if (!bin) return unknown(readClient())
  const first = permissions(bin)
  const screens = includeScreens ? displays(bin) : []
  let effective = await first
  let main = readClient()
  if (!effective || (main?.accessibility && !effective.accessibility) || (main?.screenRecording && !effective.screenRecording)) {
    await new Promise<void>((resolve) => setTimeout(resolve, 150))
    effective = await permissions(bin)
    main = readClient()
  }
  if (!effective) return unknown(main)
  if (!main && (!effective.accessibility || !effective.screenRecording)) return unknown(main)
  const macClient =
    main && (main.accessibility !== effective.accessibility || main.screenRecording !== effective.screenRecording) ? main : undefined
  return { helperOk: true, ...effective, screens: await screens, ...(macClient ? { macClient } : {}) }
}

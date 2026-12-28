import type { OpencodeClient } from './opencode'

interface Parada {
  client: OpencodeClient
  directory: string
  sessionID: string
  vigente: () => boolean
  /** Cada modo cierra sus permisos y rechaza la promesa si su contrato impide continuar. */
  detener: (signal: AbortSignal) => Promise<unknown>
  ms?: number
}

/** Antes de editar el historial, el motor debe confirmar el reposo tras la parada en la misma conexión. */
export async function esperarReposo({ client, directory, sessionID, vigente, detener, ms = 5000 }: Parada): Promise<boolean> {
  const hasta = Date.now() + ms
  const control = new AbortController()
  let reloj: ReturnType<typeof setTimeout> | undefined
  try {
    // El plazo incluye ambas peticiones, aun cuando el transporte ignore la señal.
    const limite = new Promise<null>((resolve) => {
      reloj = setTimeout(() => {
        resolve(null)
        control.abort()
      }, ms)
    })
    if (!vigente()) return false
    await Promise.race([detener(control.signal), limite])
    while (!control.signal.aborted && vigente() && Date.now() < hasta) {
      const res = await Promise.race([client.session.status({ directory }, { signal: control.signal }), limite])
      const estados = res?.data
      if (!vigente() || Date.now() >= hasta || res?.error != null || res?.response?.ok === false) return false
      if (!estados || typeof estados !== 'object' || Array.isArray(estados)) return false
      // El motor omite las sesiones inactivas. Un mapa inválido no prueba que hayan terminado.
      if (!Object.values(estados).every((s) => s?.type === 'idle' || s?.type === 'busy' || s?.type === 'retry')) return false
      if (!Object.hasOwn(estados, sessionID) || estados[sessionID].type === 'idle') return true
      await new Promise((resolve) => setTimeout(resolve, Math.min(200, hasta - Date.now())))
    }
    return false
  } catch {
    return false
  } finally {
    clearTimeout(reloj)
  }
}

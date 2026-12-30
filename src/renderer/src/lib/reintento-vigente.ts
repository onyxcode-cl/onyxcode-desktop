import { useSyncExternalStore } from 'react'

/** Falló la lectura de mensajes. Revertir un pedido no recupera el historial. */
export class ErrorDeHistorial extends Error {
  toJSON(): string {
    return this.message
  }
}

type Entrada = { info: { sessionID: string; id: string; role: string } }
type Acuse = { turno: number; id: string }
type Recepcion = { ultimo?: Acuse; pendientes: Set<number> }
const envios = new WeakMap<object, Map<string, Recepcion>>()
const cambios = new Set<() => void>()
let siguiente = 0

function escuchar(fn: () => void): () => void {
  cambios.add(fn)
  return () => cambios.delete(fn)
}

/** Solo para sustituir el transporte del mismo historial, antes de exponer el cliente nuevo.
 * Compartir el registro permite recibir también el acuse de un POST que aún sigue en vuelo. */
export function compartirAcuses(anterior: object, nuevo: object): void {
  const mapa = envios.get(anterior) ?? new Map<string, Recepcion>()
  envios.set(anterior, mapa)
  envios.set(nuevo, mapa)
}

/** El orden del POST decide cuál es el último envío, independientemente del orden de llegada de los acuses.
 * Solo se guardan identificadores, acotados por cliente. No conceden permisos. */
export function alAceptar(client: object, sesion: string, id?: string): (aceptado?: boolean) => void {
  if (!sesion || !id) return () => {}
  const turno = ++siguiente
  const mapa = envios.get(client) ?? new Map<string, Recepcion>()
  const estado = mapa.get(sesion) ?? { pendientes: new Set<number>(), ultimo: undefined }
  estado.pendientes.add(turno)
  mapa.delete(sesion)
  mapa.set(sesion, estado)
  if (mapa.size > 512) mapa.delete(mapa.keys().next().value!)
  envios.set(client, mapa)
  for (const avisar of cambios) avisar()
  return (aceptado = true) => {
    if (!estado.pendientes.delete(turno)) return
    if (aceptado && turno > (estado.ultimo?.turno ?? 0)) estado.ultimo = { turno, id }
    for (const avisar of cambios) avisar()
  }
}

/** El servidor puede aceptar B mientras el historial visible aún termina en A. Un turno posterior
 * de otra superficie también vale si se ve después de B. Se comprueba el orden del historial, no el de los IDs. */
export function reintentoVigente(
  client: object | null | undefined,
  sesion: string | null | undefined,
  entradas: readonly Entrada[],
  id: string | null | undefined,
  cargando?: boolean,
  error?: unknown,
  ocultos?: readonly Entrada[]
): boolean {
  if (!sesion || !id || cargando || error instanceof ErrorDeHistorial) return false
  const estado = client ? envios.get(client)?.get(sesion) : undefined
  const ultimo = estado?.ultimo
  if (estado?.pendientes.size) {
    for (const n of estado.pendientes) if (n > (ultimo?.turno ?? 0)) return false
  }
  if (!ultimo) return true
  if (ultimo.id === id) return entradas.some(({ info }) => info.sessionID === sesion && info.role === 'user' && info.id === id)
  // Una reversión explícita de Code oculta una cola ya presente. No equivale a perder el evento.
  if (ocultos?.some(({ info }) => info.sessionID === sesion && info.id === ultimo.id && info.role === 'user')) return true
  let encontrado = false
  for (const { info } of entradas) {
    if (info.sessionID !== sesion || info.role !== 'user') continue
    if (info.id === ultimo.id) encontrado = true
    if (info.id === id) return encontrado
  }
  return false
}

export function useReintentoVigente(...args: Parameters<typeof reintentoVigente>): boolean {
  const leer = () => reintentoVigente(...args)
  return useSyncExternalStore(escuchar, leer, leer)
}

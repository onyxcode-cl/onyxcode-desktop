import { create } from 'zustand'
import type { SummarizeConn } from '@shared/compaction'

export type FaseCompactacion = 'activa' | 'pausando' | 'pausada' | 'reanudando'
type Vista = { fase?: FaseCompactacion; permitePausa?: boolean; error?: boolean; falloPausa?: boolean; envio?: boolean }
type Accion = 'estado' | 'pausar' | 'reanudar' | 'enviar'
type Control = {
  conn: SummarizeConn
  directory: string
  sessionID: string
  messageID: string
  enviando?: boolean
  final?: boolean
  consulta?: number
}

// Al editor sólo llega el estado. El borrador, archivos y credenciales no se copian al almacén.
const useEstado = create<Record<string, Vista>>(() => ({}))
const controles = new Map<string, Control>()
const pendientes = new Map<string, Control>()

function mostrar(id: string, vista?: Vista): void {
  if (vista) useEstado.setState({ [id]: vista })
  else {
    const next = { ...useEstado.getState() }
    delete next[id]
    useEstado.setState(next, true)
  }
}

export const faseCompactacion = (id?: string | null): FaseCompactacion | undefined => (id ? useEstado.getState()[id]?.fase : undefined)
export const compactacionConfirmada = (id: string): boolean => controles.has(id)
export const useFaseCompactacion = (id?: string | null): FaseCompactacion | undefined => useEstado((s) => (id ? s[id]?.fase : undefined))
export const usePuedePausarCompactacion = (id?: string | null): boolean => useEstado((s) => !!id && s[id]?.permitePausa === true)
export const useErrorCompactacion = (id?: string | null): boolean => useEstado((s) => !!id && s[id]?.error === true)
export const useFalloPausa = (id?: string | null): boolean => useEstado((s) => !!id && s[id]?.falloPausa === true)
export const useEnvioPendiente = (id?: string | null): boolean => useEstado((s) => !!id && s[id]?.envio === true)

/** Cubre también la espera de una compactación manual antes del primer evento del motor. */
export function iniciarCompactacion(id: string): () => void {
  if (faseCompactacion(id)) return () => {}
  const provisional: Vista = { fase: 'activa' }
  mostrar(id, provisional)
  return () => {
    if (useEstado.getState()[id] === provisional) mostrar(id)
  }
}

const objeto = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

async function solicitar(c: Control, accion: Accion): Promise<string | undefined> {
  const base = c.conn.baseUrl.replace(/\/+$/, '')
  const dir = c.directory ? '?directory=' + encodeURIComponent(c.directory) : ''
  const url = base + '/experimental/session/' + encodeURIComponent(c.sessionID) + '/compactacion' + dir
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(c.conn.authorization ? { Authorization: c.conn.authorization } : {})
      },
      redirect: 'error',
      body: JSON.stringify({ accion, messageID: c.messageID || undefined }),
      signal: AbortSignal.timeout(accion === 'enviar' ? 300_000 : 10_000)
    })
    if (!res.ok) return
    const data: unknown = await res.json()
    if (!objeto(data) || typeof data.estado !== 'string') return
    if (data.estado === 'inactiva') return 'inactiva'
    if (!c.messageID && accion === 'estado' && typeof data.messageID === 'string') c.messageID = data.messageID
    if (data.messageID === c.messageID) return data.estado
  } catch {
    // Una desconexión nunca confirma el envío.
  }
  return undefined
}

function vigente(c: Control): boolean {
  return controles.get(c.sessionID) === c
}

function cerrar(c: Control, error = false): void {
  if (!vigente(c)) return
  controles.delete(c.sessionID)
  mostrar(c.sessionID, error ? { error: true } : undefined)
}

// El cierre por eventos puede llegar durante la consulta o después del fallo de envío.
// No borrar el aviso al desbloquear el editor.
function cerrarPorEvento(c: Control): void {
  cerrar(c, !!c.enviando || useEstado.getState()[c.sessionID]?.error === true)
}

async function consultar(c: Control, reconexion = false): Promise<void> {
  const fase = faseCompactacion(c.sessionID)
  if (!vigente(c) || (fase !== 'activa' && fase !== 'pausada')) return
  const consulta = (c.consulta ?? 0) + 1
  c.consulta = consulta
  const estado = await solicitar(c, 'estado')
  if (!vigente(c) || c.consulta !== consulta || fase !== faseCompactacion(c.sessionID)) return
  const vista = useEstado.getState()[c.sessionID]
  const error = vista?.error
  if (estado === 'activa' || estado === 'pausada') {
    const falloPausa = estado === 'pausada' && fase === 'pausada' && vista?.falloPausa
    mostrar(c.sessionID, { fase: estado, permitePausa: true, error, falloPausa })
  } else if (reconexion && estado === 'inactiva') cerrar(c, error)
}

export async function pausarCompactacion(id: string): Promise<void> {
  const c = controles.get(id)
  if (!c || faseCompactacion(id) !== 'activa' || !useEstado.getState()[id]?.permitePausa) return
  mostrar(id, { fase: 'pausando' })
  const estado = await solicitar(c, 'pausar')
  if (!vigente(c)) return
  // Si se perdió el acuse, mantener la transición hasta saber si la pausa se aplicó.
  // Si tampoco hay respuesta al consultar, permitir otro intento aunque el flujo siga conectado.
  const confirmado = estado === 'pausada' || estado === 'inactiva' ? estado : await solicitar(c, 'estado')
  if (!vigente(c)) return
  if (confirmado === 'pausada') mostrar(id, { fase: 'pausada', permitePausa: true })
  else if (confirmado === 'inactiva') cerrar(c)
  else mostrar(id, { fase: 'activa', permitePausa: true, falloPausa: true })
}

async function reanudar(id: string, enviar: boolean): Promise<boolean> {
  const c = controles.get(id)
  if (!c || faseCompactacion(id) !== 'pausada') return false
  c.enviando = enviar
  mostrar(id, { fase: 'reanudando', envio: enviar })
  const estado = await solicitar(c, enviar ? 'enviar' : 'reanudar')
  if (!vigente(c)) return false
  if (enviar && estado === 'finalizada') {
    cerrar(c)
    return true
  }
  if (!enviar && estado === 'activa') {
    mostrar(id, { fase: 'activa', permitePausa: true })
    return true
  }
  // No se pierde el borrador si se cortó la respuesta o el resumen falló.
  c.enviando = false
  // Un error también puede significar que el motor ya reanudó el resumen y se perdió el acuse.
  // Solo un cierre o un estado inactivo permiten liberar el editor sin confirmación de envío.
  if (c.final || estado === 'inactiva') cerrar(c, enviar)
  else {
    mostrar(id, { fase: 'pausada', permitePausa: true, error: enviar, falloPausa: !enviar })
    await consultar(c, true)
  }
  return false
}

export const reanudarCompactacion = (id: string): Promise<boolean> => reanudar(id, false)

export async function prepararEnvioCompactado(id?: string | null): Promise<boolean> {
  const fase = faseCompactacion(id)
  if (!id) return true
  if (!fase) {
    if (useEstado.getState()[id]?.error) mostrar(id)
    return true
  }
  return fase === 'pausada' && reanudar(id, true)
}

/** Al volver a abrir la ventana, una pausa previa puede no emitir más eventos hasta que se reanude. */
export function recuperarCompactaciones(conn: SummarizeConn, directory: string, estados: Record<string, { type: string }>): void {
  for (const [sessionID, status] of Object.entries(estados)) {
    if (status?.type !== 'busy' && status?.type !== 'retry') continue
    if (controles.has(sessionID) || pendientes.has(sessionID) || faseCompactacion(sessionID)) continue
    const c: Control = { sessionID, conn, directory, messageID: '' }
    pendientes.set(sessionID, c)
    void solicitar(c, 'estado').then((estado) => {
      if (pendientes.get(sessionID) !== c) return
      pendientes.delete(sessionID)
      if (!c.messageID || (estado !== 'activa' && estado !== 'pausada')) return
      controles.set(sessionID, c)
      mostrar(sessionID, { fase: estado, permitePausa: true })
    })
  }
}

/** El resumen puede tener varios intentos y fragmentos. Sólo el motor certifica su cierre. */
export function eventoCompactacion(conn: SummarizeConn, directory: string, event: unknown): void {
  if (!objeto(event) || !objeto(event.properties)) return
  const p = event.properties
  const part = event.type === 'message.part.updated' && objeto(p.part) ? p.part : undefined
  const info = objeto(p.info) ? p.info : undefined
  const id = part?.sessionID ?? info?.sessionID ?? p.sessionID
  if (typeof id !== 'string' || !id) return
  const c = controles.get(id)
  const resumen = event.type === 'message.updated' && info?.role === 'assistant' && info.summary === true
  const marker = part?.type === 'compaction' ? part.messageID : resumen && !info?.finish && !info?.error ? info?.parentID : null
  const idle = event.type === 'session.idle' || (event.type === 'session.status' && objeto(p.status) && p.status.type === 'idle')
  if (marker || idle || event.type === 'session.compacted' || event.type === 'session.deleted' || event.type === 'session.error') {
    if (pendientes.get(id)?.conn === conn) pendientes.delete(id)
  }
  if (typeof marker === 'string' && marker) {
    if (c && c.conn !== conn) return
    if (c?.messageID === marker) {
      if (resumen && !useEstado.getState()[id]?.permitePausa) void consultar(c)
      return
    }
    const nuevo = { conn, directory, sessionID: id, messageID: marker }
    controles.set(id, nuevo)
    mostrar(id, { fase: 'activa' })
    void consultar(nuevo)
    return
  }
  if (!c || c.conn !== conn) {
    if (
      !c &&
      useEstado.getState()[id]?.error &&
      (event.type === 'session.deleted' || (event.type === 'message.updated' && info?.role === 'user'))
    )
      mostrar(id)
    return
  }
  if (event.type === 'session.deleted') {
    cerrar(c)
    return
  }
  if (event.type === 'session.error') {
    cerrarPorEvento(c)
    return
  }
  if (event.type !== 'session.compacted' && !idle) return
  if (c.enviando) c.final = true
  else cerrarPorEvento(c)
}

export function reconectarCompactaciones(conn: SummarizeConn): void {
  for (const c of controles.values()) if (c.conn === conn) void consultar(c, true)
}

export function desconectarCompactaciones(conn: SummarizeConn): void {
  for (const c of controles.values()) if (c.conn === conn) cerrarPorEvento(c)
  for (const c of pendientes.values()) if (c.conn === conn) pendientes.delete(c.sessionID)
}

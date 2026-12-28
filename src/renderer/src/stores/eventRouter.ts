/**
 * Enrutado de eventos del sidecar por directorio del sobre (Fase 6.5, D1). `useSessions` solo debe
 * recibir lo de Chat (y lo que Tareas aplica por su cuenta con su origen); Code tiene su propio store.
 */
import { sameDir } from '../lib/same-directory'
import type { OcEvent } from '../lib/opencode'
import { fromV2 } from '../lib/approval-requests'
import { clearChatApproval, receiveChatApproval } from '../features/chat/approvals'
import { applyChatElicitationEvent, applyChatQuestionEvent, useChat } from '../features/chat/store'
import { useServer } from './server'
import { MAIN_SOURCE, useSessions } from './sessions'

export interface RouterCtx {
  chatDirectory: string | null
  /** ¿Es una sesión de Chat ya conocida? (fail-open si el directorio no coincide). */
  knownChat: (sessionID: string) => boolean
}

export { sameDir } from '../lib/same-directory'

/** sessionID del evento, con el mismo criterio que el reductor (`session-reducer`) y `sessions.ts`. */
export function eventSessionID(ev: OcEvent): string | undefined {
  const p = (ev as { properties?: Record<string, unknown> }).properties
  if (!p) return undefined
  if (typeof p.sessionID === 'string') return p.sessionID
  const part = p.part as { sessionID?: unknown } | undefined
  if (part && typeof part.sessionID === 'string') return part.sessionID
  const info = p.info as { id?: unknown; sessionID?: unknown } | undefined
  if (info) {
    if (typeof info.sessionID === 'string') return info.sessionID // message.updated
    if (typeof info.id === 'string' && ev.type.startsWith('session.')) return info.id // session.created/updated/deleted
  }
  return undefined
}

export function shouldApplyToSessions(ev: OcEvent, dir: string | null | undefined, ctx: RouterCtx): boolean {
  if (sameDir(dir, ctx.chatDirectory)) return true
  const sid = eventSessionID(ev)
  return !!sid && ctx.knownChat(sid)
}

const warned = new Set<string>()

/** Punto de entrada de `App.tsx`: aplica a `useSessions` solo los eventos de Chat (directorio de Chat o sesión de Chat conocida). */
export function routeEventToSessions(ev: OcEvent, dir: string): void {
  const chatDirectory = useServer.getState().connection?.chatDirectory ?? null
  // Lo respondido o rechazado se quita por id aunque el evento llegue con otro directorio (no estorba si no era de Chat).
  if (ev.type === 'question.replied' || ev.type === 'question.rejected') applyChatQuestionEvent(ev, () => true)
  const st = useSessions.getState()
  const knownChat = (sid: string): boolean => {
    const s = st.sessions[sid]
    return !!s && (st.sessionSource[sid] ?? MAIN_SOURCE) === MAIN_SOURCE && sameDir(s.directory, chatDirectory)
  }
  // Formularios de conectores (eventos del motor propio, fuera de la unión de tipos del SDK): solo el estado propio de Chat.
  if ((ev.type as string).startsWith('mcp.elicitation.')) {
    applyChatElicitationEvent(ev, () => shouldApplyToSessions(ev, dir, { chatDirectory, knownChat }))
    return
  }
  if (!shouldApplyToSessions(ev, dir, { chatDirectory, knownChat })) return
  // Alarma dev: sesión de Chat conocida que llega con otro directorio = desajuste de rutas (solo entra por fail-open).
  if (import.meta.env.DEV && !sameDir(dir, chatDirectory)) {
    const key = `${dir}|${chatDirectory}`
    if (!warned.has(key)) {
      warned.add(key)
      console.warn(`[eventRouter] evento de sesión de Chat con directory=${dir} distinto de chatDirectory=${chatDirectory}`)
    }
  }
  if (ev.type === 'permission.asked') receiveChatApproval(ev.properties, sameDir(dir, chatDirectory))
  if (ev.type === 'permission.v2.asked') receiveChatApproval(fromV2(ev.properties), sameDir(dir, chatDirectory))
  if (ev.type === 'permission.replied' || ev.type === 'permission.v2.replied') clearChatApproval(ev.properties.requestID)
  if (ev.type === 'question.asked') applyChatQuestionEvent(ev, () => true) // ya pasó el filtro de Chat de arriba
  // La baja confirmada prevalece aunque la última consulta de la lista haya fallado.
  if (ev.type === 'session.deleted' && useChat.getState().activeSessionId === ev.properties.info.id) useChat.getState().setActive(null)
  useSessions.getState().applyEvent(ev)
}

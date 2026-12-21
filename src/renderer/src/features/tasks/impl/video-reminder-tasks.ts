/**
 * Recordatorio automático de video en Overdrive (`lib/video-reminder`). La decisión, el «una vez por pedido» persistido,
 * el tope de antigüedad, los permisos y preguntas pendientes en el motor y la tarifa cero los comparte con Chat y Code. Lo
 * propio de Overdrive:
 * - Detector APARTE (no `registerVideoReminderMode`): Overdrive tiene su propio motor y su propio stream de eventos por
 *   carpeta, y el detector compartido usa el cliente del motor principal.
 * - Solo tareas raíz del agente aislado de Overdrive (`tasks`) en la carpeta conectada. El agente de Control total no
 *   tiene las herramientas de video: nunca se le recuerda nada.
 * - El envío va por `sendVideoReminderToTask`, que reutiliza el camino real de un mensaje de la persona con todos sus
 *   controles de seguridad (no se duplican aquí): si alguno lo bloquea, no sale nada.
 */
import { TASKS_AGENT_ID } from '@shared/agents'
import { createVideoReminder, type VideoReminderLog, type VideoReminderMode } from '../../../lib/video-reminder'
import { isRemoteSurface } from '../../../lib/platform'
import { useSessions } from '../../../stores/sessions'
import { sendVideoReminderToTask } from './actions'
import { sdkDirOf } from './path-map'
import { onTaskEvent, rootTaskId, useTasks } from './store'

const belongs = (items: Record<string, { sessionID: string }>, sid: string): boolean =>
  Object.values(items).some((x) => x.sessionID === sid || rootTaskId(x.sessionID) === sid)

export function tasksVideoReminderMode(send: NonNullable<VideoReminderMode['send']> = sendVideoReminderToTask): VideoReminderMode {
  return {
    name: 'tasks',
    client: () => useTasks.getState().client,
    // El motor conectado ahora debe ser el que guarda la sesión: tras retirar Control total (o cambiar de carpeta) el
    // cliente es otro y pedirle el historial de una sesión ajena solo daría 404.
    serves: (sid) => {
      const { conn } = useTasks.getState()
      return !!conn && useSessions.getState().sessionSource[sid] === conn.baseUrl
    },
    owns: (sid, directory, agent) => {
      const { conn, folder } = useTasks.getState()
      const { sessions, sessionSource } = useSessions.getState()
      const session = sessions[sid]
      return (
        agent === TASKS_AGENT_ID &&
        !!conn &&
        !!folder &&
        conn.fullAccess !== true &&
        directory === sdkDirOf(conn, folder) &&
        !!session &&
        !session.parentID &&
        sessionSource[sid] === conn.baseUrl
      )
    },
    ready: (sid) => {
      const s = useTasks.getState()
      if (isRemoteSurface() || s.phase !== 'ready' || s.sending || s.restoreSaving) return false
      if ((useSessions.getState().status[sid] ?? 'idle') !== 'idle') return false
      // Permiso, pregunta o tarjeta de acceso pendientes (también de un ayudante de la tarea): primero responde la persona.
      if (belongs(s.permissions, sid) || belongs(s.questions, sid) || s.accessRequest) return false
      // Tarea que quedó a medias al cerrarse la app, o control detenido: nada se reanuda solo.
      if (s.interrupted[sid] || s.controlStoppedAt !== null) return false
      // La persona está escribiendo otra cosa en esta tarea: no se le adelanta un mensaje automático.
      if (s.activeTaskId === sid && (s.draft.trim() || s.attachments.length > 0 || s.elements.length > 0)) return false
      return true
    },
    send
  }
}

let started = false

/** Engancha el detector al stream de Overdrive (una sola vez por ventana). */
export function startTasksVideoReminder(): void {
  if (started) return
  started = true
  const mode = tasksVideoReminderMode()
  const reminder = createVideoReminder(() => [mode], {
    onDecision: (l) => {
      if (!import.meta.env.DEV) return
      console.info('[video-reminder]', l.mode ?? '-', l.sent ? 'enviado' : l.reason)
      // Solo con los ganchos del harness E2E: las decisiones quedan legibles para el spec (nunca en producción).
      const w = window as unknown as { __lazunoxE2E?: object; __lazunoxVideoReminder?: VideoReminderLog[] }
      if (w.__lazunoxE2E) (w.__lazunoxVideoReminder ??= []).push(l)
    }
  })
  onTaskEvent((ev, directory) => reminder.onEvent(ev, directory))
}

/**
 * Modo unificado (ola 2): ¿está encendido el puente de apps (`AppInfo.unifiedApps`, bandera `LAZUNOX_UNIFIED_APPS=1`)?
 * Se lee UNA vez de `app:info` y se guarda aquí. Apagado, ausente o sin puente = la interfaz de siempre.
 * También guarda la elección para la próxima conversación de Overdrive, con o sin carpeta.
 */
import { useEffect } from 'react'
import { useUnified } from './unified-state'
import type { ApprovalMode } from '@shared/approval-mode'
import { setAutoModeSettings, taskAutoEnabled, useTasks } from './store'

export { useUnified }

export function rememberTaskMode(on: boolean): void {
  useUnified.setState({ lastAuto: on, wantAuto: on && !useTasks.getState().activeTaskId })
  try {
    localStorage.setItem('tasks.lastAuto', String(on))
  } catch {
    /* sin storage */
  }
}

type TaskApprovalState = Pick<
  ReturnType<typeof useTasks.getState>,
  'conn' | 'fullAccess' | 'activeTaskId' | 'autoMode' | 'folder' | 'policy'
>

/** El selector y el primer envío leen la misma elección. Una preferencia guardada nunca reactiva por sí sola el maestro. */
export function taskApprovalMode(
  state: TaskApprovalState,
  { wantAuto, lastAuto }: Pick<ReturnType<typeof useUnified.getState>, 'wantAuto' | 'lastAuto'>
): ApprovalMode {
  if (state.conn?.fullAccess ?? state.fullAccess) return 'bypass'
  if (state.policy?.disableAutoMode || state.autoMode?.policyDisabled) return 'manual'
  const auto = state.activeTaskId
    ? taskAutoEnabled(state.autoMode, state.folder, state.activeTaskId)
    : wantAuto || (lastAuto && state.autoMode?.settings.enabled)
  return auto ? 'auto' : 'manual'
}

export async function setConversationAuto(sessionId: string, on: boolean, explicit = true): Promise<void> {
  // Main reactiva el maestro y desmarca los permisos anteriores en una sola operación, solo ante una elección expresa.
  await setAutoModeSettings({ ...(on && explicit ? { enabled: true } : {}), task: { sessionId, on } })
}

/** Lee `app:info` una sola vez; un fallo deja el modo apagado (comportamiento de siempre). */
export async function loadUnified(): Promise<void> {
  if (useUnified.getState().loaded) return
  useUnified.setState({ loaded: true })
  try {
    const api = (
      globalThis as { window?: { api?: { invoke?: (c: string) => Promise<{ ok: boolean; data?: { unifiedApps?: boolean } }> } } }
    ).window?.api
    const r = await api?.invoke?.('app:info')
    if (r?.ok) useUnified.setState({ on: r.data?.unifiedApps === true })
  } catch {
    // sin puente: queda apagado
  }
}

/** Hook: true solo si el modo unificado está encendido. Dispara la lectura la primera vez. */
export function useUnifiedApps(): boolean {
  const on = useUnified((s) => s.on)
  useEffect(() => {
    void loadUnified()
  }, [])
  return on
}

const normPath = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '')

/**
 * ¿Es una carpeta automática de chat? Lo decide MAIN (`TasksFolder.chat`, registro persistente + realpath, también tras reiniciar);
 * la ruta real que devolvió `tasks:chatFolder:create` en esta sesión queda como respaldo. Nunca por forma: una carpeta del usuario
 * con nombre parecido no se trata como carpeta de chat. Sirve para decidir.
 */
export function isChatFolderPath(path: string): boolean {
  const known = useUnified.getState().chatFolder
  if (known && normPath(known) === normPath(path)) return true
  return (useTasks.getState().folders ?? []).some((f) => f.chat === true && normPath(f.path) === normPath(path))
}

/** Solo para MOSTRAR un nombre (chats que ya existían tras reiniciar): la forma `…/Lazunox/Chats/<id>`. Nunca para decidir. */
export function looksLikeChatFolder(path: string): boolean {
  return /[\\/]Lazunox[\\/]Chats[\\/][^\\/]+[\\/]?$/.test(path)
}

/** ¿Mostrar esta carpeta como «chat sin carpeta»? (ruta real guardada o, para chats antiguos, la forma bajo ~/Lazunox/Chats). */
export function isChatFolderForDisplay(path: string): boolean {
  return isChatFolderPath(path) || looksLikeChatFolder(path)
}

/** Fecha legible sacada del id de la carpeta de chat (`AAAAMMDD-xxxxxx`), o null si no se reconoce. */
export function chatFolderDate(path: string): string | null {
  const id = path.split(/[\\/]/).filter(Boolean).pop() ?? ''
  const m = /^(\d{4})(\d{2})(\d{2})-/.exec(id)
  if (!m) return null
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

/** Nombre de una carpeta de chat en listas: «Chat sin carpeta · fecha» (fecha del id), o «Chat sin carpeta» si no se reconoce. Nunca el id. */
export function chatFolderLabel(
  path: string,
  tr: (key: 'tasksComputer.unified.chatFolderName' | 'tasksComputer.unified.chatFolderNameDate', vars?: Record<string, string>) => string
): string {
  const date = chatFolderDate(path)
  return date ? tr('tasksComputer.unified.chatFolderNameDate', { date }) : tr('tasksComputer.unified.chatFolderName')
}

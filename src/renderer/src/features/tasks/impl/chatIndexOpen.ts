/** Modo unificado: abrir un chat del índice, conectando antes su carpeta si ya no es la conectada. */
import { t } from '@shared/i18n'
import type { ChatIndexEntry } from '@shared/ipc-tasks'
import { deleteTask, openTask, showTask } from './actions'
import { useChatIndex } from './chatIndex'
import { leaveBox } from './late-attachments'
import { connectFolder, useTasks } from './store'

const samePath = (a: string | null | undefined, b: string): boolean =>
  !!a && a.replace(/\\/g, '/').replace(/\/+$/, '') === b.replace(/\\/g, '/').replace(/\/+$/, '')

let deleting = false

/**
 * Clic en una entrada del índice. Si su carpeta ya está conectada se abre directo; si no, `connectFolder(folder, false)`
 * (respeta los consentimientos; nunca con Control total desde aquí) y luego se abre la sesión. Un fallo deja un mensaje y no toca la lista.
 */
export async function openIndexedChat(entry: ChatIndexEntry): Promise<boolean> {
  const idx = useChatIndex
  // Pulsar otro chat mientras uno se abre lleva al último. Un borrado en curso sí termina antes.
  if (deleting) return false
  const opening = { folder: entry.folder, sessionId: entry.sessionId }
  const mine = (): boolean => idx.getState().opening === opening
  const failed = (): boolean => {
    if (mine()) idx.setState({ error: t('tasks.unified.openFailed') })
    return false
  }
  idx.setState({ opening, error: null })
  let open = openTask
  try {
    const st = useTasks.getState()
    if (!(samePath(st.folder, entry.folder) && st.phase === 'ready' && !st.fullAccess)) {
      open = showTask
      leaveBox(entry.sessionId)
      if ((await connectFolder(entry.folder, false)) === false) return false
      const now = useTasks.getState()
      if (!(samePath(now.folder, entry.folder) && now.phase === 'ready')) return failed()
    }
    await open(entry.sessionId)
    return true
  } catch {
    return failed()
  } finally {
    if (mine()) idx.setState({ opening: null })
  }
}

/**
 * Borra un chat del índice aunque su carpeta no sea la conectada: se conecta esa carpeta (como al abrirlo) y se borra la sesión del motor,
 * que además limpia el índice. Un fallo deja un mensaje y no toca la lista.
 */
export async function deleteIndexedChat(entry: ChatIndexEntry): Promise<boolean> {
  const idx = useChatIndex
  if (idx.getState().opening) return false
  deleting = true
  idx.setState({ opening: { folder: entry.folder, sessionId: entry.sessionId }, error: null })
  try {
    const st = useTasks.getState()
    if (!(samePath(st.folder, entry.folder) && st.phase === 'ready' && !st.fullAccess)) {
      await connectFolder(entry.folder, false)
      const now = useTasks.getState()
      if (!(samePath(now.folder, entry.folder) && now.phase === 'ready')) {
        idx.setState({ error: t('tasks.unified.openFailed') })
        return false
      }
    }
    await deleteTask(entry.sessionId)
    return true
  } catch {
    idx.setState({ error: t('tasks.unified.openFailed') })
    return false
  } finally {
    deleting = false
    idx.setState({ opening: null })
  }
}

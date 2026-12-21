/** Pertenencia, carga y selección de sesiones de los proyectos abiertos de Code. */
import type { Session } from '@opencode-ai/sdk/v2/client'
import { isChildOfAny } from '../../../lib/session-reducer'
import { sameDir } from './open-projects'
import type { PendingElicitation, PendingPermission, PendingQuestion, QueuedMessage, RunState } from './types'

interface ProjectFolders {
  directory: string | null
  openDirectories: string[]
}

interface ProjectSessions {
  sessions: Record<string, Session>
  sessionProject: Record<string, string>
}

interface ProjectActivity {
  sessionProject: Record<string, string>
  runState: Record<string, RunState>
  queue: Record<string, QueuedMessage[]>
  permissions: Record<string, PendingPermission>
  questions: Record<string, PendingQuestion>
  elicitations?: Record<string, PendingElicitation>
}

/** El foco también cuenta como abierto durante la migración desde un solo proyecto. */
export function openDirs({ directory, openDirectories }: ProjectFolders): string[] {
  return directory && !openDirectories.some((d) => sameDir(d, directory)) ? [...openDirectories, directory] : openDirectories
}

/** Devuelve la ruta tal como se guardó al abrir la carpeta, aunque el evento añada una barra final. */
export function findOpenDir(s: ProjectFolders, directory: string): string | undefined {
  return openDirs(s).find((d) => sameDir(d, directory))
}

export function isOpenDir(s: ProjectFolders, directory: string): boolean {
  return findOpenDir(s, directory) !== undefined
}

/** Destino de una operación sobre una sesión. Solo las sesiones sin proyecto asignado usan el foco. */
export function sessionDirectory(
  s: Pick<ProjectFolders, 'directory'> & Pick<ProjectSessions, 'sessionProject'>,
  sessionID: string
): string | null {
  return s.sessionProject[sessionID] ?? s.directory
}

/** Una sesión nueva puede venir de un subagente, de un worktree o de la CLI en una carpeta sin foco. */
export function projectForSession(s: ProjectFolders & ProjectSessions, info: Session): string | null {
  const known = s.sessionProject[info.id]
  if (known) return known
  if (info.parentID && s.sessionProject[info.parentID]) return s.sessionProject[info.parentID]
  for (const [sid, proj] of Object.entries(s.sessionProject)) {
    if (proj === info.directory || s.sessions[sid]?.directory === info.directory) return proj
  }
  return findOpenDir(s, info.directory) ?? null
}

const trimSlash = (p: string): string => (p.length > 1 ? p.replace(/[\\/]+$/, '') : p)

/** Los paneles de archivos solo se refrescan por el proyecto con foco o uno de sus worktrees. */
export function isFocusedProjectDir(s: ProjectSessions & Pick<ProjectFolders, 'directory'>, eventDir: string): boolean {
  if (!s.directory || !eventDir) return false
  const ev = trimSlash(eventDir)
  if (ev === trimSlash(s.directory)) return true
  for (const [sid, proj] of Object.entries(s.sessionProject)) {
    if (proj !== s.directory) continue
    const d = s.sessions[sid]?.directory
    if (d && trimSlash(d) === ev) return true
  }
  return false
}

/** La lista del motor solo contiene raíces. Conservamos sus descendientes y los demás proyectos (F6-B4). */
export function mergeProjectSessions(s: ProjectSessions, directory: string, roots: readonly Session[]): ProjectSessions {
  const sessions = { ...s.sessions }
  const sessionProject = { ...s.sessionProject }
  const rootIds = new Set(roots.map((x) => x.id))
  for (const [sid, proj] of Object.entries(sessionProject)) {
    if (proj === directory && !rootIds.has(sid) && !isChildOfAny(s.sessions, sid, rootIds)) {
      delete sessionProject[sid]
      delete sessions[sid]
    }
  }
  for (const sess of roots) {
    sessions[sess.id] = sess
    sessionProject[sess.id] = directory
  }
  return { sessions, sessionProject }
}

/** Sesiones raíz (no archivadas) del proyecto, más recientes primero. */
export function selectProjectSessions(s: ProjectSessions, directory: string): Session[] {
  return Object.values(s.sessions)
    .filter((x) => s.sessionProject[x.id] === directory && !x.parentID && !x.time.archived)
    .sort((a, b) => b.time.updated - a.time.updated)
}

/** Al abrir, cambiar el foco o cerrar el proyecto anterior se retoma la misma sesión si aún está visible. */
export function sessionToResume(s: ProjectSessions, directory: string, last: string | null): string | null {
  const sessions = selectProjectSessions(s, directory)
  return (sessions.find((x) => x.id === last) ?? sessions[0])?.id ?? null
}

/** Incluye hijas y sesiones que todavía no llegaron en la lista del motor. */
export function projectSessionIDs(s: Pick<ProjectSessions, 'sessionProject'>, directory: string): Set<string> {
  return new Set(
    Object.entries(s.sessionProject)
      .filter(([, p]) => sameDir(p, directory))
      .map(([id]) => id)
  )
}

/** Actividad que impide el desalojo automático y requiere confirmar el cierre en la interfaz. */
export function selectProjectIsLive(s: ProjectActivity, directory: string): boolean {
  const ids = projectSessionIDs(s, directory)
  if (ids.size === 0) return false
  for (const id of ids) {
    const run = s.runState[id]
    if (run === 'busy' || run === 'retry') return true
    if ((s.queue[id]?.length ?? 0) > 0) return true
  }
  for (const p of Object.values(s.permissions)) if (ids.has(p.sessionID)) return true
  for (const q of Object.values(s.questions)) if (ids.has(q.sessionID)) return true
  for (const e of Object.values(s.elicitations ?? {})) if (ids.has(e.sessionID)) return true
  return false
}

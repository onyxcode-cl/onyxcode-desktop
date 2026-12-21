import { describe, expect, it } from 'vitest'
import { makeSession } from '../../../../../test/fixtures/events'
import {
  findOpenDir,
  isFocusedProjectDir,
  isOpenDir,
  mergeProjectSessions,
  openDirs,
  projectForSession,
  projectSessionIDs,
  selectProjectIsLive,
  selectProjectSessions,
  sessionDirectory,
  sessionToResume
} from './project-sessions'

const A = '/work/a'
const B = '/work/b'
const tree = '/trees/a'
const state = {
  directory: B,
  openDirectories: [A, B],
  sessions: { a: makeSession('a', tree), b: makeSession('b', B) },
  sessionProject: { a: A, b: B }
}

describe('Destino de las sesiones y los eventos de Code', () => {
  it('incluye el foco heredado sin duplicar ni cambiar las rutas guardadas', () => {
    const old = { directory: B, openDirectories: [A] }
    expect(openDirs(old)).toEqual([A, B])
    expect(old.openDirectories).toEqual([A])
    expect(isOpenDir(old, B)).toBe(true)
    expect(findOpenDir(old, A + '/')).toBe(A)
    expect(openDirs({ ...state, directory: B + '/' })).toBe(state.openDirectories)
  })

  it('usa el proyecto asignado aun sin foco y recurre al foco solo para una sesión sin asignar', () => {
    expect(sessionDirectory(state, 'a')).toBe(A)
    expect(sessionDirectory(state, 'unknown')).toBe(B)
    expect(sessionDirectory({ ...state, directory: null }, 'unknown')).toBeNull()
  })

  it('para eventos de sesión prioriza la asignación conocida, luego la del padre y luego la carpeta', () => {
    expect(projectForSession(state, makeSession('a', B, { parentID: 'b' }))).toBe(A)
    expect(projectForSession(state, makeSession('child', B, { parentID: 'a' }))).toBe(A)
    expect(projectForSession(state, makeSession('new', tree))).toBe(A)
    expect(projectForSession(state, makeSession('cli', A + '/'))).toBe(A)
    expect(projectForSession(state, makeSession('outside', '/other'))).toBeNull()
  })

  it('solo refresca archivos por eventos del foco o de sus worktrees', () => {
    expect(isFocusedProjectDir(state, B + '/')).toBe(true)
    expect(isFocusedProjectDir(state, tree)).toBe(false)
    expect(isFocusedProjectDir({ ...state, directory: A }, tree + '/')).toBe(true)
    expect(isFocusedProjectDir({ ...state, directory: null }, tree)).toBe(false)
  })
})

describe('Sesiones de un proyecto de Code', () => {
  it('al recargar conserva las descendientes de raíces vigentes, sin alterar otro proyecto ni el estado anterior', () => {
    const child = makeSession('child', tree, { parentID: 'a' })
    const grandchild = makeSession('grandchild', tree, { parentID: 'child' })
    const old = makeSession('old', A)
    const orphan = makeSession('orphan', A, { parentID: 'old' })
    const before = {
      sessions: { ...state.sessions, child, grandchild, old, orphan },
      sessionProject: { ...state.sessionProject, child: A, grandchild: A, old: A, orphan: A }
    }
    const a = makeSession('a', tree, { title: 'Otro título' })
    const fresh = makeSession('fresh', A)
    const after = mergeProjectSessions(before, A, [a, fresh])
    expect(after.sessions).toEqual({ a, b: state.sessions.b, child, grandchild, fresh })
    expect(after.sessionProject).toEqual({ a: A, b: B, child: A, grandchild: A, fresh: A })
    expect(before.sessions.a).toBe(state.sessions.a)
    expect(before.sessionProject.old).toBe(A)
    expect(before.sessions.orphan).toBe(orphan)
  })

  it('retoma la última raíz visible y, si ya no lo está, la más reciente del mismo proyecto', () => {
    const child = makeSession('child', A, { parentID: 'a' })
    const archived = makeSession('archived', A, { time: { created: 10, updated: 5000, archived: 6000 } })
    const newer = makeSession('newer', A, { time: { created: 10, updated: 2000, archived: 0 } })
    const s = {
      sessions: { ...state.sessions, child, archived, newer },
      sessionProject: { ...state.sessionProject, child: A, archived: A, newer: A }
    }
    expect(selectProjectSessions(s, A).map((x) => x.id)).toEqual(['newer', 'a'])
    expect(sessionToResume(s, A, 'a')).toBe('a')
    for (const last of [null, 'child', 'archived', 'b', 'deleted']) expect(sessionToResume(s, A, last)).toBe('newer')
    expect(sessionToResume(s, '/empty', 'a')).toBeNull()
  })

  it('incluye las sesiones adoptadas al cerrar y al detectar actividad pendiente, sin mezclar proyectos', () => {
    const s = {
      sessionProject: { ...state.sessionProject, child: A + '/' },
      runState: { b: 'busy' as const },
      queue: {},
      permissions: {},
      questions: {}
    }
    expect(projectSessionIDs(s, A)).toEqual(new Set(['a', 'child']))
    expect(selectProjectIsLive(s, A)).toBe(false)
    expect(selectProjectIsLive(s, B)).toBe(true)
    expect(selectProjectIsLive({ ...s, runState: { child: 'retry' } }, A)).toBe(true)
    expect(selectProjectIsLive({ ...s, queue: { child: [{ id: 'm', text: 'ok', files: [], attachments: [] }] } }, A)).toBe(true)
    expect(selectProjectIsLive({ ...s, questions: { q: { id: 'q', sessionID: 'child', questions: [] } } }, A)).toBe(true)
  })
})

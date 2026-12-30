// @vitest-environment jsdom
import { click, mount } from '../../../test/dom-render'
import { afterEach, expect, it, vi } from 'vitest'
import { t, translate } from '@shared/i18n'
import { engineStartMessage } from './engine-start-message'

const bridge = { on: () => () => undefined, invoke: async () => ({ ok: true, data: null }) }
Object.assign(window, { api: { platform: 'darwin', ...bridge, tasks: bridge } })
const { useServer } = await import('../stores/server')
const { ServerBanner } = await import('../app/ServerBanner')
const { useTasks } = await import('../features/tasks/impl/store')
const actions = await import('../features/tasks/impl/actions')
const { TasksWorkspace } = await import('../features/tasks/impl/TasksWorkspace')
afterEach(() => {
  vi.restoreAllMocks()
  useTasks.setState(useTasks.getInitialState())
  useServer.setState(useServer.getInitialState())
})

it.each(['no respondió en 30s', 'terminó durante el arranque (code=1)'])(
  'el aviso principal oculta la traza también en el título (%s)',
  (cause) => {
    const error = `opencode serve ${cause}\nTRAZA-SINTETICA`
    const restart = vi.fn(async () => undefined)
    useServer.setState({ status: { state: 'error', error, restarts: 0 }, restart })
    const banner = mount(<ServerBanner />)
    try {
      expect(banner.host.innerHTML).not.toMatch(/opencode|TRAZA-SINTETICA/)
      expect(banner.q('button')?.textContent).toContain(t('app.banner.retry'))
      click(banner.q('button'))
      expect(restart).toHaveBeenCalledOnce()
      expect(useServer.getState().status.error).toBe(error)
    } finally {
      banner.unmount()
    }
  }
)

it('el reinicio automático mantiene el aviso de reintento sin mostrar el ejecutable', () => {
  const error = t('merr.engine.retrying', { reason: 'opencode serve no respondió en 30s' })
  useServer.setState({ status: { state: 'starting', error, restarts: 1 } })
  const banner = mount(<ServerBanner />)
  try {
    expect(banner.host.innerHTML).not.toContain('opencode')
    expect(banner.host.textContent).toContain('reintentando')
  } finally {
    banner.unmount()
  }
})

it.each([true, false])('Overdrive explica el problema de acceso sin exponer la traza (carpeta elegida: %s)', (selected) => {
  const error =
    'opencode (tareas) no respondió en 30s\nshell-init: error retrieving current directory: getcwd: cannot access parent directories: Operation not permitted'
  useTasks.setState({ phase: 'error', folder: selected ? '/ensayo' : null, error })
  vi.spyOn(actions, 'restoreTasksFolder').mockResolvedValue(undefined)
  const retry = vi.spyOn(actions, 'selectFolderChecked').mockResolvedValue(undefined)
  const view = mount(<TasksWorkspace />)
  try {
    expect(view.host.textContent).not.toMatch(/opencode|shell-init|getcwd/)
    expect(view.host.textContent).toContain(t('code.folderAccess.title'))
    expect(useTasks.getState().error).toBe(error)
    click(view.qa('button').find((b) => b.textContent?.trim() === t(selected ? 'tasks.ws.retry' : 'tasks.ws.close')) ?? null)
    if (selected) expect(retry).toHaveBeenCalledWith('/ensayo')
    else expect(useTasks.getState().error).toBeNull()
  } finally {
    view.unmount()
  }
})

it('Overdrive distingue la espera del cierre y no atribuye otras causas a permisos', () => {
  const en: typeof t = (key, params) => translate('en', key, params)
  expect(engineStartMessage('opencode (tareas) no respondió en 30s\nTRAZA-SINTETICA', en)).toBe(en('tasks.act.serverNotReady'))
  expect(engineStartMessage('opencode (tareas) terminó durante el arranque (code=1)', en)).toBe(en('tasks.ws.serverStopped'))
  expect(engineStartMessage('opencode (tareas) no respondió en 30s. Revisar la carpeta', en)).toBeNull()
})

it('respeta otros errores y conserva el detalle del aviso principal', () => {
  const error = 'Permiso pendiente\nCarpeta de ensayo'
  useServer.setState({ status: { state: 'error', restarts: 0 }, error })
  useTasks.setState({ phase: 'error', folder: '/ensayo', error })
  vi.spyOn(actions, 'restoreTasksFolder').mockResolvedValue(undefined)
  const view = mount(
    <>
      <ServerBanner />
      <TasksWorkspace />
    </>
  )
  try {
    expect(view.q('[role="alert"] [title]')?.title).toBe(error)
    expect(view.host.textContent).toContain(error)
  } finally {
    view.unmount()
  }
})

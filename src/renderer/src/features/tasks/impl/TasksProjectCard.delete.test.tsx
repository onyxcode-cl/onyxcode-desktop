// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type Mounted } from '../../../../../test/dom-render'
const m = vi.hoisted(() => ({ state: {} as Record<string, unknown>, allow: vi.fn(), select: vi.fn() }))
vi.mock('./store', () => ({ useTasks: (sel: (s: unknown) => unknown) => sel(m.state) }))
vi.mock('./unified', async (orig) => ({
  ...(await orig<typeof import('./unified')>()),
  useUnifiedApps: () => false,
  isChatFolderForDisplay: () => false
}))
vi.mock('../bridge', () => ({ cw: vi.fn() }))
vi.mock('./actions', () => ({
  setDeleteGrantAllowed: m.allow,
  selectTaskApproval: m.select,
  applyAccessChange: vi.fn(),
  linkFolder: vi.fn(),
  unlinkFolder: vi.fn()
}))
vi.mock('../../../lib/api', () => ({ call: async () => ({ name: '', access: 'aislado', vaultNames: [], secure: true, linked: [] }) }))
import { TasksFichaDialog, TasksProjectCard, TasksProjectSeal } from './TasksProjectCard'
let mounted: Mounted | undefined
beforeEach(() => {
  m.select.mockReset()
  m.allow.mockReset()
  m.state = { folder: '/fixture', fullAccess: false, deleteGrant: false, deleteGrantBusy: false }
})
afterEach(() => {
  mounted?.unmount()
  mounted = undefined
})
describe('permiso alcanzable en Ficha del proyecto de Tareas', () => {
  it.each(['menu', 'tarjeta', 'sello'])(
    'entrada %s muestra el interruptor real bajo Carpetas y llama la acción existente',
    async (entry) => {
      mounted = mount(
        entry === 'menu' ? (
          <TasksFichaDialog busy={false} onClose={() => {}} />
        ) : entry === 'tarjeta' ? (
          <TasksProjectCard busy={false} />
        ) : (
          <TasksProjectSeal busy={false} />
        )
      )
      await act(async () => {})
      if (entry !== 'menu') await act(async () => mounted!.q<HTMLButtonElement>('button')!.click())
      const dialog = mounted!.q('[role="dialog"]')!
      expect(dialog.textContent).toContain('Carpetas')
      expect(dialog.querySelector('[role="radiogroup"]')).toBeNull()
      const chips = dialog.querySelectorAll<HTMLButtonElement>('[data-testid="auto-mode-chip"]')
      expect(chips).toHaveLength(1)
      await act(async () => chips[0]!.click())
      const items = [...dialog.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
      expect(items.map((item) => item.dataset.option)).toEqual(['manual', 'auto', 'bypass'])
      await act(async () => items[1]!.click())
      expect(m.select).toHaveBeenCalledWith('auto')
      expect(m.allow).not.toHaveBeenCalled()
      const toggle = dialog.querySelector<HTMLButtonElement>('[role="switch"]')!
      expect(toggle.getAttribute('aria-label')).toBe('Permitir borrar, mover y renombrar')
      await act(async () => toggle.click())
      expect(m.allow).toHaveBeenCalledWith(true, { folder: '/fixture', conn: m.state.conn })
    }
  )
  it('Control total no ofrece un permiso de aislamiento que no se aplica', async () => {
    m.state.conn = { fullAccess: true }
    mounted = mount(<TasksFichaDialog busy={false} onClose={() => {}} />)
    await act(async () => {})
    expect(mounted.q('[role="switch"]')).toBeNull()
    expect(mounted.q('[data-testid="auto-mode-chip"]')?.textContent).toContain('Acceso completo')
  })
  it('la política de comandos no impide gestionar el permiso de borrado', async () => {
    m.state.policy = { disableHostCommands: true }
    mounted = mount(<TasksFichaDialog busy={false} onClose={() => {}} />)
    await act(async () => {})
    expect(mounted.host.querySelectorAll('[role="switch"]')).toHaveLength(1)
    expect(mounted.q('[role="switch"]')?.getAttribute('aria-label')).toBe('Permitir borrar, mover y renombrar')
  })
  it('una tarea en curso deshabilita tanto la aprobación como los comandos', async () => {
    mounted = mount(<TasksFichaDialog busy onClose={() => {}} />)
    await act(async () => {})
    expect(mounted.q<HTMLButtonElement>('[data-testid="auto-mode-chip"]')?.disabled).toBe(true)
    expect(mounted.q<HTMLButtonElement>('[role="switch"][aria-label="Con comandos aprobados"]')?.disabled).toBe(true)
  })
})

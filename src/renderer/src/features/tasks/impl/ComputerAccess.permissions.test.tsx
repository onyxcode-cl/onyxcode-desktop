import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { ComputerStatus } from '@shared/ipc-tasks'
import { ComputerPermissionsCard } from './ComputerAccess'

const mock = vi.hoisted(() => ({ state: {} as Record<string, unknown> }))
vi.mock('./store', () => ({
  useTasks: Object.assign((sel: (s: unknown) => unknown) => sel(mock.state), {
    getState: () => mock.state,
    setState: vi.fn(),
    subscribe: vi.fn()
  })
}))
vi.mock('../../../lib/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../lib/platform')>()),
  platformCaps: () => ({ computerBackend: 'ax' })
}))
function render(status: ComputerStatus | null) {
  mock.state = { conn: { fullAccess: true }, computerStatus: status, computerChecking: false }
  return renderToStaticMarkup(createElement(ComputerPermissionsCard))
}
const ready = { accessibility: true, screenRecording: true }
const missing = { accessibility: false, screenRecording: false }
const ok = { ...ready, helperOk: true, screens: [] }
describe('permisos de Overdrive al instalar Lazunox', () => {
  it('no muestra una falsa denegación durante el arranque o si ya hay acceso', () => {
    expect(render(null)).toBe('')
    expect(render(ok)).toBe('')
  })
  it('ante un fallo del servicio permite verificar sin ofrecer permisos ni mostrar cruces', () => {
    const view = render({ ...ok, ...missing, helperOk: false })
    expect(view).toContain('Volver a comprobar')
    expect(view).not.toContain('Dar permisos')
    expect(view).not.toContain('Faltan permisos')
    expect(view).not.toContain('text-danger')
  })
  it('evita volver a pedir lo que ya reconoce el Mac y recomienda revisar el ayudante', () => {
    const view = render({ ...ok, ...missing, macClient: ready })
    expect(view).toContain('ayudante')
    expect(view).not.toContain('Dar permisos')
    expect(view).not.toContain('Faltan permisos')
  })
  it('permite pedir el permiso que aún falta a ambos procesos', () => {
    const view = render({ ...ok, ...missing, macClient: { ...missing, accessibility: true } })
    expect(view).toContain('Dar permisos')
    expect(view).not.toContain('npm run dev')
  })
  it.each(['volume', 'translocated'] as const)('orienta a mover la app a Aplicaciones desde %s', (location) => {
    const view = render({ ...ok, ...missing, location })
    expect(view).toContain('Aplicaciones')
    expect(view).not.toContain('Dar permisos')
  })
})

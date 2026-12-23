// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ManagedPolicy, RoutineInput } from '@shared/ipc-tasks'
import { click, mount, type Mounted } from '../../../../../test/dom-render'

const bridge = vi.hoisted(() => ({ cw: vi.fn(), confirm: vi.fn() }))
vi.mock('../../tasks/bridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../tasks/bridge')>()),
  cw: bridge.cw,
  hasTasksBridge: () => true
}))
vi.mock('../../../lib/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../lib/platform')>()),
  platformCaps: () => ({ tasks: true })
}))
vi.mock('../../../components/ConfirmDialog', () => ({ confirmDialog: bridge.confirm }))
vi.mock('./terms', () => ({ ensureRoutinesTermsAck: async () => true }))

import { RoutineEditor } from './RoutineEditor'

const initial: RoutineInput = {
  name: 'Resumen diario',
  prompt: 'Resume las ventas de ayer',
  mode: 'tasks',
  folder: '/project',
  model: { providerID: 'p', modelID: 'm' },
  schedule: { kind: 'interval', hours: 1 },
  enabled: true
}
let m: Mounted
let policy: Partial<ManagedPolicy> | null
let consent: number | null

beforeEach(() => {
  vi.unstubAllGlobals()
  policy = null
  consent = 1
  bridge.confirm.mockReset()
  bridge.cw.mockReset().mockImplementation(async (channel: string) => {
    if (channel === 'tasks:listFolders') return [{ name: 'Otra', path: '/other' }]
    if (channel === 'tasks:policy') return policy
    if (channel === 'tasks:fullAccess:state') return { disabled: false, consentAt: consent }
    if (channel === 'routines:preview') return { valid: true, next: [] }
    if (channel === 'routines:save') return { id: 'r' }
    throw new Error(channel)
  })
})
afterEach(() => m?.unmount())

const open = async (changes: Partial<RoutineInput> = {}): Promise<void> => {
  m = mount(<RoutineEditor initial={{ ...initial, ...changes }} />)
  await act(async () => {})
}
const chip = (): HTMLElement => m.q('[data-testid="routine-approval-mode"]')!
const auto = (): HTMLButtonElement => m.q('[data-option="auto"]')!
const full = (): HTMLButtonElement => m.q('[data-option="bypass"]')!
const save = async (): Promise<RoutineInput> => {
  click(m.qa('button').find((b) => b.textContent === 'Crear rutina' || b.textContent === 'Guardar cambios')!)
  await act(async () => {})
  return bridge.cw.mock.calls.find(([channel]) => channel === 'routines:save')![1]
}

describe('Aprobaciones de la rutina', () => {
  it.each(['chat', 'code', 'tasks'] as const)('guarda Aprobar por mí en %s sin autorizar Control total', async (mode) => {
    await open({ mode, folder: mode === 'chat' ? null : '/project' })
    expect(chip().textContent).toContain('Solicitar aprobación')
    click(chip())
    expect(auto().disabled).toBe(false)
    expect(full().disabled).toBe(mode !== 'tasks')
    click(auto())
    expect(chip().textContent).toContain('Aprobar por mí')
    expect(await save()).toMatchObject({ mode, approvalMode: 'auto', fullAccess: false, fullAccessConsentAt: null })
    expect(bridge.confirm).not.toHaveBeenCalled()
  })

  it('respeta la política de Auto y la falta de consentimiento del equipo', async () => {
    policy = { disableAutoMode: true }
    consent = null
    await open()
    click(chip())
    expect(auto().disabled).toBe(true)
    expect(full().disabled).toBe(true)
  })

  it('pide una confirmación específica y empieza siempre en una sesión nueva', async () => {
    await open({ sessionMode: 'continue', allowHosts: ['example.org'] })
    bridge.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    click(chip())
    click(full())
    await act(async () => {})
    expect(chip().textContent).toContain('Solicitar aprobación')
    click(chip())
    click(full())
    await act(async () => {})
    expect(bridge.confirm).toHaveBeenCalledTimes(2)
    expect(await save()).toMatchObject({
      approvalMode: 'bypass',
      fullAccess: true,
      fullAccessConsentAt: expect.any(Number),
      sessionMode: 'fresh',
      allowHosts: []
    })
  })

  it('retira el consentimiento al cambiar la carpeta', async () => {
    await open({ id: 'r', fullAccess: true, fullAccessConsentAt: 1 })
    expect(chip().textContent).toContain('Acceso completo')
    click(m.q('[title="/other"]'))
    expect(await save()).toMatchObject({ folder: '/other', approvalMode: 'manual', fullAccess: false, fullAccessConsentAt: null })
  })

  it('conserva la ausencia de modo en rutinas anteriores al editar sin elegir uno', async () => {
    await open({ id: 'r', mode: 'chat', folder: null })
    expect((await save()).approvalMode).toBeUndefined()
  })
})

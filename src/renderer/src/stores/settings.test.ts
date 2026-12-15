import { beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type Settings } from '@shared/types'
import { useSettings } from './settings'

const bridge = vi.hoisted(() => ({ call: vi.fn(), on: vi.fn() }))
vi.mock('../lib/api', () => ({ call: bridge.call, api: { on: bridge.on } }))

beforeEach(() => {
  vi.resetAllMocks()
  useSettings.setState({ settings: DEFAULT_SETTINGS, loaded: false })
})

it('un error de disco no deja el valor rechazado visible ni lo mezcla con el siguiente ajuste', async () => {
  const { update } = useSettings.getState()
  bridge.call.mockRejectedValueOnce(new Error('disco lleno'))
  const write = update({ theme: 'dark' })
  expect(useSettings.getState().settings).toEqual(DEFAULT_SETTINGS)
  await expect(write).rejects.toThrow('disco lleno')
  expect(useSettings.getState().settings).toEqual(DEFAULT_SETTINGS)
  const confirmed = { ...DEFAULT_SETTINGS, language: 'en' }
  bridge.call.mockResolvedValueOnce(confirmed)
  await update({ language: 'en' })
  expect(bridge.call).toHaveBeenLastCalledWith('settings:set', { language: 'en' })
  expect(useSettings.getState().settings).toEqual(confirmed)
})

it('una respuesta tardía no sustituye la escritura más reciente', async () => {
  const { update } = useSettings.getState()
  let resolve!: (settings: Settings) => void
  bridge.call.mockReturnValueOnce(
    new Promise<Settings>((done) => {
      resolve = done
    })
  )
  const first = update({ theme: 'dark' })
  bridge.call.mockResolvedValueOnce({ ...DEFAULT_SETTINGS, theme: 'light' })
  await update({ theme: 'light' })
  resolve({ ...DEFAULT_SETTINGS, theme: 'dark' })
  await first
  expect(useSettings.getState().settings.theme).toBe('light')
})

it('respeta el cambio notificado mientras espera los ajustes iniciales', async () => {
  const off = vi.fn()
  bridge.on.mockReturnValueOnce(off)
  bridge.call.mockResolvedValueOnce(DEFAULT_SETTINGS)
  const dispose = useSettings.getState().init()
  bridge.on.mock.calls[0]![1]({ ...DEFAULT_SETTINGS, theme: 'dark' })
  await Promise.resolve()
  expect(useSettings.getState().settings.theme).toBe('dark')
  dispose()
  expect(off).toHaveBeenCalledOnce()
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { macStatus } from './mac-status'

const run = vi.hoisted(() => vi.fn())
vi.mock('../util/exec', () => ({ runHelper: run }))

const ready = { accessibility: true, screenRecording: true }
const denied = { accessibility: false, screenRecording: false }
const onlyAX = { ...denied, accessibility: true }
const onlyScreen = { ...denied, screenRecording: true }
const helper = '/fake/cu-helper'

beforeEach(() => {
  vi.useFakeTimers()
  run.mockReset()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('lectura de permisos de macOS', () => {
  it('el arranque comprueba permisos sin enumerar monitores ni esperar la firma', async () => {
    run.mockResolvedValue(JSON.stringify(ready))
    expect(await macStatus(helper, () => ready, false)).toEqual({ ...ready, helperOk: true, screens: [] })
    expect(run).toHaveBeenCalledExactlyOnceWith(helper, ['permissions'], 2000)
  })
  it.each(['', '{', 'null', '{"accessibility":"false","screenRecording":true}'])(
    'reintenta una sola vez si el primer resultado es inválido (%s)',
    async (bad) => {
      run.mockResolvedValueOnce(bad).mockResolvedValueOnce(JSON.stringify(ready))
      const pending = macStatus(helper, () => ready, false)
      await vi.advanceTimersByTimeAsync(150)
      expect(await pending).toEqual({ ...ready, helperOk: true, screens: [] })
      expect(run).toHaveBeenCalledTimes(2)
    }
  )
  it('un permiso que se propaga entre consultas se detecta sin solicitarlo', async () => {
    run.mockResolvedValueOnce(JSON.stringify(onlyAX)).mockResolvedValueOnce(JSON.stringify(ready))
    const pending = macStatus(helper, () => ready, false)
    await vi.advanceTimersByTimeAsync(150)
    expect(await pending).toEqual({ ...ready, helperOk: true, screens: [] })
    expect(run).toHaveBeenCalledTimes(2)
  })
  it('no suma permisos de dos procesos ni guarda el resultado anterior si se revocan', async () => {
    run.mockResolvedValueOnce(JSON.stringify(ready)).mockResolvedValue(JSON.stringify(onlyScreen))
    expect(await macStatus(helper, () => denied, false)).toEqual({ ...ready, helperOk: true, screens: [], macClient: denied })
    const pending = macStatus(helper, () => onlyAX, false)
    await vi.advanceTimersByTimeAsync(150)
    expect(await pending).toEqual({ ...onlyScreen, helperOk: true, screens: [], macClient: onlyAX })
    expect(run).toHaveBeenCalledTimes(3)
  })
  it('el fallo persistente del ayudante queda sin verificar aunque la app tenga permisos', async () => {
    run.mockRejectedValue(new Error('timeout'))
    const pending = macStatus(helper, () => ready, false)
    await vi.advanceTimersByTimeAsync(150)
    expect(await pending).toMatchObject({ helperOk: false })
    expect(run).toHaveBeenCalledTimes(2)
  })
  it('si Electron falla, no recomienda pedir permisos que la app podría tener', async () => {
    run.mockResolvedValue(JSON.stringify(denied))
    expect(
      await macStatus(
        helper,
        () => {
          throw new Error('unavailable')
        },
        false
      )
    ).toMatchObject({ helperOk: false })
  })
  it('descarta monitores inválidos sin perder el estado real del ayudante', async () => {
    const valid = { width: 1920, height: 1080, scale: 1 }
    run.mockResolvedValueOnce(JSON.stringify(onlyAX)).mockResolvedValueOnce(JSON.stringify([valid, null, { ...valid, scale: 0 }]))
    expect(await macStatus(helper, () => onlyAX, true)).toEqual({ ...onlyAX, helperOk: true, screens: [valid] })
  })
})

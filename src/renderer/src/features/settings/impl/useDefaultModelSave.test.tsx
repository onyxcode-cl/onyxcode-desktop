// @vitest-environment jsdom
import { vi } from 'vitest'

vi.hoisted(() => vi.unstubAllGlobals())
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { ModelRef, Settings } from '@shared/types'
import { useDefaultModelSave } from './useDefaultModelSave'

const update = vi.fn<(patch: Partial<Settings>) => Promise<void>>()
const first: ModelRef = { providerID: 'uno', modelID: 'a', freeOnly: true }
const second: ModelRef = { providerID: 'dos', modelID: 'b' }
let view: ReturnType<typeof useDefaultModelSave>
let root: Root

function Probe(): null {
  view = useDefaultModelSave(update)
  return null
}

function pendingWrite() {
  let resolve!: () => void
  let reject!: (error: Error) => void
  const promise = new Promise<void>((ok, fail) => {
    resolve = ok
    reject = fail
  })
  update.mockReturnValueOnce(promise)
  return { resolve, reject }
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  update.mockReset().mockResolvedValue(undefined)
  root = createRoot(document.createElement('div'))
  await act(async () => root.render(<Probe />))
})

afterEach(async () => {
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})

it('guarda solo el modelo global con su límite de precio y muestra la espera hasta que se confirma', async () => {
  expect(view).toMatchObject({ failed: false, busy: false })
  const write = pendingWrite()
  let saved!: Promise<void>
  act(() => {
    saved = view.save(first)
  })
  expect(view.busy).toBe(true)
  expect(update).toHaveBeenCalledExactlyOnceWith({ defaultModel: first })
  await act(async () => {
    write.resolve()
    await saved
  })
  expect(view).toMatchObject({ failed: false, busy: false })
})

it('absorbe el rechazo de IPC, avisa del fallo y permite reintentar el mismo modelo', async () => {
  update.mockRejectedValueOnce(new Error('sin espacio'))
  await act(async () => {
    await expect(view.save(first)).resolves.toBeUndefined()
  })
  expect(view).toMatchObject({ failed: true, busy: false })
  await act(async () => view.save(first))
  expect(update.mock.calls).toEqual([[{ defaultModel: first }], [{ defaultModel: first }]])
  expect(view).toMatchObject({ failed: false, busy: false })
})

it('un fallo antiguo no vuelve a mostrar el aviso después de guardar otra elección', async () => {
  const old = pendingWrite()
  let saved!: Promise<void>
  act(() => {
    saved = view.save(first)
  })
  await act(async () => view.save(second))
  expect(update).toHaveBeenLastCalledWith({ defaultModel: second })
  expect(view).toMatchObject({ failed: false, busy: false })
  await act(async () => {
    old.reject(new Error('falló la primera escritura'))
    await expect(saved).resolves.toBeUndefined()
  })
  expect(update).toHaveBeenCalledTimes(2)
  expect(view).toMatchObject({ failed: false, busy: false })
})

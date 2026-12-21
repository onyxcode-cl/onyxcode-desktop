import { EventEmitter } from 'node:events'
import type { IpcRenderer } from 'electron'
import type { QuickPromptEvent } from '@shared/ipc-extras'
import { describe, expect, it, vi } from 'vitest'
import { buildExtrasApi } from './extras-api'

const channel = 'extras:quick-prompt'
const first = { text: 'uno' }
const second = { text: 'dos' }
const direct = { text: 'directo' }

function setup(pending: QuickPromptEvent[] = []) {
  const events = new EventEmitter()
  const invoke = vi.fn(async () => ({ ok: true, data: pending.shift() ?? null }))
  const ipc = Object.assign(events, { invoke }) as unknown as IpcRenderer
  return { invoke, events, api: buildExtrasApi(ipc) }
}

describe('onQuickPrompt', () => {
  it('recupera toda la cola al montar, y responde a un aviso posterior', async () => {
    const pending = [first, second]
    const { invoke, events, api } = setup(pending)
    const listener = vi.fn()
    const off = api.onQuickPrompt(listener)
    await vi.waitFor(() => expect(listener.mock.calls).toEqual([[first], [second]]))
    expect(invoke).toHaveBeenCalledTimes(3)
    expect(invoke).toHaveBeenCalledWith('extras:takePendingPrompt')

    pending.push(direct)
    events.emit(channel, {}, null)
    await vi.waitFor(() => expect(listener.mock.calls).toEqual([[first], [second], [direct]]))
    off()
    expect(events.listenerCount(channel)).toBe(0)
  })

  it('serializa avisos mientras se recupera la cola y conserva el evento directo de E2E', async () => {
    const { invoke, events, api } = setup([second])
    const gate = Promise.withResolvers<{ ok: true; data: QuickPromptEvent }>()
    invoke.mockReturnValueOnce(gate.promise)
    const listener = vi.fn()
    const off = api.onQuickPrompt(listener)
    events.emit(channel, {}, null)
    events.emit(channel, {}, direct)
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(listener).not.toHaveBeenCalled()

    gate.resolve({ ok: true, data: first })
    await vi.waitFor(() => expect(listener.mock.calls).toEqual([[first], [second], [direct]]))
    off()
  })

  it('si se desmonta durante una lectura, entrega el resultado al volver a montar una sola vez', async () => {
    const { invoke, events, api } = setup([second])
    const gate = Promise.withResolvers<{ ok: true; data: QuickPromptEvent }>()
    invoke.mockReturnValueOnce(gate.promise)
    const old = vi.fn()
    const stop = api.onQuickPrompt(old)
    stop()
    gate.resolve({ ok: true, data: first })
    await gate.promise
    expect(events.listenerCount(channel)).toBe(0)
    expect(old).not.toHaveBeenCalled()

    const current = vi.fn()
    const off = api.onQuickPrompt(current)
    await vi.waitFor(() => expect(current.mock.calls).toEqual([[first], [second]]))
    expect(old).not.toHaveBeenCalled()
    off()
  })
})

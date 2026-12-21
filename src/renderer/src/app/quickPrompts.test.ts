import type { QuickPromptEvent } from '@shared/ipc-extras'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  newChat: vi.fn(),
  sendChatMessage: vi.fn<(text: string) => Promise<boolean>>()
}))
vi.mock('../features/chat/actions', () => mocks)
vi.mock('../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

let cleanup: (() => void) | undefined

async function setup() {
  const { subscribeQuickPrompts } = await import('./quickPrompts')
  const { useServer } = await import('../stores/server')
  const { useSettings } = await import('../stores/settings')
  const { useExtrasPrefs } = await import('../features/settings/preferences')
  const { useChat } = await import('../features/chat/store')
  const { useQuickNotice } = await import('../lib/quick-notice')
  const { getDraft, setDraft } = await import('../stores/drafts')
  mocks.newChat.mockImplementation(() => useChat.getState().setActive(null))
  const listeners = new Set<(event: QuickPromptEvent) => void>()
  const onQuickPrompt = vi.fn((listener: (event: QuickPromptEvent) => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  })
  const mount = (): void => {
    cleanup = subscribeQuickPrompts({ onQuickPrompt })
  }
  const emit = (text: string): void => {
    for (const listener of listeners) listener({ text })
  }
  const serverReady = (): void => useServer.setState({ client: {} as never, connection: {} as never })
  const extrasReady = (): void => useExtrasPrefs.setState({ loaded: true })
  const settingsReady = (): void => useSettings.setState({ loaded: true })

  mount()
  return { mount, emit, listeners, serverReady, extrasReady, settingsReady, useChat, useQuickNotice, getDraft, setDraft }
}

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
  localStorage.clear()
  mocks.sendChatMessage.mockResolvedValue(true)
})

afterEach(() => {
  cleanup?.()
  cleanup = undefined
})

describe('Entrada rápida en el renderer', () => {
  it('conserva la conversación visible hasta cargar el cliente y los ajustes, y envía uno por vez', async () => {
    const { emit, serverReady, extrasReady, settingsReady, useChat } = await setup()
    useChat.getState().setActive('anterior')
    const gate = Promise.withResolvers<boolean>()
    mocks.sendChatMessage.mockReturnValueOnce(gate.promise)
    emit('primero')
    emit('segundo')

    serverReady()
    extrasReady()
    expect(mocks.newChat).not.toHaveBeenCalled()
    expect(useChat.getState().activeSessionId).toBe('anterior')

    settingsReady()
    expect(mocks.sendChatMessage.mock.calls).toEqual([['primero']])
    expect(mocks.newChat).toHaveBeenCalledOnce()
    gate.resolve(true)
    await vi.waitFor(() => expect(mocks.sendChatMessage.mock.calls).toEqual([['primero'], ['segundo']]))
    expect(mocks.newChat).toHaveBeenCalledTimes(2)
  })

  it('un rechazo recupera el texto en el borrador de origen, aunque se abra otra conversación', async () => {
    const { emit, serverReady, extrasReady, settingsReady, useChat, useQuickNotice, getDraft, setDraft } = await setup()
    serverReady()
    extrasReady()
    settingsReady()
    setDraft('chat:new', 'borrador previo')
    setDraft('chat:otra', 'texto de otra conversación')
    setDraft('chat-att:new', [{ name: 'adjunto' }])
    const gate = Promise.withResolvers<boolean>()
    mocks.sendChatMessage.mockReturnValueOnce(gate.promise)
    emit('mensaje rápido')
    useChat.getState().setActive('otra')
    gate.reject(new Error('sin red'))

    await vi.waitFor(() => expect(useQuickNotice.getState().notice).not.toBeNull())
    expect(useChat.getState().activeSessionId).toBe('otra')
    expect(getDraft('chat:new', '')).toBe('borrador previo\n\nmensaje rápido')
    expect(getDraft('chat:otra', '')).toBe('texto de otra conversación')
    expect(getDraft('chat-att:new', [])).toEqual([{ name: 'adjunto' }])
  })

  it('conserva en FIFO cada texto rechazado, incluidos envíos que devuelven false', async () => {
    const { emit, serverReady, extrasReady, settingsReady, getDraft } = await setup()
    mocks.sendChatMessage.mockResolvedValue(false)
    serverReady()
    settingsReady()
    extrasReady()
    emit('primero')
    emit('segundo')
    await vi.waitFor(() => expect(getDraft('chat:new', '')).toBe('primero\n\nsegundo'))
  })

  it('al desmontar no se abre un chat y el montaje siguiente recupera lo pendiente', async () => {
    const { mount, emit, listeners, serverReady, extrasReady, settingsReady } = await setup()
    emit('pendiente antes de desmontar')
    cleanup?.()
    cleanup = undefined
    expect(listeners.size).toBe(0)
    serverReady()
    settingsReady()
    extrasReady()
    expect(mocks.newChat).not.toHaveBeenCalled()
    mount()
    expect(mocks.sendChatMessage.mock.calls).toEqual([['pendiente antes de desmontar']])
  })
})

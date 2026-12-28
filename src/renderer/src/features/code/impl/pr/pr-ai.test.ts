import { beforeEach, describe, expect, it, vi } from 'vitest'

const client = {
  session: {
    create: vi.fn(),
    promptAsync: vi.fn(),
    messages: vi.fn(),
    abort: vi.fn(),
    delete: vi.fn()
  },
  config: { providers: vi.fn() }
}
vi.mock('../client', () => ({
  requireClient: () => client,
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : typeof e === 'string' ? e : JSON.stringify(e))
}))
let gate: { effective: { providerID: string; modelID: string; freeOnly?: true } | null; gate: { blocked: boolean; reason?: string } } = {
  effective: { providerID: 'opencode', modelID: 'deepseek-v4.1-flash-free' },
  gate: { blocked: false }
}
vi.mock('../../../../lib/ai-gate', () => ({ currentAiGate: () => gate }))
vi.mock('../store', () => ({
  useCode: { getState: () => ({}) },
  codeSendModel: () => ({ effective: gate.effective, error: gate.gate.reason === 'model-unavailable' ? 'Revisa el selector' : 'Sin IA' })
}))
vi.mock('../../../settings/preferences', () => ({
  automaticMode: () => false,
  resolveModelForMode: () => ({ providerID: 'x', modelID: 'y' })
}))

import { askModel, finishedAnswer } from './pr-ai'

const assistant = (text: string, done = true, error?: unknown): unknown => ({
  info: { role: 'assistant', time: done ? { completed: 1 } : {}, ...(error ? { error } : {}) },
  parts: [{ type: 'text', text }]
})
const noWait = { sleep: () => Promise.resolve() }

beforeEach(() => {
  for (const f of Object.values(client.session)) f.mockReset()
  gate = { effective: { providerID: 'opencode', modelID: 'deepseek-v4.1-flash-free' }, gate: { blocked: false } }
  client.session.create.mockResolvedValue({ data: { id: 'ses_1' } })
  client.session.promptAsync.mockResolvedValue({})
  client.session.abort.mockResolvedValue({})
  client.session.delete.mockResolvedValue({})
})

describe('finishedAnswer', () => {
  it('solo devuelve la respuesta cuando está completa', () => {
    expect(finishedAnswer([])).toBeNull()
    expect(finishedAnswer([{ info: { role: 'user' }, parts: [{ type: 'text', text: 'hola' }] }])).toBeNull()
    expect(finishedAnswer([assistant('a medias', false)] as never)).toBeNull()
    expect(finishedAnswer([assistant('listo')] as never)).toBe('listo')
  })
  it('ignora partes que no son texto o sintéticas', () => {
    expect(
      finishedAnswer([
        {
          info: { role: 'assistant', time: { completed: 1 } },
          parts: [
            { type: 'reasoning', text: 'pienso' },
            { type: 'text', text: 'ok', synthetic: false },
            { type: 'text', text: 'oculto', synthetic: true }
          ]
        }
      ] as never)
    ).toBe('ok')
  })
  it('un error del motor se lanza', () => {
    expect(() => finishedAnswer([assistant('', true, { message: 'sin cuota' })] as never)).toThrow('sin cuota')
  })
})

describe('askModel', () => {
  describe('F8-B522: el límite «solo gratis» del modelo elegido', () => {
    const free = { providerID: 'opencode', modelID: 'gratis', freeOnly: true as const }
    const price = (input: number): void => {
      const cost = { input, output: 0, cache: { read: 0, write: 0 } }
      client.config.providers.mockReset()
      client.config.providers.mockResolvedValue({ data: { providers: [{ id: 'opencode', models: { gratis: { id: 'gratis', cost } } }] } })
    }
    const parts = (): { metadata?: unknown }[] => client.session.promptAsync.mock.calls[0]![0].parts

    it.each(['chat', 'code'] as const)('viaja con el pedido (%s)', async (mode) => {
      gate = { ...gate, effective: free }
      price(0)
      client.session.messages.mockResolvedValue({ data: [assistant('ok')] })
      expect(await askModel('/p', 'x', { ...noWait, mode })).toBe('ok')
      expect(parts()[0]!.metadata).toEqual({ lazunox_free_only: true })
    })
    it('si el modelo ya no es gratis no se envía nada', async () => {
      gate = { ...gate, effective: free }
      price(1)
      await expect(askModel('/p', 'x', noWait)).rejects.toThrow()
      expect(client.session.create).not.toHaveBeenCalled()
    })
    it('sin límite elegido no se inventa', async () => {
      client.session.messages.mockResolvedValue({ data: [assistant('ok')] })
      await askModel('/p', 'x', noWait)
      expect(parts()[0]!.metadata).toBeUndefined()
    })
  })
  it('sesión efímera SIN herramientas reales: todo denegado salvo `read` de una ruta inexistente (el modelo gratuito la exige), agente de conversación, modelo elegido', async () => {
    client.session.messages
      .mockResolvedValueOnce({ data: [assistant('a medias', false)] })
      .mockResolvedValueOnce({ data: [assistant('respuesta final')] })
    expect(await askModel('/proyecto', 'dime algo', noWait)).toBe('respuesta final')
    expect(client.session.create).toHaveBeenCalledWith({
      directory: '/proyecto',
      title: 'Lazunox',
      agent: 'chat',
      metadata: { mode: 'pr-helper' },
      permission: [
        { permission: '*', pattern: '*', action: 'deny' },
        { permission: 'read', pattern: '/__lazunox_sin_acceso__', action: 'allow' }
      ]
    })
    expect(client.session.promptAsync).toHaveBeenCalledWith({
      sessionID: 'ses_1',
      directory: '/proyecto',
      agent: 'chat',
      model: { providerID: 'opencode', modelID: 'deepseek-v4.1-flash-free' },
      parts: [{ type: 'text', text: 'dime algo' }]
    })
    expect(client.session.delete).toHaveBeenCalledWith({ sessionID: 'ses_1', directory: '/proyecto' })
    expect(client.session.abort).not.toHaveBeenCalled()
  })

  it('sin IA conectada no crea nada', async () => {
    gate = { effective: null, gate: { blocked: true } }
    await expect(askModel('/p', 'x', noWait)).rejects.toBeTruthy()
    expect(client.session.create).not.toHaveBeenCalled()
  })
  it.each(['code', 'chat'] as const)('si falta la elección de %s pide elegir otro modelo antes de crear la sesión', async (mode) => {
    gate = { effective: null, gate: { blocked: true, reason: 'model-unavailable' } }
    await expect(askModel('/p', 'x', { ...noWait, mode })).rejects.toThrow('selector')
    expect(client.session.create).not.toHaveBeenCalled()
  })

  it('si el motor rechaza el mensaje, aborta y borra la sesión', async () => {
    client.session.promptAsync.mockResolvedValue({ error: { message: 'modelo no disponible' } })
    await expect(askModel('/p', 'x', noWait)).rejects.toThrow('modelo no disponible')
    expect(client.session.abort).toHaveBeenCalled()
    expect(client.session.delete).toHaveBeenCalled()
  })

  it('respuesta vacía → error entendible, y la sesión se borra', async () => {
    client.session.messages.mockResolvedValue({ data: [assistant('')] })
    await expect(askModel('/p', 'x', noWait)).rejects.toThrow()
    expect(client.session.delete).toHaveBeenCalled()
  })

  it('tiempo agotado → error, abort y borrado', async () => {
    client.session.messages.mockResolvedValue({ data: [assistant('nunca termina', false)] })
    await expect(askModel('/p', 'x', { ...noWait, timeoutMs: -1 })).rejects.toThrow()
    expect(client.session.abort).toHaveBeenCalled()
    expect(client.session.delete).toHaveBeenCalled()
  })

  it('si ya se canceló, no crea ni envía una sesión', async () => {
    const ctl = new AbortController()
    ctl.abort()
    await expect(askModel('/p', 'x', { ...noWait, signal: ctl.signal })).rejects.toThrow('aborted')
    expect(client.session.create).not.toHaveBeenCalled()
    expect(client.session.promptAsync).not.toHaveBeenCalled()
  })

  it('cancelar durante la creación limpia la sesión sin enviar el mensaje', async () => {
    const ctl = new AbortController()
    client.session.create.mockImplementationOnce(async () => {
      ctl.abort()
      return { data: { id: 'ses_tarde' } }
    })
    await expect(askModel('/p', 'x', { ...noWait, signal: ctl.signal })).rejects.toThrow('aborted')
    expect(client.session.promptAsync).not.toHaveBeenCalled()
    expect(client.session.delete).toHaveBeenCalledWith({ sessionID: 'ses_tarde', directory: '/p' })
  })

  it('descarta la respuesta recibida tras cancelar una consulta en curso', async () => {
    const ctl = new AbortController()
    client.session.messages.mockImplementationOnce(async () => {
      ctl.abort()
      return { data: [assistant('no mostrar')] }
    })
    await expect(askModel('/p', 'x', { ...noWait, signal: ctl.signal })).rejects.toThrow('aborted')
    expect(client.session.abort).toHaveBeenCalled()
    expect(client.session.delete).toHaveBeenCalled()
  })

  it('un fallo al borrar la sesión no tapa la respuesta', async () => {
    client.session.messages.mockResolvedValue({ data: [assistant('ok')] })
    client.session.delete.mockRejectedValue(new Error('x'))
    expect(await askModel('/p', 'x', noWait)).toBe('ok')
  })
})

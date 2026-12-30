import { describe, expect, it, vi } from 'vitest'
import { createQuitGuard, needsQuitConfirmation } from './quit-guard'

describe('needsQuitConfirmation', () => {
  it('sin tareas en curso no pregunta', () => {
    expect(needsQuitConfirmation({ busyCount: 0, updating: false, systemShutdown: false })).toBe(0)
  })
  it('con tareas en curso devuelve cuántas', () => {
    expect(needsQuitConfirmation({ busyCount: 3, updating: false, systemShutdown: false })).toBe(3)
  })
  it('nunca bloquea al actualizador ni al apagado del sistema', () => {
    expect(needsQuitConfirmation({ busyCount: 2, updating: true, systemShutdown: false })).toBe(0)
    expect(needsQuitConfirmation({ busyCount: 2, updating: false, systemShutdown: true })).toBe(0)
  })
})

function fixture() {
  const context = { busyCount: 1, systemShutdown: false, updating: false }
  const answer = Promise.withResolvers<boolean>()
  const stopped = Promise.withResolvers<void>()
  const actions = {
    confirm: vi.fn(() => answer.promise),
    cancel: vi.fn(),
    context: () => context,
    cleanup: vi.fn(() => stopped.promise),
    quit: vi.fn(),
    report: vi.fn()
  }
  const guard = createQuitGuard(actions)
  const attempt = () => {
    const preventDefault = vi.fn()
    guard({ preventDefault })
    return preventDefault.mock.calls.length
  }
  return { context, answer, stopped, actions, attempt }
}

describe('salida con trabajo activo', () => {
  it.each(['cancelar', 'error'])('conserva la sesión al %s y admite otro intento', async (mode) => {
    const { attempt, actions, answer } = fixture()
    expect(attempt()).toBe(1)
    expect(attempt()).toBe(1)
    expect(actions.confirm).toHaveBeenCalledOnce()
    if (mode === 'cancelar') answer.resolve(false)
    else answer.reject(new Error('sin diálogo'))
    await Promise.resolve()
    expect(actions.report).toHaveBeenCalledTimes(mode === 'error' ? 1 : 0)
    expect(actions.cancel).toHaveBeenCalledOnce()
    expect(actions.cleanup).not.toHaveBeenCalled()
    expect(actions.quit).not.toHaveBeenCalled()
    actions.confirm.mockResolvedValueOnce(true)
    expect(attempt()).toBe(1)
    await Promise.resolve()
    expect(actions.confirm).toHaveBeenCalledTimes(2)
    expect(actions.cleanup).toHaveBeenCalledOnce()
  })

  it('un segundo intento espera a que termine la misma limpieza', async () => {
    const { attempt, actions, answer, stopped } = fixture()
    expect(attempt()).toBe(1)
    expect(actions.cleanup).not.toHaveBeenCalled()
    answer.resolve(true)
    await Promise.resolve()
    expect(attempt()).toBe(1)
    expect(actions.cleanup).toHaveBeenCalledOnce()
    expect(actions.quit).not.toHaveBeenCalled()
    stopped.resolve()
    await Promise.resolve()
    expect(actions.quit).toHaveBeenCalledOnce()
    expect(attempt()).toBe(0)
  })

  it.each(['updating', 'systemShutdown'] as const)('ignora la respuesta tardía si llega %s', async (reason) => {
    const { attempt, actions, answer, context, stopped } = fixture()
    expect(attempt()).toBe(1)
    context[reason] = true
    expect(attempt()).toBe(1)
    expect(actions.cleanup).toHaveBeenCalledOnce()
    answer.resolve(false)
    stopped.resolve()
    await Promise.resolve()
    expect(actions.cancel).not.toHaveBeenCalled()
    expect(actions.quit).toHaveBeenCalledOnce()
    expect(attempt()).toBe(0)
  })

  it('sin tareas espera la limpieza y no deja la app bloqueada si esta falla', async () => {
    const { attempt, actions, context, stopped } = fixture()
    context.busyCount = 0
    expect(attempt()).toBe(1)
    expect(actions.confirm).not.toHaveBeenCalled()
    stopped.reject(new Error('limpieza'))
    await Promise.resolve()
    expect(actions.report).toHaveBeenCalledOnce()
    expect(actions.quit).toHaveBeenCalledOnce()
    expect(attempt()).toBe(0)
  })
})

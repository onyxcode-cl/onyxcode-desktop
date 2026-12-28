import { describe, expect, it, vi } from 'vitest'
import { pendingQuestionList, pendingReads, readPending } from './pending-reads'

describe('lecturas de tarjetas pendientes', () => {
  it('un éxito descarta solo consultas anteriores del mismo ámbito', () => {
    const reads = pendingReads()
    const first = reads.start('a')
    const other = reads.start('b')
    const second = reads.start('a')
    const third = reads.start('a')
    expect(second(true)).toEqual(new Set())
    expect(first(true)).toBeUndefined()
    expect(other(true)).toEqual(new Set())
    expect(third(true)).toEqual(new Set())
    expect(second(true)).toBeUndefined()
  })
  it('un fallo solo descarta su propia consulta', () => {
    const reads = pendingReads()
    const first = reads.start('a')
    const second = reads.start('a')
    expect(second(false)).toBeUndefined()
    expect(first(true)).toEqual(new Set())
    expect(second(true)).toBeUndefined()
  })
  it('cada lectura ve solo los cambios posteriores a su inicio', () => {
    const reads = pendingReads()
    const a = reads.start('a')
    const b = reads.start('b')
    reads.changed('evento', 'a')
    const otra = reads.start('a')
    reads.changed('respuesta')
    expect(a(true)).toEqual(new Set(['evento', 'respuesta']))
    expect(otra(true)).toEqual(new Set(['respuesta']))
    expect(b(true)).toEqual(new Set(['respuesta']))
  })
  it('la reanudación descarta las lecturas pendientes y admite una nueva', () => {
    const reads = pendingReads()
    const a = reads.start('a')
    const b = reads.start('b')
    reads.reset('a')
    expect(a(true)).toBeUndefined()
    expect(b(true)).toEqual(new Set())
    const first = reads.start()
    reads.reset()
    const next = reads.start()
    expect(first(true)).toBeUndefined()
    expect(next(true)).toEqual(new Set())
  })
})

describe('respuesta de preguntas', () => {
  const q = { id: 'q', sessionID: 's', questions: [] }
  it('conserva la lista original y distingue una lista vacía de un error del SDK', () => {
    const data = [q]
    expect(pendingQuestionList({ data })).toBe(data)
    expect(pendingQuestionList({ data: [] })).toEqual([])
    expect(pendingQuestionList({ data: [], error: { message: 'fallo' } })).toBeUndefined()
    expect(pendingQuestionList(undefined)).toBeUndefined()
  })
  it('no aplica una lista parcial ni una fila sin datos de la pregunta', () => {
    expect(pendingQuestionList({ data: [q, null] })).toBeUndefined()
    expect(pendingQuestionList({ data: [{ ...q, questions: null }] })).toBeUndefined()
    expect(pendingQuestionList({ data: [{ ...q, sessionID: '' }] })).toBeUndefined()
  })
})

describe('plazo individual de lectura', () => {
  it('no cancela una consulta que ya terminó y limpia los relojes también si arroja un error', async () => {
    vi.useFakeTimers()
    try {
      const inicial = vi.getTimerCount()
      const signal = await readPending(async (s) => s)
      expect(signal?.aborted).toBe(false)
      const fallo = new Error('sin transporte')
      await expect(
        readPending(() => {
          throw fallo
        })
      ).rejects.toBe(fallo)
      await expect(readPending(() => Promise.reject(fallo))).rejects.toBe(fallo)
      expect(vi.getTimerCount()).toBe(inicial)
      await vi.advanceTimersByTimeAsync(15_001)
      expect(signal?.aborted).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('devuelve ausencia ante un aborto y conserva las otras consultas en curso', async () => {
    vi.useFakeTimers()
    try {
      const una = readPending((signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('abortada')))))
      await vi.advanceTimersByTimeAsync(8_000)
      const otra = Promise.withResolvers<string>()
      const dos = readPending(() => otra.promise)
      await vi.advanceTimersByTimeAsync(7_000)
      await expect(una).resolves.toBeNull()
      otra.resolve('vigente')
      await expect(dos).resolves.toBe('vigente')
    } finally {
      vi.useRealTimers()
    }
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeSession, resetEventIds, sessionDeleted } from '../../../../../test/fixtures/events'

vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

const dir = '/simulado/proyecto'
const segundo = '/simulado/otro'
const clave = (d: string) => 'code.session.' + d
const elegida = makeSession('elegida', dir)
const reciente = makeSession('reciente', dir, { time: { created: 1800, updated: 2400 } })
const lista = [reciente, elegida]

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
  resetEventIds()
  ;(window.api as { platform: string }).platform = 'darwin'
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json([]))
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe.each(['red', 'plazo'] as const)('apertura ante un fallo de %s', (fallo) => {
  it.each(['fria', 'recarga', 'nueva', 'seleccion', 'borrada', 'otraCarpeta', 'borrador', 'nuevaPosterior'] as const)(
    '%s',
    async (caso) => {
      const { useCode } = await import('./store')
      const { useServer } = await import('../../../stores/server')
      const state = () => useCode.getState()
      const list = vi.fn(async (_query: unknown, _opts?: { signal?: AbortSignal }) => ({ data: lista }))
      const messages = vi.fn(async () => ({ data: [] }))
      const client = {
        session: { list, messages, status: async () => ({ data: {} }), todo: async () => ({ data: [] }) },
        permission: { list: async () => ({ data: [] }) },
        question: { list: async () => ({ data: [] }) }
      }
      useServer.setState({ client: client as never, connection: null })
      if (caso === 'fria') {
        localStorage.setItem(clave(dir), elegida.id)
      } else {
        await state().openProject(dir)
        expect(state().activeSessionID).toBe(reciente.id)
        await state().selectSession(elegida.id)
        state().setAgent('plan')
        expect(localStorage.getItem(clave(dir))).toBe(elegida.id)
        expect(state().activeSessionID).toBe(elegida.id)
        expect(state().agent).toBe('plan')
      }
      const objetivo = caso === 'otraCarpeta' ? segundo : dir
      if (objetivo === segundo) localStorage.setItem(clave(segundo), 'anteriorB')
      const espera = Promise.withResolvers<{ data: typeof lista }>()
      const solicitada = Promise.withResolvers<void>()
      list.mockClear()
      messages.mockClear()
      list.mockImplementationOnce(() => {
        solicitada.resolve()
        return espera.promise
      })
      vi.useFakeTimers()
      let resuelta = false
      const abrir = state()
        .openProject(objetivo, caso === 'nueva' ? { fresh: true } : undefined)
        .then(() => {
          resuelta = true
        })
      let foto
      try {
        await solicitada.promise
        expect(list.mock.calls[0][0]).toMatchObject({ directory: objetivo, roots: true })
        expect(state().loadingSessionsByDir[objetivo]).toBe(true)
        if (caso === 'seleccion') {
          await state().selectSession(reciente.id)
          state().setAgent('plan')
        }
        if (caso === 'borrador' || caso === 'nuevaPosterior') {
          if (caso === 'borrador') await state().selectSession(null)
          else await state().openProject(dir, { fresh: true })
          state().setAgent('plan')
          expect(localStorage.getItem(clave(dir))).toBeNull()
        }
        if (caso === 'borrada') {
          const baja = sessionDeleted(elegida)
          state().applyEvent(baja.event, baja.directory)
          expect(state().sessions[elegida.id]).toBeUndefined()
        }
        if (fallo === 'red') {
          espera.reject(new Error('red no disponible en el ensayo'))
          await abrir
        } else {
          await vi.advanceTimersByTimeAsync(14999)
          expect(resuelta).toBe(false)
          await vi.advanceTimersByTimeAsync(1)
        }
        foto = {
          caso,
          fallo,
          resuelta,
          activa: state().activeSessionID,
          guardada: localStorage.getItem(clave(objetivo)),
          agente: state().agent,
          cargando: state().loadingSessionsByDir[objetivo],
          abortada: list.mock.calls[0][1]?.signal?.aborted ?? false,
          error: !!state().globalError,
          mensajes: messages.mock.calls.length,
          carpetaCorrecta: state().directory === objetivo
        }
      } finally {
        espera.resolve({ data: [makeSession('tardia', objetivo)] })
        await abrir
        vi.useRealTimers()
      }
      let reintento: string | null = null
      if (caso === 'fria') {
        await state().openProject(dir)
        reintento = state().activeSessionID
      }
      expect(foto.resuelta).toBe(true)
      expect(foto.cargando).toBe(false)
      expect(foto.carpetaCorrecta).toBe(true)
      if (fallo === 'plazo') expect(foto.abortada).toBe(true)
      expect(state().sessions.tardia).toBeUndefined()
      if (caso === 'fria') {
        expect(foto.activa).toBeNull()
        expect(foto.guardada).toBe(elegida.id)
        expect(reintento).toBe(elegida.id)
      } else if (caso === 'recarga') {
        expect(foto.guardada).toBe(elegida.id)
        expect(foto.activa).toBe(elegida.id)
        expect(foto.agente).toBe('plan')
      } else if (caso === 'nueva') {
        expect(foto.activa).toBeNull()
        expect(foto.guardada).toBeNull()
        expect(foto.agente).toBe('build')
      } else if (caso === 'borrador' || caso === 'nuevaPosterior') {
        expect(foto.activa).toBeNull()
        expect(foto.guardada).toBeNull()
        expect(foto.agente).toBe('plan')
      } else if (caso === 'seleccion') {
        expect(foto.activa).toBe(reciente.id)
        expect(foto.guardada).toBe(reciente.id)
        expect(foto.agente).toBe('plan')
      } else if (caso === 'borrada') {
        expect(foto.activa).not.toBe(elegida.id)
        expect(state().sessions[elegida.id]).toBeUndefined()
      } else {
        expect(foto.activa).toBeNull()
        expect.soft(foto.guardada).toBe('anteriorB')
        expect.soft(foto.agente).toBe('build')
        expect(localStorage.getItem(clave(dir))).toBe(elegida.id)
      }
    }
  )
})

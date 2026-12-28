/** M12: la lista de sesiones no se corta en 200; «Cargar más» y «todas» traen el resto. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpencodeClient } from '../lib/opencode'
import { makeSession, sessionDeleted } from '../../../test/fixtures/events'

type Mod = typeof import('./sessions')
let m: Mod
const D = '/proj'
const ALL = Array.from({ length: 250 }, (_, i) => makeSession(`ses_${String(i).padStart(3, '0')}`, D))

/** Servidor falso: respeta `limit`. */
function fakeClient(): { client: OpencodeClient; limits: number[] } {
  const limits: number[] = []
  const list = vi.fn(async (q: { limit: number }) => {
    limits.push(q.limit)
    return { data: ALL.slice(0, q.limit) }
  })
  return { client: { session: { list } } as unknown as OpencodeClient, limits }
}

beforeEach(async () => {
  vi.resetModules()
  m = await import('./sessions')
})

describe('paginación de sesiones (M12)', () => {
  it('con 250 sesiones carga 200 y avisa de que hay más', async () => {
    const { client } = fakeClient()
    await m.useSessions.getState().loadSessions(client, D)
    expect(Object.keys(m.useSessions.getState().sessions)).toHaveLength(200)
    expect(m.useSessions.getState().moreSessions[m.sessionsKey(D)]).toBe(true)
  })
  it('«Cargar más» trae las 250 y ya no hay más', async () => {
    const { client, limits } = fakeClient()
    await m.useSessions.getState().loadSessions(client, D)
    await m.useSessions.getState().loadMoreSessions(client, D)
    expect(Object.keys(m.useSessions.getState().sessions)).toHaveLength(250)
    expect(m.useSessions.getState().moreSessions[m.sessionsKey(D)]).toBe(false)
    expect(limits).toEqual([200, 400])
  })
  it('«todas» (filtro) trae todas de una vez', async () => {
    const { client } = fakeClient()
    await m.useSessions.getState().loadSessions(client, D)
    await m.useSessions.getState().loadMoreSessions(client, D, undefined, true)
    expect(Object.keys(m.useSessions.getState().sessions)).toHaveLength(250)
  })
})

describe('raíces: conservar los eventos y la última respuesta válida', () => {
  const waiting = () => {
    const promise = Promise.withResolvers<{ data: typeof ALL }>()
    const client = { session: { list: vi.fn(() => promise.promise) } } as unknown as OpencodeClient
    return { ...promise, client }
  }
  it.each([undefined, 'otro-servidor'])('no repone bajas, ni pisa altas, cambios u otras carpetas en %s', async (source) => {
    const { upsertSession, removeSession, loadSessions, applyEvent } = m.useSessions.getState()
    const [a, b, c, d] = ALL
    const otro = makeSession('otro', '/distinto')
    upsertSession(a, source)
    upsertSession(otro, source)
    const lista = waiting()
    const fin = loadSessions(lista.client, D, source)
    removeSession(a.id)
    upsertSession(b, source)
    upsertSession({ ...c, title: 'último' }, source)
    applyEvent(sessionDeleted(d).event, source)
    lista.resolve({ data: [a, c, d] })
    await fin
    expect(m.useSessions.getState().sessions).toEqual({ [b.id]: b, [c.id]: { ...c, title: 'último' }, otro })
    const confirmada = waiting()
    const carga = loadSessions(confirmada.client, D, source)
    confirmada.resolve({ data: [] })
    await carga
    expect(m.useSessions.getState().sessions).toEqual({ otro })
  })
  it.each([false, true])('una consulta anterior no desplaza el éxito posterior y sí sirve si este falló (%s)', async (error) => {
    const vieja = waiting()
    const nueva = waiting()
    const s = m.useSessions.getState()
    const primera = s.loadSessions(vieja.client, D)
    const segunda = s.loadMoreSessions(nueva.client, D)
    if (error) {
      nueva.reject(new Error('sin conexión'))
      await expect(segunda).rejects.toThrow('sin conexión')
    } else {
      nueva.resolve({ data: ALL })
      await segunda
    }
    vieja.resolve({ data: ALL.slice(0, 200) })
    await primera
    expect(Object.keys(m.useSessions.getState().sessions)).toHaveLength(error ? 200 : 250)
    expect(m.useSessions.getState().moreSessions[m.sessionsKey(D)]).toBe(error)
  })
  it('una entrada incompleta no elimina la lista que ya estaba visible', async () => {
    const s = m.useSessions.getState()
    s.upsertSession(ALL[0])
    const mala = waiting()
    const carga = s.loadSessions(mala.client, D)
    mala.resolve({ data: [{} as (typeof ALL)[number]] })
    await expect(carga).rejects.toThrow()
    expect(Object.values(m.useSessions.getState().sessions)).toEqual([ALL[0]])
  })
})

it('raíces: una baja desconocida no invalida el identificador de otro motor', async () => {
  const raiz = ALL[0]
  const espera = Promise.withResolvers<{ data: typeof ALL }>()
  const client = { session: { list: () => espera.promise } } as unknown as OpencodeClient
  const carga = m.useSessions.getState().loadSessions(client, D, 'servidor-de-tareas')
  m.useSessions.getState().applyEvent(sessionDeleted(raiz).event)
  espera.resolve({ data: [raiz] })
  await carga
  expect(m.useSessions.getState().sessions[raiz.id]).toEqual(raiz)
  expect(m.useSessions.getState().sessionSource[raiz.id]).toBe('servidor-de-tareas')
})

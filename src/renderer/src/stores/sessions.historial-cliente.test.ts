import { beforeEach, expect, it, vi } from 'vitest'
import type { OpencodeClient } from '../lib/opencode'
import {
  assistantMessage,
  makeSession,
  msgUpdated,
  partDelta,
  partUpdated,
  resetEventIds,
  sessionDeleted,
  textPart
} from '../../../test/fixtures/events'

let mod: typeof import('./sessions')
const st = () => mod.useSessions.getState()
const dir = '/prueba'
const id = 'historial'
const task = 'http://tarea'
const row = makeSession(id, dir)
const snapshot = (text: string) => ({ data: [{ info: assistantMessage('m', id), parts: [textPart('p', 'm', id, text)] }] })
const value = () => (st().messages[id]?.[0]?.parts[0] as { text?: string } | undefined)?.text
const delta = (text: string) => partDelta({ sessionID: id, messageID: 'm', partID: 'p', delta: text }, dir).event
function read() {
  const deferred = Promise.withResolvers<ReturnType<typeof snapshot>>()
  const messages = vi.fn((_input: unknown, _options?: { signal?: AbortSignal }) => deferred.promise)
  const client = { session: { messages } } as unknown as OpencodeClient
  return { client, messages, ...deferred }
}

beforeEach(async () => {
  vi.resetModules()
  localStorage.clear()
  resetEventIds()
  mod = await import('./sessions')
})

it.each([false, true])('un cliente nuevo puede retomar el historial sin esperar al anterior, antigua primero=%s', async (primero) => {
  const a = read(),
    b = read()
  st().upsertSession(row)
  const uno = st().loadMessages(a.client, id, dir)
  const dos = st().loadMessages(b.client, id, dir)
  try {
    expect(b.messages).toHaveBeenCalledOnce()
    expect(a.messages.mock.calls[0][1]?.signal?.aborted).toBe(true)
    expect(await Promise.race([uno, new Promise((resolve) => setTimeout(() => resolve('esperando'), 100))])).toBe(false)
    if (primero) {
      a.resolve(snapshot('Antigua'))
      await Promise.resolve()
      expect(st().loadingMessages[id]).toBe(true)
      expect(value()).toBeUndefined()
    }
    b.resolve(snapshot('Actual'))
    await dos
    expect(value()).toBe('Actual')
    expect(st().loadingMessages[id]).toBe(false)
  } finally {
    a.resolve(snapshot('Antigua'))
    b.resolve(snapshot('Actual'))
    await Promise.all([uno, dos])
  }
  expect(value()).toBe('Actual')
})

it('si cambia el directorio se desecha la respuesta y no se arrastran fragmentos de otra carpeta', async () => {
  const a = read(),
    b = read()
  a.messages.mockImplementationOnce(() => a.promise).mockImplementationOnce(() => b.promise)
  const uno = st().loadMessages(a.client, id, dir)
  st().applyEvent(delta(' ajeno'))
  const dos = st().loadMessages(a.client, id, '/otro')
  a.resolve(snapshot('Antigua'))
  b.resolve(snapshot('Nueva'))
  await Promise.all([uno, dos])
  expect(a.messages).toHaveBeenCalledTimes(2)
  expect(value()).toBe('Nueva')
})

it('una sustitución en el mismo ámbito conserva los eventos que llegaron alrededor del relevo', async () => {
  const a = read(),
    b = read()
  st().upsertSession(row, task)
  const uno = st().loadMessages(a.client, id, dir)
  st().applyEvent(delta(' uno'), task)
  st().applyEvent(msgUpdated(assistantMessage('otra', id), dir).event, task)
  const dos = st().loadMessages(b.client, id, dir)
  st().applyEvent(delta(' dos'), task)
  a.resolve(snapshot('Vieja'))
  b.resolve(snapshot('Texto'))
  await Promise.all([uno, dos])
  expect(value()).toBe('Texto uno dos')
  expect(st().messages[id].map((m) => m.info.id)).toEqual(['m', 'otra'])
})

it('cambiar de origen no arrastra el tracker aunque el identificador coincida', async () => {
  const a = read(),
    b = read()
  st().upsertSession(row, task)
  const uno = st().loadMessages(a.client, id, dir)
  st().applyEvent(delta(' remoto'), task)
  st().upsertSession(row, 'otra')
  const dos = st().loadMessages(b.client, id, dir)
  st().applyEvent(delta(' nuevo'), 'otra')
  b.resolve(snapshot('Texto'))
  a.resolve(snapshot('Vieja'))
  await Promise.all([uno, dos])
  expect(value()).toBe('Texto nuevo')
})

it('una baja no deja un rechazo tardío en la misma sesión después de reabrir', async () => {
  const a = read(),
    b = read()
  st().upsertSession(row)
  const uno = st()
    .loadMessages(a.client, id, dir)
    .catch(() => 'error')
  st().applyEvent(sessionDeleted(row, dir).event)
  st().upsertSession(row)
  const dos = st().loadMessages(b.client, id, dir)
  a.reject(new Error('fallo antiguo'))
  const anterior = await uno
  b.resolve(snapshot('Nueva'))
  await dos
  expect(anterior).toBe(false)
  expect(value()).toBe('Nueva')
})

it('una petición concurrente ordinaria del mismo cliente y ámbito comparte exactamente la promesa', async () => {
  const a = read()
  const uno = st().loadMessages(a.client, id, dir)
  const dos = st().loadMessages(a.client, id, dir)
  expect(dos).toBe(uno)
  a.resolve(snapshot('Texto'))
  await uno
  expect(a.messages).toHaveBeenCalledOnce()
  expect(value()).toBe('Texto')
})

it('el relevo también es válido si el stream reconecta con el mismo cliente', async () => {
  const a = read(),
    b = read()
  a.messages.mockImplementationOnce(() => a.promise).mockImplementationOnce(() => b.promise)
  const uno = st().loadMessages(a.client, id, dir)
  const dos = st().loadMessages(a.client, id, dir, { reconnect: true })
  a.resolve(snapshot('Antigua'))
  b.resolve(snapshot('Actual'))
  await Promise.all([uno, dos])
  expect(value()).toBe('Actual')
})

it('cuando el consumidor queda obsoleto, un error ya no se convierte en un error del usuario', async () => {
  const a = read()
  let current = true
  const uno = st()
    .loadMessages(a.client, id, dir, { current: () => current })
    .catch(() => 'error')
  current = false
  a.reject(new Error('antigua'))
  expect(await uno).toBe(false)
  expect(st().loadingMessages[id]).toBe(false)
})

it('la baja del servidor de tareas se aplica incluso si todavía no llegó la primera lista', async () => {
  const a = read()
  const uno = st().loadMessages(a.client, id, dir, { source: task })
  st().applyEvent(sessionDeleted(row, dir).event, task)
  a.resolve(snapshot('No debe volver'))
  await uno
  expect(st().loaded[id]).toBeUndefined()
  expect(st().messages[id]).toBeUndefined()
  expect(st().loadingMessages[id]).toBeUndefined()
})

it('una baja de otro origen no toca el historial de una tarea que se carga sin fila', async () => {
  const a = read()
  const uno = st().loadMessages(a.client, id, dir, { source: task })
  st().applyEvent(sessionDeleted(row, dir).event)
  st().applyEvent(delta(' más'), task)
  a.resolve(snapshot('Inicio'))
  await uno
  expect(value()).toBe('Inicio más')
})

function lecturasAlReconectar() {
  const a = read(),
    b = read()
  a.messages.mockImplementationOnce(() => a.promise).mockImplementationOnce(() => b.promise)
  st().upsertSession(row)
  return { a, b }
}

it.each([false, true])('al reconectar, el historial ampliado solo suma el delta posterior, con base=%s', async (conBase) => {
  const { a, b } = lecturasAlReconectar()
  if (conBase) {
    st().applyEvent(msgUpdated(assistantMessage('m', id), dir).event)
    st().applyEvent(partUpdated(textPart('p', 'm', id, 'Texto'), dir).event)
  }
  const uno = st().loadMessages(a.client, id, dir)
  st().applyEvent(delta(' uno'))
  st().applyEvent(delta(' dos'))
  const dos = st().loadMessages(a.client, id, dir, { reconnect: true })
  st().applyEvent(delta(' cuatro'))
  b.resolve(snapshot('Texto uno dos tres'))
  a.resolve(snapshot('Antigua'))
  expect(await Promise.all([uno, dos])).toEqual([false, true])
  expect(value()).toBe('Texto uno dos tres cuatro')
})

it('al reconectar, la extensión del historial gana a una parte actualizada antes del relevo', async () => {
  const { a, b } = lecturasAlReconectar()
  st().applyEvent(msgUpdated(assistantMessage('m', id), dir).event)
  const uno = st().loadMessages(a.client, id, dir)
  st().applyEvent(partUpdated(textPart('p', 'm', id, 'Hola'), dir).event)
  const dos = st().loadMessages(a.client, id, dir, { reconnect: true })
  b.resolve(snapshot('Hola mundo'))
  a.resolve(snapshot('Antigua'))
  expect(await Promise.all([uno, dos])).toEqual([false, true])
  expect(value()).toBe('Hola mundo')
})

it('una parte anterior al mensaje no sustituye al texto actualizado tras cargar el historial', async () => {
  const a = read()
  st().upsertSession(row)
  const carga = st().loadMessages(a.client, id, dir)
  st().applyEvent(partUpdated(textPart('p', 'm', id, ''), dir).event)
  a.resolve(snapshot('Hola'))
  expect(await carga).toBe(true)
  st().applyEvent(partUpdated(textPart('p', 'm', id, 'Hola mundo'), dir).event)
  expect(value()).toBe('Hola mundo')
  st().applyEvent(msgUpdated(assistantMessage('m', id), dir).event)
  expect(value()).toBe('Hola mundo')
})

it('una parte posterior que amplía el historial recuperado no vuelve a añadir los deltas huérfanos', async () => {
  const { a, b } = lecturasAlReconectar()
  const uno = st().loadMessages(a.client, id, dir)
  st().applyEvent(delta(' uno'))
  st().applyEvent(delta(' dos'))
  const dos = st().loadMessages(a.client, id, dir, { reconnect: true })
  b.resolve(snapshot('Texto uno dos'))
  a.resolve(snapshot('Antigua'))
  expect(await Promise.all([uno, dos])).toEqual([false, true])
  expect(value()).toBe('Texto uno dos')
  st().applyEvent(partUpdated(textPart('p', 'm', id, 'Texto uno dos tres'), dir).event)
  expect(value()).toBe('Texto uno dos tres')
})

it('dos cortes sin base con texto intermedio ya almacenado no repiten los fragmentos previos', async () => {
  const { a, b } = lecturasAlReconectar()
  const c = read()
  a.messages.mockImplementationOnce(() => c.promise)
  const uno = st().loadMessages(a.client, id, dir)
  st().applyEvent(delta(' uno'))
  const dos = st().loadMessages(a.client, id, dir, { reconnect: true })
  st().applyEvent(delta(' tres'))
  const tres = st().loadMessages(a.client, id, dir, { reconnect: true })
  st().applyEvent(delta(' cinco'))
  c.resolve(snapshot('Texto uno dos tres cuatro'))
  a.resolve(snapshot('Vieja'))
  b.resolve(snapshot('Vieja'))
  expect(await Promise.all([uno, dos, tres])).toEqual([false, false, true])
  expect(value()).toBe('Texto uno dos tres cuatro cinco')
})

it.each([
  ['Texto x uno dos', 'Texto x uno dos'],
  ['Texto uno', 'Texto uno uno']
])('una base conocida con hueco o repetición antes del relevo, historial %s', async (base, esperado) => {
  const { a, b } = lecturasAlReconectar()
  st().applyEvent(msgUpdated(assistantMessage('m', id), dir).event)
  st().applyEvent(partUpdated(textPart('p', 'm', id, base === 'Texto uno' ? 'Texto uno' : 'Texto'), dir).event)
  const uno = st().loadMessages(a.client, id, dir)
  st().applyEvent(delta(' uno'))
  const dos = st().loadMessages(a.client, id, dir, { reconnect: true })
  b.resolve(snapshot(base))
  a.resolve(snapshot('Anterior'))
  expect(await Promise.all([uno, dos])).toEqual([false, true])
  expect(value()).toBe(esperado)
})

it('al invalidar la carga no activa se libera aunque el transporte no conteste', async () => {
  const { a, b } = lecturasAlReconectar()
  const uno = st().loadMessages(a.client, id, dir)
  st().invalidateLoaded(() => true)
  expect(st().loadingMessages[id]).toBe(false)
  expect(await uno).toBe(false)
  const dos = st().loadMessages(a.client, id, dir)
  b.resolve(snapshot('Vigente'))
  expect(await dos).toBe(true)
  expect(value()).toBe('Vigente')
  a.resolve(snapshot('Antigua'))
})

it('una conexión de tareas no se adueña de un Chat aunque sea la activa de la misma carpeta', async () => {
  const a = read()
  st().upsertSession(row)
  st().setDirectorySource(dir, task)
  expect(await st().loadMessages(a.client, id, dir, { source: task, current: () => true })).toBe(false)
  expect(a.messages).not.toHaveBeenCalled()
  expect(st().sessions[id]).toBe(row)
  expect(st().sessionSource[id]).toBeUndefined()
})

it('un evento que transfiere la sesión a otro origen durante la espera invalida la respuesta anterior', async () => {
  const a = read()
  st().upsertSession(row, task)
  st().setDirectorySource(dir, task)
  const uno = st().loadMessages(a.client, id, dir, { source: task, current: () => true })
  st().upsertSession(row, 'otra')
  a.resolve(snapshot('Caducado'))
  expect(await uno).toBe(false)
  expect(value()).toBeUndefined()
  expect(st().sessionSource[id]).toBe('otra')
})

it('una instantánea atrasada no puede contener el segundo fragmento idéntico del nuevo stream', async () => {
  const { a, b } = lecturasAlReconectar()
  st().applyEvent(msgUpdated(assistantMessage('m', id), dir).event)
  st().applyEvent(partUpdated(textPart('p', 'm', id, 'Texto'), dir).event)
  const uno = st().loadMessages(a.client, id, dir)
  st().applyEvent(delta(' uno'))
  const dos = st().loadMessages(a.client, id, dir, { reconnect: true })
  st().applyEvent(delta(' uno'))
  b.resolve(snapshot('Texto'))
  a.resolve(snapshot('Anterior'))
  expect(await Promise.all([uno, dos])).toEqual([false, true])
  expect(value()).toBe('Texto uno uno')
})

it.each([
  { modo: 'Chat', source: undefined },
  { modo: 'Overdrive', source: task }
])('$modo libera el historial a los 30 s aunque el transporte ignore la cancelación y permite reintentar', async ({ source }) => {
  const { t } = await import('@shared/i18n')
  const a = read(),
    b = read()
  a.messages.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise)
  const restore = vi.fn()
  const options = source ? { source, current: () => true, restore } : undefined
  if (source) st().setDirectorySource(dir, source)
  else st().upsertSession(row)
  vi.useFakeTimers()
  try {
    const primera = st().loadMessages(a.client, id, dir, options)
    const fin = vi.fn()
    void primera.then(fin, fin)
    const signal = a.messages.mock.calls[0][1]?.signal
    await vi.advanceTimersByTimeAsync(29_999)
    expect(fin).not.toHaveBeenCalled()
    expect(signal?.aborted).toBe(false)
    expect(st().loadingMessages[id]).toBe(true)

    await vi.advanceTimersByTimeAsync(1)
    expect(fin).toHaveBeenCalledOnce()
    const { HistoryTimeoutError } = await import('../lib/history-reads')
    await expect(primera).rejects.toThrow(new HistoryTimeoutError(t('common.error.historyTimeout')))
    expect(signal?.aborted).toBe(true)
    expect(st().loadingMessages[id]).toBe(false)
    expect(st().loaded[id]).toBeFalsy()
    expect(restore).not.toHaveBeenCalled()

    const segunda = st().loadMessages(a.client, id, dir, options)
    expect(a.messages).toHaveBeenCalledTimes(2)
    expect(a.messages.mock.calls[1][1]?.signal?.aborted).toBe(false)
    if (!source) {
      a.resolve(snapshot('Caducada'))
      await vi.advanceTimersByTimeAsync(0)
      expect(st().loadingMessages[id]).toBe(true)
      expect(value()).toBeUndefined()
    }
    b.resolve(snapshot('Actual'))
    expect(await segunda).toBe(true)
    if (source) {
      expect(restore).toHaveBeenCalledOnce()
      a.resolve(snapshot('Caducada'))
      await vi.advanceTimersByTimeAsync(0)
      expect(restore).toHaveBeenCalledOnce()
    }
    expect(value()).toBe('Actual')
    expect(st().sessionSource[id]).toBe(source)
    expect(st().loadingMessages[id]).toBe(false)
    expect(st().loaded[id]).toBe(true)
  } finally {
    vi.useRealTimers()
  }
})

it.each([
  ['parte anterior', '', 'Hola'],
  ['delta anterior incluido en medio de la parte', 'Texto uno dos', 'Texto uno dos']
])('al reabrir, message.updated respeta el historial sin esperar otro evento de parte (%s)', async (_, anterior, texto) => {
  const { a, b } = lecturasAlReconectar()
  const uno = st().loadMessages(a.client, id, dir)
  if (!anterior) st().applyEvent(partUpdated(textPart('p', 'm', id, ''), dir).event)
  else st().applyEvent(delta(' uno'))
  const dos = st().loadMessages(a.client, id, dir, { reconnect: true })
  if (anterior) st().applyEvent(partUpdated(textPart('p', 'm', id, anterior), dir).event)
  b.resolve(snapshot(texto))
  a.resolve(snapshot('Antigua'))
  expect(await Promise.all([uno, dos])).toEqual([false, true])
  expect(value()).toBe(texto)
  st().applyEvent(msgUpdated(assistantMessage('m', id), dir).event)
  expect(value()).toBe(texto)
})

for (const antes of [false, true]) {
  it.each([
    ['Texto', '', 'Texto uno dos'],
    ['Texto', '!', 'Texto uno dos!'],
    ['Texto uno dos', '!', 'Texto uno dos!'],
    ['Texto uno dos', ' uno', 'Texto uno dos uno'],
    ['Texto uno dos!', '!', 'Texto uno dos!']
  ])(
    `message.updated ${antes ? 'antes' : 'después'} de cargar «%s» conserva solo el delta posterior «%s»`,
    async (base, siguiente, esperado) => {
      const a = read()
      st().upsertSession(row)
      const carga = st().loadMessages(a.client, id, dir)
      st().applyEvent(delta(' uno'))
      st().applyEvent(partUpdated(textPart('p', 'm', id, 'Texto uno dos'), dir).event)
      if (siguiente) st().applyEvent(delta(siguiente))
      if (antes) st().applyEvent(msgUpdated(assistantMessage('m', id), dir).event)
      a.resolve(snapshot(base))
      expect(await carga).toBe(true)
      expect(value()).toBe(esperado)
      st().applyEvent(msgUpdated(assistantMessage('m', id), dir).event)
      expect(value()).toBe(esperado)
    }
  )
}

it.each([
  ['Texto', 'Texto uno dos!'],
  ['Texto uno dos! fin', 'Texto uno dos! fin']
])('al adoptar antes de que termine la reconexión conserva la extensión entre el stream y «%s»', async (base, esperado) => {
  const { a, b } = lecturasAlReconectar()
  const uno = st().loadMessages(a.client, id, dir)
  st().applyEvent(delta(' uno'))
  st().applyEvent(partUpdated(textPart('p', 'm', id, 'Texto uno dos'), dir).event)
  st().applyEvent(delta('!'))
  const dos = st().loadMessages(a.client, id, dir, { reconnect: true })
  st().applyEvent(msgUpdated(assistantMessage('m', id), dir).event)
  b.resolve(snapshot(base))
  a.resolve(snapshot('Anterior'))
  expect(await Promise.all([uno, dos])).toEqual([false, true])
  expect(value()).toBe(esperado)
  st().applyEvent(delta('?'))
  st().applyEvent(msgUpdated(assistantMessage('m', id), dir).event)
  expect(value()).toBe(esperado + '?')
})

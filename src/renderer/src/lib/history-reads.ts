import { ErrorDeHistorial } from './reintento-vigente'
import { t } from '@shared/i18n'
import type { OpencodeClient } from './opencode'
import { createLoadTracker, mergeSnapshot, orphanDeltaKey, type MessageEntry, type Buffers, type LoadTracker } from './session-reducer'

export class HistoryTimeoutError extends ErrorDeHistorial {}

/**
 * Solo para recuperar el historial completo. El motor puede seguir generando.
 * El SDK a veces no resuelve al abortar. El límite tiene que liberar también al
 * consumidor y no puede cancelar la consulta de tareas que sigue a los mensajes.
 */
export async function readHistoryMessages(client: OpencodeClient, sessionID: string, directory: string, parent: AbortSignal) {
  if (parent.aborted) throw parent.reason
  const controller = new AbortController()
  const cancelled = Promise.withResolvers<null>()
  const cancel = (error: unknown) => {
    cancelled.resolve(null)
    controller.abort(error)
  }
  const superseded = () => cancel(parent.reason)
  parent.addEventListener('abort', superseded, { once: true })
  const timer = setTimeout(() => cancel(new HistoryTimeoutError(t('common.error.historyTimeout'))), 30_000)
  try {
    const messages = client.session.messages({ sessionID, directory }, { signal: controller.signal })
    const result = await Promise.race([messages, cancelled.promise])
    if (result === null || controller.signal.aborted) throw controller.signal.reason
    return result
  } finally {
    clearTimeout(timer)
    parent.removeEventListener('abort', superseded)
  }
}

export interface HistoryOptions<T = () => void> {
  restore?: T
  follow?: boolean
  source?: string
  current?: () => boolean
  reconnect?: boolean
}

type Request<T> = HistoryOptions<T> & {
  entries: () => MessageEntry[]
  client: OpencodeClient
  directory: string
  buffers: Buffers
}
type Read<T> = {
  readonly restore?: T
  merge: (snapshot: MessageEntry[], current: MessageEntry[]) => MessageEntry[]
  applied: () => void
  signal: AbortSignal
  current: () => boolean
}
type Active<T> = Request<T> & {
  before?: Cut
  next?: Active<T>
  reload: () => void
  tracker: LoadTracker
  controller: AbortController
  applied: boolean
  done: PromiseWithResolvers<boolean>
}

// Mantener como máximo un punto de corte por carga. Las entradas del store son
// inmutables. No copiamos el historial ni recorremos sus mensajes en cada delta.
type Cut = Pick<LoadTracker, 'messages' | 'parts'> & {
  entries: MessageEntry[]
  lengths: Map<string, number[]>
}

function cut(t: LoadTracker, entries: MessageEntry[], previous?: Cut): Cut {
  const messages = previous?.messages ?? new Set<string>()
  const parts = previous?.parts ?? new Map<string, Set<string>>()
  for (const id of t.messages) messages.add(id)
  for (const [id, ids] of t.parts) {
    const updated = parts.get(id) ?? new Set<string>()
    for (const p of ids) updated.add(p)
    parts.set(id, updated)
  }
  t.messages.clear()
  t.parts.clear()
  // Una frontera solo si llegaron fragmentos. Dos cortes pueden separar tramos no contiguos.
  const lengths = (t.deltaCuts ??= new Map<string, number[]>())
  for (const [key, chunks] of t.deltas) {
    const ends = lengths.get(key) ?? []
    if (ends.at(-1) !== chunks.length) ends.push(chunks.length)
    lengths.set(key, ends)
  }
  return { messages, parts, entries, lengths }
}

// Un snapshot posterior puede traer los eventos previos AL CORTE seguidos de
// texto que no vimos. El solapamiento por sufijo solo sirve para los posteriores.
function reconcile(snapshot: MessageEntry[], t: LoadTracker, before: Cut) {
  const live = new Map(before.entries.map((m) => [m.info.id, m]))
  const missing = new Set(before.messages)
  const fields = new Map<string, string[]>()
  for (const key of before.lengths.keys()) {
    const [part, field] = key.split('\u0000')
    const list = fields.get(part) ?? []
    list.push(field)
    fields.set(part, list)
  }
  for (const m of snapshot) {
    const id = m.info.id
    missing.delete(id)
    const touched = before.parts.get(id)
    if (!touched && !fields.size) continue
    const parts = new Map(live.get(id)?.parts.map((p) => [p.id, p]))
    const absent = new Set(touched)
    for (const [index, p] of m.parts.entries()) {
      absent.delete(p.id)
      const old = parts.get(p.id)
      if (old && touched?.has(p.id) && 'text' in old && 'text' in p && old.text.startsWith(p.text) && old.text.length > p.text.length) {
        const ids = t.parts.get(id) ?? new Set<string>()
        ids.add(p.id)
        t.parts.set(id, ids)
      }
      for (const field of fields.get(p.id) ?? []) {
        const key = p.id + '\u0000' + field
        const chunks = t.deltas.get(key)
        const now = Reflect.get(p, field)
        if (!chunks || typeof now !== 'string') continue
        const known = old && Reflect.get(old, field)
        const ends = before.lengths.get(key)!
        let count = 0
        if (typeof known === 'string' && (now.startsWith(known) || known.startsWith(now))) {
          // Con base conocida podemos distinguir una repetición genuina de un sufijo ya almacenado.
          count = ends[ends.length - 1]
          if (known.length > now.length) {
            // La respuesta ni siquiera alcanza el corte, por lo que tampoco
            // contiene los deltas posteriores, aunque coincidan con el sufijo.
            m.parts[index] = { ...m.parts[index], [field]: known + chunks.slice(count).join('') }
            count = chunks.length
          }
        } else {
          // Sin offset, descontar solo tramos completos presentes en orden, sin
          // suponer continuidad a través de huecos del stream.
          let offset = 0
          for (const end of ends) {
            const block = chunks.slice(count, end).join('')
            const at = now.indexOf(block, offset)
            if (at < 0) break
            offset = at + block.length
            count = end
          }
        }
        if (count === chunks.length) t.deltas.delete(key)
        else if (count) t.deltas.set(key, chunks.slice(count))
      }
    }
    for (const part of absent) {
      if (t.removedParts.get(id)?.has(part)) continue
      const ids = t.parts.get(id) ?? new Set<string>()
      ids.add(part)
      t.parts.set(id, ids)
    }
  }
  for (const id of missing) if (!t.removedMessages.has(id)) t.messages.add(id)
}

function mergeHistory(snapshot: MessageEntry[], current: MessageEntry[], tracker: LoadTracker, buffers: Buffers, before?: Cut) {
  if (before) reconcile(snapshot, tracker, before)
  const result = mergeSnapshot(snapshot, current, tracker)
  // La parte ya existe en memoria. No volver a reproducir deltas huérfanos
  // al llegar el siguiente evento con la parte completa.
  if (buffers.orphanDeltas.size && (tracker.deltas.size || before?.lengths.size)) {
    const pending = new Set([...tracker.deltas.keys(), ...(before?.lengths.keys() ?? [])])
    const parts = new Map(result.flatMap((m) => m.parts.map((p) => [p.id, p] as const)))
    for (const ref of pending) {
      const [partID, field] = ref.split('\u0000')
      const part = parts.get(partID)
      if (part) {
        const key = orphanDeltaKey(part, field)
        buffers.orphanDeltas.delete(key)
        buffers.orphanAt.deltas.delete(key)
      }
    }
  }
  return result
}

/**
 * Solo se comparte la lectura de un mismo cliente, directorio y origen. Un relevo
 * resuelve a false la espera anterior incluso si el transporte ignora la señal.
 * Las escrituras no pasan por aquí.
 */
export function historyReads<T = () => void>() {
  const pending = new Map<string, Active<T>>()
  async function following(read: Active<T>) {
    let active = read
    while (!(await active.done.promise)) {
      if (!active.next) return false
      active = active.next
    }
    return true
  }

  function cancel(id: string) {
    const read = pending.get(id)
    if (!read) return
    pending.delete(id)
    if (read.buffers.loading.get(id) === read.tracker) read.buffers.loading.delete(id)
    read.done.resolve(false)
    read.controller.abort()
  }

  function run(
    id: string,
    request: Request<T>,
    loading: (value: boolean) => void,
    load: (read: Read<T>) => Promise<void>
  ): Promise<boolean> {
    if (request.current && !request.current()) return Promise.resolve(false)
    const prior = pending.get(id)
    const same = prior && prior.directory === request.directory && prior.buffers === request.buffers
    const continuing = same && prior.client === request.client && (!prior.current || prior.current())
    if (continuing && !request.reconnect) {
      prior.restore ??= request.restore
      if (request.follow) prior.follow = true
      return request.follow ? following(prior) : prior.done.promise
    }

    // Si solo cambia el transporte, los eventos ya recibidos siguen perteneciendo
    // al mismo historial. Nunca llevarlos al servidor o al directorio de otra sesión.
    const tracker = same && !prior.applied ? prior.tracker : createLoadTracker()
    const controller = new AbortController()
    const done = Promise.withResolvers<boolean>()
    const read: Active<T> = {
      ...request,
      tracker,
      controller,
      done,
      applied: false,
      // Al exportar una conversación no activa, ningún componente la reabrirá.
      // La espera original sigue al relevo y recibe su error, si lo hay.
      reload: () => {
        void run(id, { ...request, reconnect: true, follow: false }, loading, load).catch(() => {})
      }
    }
    if (same && !prior.applied) {
      read.before = cut(tracker, request.entries(), prior.before)
      read.restore = prior.restore ?? request.restore
    }
    if (continuing && prior.follow) {
      prior.next = read
      read.follow = true
    }
    pending.set(id, read)
    if (prior && !same && prior.buffers.loading.get(id) === prior.tracker) prior.buffers.loading.delete(id)
    request.buffers.loading.set(id, tracker)
    prior?.done.resolve(false)
    prior?.controller.abort()

    const current = () => pending.get(id) === read && (!request.current || request.current())
    async function start() {
      try {
        if (!current()) return false
        loading(true)
        if (!current()) return false
        await load({
          get restore() {
            return read.restore
          },
          merge: (snapshot, live) => mergeHistory(snapshot, live, tracker, request.buffers, read.before),
          signal: controller.signal,
          current,
          applied: () => {
            read.applied = true
          }
        })
        return current()
      } catch (error) {
        if (current()) throw error
        return false
      } finally {
        if (pending.get(id) === read) {
          pending.delete(id)
          request.buffers.loading.delete(id)
          loading(false)
        }
      }
    }
    void start().then(done.resolve, done.reject)
    return request.follow ? following(read) : done.promise
  }
  return {
    run,
    cancel,
    // Antes de esperar las raíces y las tarjetas, separar los tramos de eventos.
    checkpoint(id: string) {
      const read = pending.get(id)
      if (read && !read.applied) read.before = cut(read.tracker, read.entries(), read.before)
    },
    invalidate(predicate: (id: string) => boolean) {
      const ids: string[] = []
      for (const [id, read] of [...pending]) {
        if (!predicate(id)) continue
        if (read.follow && (!read.current || read.current())) read.reload()
        else {
          cancel(id)
          ids.push(id)
        }
      }
      return ids
    },
    clear() {
      for (const id of [...pending.keys()]) cancel(id)
    }
  }
}

import { VIDEO_REMINDER_HEAD, VIDEO_REMINDER_KEY } from '@shared/video-intent'
// Evidencia leída de mensajes humanos. El ID mantiene su contrato para detectar cambios de pedido.
const evidence = new Map<string, { request: string; text: string; instructions: string; latest: string }>()
/** La edición automática obedece al encargo actual. Un vídeo anterior no cambia un pedido de exportación literal. */
export function latestVideoInstruction(session: string, request: string): string | undefined {
  const entry = evidence.get(session)
  return entry?.request === request ? entry.latest : undefined
}
export function videoEvidence(session: string, request: string): string | undefined {
  const entry = evidence.get(session)
  return entry?.request === request ? entry.text : undefined
}

export function videoInstructions(session: string, request: string): string | undefined {
  const entry = evidence.get(session)
  return entry?.request === request ? entry.instructions : undefined
}

type VideoPart = {
  type?: string
  text?: string
  url?: string
  id?: string
  filename?: string
  synthetic?: boolean
  ignored?: boolean
  metadata?: { compaction_continue?: boolean; lazunox?: unknown }
}

/** El marcador, las continuaciones y el recordatorio automáticos usan role=user, pero no cambian el pedido ni aportan evidencia. */
function partesHumanas(parts?: VideoPart[]): VideoPart[] {
  if (!Array.isArray(parts) || parts.some((p) => p?.type === 'compaction')) return []
  return parts.filter(
    (p) =>
      p &&
      !p.synthetic &&
      !p.ignored &&
      p.metadata?.compaction_continue !== true &&
      // El recordatorio de video lo escribe la app: por su marca o, si el motor la perdió, por su cabecera.
      p.metadata?.lazunox !== VIDEO_REMINDER_KEY &&
      !(p.type === 'text' && typeof p.text === 'string' && p.text.startsWith(VIDEO_REMINDER_HEAD)) &&
      ((p.type === 'text' && typeof p.text === 'string' && !!p.text.trim()) ||
        (p.type === 'file' && typeof p.url === 'string' && !!p.url.trim()))
  )
}

/** Tope de texto humano que se guarda por sesión, para la evidencia y para las instrucciones. */
const MAX_EVIDENCE = 1024 * 1024

/** Texto de una parte: lo escrito o el contenido de un adjunto de texto. */
function partText(part: VideoPart): string {
  if (part.type === 'text') return part.text ?? ''
  const data = /^data:(?:text\/[a-z.+-]+|application\/(?:json|csv));base64,([A-Za-z0-9+/]*={0,2})$/.exec(part.url ?? '')
  return data ? Buffer.from(data[1]!, 'base64').toString('utf8') : ''
}

/**
 * Une las partes en el orden en que se enviaron. Si no caben todas, manda lo más reciente y lo escrito tiene reservada la mitad del tope:
 * un adjunto pesado, de antes o de ahora, no puede dejar fuera el precio que la persona acaba de dar.
 */
function boundedText(parts: readonly VideoPart[]): string {
  const kept = new Map<number, string>()
  let room = MAX_EVIDENCE
  const take = (typed: boolean, limit: number): void => {
    let quota = Math.min(limit, room)
    // Cada parte nueva gasta además su separador. Los adjuntos se leen de uno en uno y solo mientras quede sitio.
    for (let i = parts.length - 1; i >= 0 && quota > 1; i--) {
      if ((parts[i]!.type === 'text') !== typed) continue
      const before = kept.get(i)
      const added = partText(parts[i]!).slice(before?.length ?? 0, (before?.length ?? -1) + quota)
      if (!added) continue
      kept.set(i, (before ?? '') + added)
      const used = added.length + (before === undefined ? 1 : 0)
      quota -= used
      room -= used
    }
  }
  take(true, MAX_EVIDENCE / 2)
  take(false, MAX_EVIDENCE)
  take(true, MAX_EVIDENCE)
  return parts.flatMap((_, i) => kept.get(i) ?? []).join('\n')
}

type Connection = { baseUrl: string; authorization: string }
type EngineMessage = {
  info?: { id?: string; role?: string; sessionID?: string; time?: { created?: number } }
  parts?: VideoPart[]
}
const PAGE = 100
const PAGE_BYTES = 2 * 1024 * 1024
/** Tráfico local con el motor, incluidas las páginas descartadas por pesadas. En memoria solo queda una página y lo que envió la persona. */
const TOTAL_BYTES = 512 * 1024 * 1024

/**
 * Mensajes de la persona en toda la sesión, o `null` si no se pudo leer entera. Las respuestas de cuadros llevan las imágenes en base64
 * (unos 2 MiB por revisión), así que se lee por páginas: si una pesa demasiado se sigue de uno en uno y después vuelve a crecer. Los
 * mensajes de la IA se descartan al leerlos.
 */
async function personMessages(
  connection: Connection,
  directory: string,
  session: string,
  fetchImpl: typeof fetch
): Promise<EngineMessage[] | null> {
  const people: EngineMessage[] = []
  const signal = AbortSignal.timeout(30_000)
  const cursors = new Set<string>()
  let before: string | undefined
  let limit = PAGE
  let total = 0
  for (;;) {
    const url = new URL(`${connection.baseUrl}/session/${session}/message`)
    url.search = `directory=${encodeURIComponent(directory)}`
    url.searchParams.set('limit', String(limit))
    if (before) url.searchParams.set('before', before)
    const res = await fetchImpl(url.href, { headers: { authorization: connection.authorization }, redirect: 'error', signal })
    if (!res.ok) {
      await res.body?.cancel()
      return null
    }
    const reader = res.body?.getReader()
    if (!reader) return null
    const chunks: Uint8Array[] = []
    let size = 0
    let oversized = false
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      size += next.value.byteLength
      total += next.value.byteLength
      // Un solo mensaje puede pesar más que una página normal: en ese caso rige el límite global, que incluye los reintentos.
      if ((limit > 1 && size > PAGE_BYTES) || total > TOTAL_BYTES) {
        await reader.cancel()
        oversized = true
        break
      }
      chunks.push(next.value)
    }
    if (total > TOTAL_BYTES) return null
    if (oversized) {
      limit = 1
      continue
    }
    const items: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!Array.isArray(items) || items.length > limit) return null
    people.push(...items.filter((m: EngineMessage) => m?.info?.role === 'user' && m.info.sessionID === session))
    const next = res.headers.get('x-next-cursor')
    if (!next) return people
    if (next.length > 1024 || cursors.has(next) || cursors.size >= 5000) return null
    cursors.add(next)
    before = next
    limit = Math.min(PAGE, limit * 2)
  }
}

/** Identidad del pedido comprobada contra el motor, nunca elegida por la IA. Un fallo impide reemplazar salidas. */
export async function videoRequest(
  connection: Connection,
  directory: string,
  session: string,
  fetchImpl: typeof fetch = fetch
): Promise<string | null> {
  if (!/^ses_[A-Za-z0-9]+$/.test(session)) return null
  try {
    const messages = await personMessages(connection, directory, session, fetchImpl)
    if (!messages) return null
    const users = messages
      .flatMap((m) => {
        const info = m?.info
        if (
          !info ||
          typeof info.id !== 'string' ||
          !/^msg_[A-Za-z0-9]+$/.test(info.id) ||
          typeof info.time?.created !== 'number' ||
          !Number.isFinite(info.time.created)
        )
          return []
        const parts = partesHumanas(m.parts)
        // Los motores antiguos podían devolver solo la cabecera. Sirve de identidad, nunca de contenido.
        if (m.parts !== undefined && !parts.length) return []
        return [{ id: info.id, created: info.time.created, parts }]
      })
      .sort((a, b) => a.created - b.created || a.id.localeCompare(b.id))
    const request = users.at(-1)?.id
    if (request) {
      const parts = users.flatMap((m) => m.parts)
      const instructions = boundedText(parts.filter((p) => p.type === 'text'))
      const text = boundedText(parts)
      if (evidence.size >= 256) evidence.delete(evidence.keys().next().value!)
      const latest = users
        .at(-1)!
        .parts.filter((p) => p.type === 'text')
        .map((p) => p.text)
        .join('\n')
        .slice(0, 8192)
      evidence.set(session, { request, text, instructions, latest })
    } else evidence.delete(session)
    return request ?? null
  } catch {
    return null
  }
}

/** Solo adjuntos de mensajes humanos de la sesión activa. Jamás interpreta rutas del modelo como acceso a disco. */
export async function videoAttachment(
  connection: Connection,
  directory: string,
  session: string,
  origin: string,
  kind: 'photo' | 'audio',
  fetchImpl: typeof fetch = fetch
): Promise<Buffer | null> {
  if (!/^ses_[A-Za-z0-9]+$/.test(session) || !origin || origin.length > 400) return null
  try {
    const messages = await personMessages(connection, directory, session, fetchImpl)
    if (!messages) return null
    const matches: Buffer[] = []
    for (const msg of messages) {
      if (!Array.isArray(msg.parts)) continue
      for (const part of partesHumanas(msg.parts)) {
        if (part?.type !== 'file' || (part.id !== origin && part.filename !== origin) || typeof part.url !== 'string') continue
        const match = /^data:(image\/(?:png|jpeg|webp|gif)|audio\/(?:mpeg|mp3|mp4|m4a|wav|x-wav|aac));base64,([A-Za-z0-9+/]*={0,2})$/.exec(
          part.url
        )
        if (!match || !match[1].startsWith(kind === 'photo' ? 'image/' : 'audio/')) continue
        const bytes = Buffer.from(match[2], 'base64')
        if (bytes.length <= 32 * 1024 * 1024) matches.push(bytes)
      }
    }
    // Un nombre repetido con contenido distinto es ambiguo: usar el id de la parte.
    return matches.length && matches.every((b) => b.equals(matches[0])) ? matches[0] : null
  } catch {
    return null
  }
}

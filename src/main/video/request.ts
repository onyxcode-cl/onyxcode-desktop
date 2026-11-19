// Evidencia leída de mensajes humanos. El ID mantiene su contrato para detectar cambios de pedido.
const evidence = new Map<string, { request: string; text: string; instructions: string }>()
export function videoEvidence(session: string, request: string): string | undefined {
  const entry = evidence.get(session)
  return entry?.request === request ? entry.text : undefined
}

export function videoInstructions(session: string, request: string): string | undefined {
  const entry = evidence.get(session)
  return entry?.request === request ? entry.instructions : undefined
}

/** Identidad del pedido comprobada contra el motor, nunca elegida por la IA. Un fallo impide reemplazar salidas. */
export async function videoRequest(
  connection: { baseUrl: string; authorization: string },
  directory: string,
  session: string,
  fetchImpl: typeof fetch = fetch
): Promise<string | null> {
  if (!/^ses_[A-Za-z0-9]+$/.test(session)) return null
  try {
    // Las respuestas de cuadros incluyen imágenes base64. Un turno de Overdrive supera
    // fácilmente 2 MiB aunque el pedido humano sea corto: leer por páginas, no truncarlo.
    const messages: Array<{
      info?: { id?: string; role?: string; sessionID?: string; time?: { created?: number } }
      parts?: { type?: string; text?: string; synthetic?: boolean; ignored?: boolean; url?: string }[]
    }> = []
    const signal = AbortSignal.timeout(15000)
    let before: string | undefined,
      limit = 100,
      total = 0
    const cursors = new Set<string>()
    for (let page = 0; page < 128; page++) {
      const url = new URL(`${connection.baseUrl}/session/${session}/message`)
      url.search = `directory=${encodeURIComponent(directory)}`
      url.searchParams.set('limit', String(limit))
      if (before) url.searchParams.set('before', before)
      const res = await fetchImpl(url.href, {
        headers: { authorization: connection.authorization },
        redirect: 'error',
        signal
      })
      if (!res.ok) {
        await res.body?.cancel()
        return null
      }
      const reader = res.body?.getReader()
      if (!reader) return null
      const chunks: Uint8Array[] = []
      let size = 0,
        oversized = false
      for (;;) {
        const next = await reader.read()
        if (next.done) break
        size += next.value.byteLength
        total += next.value.byteLength
        if (size > 2 * 1024 * 1024 || total > 32 * 1024 * 1024) {
          await reader.cancel()
          oversized = true
          break
        }
        chunks.push(next.value)
      }
      if (total > 32 * 1024 * 1024) return null
      if (oversized) {
        if (limit === 1) return null
        limit = Math.max(1, Math.floor(limit / 2))
        continue
      }
      const items: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if (!Array.isArray(items)) return null
      messages.push(...items)
      const next = res.headers.get('x-next-cursor')
      if (!next) break
      if (next.length > 1024 || cursors.has(next) || messages.length >= 1000 || page === 127) return null
      cursors.add(next)
      before = next
    }
    const users = messages
      .map((m) => m?.info)
      .filter(
        (m) =>
          m?.role === 'user' &&
          m.sessionID === session &&
          typeof m.id === 'string' &&
          /^msg_[A-Za-z0-9]+$/.test(m.id) &&
          typeof m.time?.created === 'number' &&
          Number.isFinite(m.time.created)
      )
      .sort((a, b) => b!.time!.created! - a!.time!.created! || b!.id!.localeCompare(a!.id!))
    const request = users[0]?.id
    if (request) {
      const humanMessages = messages
        .filter((m) => m?.info?.role === 'user' && m.info?.sessionID === session)
        .sort((a, b) => (a.info?.time?.created ?? 0) - (b.info?.time?.created ?? 0))
      const instructions = humanMessages
        .flatMap((m) => (Array.isArray(m.parts) ? m.parts : []))
        .filter((p) => p?.type === 'text' && !p.synthetic && !p.ignored && typeof p.text === 'string')
        .map((p) => p.text!)
        .join('\n')
        .slice(0, 1024 * 1024)
      const text = humanMessages
        .filter((m) => m?.info?.role === 'user' && m.info?.sessionID === session)
        .flatMap((m) => (Array.isArray(m.parts) ? m.parts : []))
        .flatMap((p) => {
          if (p?.type === 'text' && !p.synthetic && !p.ignored && typeof p.text === 'string') return [p.text]
          if (p?.type === 'file' && typeof p.url === 'string') {
            const data = /^data:(?:text\/[a-z.+-]+|application\/(?:json|csv));base64,([A-Za-z0-9+/]*={0,2})$/.exec(p.url)
            if (data) return [Buffer.from(data[1], 'base64').toString('utf8')]
          }
          return []
        })
        .join('\n')
        .slice(0, 1024 * 1024)
      if (evidence.size >= 256) evidence.delete(evidence.keys().next().value!)
      evidence.set(session, { request, text, instructions })
    }
    return request ?? null
  } catch {
    return null
  }
}

/** Solo adjuntos de mensajes humanos de la sesión activa. Jamás interpreta rutas del modelo como acceso a disco. */
export async function videoAttachment(
  connection: { baseUrl: string; authorization: string },
  directory: string,
  session: string,
  origin: string,
  kind: 'photo' | 'audio',
  fetchImpl: typeof fetch = fetch
): Promise<Buffer | null> {
  if (!/^ses_[A-Za-z0-9]+$/.test(session) || !origin || origin.length > 400) return null
  try {
    const response = await fetchImpl(
      `${connection.baseUrl}/session/${session}/message?directory=${encodeURIComponent(directory)}&limit=100`,
      {
        headers: { authorization: connection.authorization },
        redirect: 'error',
        signal: AbortSignal.timeout(5000)
      }
    )
    if (!response.ok) {
      await response.body?.cancel()
      return null
    }
    const reader = response.body?.getReader()
    if (!reader) return null
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      size += next.value.length
      if (size > 48 * 1024 * 1024) {
        await reader.cancel()
        return null
      }
      chunks.push(next.value)
    }
    const messages: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!Array.isArray(messages)) return null
    const matches: Buffer[] = []
    for (const msg of messages) {
      if (msg?.info?.role !== 'user' || msg.info.sessionID !== session || !Array.isArray(msg.parts)) continue
      for (const part of msg.parts) {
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

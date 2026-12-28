import { looksLikeInjection } from './injection-patterns'

/** Identificadores públicos. Los modos antiguos solo se leen para migrar sesiones. */
export const approvalModes = ['manual', 'auto', 'bypass'] as const
export type ApprovalMode = (typeof approvalModes)[number]

interface RoutineModeFields {
  mode: 'chat' | 'tasks' | 'code'
  approvalMode?: ApprovalMode
  fullAccess?: boolean
}

/**
 * Lo que hace de verdad una rutina. Sin modo guardado (anteriores al selector), Chat y Code corren sin preguntar, como siempre; Overdrive
 * sigue sus reglas y pregunta el resto. En Overdrive «Acceso completo» es solo el acceso al equipo, con su propio consentimiento.
 */
export function routineApprovalMode(r: RoutineModeFields): ApprovalMode {
  if (r.mode !== 'tasks') return r.approvalMode ?? 'bypass'
  return r.fullAccess === true ? 'bypass' : r.approvalMode === 'auto' ? 'auto' : 'manual'
}

/**
 * Modo con el que se guarda una rutina cuando quien la envía no eligió ninguno: nueva, «Aprobar por mí»; ya guardada, el que tenía. Nunca
 * abre más de lo que había: al cambiar de lugar de trabajo o perder el acceso al equipo queda en «Solicitar aprobación».
 */
export function savedRoutineApproval(
  input: RoutineModeFields,
  prev: RoutineModeFields | null | undefined,
  autoAllowed = true
): ApprovalMode | undefined {
  if (input.approvalMode) return input.approvalMode
  if (input.mode === 'tasks' && input.fullAccess === true) return prev ? undefined : 'bypass'
  if (!prev) return autoAllowed ? 'auto' : 'manual'
  if (prev.mode !== input.mode || prev.fullAccess === true) return 'manual'
  return prev.approvalMode
}

const sensitiveWords =
  /password|token|secret|contrase[ñn]a|api.?key|bearer|private.?key|\b(?:pin|clave|otp|passcode|passwd|credencial|credential)\b|(?:c[oó]digo|code).*\d{4}|\d{4}.*(?:c[oó]digo|code)/i
/** Prefijos de claves conocidas. Se buscan también con los separadores quitados: partir la clave no la esconde. */
const keyPrefix =
  /A(?:KIA|GPA|ROA|IDA)[A-Z0-9]{12}|ASIA(?=[A-Z]*\d)[A-Z0-9]{16}|AIza[\w-]{20}|gh[pousr]_?[A-Za-z0-9]{20}|glpat|xox[abprs]-|sk-(?:ant|proj)/
/** Subdominios corrientes. Cualquier otro solo pasa si es una única palabra: el nombre del servidor también puede llevar datos. */
const commonSubdomain =
  /^(?:www\d?|m|[a-z]{2}|amp|api|app|blog|cloud|community|dev|developers?|doc|docs|documentation|forum|foro|help|ayuda|learn|news|noticias|shop|support|soporte|tienda|wiki)$/

const count = (text: string, pattern: RegExp): number => text.match(pattern)?.length ?? 0

/** Cifras que no son un año ni una fecha. Un documento, un teléfono o una tarjeta suman siete o más aunque vengan separados. */
function looseDigits(text: string): number {
  let dates = 0
  const rest = text.replace(
    /(?<!\d)(?:(?:19|20)\d{2}[/-]\d{1,2}(?:[/-]\d{1,2})?|\d{1,2}[/-]\d{1,2}[/-](?:19|20)\d{2}|(?:19|20)\d{2})(?!\d)/g,
    (date) => (++dates > 3 ? date : ' ')
  )
  return count(rest, /\d/g)
}

/** Un trozo que por sí solo parece una clave: muy largo, letras y cifras entrelazadas o mayúsculas repartidas. */
function looksLikeKey(token: string): boolean {
  const mixed = /\d/.test(token) && /\p{L}/u.test(token)
  return (
    token.length >= 24 ||
    (mixed && token.length >= 16) ||
    (token.length >= 8 && count(token, /\d(?=\p{L})|\p{L}(?=\d)/gu) >= 3) ||
    count(token, /\p{Ll}(?=\p{Lu})/gu) >= 3
  )
}

/** Trozos que un título corriente no lleva: `a1b2`, `K7MD`, `QzRt`. Uno puede ser una marca o un modelo; dos ya no. */
function isOpaque(token: string): boolean {
  if (/\d/.test(token) && /[a-z]/i.test(token)) return !/^(?:[a-z]{1,15}\d{1,4}[a-z]?|\d{1,4}[a-z]{1,6})$/i.test(token)
  return /^[A-Z]{4,}$/.test(token) || /[a-z][A-Z]/.test(token)
}

function carriesData(text: string, url: boolean): boolean {
  const tokens = text.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  if (looseDigits(text) >= 7 || keyPrefix.test(text) || keyPrefix.test(tokens.join('')) || tokens.some(looksLikeKey)) return true
  if (tokens.filter((token) => /\d/.test(token) && /\p{L}/u.test(token)).length >= 4) return true
  if (!url) return false // En una búsqueda las siglas y las marcas son corrientes.
  // En una dirección no lo son dos trozos opacos ni una clave repartida en muchos tramos cortos.
  const short = text.split('/').filter((part) => /[a-z]/i.test(part) && part.length <= 5)
  return tokens.filter(isOpaque).length >= 2 || short.length >= (short.some((part) => /\d/.test(part)) ? 5 : 7)
}

function plainHost(hostname: string): boolean {
  const labels = hostname.toLowerCase().split('.')
  const suffix =
    labels.length > 2 && /^[a-z]{2}$/.test(labels.at(-1)!) && /^(?:com|co|org|net|gob|gov|gub|edu|ac|mil)$/.test(labels.at(-2)!)
  const extra = labels.slice(0, suffix ? -3 : -2).filter((label) => !commonSubdomain.test(label))
  return extra.length <= 1 && extra.every((label) => /^[a-z]{1,14}$/.test(label) && !/[^aeiouy]{6}/.test(label))
}

/** Solo lecturas públicas simples. Si no podemos clasificar el destino, o puede llevar datos de la persona, pide revisión. */
export function isRoutineWebRequest(permission: string, patterns: readonly string[]): boolean {
  if (!Array.isArray(patterns) || patterns.length !== 1) return false
  const text = patterns[0]
  if (
    typeof text !== 'string' ||
    !text.trim() ||
    text.length > 200 ||
    /[\r\n]/.test(text) ||
    looksLikeInjection(text) ||
    sensitiveWords.test(text)
  )
    return false
  if (permission === 'websearch') {
    // «/» solo entre cifras (fechas): una ruta o una dirección dentro de la búsqueda se revisa.
    const plain = /^(?:[\p{L}\p{N}\p{M} ,.;:¿?¡!+()'"’“”«»%°&-]|(?<=\d)\/(?=\d))+$/u.test(text)
    return plain && !carriesData(text, false)
  }
  if (permission !== 'webfetch' || !/^https:\/\/[a-z0-9.-]+(?:\/[a-z0-9_./-]*)?$/i.test(text)) return false
  try {
    const { hostname, pathname } = new URL(text)
    return (
      /^(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/i.test(hostname) &&
      !/(?:^|\.)(?:localhost|local|lan|internal|intranet|home|corp|invalid|test|onion|nip\.io|sslip\.io)$/i.test(hostname) &&
      !/\b(?:logout|delete|remove|reset|revoke|confirm|unsubscribe|activate)\b/i.test(pathname) &&
      plainHost(hostname) &&
      !carriesData(hostname, false) &&
      !carriesData(pathname, true)
    )
  } catch {
    return false
  }
}

interface SeenMessage {
  info: { role: string }
  parts: readonly unknown[]
}

function addressesIn(text: string): string[] {
  return (text.match(/https?:\/\/[^\s<>"'`|\\]+/gi) ?? [])
    .flatMap((raw) => raw.split(/\]\(/))
    .map((raw) => {
      let url = raw
      // Signos de la frase o del Markdown que rodean la dirección. Un paréntesis que se abrió dentro es parte de ella.
      while (/[.,;:!?\]}*_»”’]$/.test(url) || (url.endsWith(')') && count(url, /\(/g) < count(url, /\)/g))) url = url.slice(0, -1)
      return url
    })
}

function sameAddress(a: string, b: string): boolean {
  try {
    return new URL(a).href === new URL(b).href
  } catch {
    return false
  }
}

/**
 * ¿Esta dirección exacta ya estaba en la conversación, escrita por la persona o en el resultado de una búsqueda web? Quien la compuso no
 * fue entonces el modelo, que podría meter en ella datos del proyecto. Lo que la búsqueda repite de su propia consulta no cuenta.
 */
export function isSeenAddress(url: string, messages: readonly SeenMessage[] | undefined): boolean {
  return (messages ?? []).some(({ info, parts }) =>
    parts.some((raw) => {
      const part = raw as {
        type?: string
        text?: unknown
        synthetic?: boolean
        ignored?: boolean
        tool?: string
        state?: { status?: string; output?: unknown; input?: Record<string, unknown> }
      }
      if (part.type === 'text' && info.role === 'user')
        return !part.synthetic && !part.ignored && typeof part.text === 'string' && addressesIn(part.text).some((a) => sameAddress(a, url))
      if (part.type !== 'tool' || part.tool !== 'websearch' || part.state?.status !== 'completed') return false
      const { output, input } = part.state
      return (
        typeof output === 'string' &&
        addressesIn(output).some((a) => sameAddress(a, url)) &&
        !JSON.stringify(input ?? {})
          .toLowerCase()
          .includes(
            url
              .toLowerCase()
              .replace(/^https?:\/\//, '')
              .replace(/\/$/, '')
          )
      )
    })
  )
}

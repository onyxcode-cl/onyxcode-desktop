/**
 * Errores hacia el celular (HTTP, IPC y eventos): solo campos permitidos. El motor cita el archivo de configuración entero cuando está mal
 * escrito, y los errores del proveedor llevan cabeceras, direcciones y cuerpos con datos de la cuenta.
 *
 * Se conserva lo que la app usa para actuar: nombre, motivo, identificadores, estado y un texto para la persona.
 */
import { homedir } from 'node:os'
import { FOLDER_NOT_TRUSTED } from '@shared/engine/errors'
import { t } from '@shared/i18n'
import { GENERATED_PROVIDER_TARGETS } from '@shared/provider-targets.generated'
import { maskSecretPatterns } from '@shared/redact-patterns'

const MAX_TEXT = 1_000
/** El texto cita la configuración, o es un error suyo envuelto en otro. */
const CITES_CONFIG = /JSONC Input|\bConfig[A-Z]\w*Error\b|\{(?:file|env):/
/** De un texto con forma de datos solo salen las señales con las que `friendlyError` clasifica el fallo. */
const SIGNALS =
  /FreeUsageLimitError|free usage (?:exceeded|limit (?:reached|exceeded))|rate.?limit|quota|insufficient|too many requests|usage[ _-]*limit|unauthorized|invalid[ _]api[ _]key|service unavailable|temporarily unavailable|model is overloaded|bad gateway/gi
const PUBLIC_ORIGINS = new Set(Object.values(GENERATED_PROVIDER_TARGETS).map((t) => t.origin))

const WORD = /^[A-Za-z][A-Za-z0-9_-]{0,59}$/
const ID = /^[A-Za-z0-9_.:@/-]{1,200}$/
const SHAPES: Record<string, RegExp> = {
  name: WORD,
  _tag: WORD,
  motivo: WORD,
  kind: WORD,
  reason: WORD,
  field: WORD,
  lazunox_respaldo: WORD,
  ref: /^err_[A-Za-z0-9]{1,20}$/,
  sessionID: ID,
  messageID: ID,
  requestID: ID,
  providerID: ID,
  modelID: ID,
  lazunox_respaldo_modelos: /^[A-Za-z0-9_.:@/, -]{1,300}$/,
  'retry-after': /^\d{1,9}$/
}
const NESTED = new Set(['data', 'error', 'action', 'metadata', 'responseHeaders'])

const asRecord = (v: unknown): Record<string, unknown> | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null
const signals = (text: string): string => [...new Set(text.match(SIGNALS) ?? [])].join(' ')

function publicAddress(raw: string): string {
  try {
    const u = new URL(raw)
    return PUBLIC_ORIGINS.has(u.origin) && !u.username && !u.password ? u.origin + u.pathname : '…'
  } catch {
    return '…'
  }
}

/** Texto para la persona, sin configuración, pila, carpeta personal, direcciones propias ni credenciales. Vacío si no queda nada. */
export function publicErrorText(v: unknown): string {
  if (typeof v !== 'string' || CITES_CONFIG.test(v)) return ''
  const text = v.split(/\n\s+at /)[0]!.trim()
  if (/^[[{]/.test(text)) return signals(text)
  const plain = text
    .replace(/\bhttps?:\/\/[^\s"'<>)]+/gi, publicAddress)
    .split(homedir())
    .join('~')
  return maskSecretPatterns(plain).slice(0, MAX_TEXT)
}

function fields(o: Record<string, unknown>, depth: number): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, x] of Object.entries(o)) {
    const shape = Object.hasOwn(SHAPES, k.toLowerCase()) ? SHAPES[k.toLowerCase()] : Object.hasOwn(SHAPES, k) ? SHAPES[k] : undefined
    if (shape) {
      if (typeof x === 'string' && shape.test(x)) out[k] = x
    } else if (k === 'message') {
      const text = publicErrorText(x)
      if (text) out[k] = text
    } else if (k === 'responseBody') {
      const text = typeof x === 'string' ? signals(x) : ''
      if (text) out[k] = text
    } else if (k === 'statusCode' || k === 'isRetryable') {
      if (typeof x === 'number' || typeof x === 'boolean') out[k] = x
    } else if (NESTED.has(k) && depth < 3) {
      const inner = asRecord(x)
      const kept = inner && fields(inner, depth + 1)
      if (kept && Object.keys(kept).length > 0) out[k] = kept
    }
  }
  return out
}

/** Cuerpo de error público. Nunca vacío: la app muestra el nombre si no hay texto. */
export function publicError(v: unknown): Record<string, unknown> {
  const o = asRecord(v)
  if (o?.error === FOLDER_NOT_TRUSTED) return { error: FOLDER_NOT_TRUSTED }
  // De un error de configuración, solo el nombre: cualquier otro campo puede citar el archivo.
  for (const k of ['name', '_tag']) if (typeof o?.[k] === 'string' && /^Config\w{0,59}$/.test(o[k])) return { [k]: o[k] }
  const out = o ? fields(o, 0) : {}
  return Object.keys(out).length > 0 ? out : { name: 'UnknownError' }
}

/**
 * Limpia los errores que viajan dentro de una respuesta correcta o de un evento: `error` de un mensaje o de una parte, y el texto de un
 * reintento. No toca el contenido de la conversación.
 */
export function cleanErrors(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(cleanErrors)
  const o = asRecord(v)
  if (!o) return v
  const out = { ...o }
  if (asRecord(o.error)) out.error = publicError(o.error)
  if (o.type === 'retry' && typeof o.message === 'string') out.message = publicErrorText(o.message)
  for (const k of ['info', 'part', 'parts', 'status']) if (typeof o[k] === 'object' && o[k] !== null) out[k] = cleanErrors(o[k])
  return out
}

/** Como `publicErrorText`, para un campo que la interfaz muestra tal cual: nunca vacío, y lo que cita la configuración sale explicado. */
export function publicErrorSentence(text: string, fallback: string = t('common.error.unknown')): string {
  return publicErrorText(text) || (CITES_CONFIG.test(text) ? t('errors.config.message') : fallback)
}

type Clean = (o: Record<string, unknown>) => Record<string, unknown>
const field =
  (key: string, read: (v: string) => string = (v) => v): Clean =>
  (o) => {
    const v = o[key]
    return typeof v === 'string' && v ? { ...o, [key]: read(v) } : o
  }
const each = (v: unknown, clean: Clean): unknown => {
  if (Array.isArray(v)) return v.map((x) => each(x, clean))
  const o = asRecord(v)
  return o ? clean(o) : v
}
/** Las líneas de la pila se quitan una a una: la app añade al final qué no se hizo por falta de permiso. */
const run = field('error', (v) => publicErrorSentence(v.replace(/\n\s+at .*/g, '')))
const routine: Clean = (o) => (asRecord(o.lastResult) ? { ...o, lastResult: each(o.lastResult, run) } : o)
/** Tras la primera línea van las últimas del registro del motor. */
const server = field('error', (v) => (CITES_CONFIG.test(v) ? publicErrorSentence(v) : publicErrorSentence(v.split('\n')[0]!)))
const failed: Clean = (o) => (Array.isArray(o.failed) ? { ...o, failed: each(o.failed, field('reason', publicErrorSentence)) } : o)

/** Contratos IPC y eventos cuyo resultado correcto declara un error que viene del motor o del sistema. */
const RESULT_ERRORS: Record<string, Clean> = {
  'opencode:status': server,
  'tasks:server': server,
  'routines:runNow': run,
  'routines:run': run,
  'routines:history': run,
  'routines:inbox:list': run,
  'routines:inbox': run,
  'routines:list': routine,
  'routines:save': routine,
  'routines:toggle': routine,
  'routines:changed': routine,
  'git:discard': failed,
  'git:discardUndo': failed,
  'tasks:restore:apply': failed
}

/** Limpia solo el error declarado de esos contratos. Cualquier otro canal, y el resto del resultado, pasa igual. */
export function cleanResultErrors(channel: string, data: unknown): unknown {
  const clean = Object.hasOwn(RESULT_ERRORS, channel) ? RESULT_ERRORS[channel] : undefined
  return clean ? each(data, clean) : data
}

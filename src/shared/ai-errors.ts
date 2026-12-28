/**
 * Errores de la IA en español claro: clasifica lo que devuelve OpenCode (errores de sesión del SDK,
 * `Error`, cadenas) y separa el mensaje para personas del detalle técnico (que va plegado y redactado).
 * Sin React ni IPC: se prueba con `ai-errors.test.ts`.
 */

import { isBareConfigError } from './engine/errors'
import { t as tr } from './i18n'
import { es } from './i18n/es'
import { maskSecretPatterns } from './redact-patterns'

export type FriendlyErrorKind =
  'no-ai' | 'model-not-found' | 'auth' | 'network' | 'quota' | 'context' | 'unavailable' | 'free-price' | 'unknown'

export type FriendlyErrorAction = 'connect' | 'retry' | 'compact'

export interface FriendlyError {
  kind: FriendlyErrorKind
  title: string
  message: string
  /** Texto técnico para «Ver detalle» (redactado y recortado); `null` si el mensaje ya es el original. */
  detail: string | null
  /**
   * Salida que ofrece la interfaz: `connect` = «Conectar una IA», `retry` = «Reintentar» (fallo que puede ser pasajero),
   * `compact` = «Compactar» (la conversación no cabe en el contexto del modelo).
   */
  action: FriendlyErrorAction | null
}

export interface FriendlyErrorOptions {
  /** Nombres visibles por id de proveedor (salen de `Provider.name` en tiempo de ejecución). */
  providerNames?: Record<string, string>
  /** Proveedor implicado cuando el error no lo indica. */
  providerID?: string
}

/** Versión en español (mensaje de la excepción); la interfaz usa `noAiTitle()` / `noAiBody()` en el idioma activo. */
export const NO_AI_TITLE = es['errors.noAi.title']
export const NO_AI_BODY = es['errors.noAi.body']
export const noAiTitle = (): string => tr('errors.noAi.title')
export const noAiBody = (): string => tr('errors.noAi.body')

/** Se lanza al intentar enviar sin ninguna IA conectada. */
export class NoAiError extends Error {
  constructor() {
    super(NO_AI_BODY)
    this.name = 'NoAiError'
  }
}
export const NO_AI_ERROR = new NoAiError()

const DETAIL_MAX = 2000

/** Sustituye por «…» lo que parece una clave o un token (mismos patrones que el redactor de Diagnóstico). */
export function redactSecrets(text: string): string {
  return maskSecretPatterns(text)
}

interface Normalized {
  name: string
  message: string
  statusCode: number | null
  responseBody: string | null
  providerID: string | null
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null
}

/** Solo se muestra la duración en minutos. Nunca se copian cabeceras a la interfaz. */
function retryAfterMinutes(headers: unknown): number | undefined {
  if (!headers || typeof headers !== 'object') return
  const value = Object.entries(headers).find(([key]) => key.toLowerCase() === 'retry-after')?.[1]
  if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) return
  const seconds = Number(value)
  return Number.isSafeInteger(seconds) && seconds > 0 ? Math.ceil(seconds / 60) : undefined
}

function normalize(err: unknown): Normalized {
  const n: Normalized = { name: '', message: '', statusCode: null, responseBody: null, providerID: null }
  if (typeof err === 'string') {
    n.message = err
    return n
  }
  if (err instanceof Error) {
    n.name = err.name
    n.message = err.message
    return n
  }
  if (err && typeof err === 'object') {
    const o = err as { name?: unknown; message?: unknown; data?: unknown }
    n.name = str(o.name) ?? ''
    const d = o.data && typeof o.data === 'object' ? (o.data as Record<string, unknown>) : {}
    n.message = str(d.message) ?? str(o.message) ?? ''
    if (typeof d.statusCode === 'number') n.statusCode = d.statusCode
    n.responseBody = str(d.responseBody)
    n.providerID = str(d.providerID)
  }
  return n
}

function buildDetail(n: Normalized): string {
  const lines: string[] = []
  if (n.name) lines.push(n.name)
  if (n.message) lines.push(n.message)
  if (n.statusCode !== null) lines.push(`statusCode: ${n.statusCode}`)
  if (n.responseBody) lines.push(n.responseBody)
  return redactSecrets(lines.join('\n')).slice(0, DETAIL_MAX)
}

const NETWORK_RE = /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET|EAI_AGAIN|fetch failed|socket hang up/i
const QUOTA_RE = /rate.?limit|quota|insufficient|credit|too many requests|usage[ _-]*limit|FreeUsageLimit/i
const FREE_QUOTA_RE = /\b(?:FreeUsageLimitError|free usage (?:exceeded|limit (?:reached|exceeded)))\b\.?/i
const AUTH_RE =
  /unauthorized|invalid api key|invalid_api_key|token refresh failed|oauth callback timeout|login cancell?ed|failed to initiate device authorization/i
/** El servicio del modelo (no tu conexión) no responde: típico de modelos gratuitos caídos o saturados. Sin depender del proveedor. */
const UNAVAILABLE_RE =
  /upstream request failed|endpoint is unavailable|service unavailable|temporarily unavailable|model is overloaded|bad gateway|gateway time-?out/i

const NOT_FOUND_RE = /ProviderModelNotFoundError|Model not found:/

interface QuotaHint {
  action?: { reason?: unknown }
  /** El motor (motor-respaldo) marca aquí si probó el respaldo (`lazunox_respaldo`: `agotado` | `sin-candidatos`) y con qué modelos. */
  metadata?: { lazunox_respaldo?: unknown; lazunox_respaldo_modelos?: unknown }
  responseHeaders?: unknown
  responseBody?: unknown
  statusCode?: unknown
}

/** El SDK puede enviar la señal en `data` o directamente en el estado de reintento. */
function freeQuotaNotice(err: unknown, text: string): FriendlyError | null {
  const raw = err as (QuotaHint & { data?: QuotaHint }) | null
  const hint = raw?.data ?? raw
  const reason = hint?.action?.reason ?? raw?.action?.reason
  if (hint?.statusCode === 402 || reason === 'account_rate_limit' || AUTH_RE.test(text)) return null
  const signal = FREE_QUOTA_RE.exec(text) ?? FREE_QUOTA_RE.exec(str(hint?.responseBody) ?? '')
  if (reason !== 'free_tier_limit' && !signal) return null
  const minutes = retryAfterMinutes(hint?.responseHeaders ?? raw?.responseHeaders)
  const wait = minutes ? tr('errors.freeQuota.wait', { minutes }) : tr('errors.freeQuota.unknownWait')
  return {
    kind: 'quota',
    title: tr('errors.freeQuota.title'),
    message: `${wait} ${fallbackOutcome(hint?.metadata ?? raw?.metadata)}`,
    // El detalle de cuota se abre por defecto. Conserva solo la señal reconocida, sin enlaces, datos de cuenta ni publicidad.
    detail: signal?.[0] ?? null,
    action: 'retry'
  }
}

/** Qué pasó con el respaldo, según lo que dijo el motor; sin marca (motor antiguo, respaldo apagado o fallo a mitad de respuesta), lo general. */
function fallbackOutcome(meta: QuotaHint['metadata']): string {
  const state = meta?.lazunox_respaldo
  const models = typeof meta?.lazunox_respaldo_modelos === 'string' ? meta.lazunox_respaldo_modelos.slice(0, 300) : ''
  if (state === 'agotado' && models) return tr('errors.freeQuota.fallbackTried', { models: modelNames(models) })
  if (state === 'sin-candidatos') return tr('errors.freeQuota.fallbackNone')
  return tr('errors.freeQuota.options')
}

/** `opencode/a, opencode/b` → `a, b` (el servicio preinstalado no se nombra, como en la nota de respaldo). */
function modelNames(list: string): string {
  return list
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x) => (x.startsWith('opencode/') ? x.slice('opencode/'.length) : x))
    .join(', ')
}

/**
 * Fallos del sistema de archivos o de lectura que el motor deja pasar crudos (`EPERM: operation not permitted, open '/ruta'`,
 * `Unexpected token < in JSON…`). Se reconocen por patrón, sin depender de la herramienta ni del conector que los produjo:
 * lo que ve la persona es qué pasó y qué puede hacer; el texto original queda en «Ver detalle».
 */
const SYSTEM_ERRORS: ReadonlyArray<{ re: RegExp; key: 'permission' | 'missing' | 'noSpace' | 'busy' | 'exists' | 'unreadable' }> = [
  { re: /\b(EPERM|EACCES)\b|operation not permitted|permission denied|sandbox.{0,20}deny/i, key: 'permission' },
  { re: /\b(ENOENT|ENOTDIR)\b|no such file or directory/i, key: 'missing' },
  { re: /\bENOSPC\b|no space left on device|disk quota exceeded/i, key: 'noSpace' },
  { re: /\b(EBUSY|EMFILE|ENFILE|EAGAIN)\b|resource busy|too many open files/i, key: 'busy' },
  { re: /\b(EEXIST|ENOTEMPTY)\b|file already exists|directory not empty/i, key: 'exists' },
  { re: /unexpected token .{0,40}JSON|JSON\.parse|is not valid JSON|unexpected end of (JSON|data)/i, key: 'unreadable' }
]

/** Texto llano para un fallo crudo del sistema (`EPERM…`, `ENOENT…`), o `null` si el texto no es de ese tipo. */
export function humanizeSystemError(text: string): string | null {
  const hit = SYSTEM_ERRORS.find((e) => e.re.test(text))
  return hit ? tr(`errors.system.${hit.key}`) : null
}

/**
 * «Solo gratis»: el motor (`ProviderCostNotFreeError`, que llega como `UnknownError` con texto en español) o la comprobación previa de
 * la app no enviaron la solicitud. Se reconoce por nombre o frase para explicarlo en el idioma activo.
 */
const FREE_PRICE_ERRORS = [
  { key: 'errors.freeGuard.stale', re: /no pudo actualizar las tarifas|could not update (?:the )?prices/i },
  { key: 'errors.freeGuard.unverified', re: /ProviderCostNotFreeError|no pudo verificar que el modelo siga siendo gratuito/i },
  { key: 'errors.freeGuard.unverified', re: /could not verify that the model is still free/i },
  { key: 'errors.freePrice', re: new RegExp(es['errors.freePrice'].split('.')[0]) },
  // Frase inglesa literal, vigilada por `ai-errors.test.ts`: importar `i18n/en` aquí mete todo el inglés en el arranque del celular.
  { key: 'errors.freePrice', re: /We could not confirm that this model is still free/ }
] as const

/** Explicación del bloqueo de «solo gratis» en el idioma activo, o `null` si el texto es de otro fallo. */
export function freePriceMessage(text: string): string | null {
  const hit = FREE_PRICE_ERRORS.find((e) => e.re.test(text))
  return hit ? tr(hit.key) : null
}

/** Una sola línea, sin rastro de pila y sin prefijo `XxxError:` ⇒ es un mensaje propio, se muestra tal cual. */
function isPlainMessage(text: string): boolean {
  const t = text.trim()
  if (!t || t.includes('\n')) return false
  if (/^\s*at\s/.test(t) || /\bat\s+\S+\s*\(/.test(t) || /\$bunfs/.test(t)) return false
  return !/^\w*Error:/.test(t)
}

export function friendlyError(err: unknown, opts: FriendlyErrorOptions = {}): FriendlyError {
  const n = normalize(err)
  const text = `${n.name} ${n.message}`
  const detail = buildDetail(n) || null
  const providerLabel = (id: string | null): string => {
    const key = id ?? opts.providerID ?? null
    return (key && opts.providerNames?.[key]) || key || tr('errors.yourAi')
  }

  if (/texto-repetido|La respuesta se detuvo porque estaba repitiendo lo mismo sin avanzar/.test(text)) {
    return { kind: 'unknown', title: tr('errors.loop.title'), message: tr('errors.loop.message'), detail: null, action: null }
  }
  if (n.name === 'NoAiError') {
    return { kind: 'no-ai', title: noAiTitle(), message: noAiBody(), detail: null, action: 'connect' }
  }
  if (isBareConfigError(err)) {
    return { kind: 'unknown', title: tr('errors.config.title'), message: tr('errors.config.message'), detail, action: 'retry' }
  }
  if (n.name === 'ContextOverflowError') {
    return {
      kind: 'context',
      title: tr('errors.context.title'),
      message: tr('errors.context.message'),
      detail,
      action: 'compact'
    }
  }
  if (NOT_FOUND_RE.test(text)) {
    const id = /Model not found:\s*(\S+?)\.?(?:\s|$)/.exec(n.message)?.[1] ?? tr('errors.modelNotFound.fallbackId')
    return {
      kind: 'model-not-found',
      title: tr('errors.modelNotFound.title'),
      message: tr('errors.modelNotFound.message', { id }),
      detail,
      action: 'connect'
    }
  }
  const freePrice = freePriceMessage(text)
  if (freePrice) return { kind: 'free-price', title: tr('errors.freeGuard.title'), message: freePrice, detail: null, action: 'retry' }
  const authFailure = (): FriendlyError => ({
    kind: 'auth',
    title: tr('errors.auth.title'),
    message: tr('errors.auth.message', { provider: providerLabel(n.providerID) }),
    detail,
    action: 'connect'
  })
  if (n.name === 'ProviderAuthError' || n.statusCode === 401 || n.statusCode === 403) return authFailure()
  const free = freeQuotaNotice(err, text)
  if (free) return free
  if (n.statusCode === 402 || n.statusCode === 429 || QUOTA_RE.test(text)) {
    return {
      kind: 'quota',
      title: tr('errors.quota.title'),
      message: tr('errors.quota.message'),
      detail,
      action: 'retry'
    }
  }
  if (AUTH_RE.test(text)) return authFailure()
  if (NETWORK_RE.test(text)) {
    return {
      kind: 'network',
      title: tr('errors.network.title'),
      message: tr('errors.network.message'),
      detail,
      action: 'retry'
    }
  }
  if (n.statusCode === 502 || n.statusCode === 503 || n.statusCode === 504 || UNAVAILABLE_RE.test(text)) {
    return {
      kind: 'unavailable',
      title: tr('errors.unavailable.title'),
      message: tr('errors.unavailable.message'),
      detail,
      action: 'retry'
    }
  }
  if (n.statusCode === null) {
    const sys = SYSTEM_ERRORS.find((e) => e.re.test(text))
    if (sys) {
      return {
        kind: 'unknown',
        title: tr('errors.unknown.title'),
        message: tr(`errors.system.${sys.key}`),
        detail,
        action: 'retry'
      }
    }
  }
  if (n.statusCode === null && !n.responseBody && isPlainMessage(n.message)) {
    return { kind: 'unknown', title: tr('errors.unknown.title'), message: redactSecrets(n.message.trim()), detail: null, action: 'retry' }
  }
  return { kind: 'unknown', title: tr('errors.unknown.title'), message: tr('errors.unknown.message'), detail, action: 'retry' }
}

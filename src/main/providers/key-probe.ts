/**
 * «Probar clave»: comprueba en main la clave YA guardada de un proveedor con una petición GET gratuita
 * (listado de modelos o información de la clave), sin generar tokens.
 *
 * - La clave se lee de `auth.json` aquí y solo sale hacia el host del proveedor: no cruza el IPC ni vuelve al
 *   renderer. Del cuerpo de la respuesta solo se usa el código HTTP (ni siquiera se lee).
 * - Solo se envía si el motor confirma que ese proveedor va a su dirección oficial (`confirmedDestination`). Con una propia, varias o
 *   ninguna confirmada no se envía nada (→ `destination`). El resultado no dice cuál es la dirección.
 * - `fetch` es inyectable (en la app, `net.fetch`); `redirect: 'manual'` para que la clave no siga a otro host.
 * - Los errores se construyen a mano: nunca se reenvía un `Error` ajeno (podría llevar cabeceras o URL con claves).
 * - No importa `electron`: todo entra por `KeyProbeDeps`.
 *
 * Cada entrada de `PROBES` se verificó con curl y una clave inválida (debe responder 401/400, no 200).
 * NO están: `opencode` y `opencode-go` (su listado de modelos es público: daría un falso «funciona»), ni
 * proveedores sin endpoint gratuito (→ `unsupported`).
 */
import { readFileSync } from 'node:fs'
import { appAuthFile } from '../opencode/data-dir'
import type { KeyTestResult, KeyTestStatus } from '@shared/key-test'
import { GENERATED_PROVIDER_TARGETS } from '@shared/provider-targets.generated'

export const KEY_PROBE_TIMEOUT_MS = 10_000
export const KEY_PROBE_MIN_INTERVAL_MS = 5_000

interface ProbeDef {
  url: string
  headers: (key: string) => Record<string, string>
  /** Códigos HTTP que este proveedor usa para «clave no válida» además de 401. */
  invalidStatuses?: readonly number[]
}

const bearer = (key: string): Record<string, string> => ({ authorization: `Bearer ${key}` })

/** Por id de proveedor de OpenCode (el id de models.dev). Todos GET gratuitos y autenticados. */
export const PROBES: Readonly<Record<string, ProbeDef>> = {
  anthropic: {
    url: 'https://api.anthropic.com/v1/models',
    headers: (key) => ({ 'x-api-key': key, 'anthropic-version': '2023-06-01' })
  },
  openai: { url: 'https://api.openai.com/v1/models', headers: bearer },
  // La clave de Google va SIEMPRE en cabecera: en la URL quedaría en registros y mensajes de error.
  google: {
    url: 'https://generativelanguage.googleapis.com/v1beta/models',
    headers: (key) => ({ 'x-goog-api-key': key }),
    invalidStatuses: [400]
  },
  // /api/v1/models de OpenRouter es público; /api/v1/key exige la clave.
  openrouter: { url: 'https://openrouter.ai/api/v1/key', headers: bearer },
  groq: { url: 'https://api.groq.com/openai/v1/models', headers: bearer },
  mistral: { url: 'https://api.mistral.ai/v1/models', headers: bearer },
  deepseek: { url: 'https://api.deepseek.com/models', headers: bearer },
  xai: { url: 'https://api.x.ai/v1/models', headers: bearer, invalidStatuses: [400] }
}

/** Su listado de modelos es público: responde 200 sin clave y daría un falso «funciona». */
const PUBLIC_LISTING: ReadonlySet<string> = new Set(['opencode', 'opencode-go'])

/** Lo que hace falta de `GET /provider` para saber adónde manda el motor las peticiones de un proveedor. No sale de main. */
export interface ProviderMeta {
  source: unknown
  baseURL: unknown
  models: { url: unknown; npm: unknown }[]
}

const asRecord = (v: unknown): Record<string, unknown> | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null

/** Recorta la respuesta de `GET /provider`. `null` = el proveedor no está o la respuesta no tiene la forma esperada. */
export function providerMetaFrom(body: unknown, providerID: string): ProviderMeta | null {
  const all = asRecord(body)?.all
  const p = Array.isArray(all) ? asRecord(all.find((x) => asRecord(x)?.id === providerID)) : null
  if (!p) return null
  return {
    source: p.source,
    baseURL: asRecord(p.options)?.baseURL,
    models: Object.values(asRecord(p.models) ?? {}).map((m) => {
      const api = asRecord(asRecord(m)?.api)
      return { url: api?.url, npm: api?.npm }
    })
  }
}

const COMPATIBLE = '@ai-sdk/openai-compatible'
/** Paquetes cuyo destino sin configurar es el oficial del proveedor. Con cualquier otro, una dirección vacía no dice adónde va. */
const NATIVE_SDK: Readonly<Record<string, string>> = {
  anthropic: '@ai-sdk/anthropic',
  openai: '@ai-sdk/openai',
  google: '@ai-sdk/google',
  groq: '@ai-sdk/groq',
  mistral: '@ai-sdk/mistral',
  xai: '@ai-sdk/xai'
}
/** Paquetes que respetan la dirección que les da el motor. Uno propio puede mandar la clave a cualquier sitio. */
const KNOWN_SDK = /^(?:@ai-sdk\/[\w.-]+|@openrouter\/ai-sdk-provider)$/
/** `custom` = el motor muestra el catálogo sin haber aplicado la configuración de la persona. */
const LOADED_SOURCES: readonly unknown[] = ['api', 'config', 'env']

/**
 * Dirección oficial del proveedor si TODO lo que declara el motor apunta a ella; si no, `null` y la clave no se envía. El nombre del
 * proveedor no basta: `groq` puede ir al servidor de la persona. El motor puede dar la dirección propia o solo `personalizado`.
 */
export function confirmedDestination(providerID: string, meta: ProviderMeta | null): string | null {
  if (!meta || !Object.hasOwn(GENERATED_PROVIDER_TARGETS, providerID)) return null
  const target = GENERATED_PROVIDER_TARGETS[providerID]!
  const official = target.origin + target.pathPrefix
  const unset = (v: unknown): boolean => v === undefined || v === ''
  const isOfficial = (v: unknown): boolean => v === official || v === `${official}/`
  if (!LOADED_SOURCES.includes(meta.source) || meta.models.length === 0) return null
  if (!unset(meta.baseURL) && !isOfficial(meta.baseURL)) return null
  const native = Object.hasOwn(NATIVE_SDK, providerID) ? NATIVE_SDK[providerID] : undefined
  const ok = meta.models.every(({ url, npm }) => {
    if (typeof npm !== 'string' || !KNOWN_SDK.test(npm)) return false
    return unset(url) ? isOfficial(meta.baseURL) || npm === native : isOfficial(url)
  })
  return ok ? official : null
}

/** Qué hay guardado en `auth.json` para un proveedor. La clave solo existe dentro de main. */
export type StoredCredential = { kind: 'api'; key: string } | { kind: 'oauth' } | { kind: 'none' }

export function readStoredCredential(userData: string, providerID: string): StoredCredential {
  try {
    const raw = JSON.parse(readFileSync(appAuthFile(userData), 'utf8')) as unknown
    if (!raw || typeof raw !== 'object') return { kind: 'none' }
    const entry = (raw as Record<string, unknown>)[providerID]
    if (!entry || typeof entry !== 'object') return { kind: 'none' }
    const e = entry as Record<string, unknown>
    if (e.type === 'api' && typeof e.key === 'string' && e.key.length > 0) return { kind: 'api', key: e.key }
    if (e.type === 'oauth' || e.type === 'wellknown') return { kind: 'oauth' }
  } catch {
    /* sin archivo o ilegible: no hay clave */
  }
  return { kind: 'none' }
}

export interface ProbeResponse {
  status: number
  body?: { cancel?: () => Promise<void> | void } | null
}

export interface KeyProbeDeps {
  userData: string
  fetch: (
    url: string,
    init: { method: 'GET'; headers: Record<string, string>; redirect: 'manual'; signal: AbortSignal }
  ) => Promise<ProbeResponse>
  isOnline: () => boolean
  now: () => number
  /** Lo que declara el motor sobre el destino del proveedor (null = no disponible: no se envía nada). */
  providerMeta: (providerID: string) => Promise<ProviderMeta | null>
  /** Solo pruebas E2E: origen `http://127.0.0.1:<puerto>` que sustituye al del proveedor (ver `resolveE2eKeyProbeBase`). */
  baseOverride?: string | null
  timeoutMs?: number
  minIntervalMs?: number
}

/** Hay otra prueba en curso del mismo proveedor o se hizo una hace menos de 5 s. */
export class KeyProbeBusyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'KeyProbeBusyError'
  }
}

export interface E2eProbeEnvInput {
  isPackaged: boolean
  env: Record<string, string | undefined>
}

/** Origen de pruebas, o null (siempre null empaquetada o si no es exactamente `http://127.0.0.1:<puerto>`). */
export function resolveE2eKeyProbeBase(i: E2eProbeEnvInput): string | null {
  const base = !i.isPackaged ? i.env.LAZUNOX_E2E_KEY_PROBE_BASE : undefined
  return base && /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(base) ? base : null
}

/** Familias de errores de red: Node/undici (`ENOTFOUND`…) y Chromium (`net::ERR_…`). */
const NETWORK_CODE_RE =
  /\b(ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ETIMEDOUT|EPIPE|UND_ERR_[A-Z_]+|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_[A-Z_]+|ERR_TIMED_OUT|ERR_NETWORK_[A-Z_]+|ERR_ADDRESS_[A-Z_]+|ERR_PROXY_[A-Z_]+|ERR_TUNNEL_[A-Z_]+|ERR_CERT_[A-Z_]+|ERR_SSL_[A-Z_]+|ERR_FAILED|ERR_EMPTY_RESPONSE)\b/

/** Texto interno para clasificar (nunca se devuelve ni se registra). */
function errorFingerprint(err: unknown): string {
  const parts: string[] = []
  let cur: unknown = err
  for (let depth = 0; depth < 4 && cur && typeof cur === 'object'; depth++) {
    const o = cur as { code?: unknown; message?: unknown; cause?: unknown }
    if (typeof o.code === 'string') parts.push(o.code)
    if (typeof o.message === 'string') parts.push(o.message.slice(0, 300))
    cur = o.cause
  }
  return parts.join(' ')
}

function isAbort(err: unknown): boolean {
  const name = err && typeof err === 'object' ? (err as { name?: unknown }).name : undefined
  return name === 'AbortError' || name === 'TimeoutError'
}

/** HTTP → estado. 2xx ok; 401 inválida; 403; 402; 429; 408/504 timeout; 5xx/529 proveedor caído; resto inesperado. */
export function classifyHttp(status: number, invalidStatuses: readonly number[] = []): KeyTestStatus {
  if (status >= 200 && status < 300) return 'ok'
  if (status === 401 || invalidStatuses.includes(status)) return 'invalid'
  if (status === 403) return 'forbidden'
  if (status === 402) return 'no-credit'
  if (status === 429) return 'rate-limited'
  if (status === 408 || status === 504) return 'timeout'
  if (status >= 500 && status <= 599) return 'provider-down'
  return 'unexpected'
}

/** Cabeceras HTTP no admiten CR/LF ni caracteres fuera de latin1: la clave no se puede ni enviar. */
const SENDABLE_KEY_RE = /^[\x21-\x7e]+$/

export class KeyProber {
  private readonly inFlight = new Set<string>()
  private readonly lastStart = new Map<string, number>()

  constructor(private readonly deps: KeyProbeDeps) {}

  async test(providerID: string): Promise<KeyTestResult> {
    const { deps } = this
    const done = (status: KeyTestStatus, httpStatus: number | null = null, latencyMs: number | null = null): KeyTestResult => ({
      providerID,
      status,
      httpStatus,
      latencyMs,
      checkedAt: deps.now()
    })

    if (this.inFlight.has(providerID)) throw new KeyProbeBusyError('Ya hay una prueba en curso para este proveedor.')
    const minInterval = deps.minIntervalMs ?? KEY_PROBE_MIN_INTERVAL_MS
    const last = this.lastStart.get(providerID)
    if (last !== undefined && deps.now() - last < minInterval)
      throw new KeyProbeBusyError('Espera unos segundos antes de volver a probar este proveedor.')
    this.inFlight.add(providerID)
    this.lastStart.set(providerID, deps.now())
    try {
      const cred = readStoredCredential(deps.userData, providerID)
      if (cred.kind === 'none') return done('not-stored')
      if (cred.kind === 'oauth') return done('oauth')

      if (PUBLIC_LISTING.has(providerID)) return done('unsupported')
      const known = Object.hasOwn(PROBES, providerID) ? PROBES[providerID] : undefined
      const meta = await deps.providerMeta(providerID).catch(() => null)
      if (!known && meta && meta.models[0]?.npm !== COMPATIBLE) return done('unsupported')
      const official = confirmedDestination(providerID, meta)
      if (!official) return done('destination')
      const probe: ProbeDef = known ?? { url: `${official}/models`, headers: bearer }

      if (!SENDABLE_KEY_RE.test(cred.key)) return done('invalid')

      let url = probe.url
      if (deps.baseOverride) url = deps.baseOverride + new URL(probe.url).pathname

      const ctl = new AbortController()
      const timer = setTimeout(() => ctl.abort(), deps.timeoutMs ?? KEY_PROBE_TIMEOUT_MS)
      const t0 = deps.now()
      try {
        const res = await deps.fetch(url, { method: 'GET', headers: probe.headers(cred.key), redirect: 'manual', signal: ctl.signal })
        const latency = Math.max(0, deps.now() - t0)
        // El cuerpo no se lee: se cancela para liberar la conexión.
        try {
          await res.body?.cancel?.()
        } catch {
          /* da igual */
        }
        return done(classifyHttp(res.status, probe.invalidStatuses), res.status, latency)
      } catch (err) {
        if (ctl.signal.aborted || isAbort(err)) return done('timeout')
        // Sin conexión del sistema → offline; red conocida caída con internet → unreachable; otro fallo → unexpected.
        if (!deps.isOnline()) return done('offline')
        return done(NETWORK_CODE_RE.test(errorFingerprint(err)) ? 'unreachable' : 'unexpected')
      } finally {
        clearTimeout(timer)
      }
    } finally {
      this.inFlight.delete(providerID)
    }
  }
}

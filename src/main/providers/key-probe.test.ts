import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GENERATED_PROVIDER_TARGETS } from '@shared/provider-targets.generated'
import { appAuthFile } from '../opencode/data-dir'
import {
  PROBES,
  KeyProbeBusyError,
  KeyProber,
  classifyHttp,
  confirmedDestination,
  providerMetaFrom,
  resolveE2eKeyProbeBase,
  type KeyProbeDeps,
  type ProviderMeta,
  type ProbeResponse
} from './key-probe'

let userData = ''
beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'key-probe-'))
})
afterEach(() => rmSync(userData, { recursive: true, force: true }))

function seedAuth(auth: Record<string, unknown>): void {
  mkdirSync(join(appAuthFile(userData), '..'), { recursive: true })
  writeFileSync(appAuthFile(userData), JSON.stringify(auth))
}

const COMPATIBLE = '@ai-sdk/openai-compatible'
/** Lo que declara el motor real para cada proveedor sin configuración propia (paquete y dirección del catálogo). */
const CATALOG: Record<string, [npm: string, url: string]> = {
  anthropic: ['@ai-sdk/anthropic', ''],
  openai: ['@ai-sdk/openai', ''],
  google: ['@ai-sdk/google', ''],
  openrouter: ['@openrouter/ai-sdk-provider', 'https://openrouter.ai/api/v1'],
  groq: ['@ai-sdk/groq', ''],
  mistral: ['@ai-sdk/mistral', ''],
  deepseek: [COMPATIBLE, 'https://api.deepseek.com'],
  xai: ['@ai-sdk/xai', ''],
  chutes: [COMPATIBLE, 'https://llm.chutes.ai/v1']
}
const official = (id: string, over: Partial<ProviderMeta> = {}): ProviderMeta | null => {
  const c = CATALOG[id]
  return c ? { source: 'api', baseURL: undefined, models: [{ npm: c[0], url: c[1] }], ...over } : null
}

type FetchArgs = Parameters<KeyProbeDeps['fetch']>
function make(fetchImpl: (...a: FetchArgs) => Promise<ProbeResponse>, extra: Partial<KeyProbeDeps> = {}) {
  const calls: FetchArgs[] = []
  let t = 1000
  const prober = new KeyProber({
    userData,
    fetch: (...a) => {
      calls.push(a)
      return fetchImpl(...a)
    },
    isOnline: () => true,
    now: () => (t += 7),
    minIntervalMs: 0,
    providerMeta: async (id) => official(id),
    ...extra
  })
  return { prober, calls }
}
const respond = (status: number) => async (): Promise<ProbeResponse> => ({ status })

describe('classifyHttp', () => {
  it.each([
    [200, 'ok'],
    [204, 'ok'],
    [401, 'invalid'],
    [403, 'forbidden'],
    [402, 'no-credit'],
    [429, 'rate-limited'],
    [408, 'timeout'],
    [504, 'timeout'],
    [500, 'provider-down'],
    [502, 'provider-down'],
    [529, 'provider-down'],
    [301, 'unexpected'],
    [404, 'unexpected'],
    [418, 'unexpected'],
    [0, 'unexpected']
  ])('HTTP %i → %s', (code, expected) => {
    expect(classifyHttp(code)).toBe(expected)
  })
  it('un 400 solo es «inválida» si el proveedor lo declara', () => {
    expect(classifyHttp(400)).toBe('unexpected')
    expect(classifyHttp(400, [400])).toBe('invalid')
  })
})

describe('KeyProber', () => {
  it('ok: GET con redirect manual, sin cuerpo y con la clave en cabecera', async () => {
    seedAuth({ openai: { type: 'api', key: 'sk-test-abc123' } })
    const { prober, calls } = make(respond(200))
    const r = await prober.test('openai')
    expect(r).toMatchObject({ providerID: 'openai', status: 'ok', httpStatus: 200 })
    expect(r.latencyMs).toBeGreaterThanOrEqual(0)
    expect(calls).toHaveLength(1)
    const [url, init] = calls[0]
    expect(url).toBe('https://api.openai.com/v1/models')
    expect(init.method).toBe('GET')
    expect(init.redirect).toBe('manual')
    expect(init.headers.authorization).toBe('Bearer sk-test-abc123')
  })

  it('anthropic usa x-api-key y la versión de la API', async () => {
    seedAuth({ anthropic: { type: 'api', key: 'sk-ant-zzz' } })
    const { prober, calls } = make(respond(200))
    await prober.test('anthropic')
    expect(calls[0][1].headers).toEqual({ 'x-api-key': 'sk-ant-zzz', 'anthropic-version': '2023-06-01' })
  })

  it('la clave de Google va en cabecera y NUNCA en la URL', async () => {
    seedAuth({ google: { type: 'api', key: 'AIzaSyFAKEKEY1234567890' } })
    const { prober, calls } = make(respond(200))
    await prober.test('google')
    const [url, init] = calls[0]
    expect(url).not.toContain('AIza')
    expect(url).not.toContain('key=')
    expect(init.headers['x-goog-api-key']).toBe('AIzaSyFAKEKEY1234567890')
  })

  it('matriz de estados HTTP', async () => {
    seedAuth({ openai: { type: 'api', key: 'sk-x1234567' }, google: { type: 'api', key: 'AIzaxxxx' } })
    const matrix: [string, number, string][] = [
      ['openai', 401, 'invalid'],
      ['openai', 403, 'forbidden'],
      ['openai', 402, 'no-credit'],
      ['openai', 429, 'rate-limited'],
      ['openai', 504, 'timeout'],
      ['openai', 503, 'provider-down'],
      ['openai', 302, 'unexpected'],
      ['openai', 404, 'unexpected'],
      ['google', 400, 'invalid']
    ]
    for (const [id, code, expected] of matrix) {
      const { prober } = make(respond(code))
      expect((await prober.test(id)).status, `${id} ${code}`).toBe(expected)
    }
  })

  it('errores de red de Node y de Chromium: offline sin conexión, unreachable con ella', async () => {
    seedAuth({ openai: { type: 'api', key: 'sk-x1234567' } })
    const nodeErr = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('getaddrinfo'), { code: 'ENOTFOUND' }) })
    const errs: unknown[] = [
      nodeErr,
      Object.assign(new Error('x'), { code: 'ECONNREFUSED' }),
      Object.assign(new Error('x'), { code: 'EAI_AGAIN' }),
      new TypeError('net::ERR_INTERNET_DISCONNECTED'),
      new TypeError('net::ERR_NAME_NOT_RESOLVED'),
      new TypeError('net::ERR_CONNECTION_REFUSED'),
      new TypeError('net::ERR_TIMED_OUT'),
      new TypeError('net::ERR_PROXY_CONNECTION_FAILED'),
      new TypeError('net::ERR_CERT_AUTHORITY_INVALID')
    ]
    for (const e of errs) {
      const online = make(() => Promise.reject(e))
      expect((await online.prober.test('openai')).status, String(e)).toBe('unreachable')
      const off = make(() => Promise.reject(e), { isOnline: () => false })
      expect((await off.prober.test('openai')).status, String(e)).toBe('offline')
    }
    expect((await make(() => Promise.reject(new Error('algo raro'))).prober.test('openai')).status).toBe('unexpected')
  })

  it('timeout: aborta la petición que no responde', async () => {
    seedAuth({ openai: { type: 'api', key: 'sk-x1234567' } })
    const { prober } = make(
      (_url, init) => new Promise((_res, rej) => init.signal.addEventListener('abort', () => rej(new DOMException('abort', 'AbortError')))),
      { timeoutMs: 20 }
    )
    expect((await prober.test('openai')).status).toBe('timeout')
  })

  it('not-stored, oauth y unsupported no hacen ninguna petición', async () => {
    seedAuth({ anthropic: { type: 'oauth', access: 'a', refresh: 'b', expires: 1 }, 'opencode-go': { type: 'api', key: 'sk-go-123456' } })
    const { prober, calls } = make(respond(200))
    expect((await prober.test('openai')).status).toBe('not-stored')
    expect((await prober.test('anthropic')).status).toBe('oauth')
    // opencode-go: su listado es público, daría un falso «funciona».
    expect((await prober.test('opencode-go')).status).toBe('unsupported')
    expect(calls).toHaveLength(0)
    expect(PROBES['opencode-go']).toBeUndefined()
    expect(PROBES.opencode).toBeUndefined()
  })

  it('sin auth.json: not-stored', async () => {
    const { prober } = make(respond(200))
    expect((await prober.test('openai')).status).toBe('not-stored')
  })

  it('una clave con saltos de línea ni se envía', async () => {
    seedAuth({ openai: { type: 'api', key: 'sk-abc\r\nX-Evil: 1' } })
    const { prober, calls } = make(respond(200))
    expect((await prober.test('openai')).status).toBe('invalid')
    expect(calls).toHaveLength(0)
  })

  it('genérico: openai-compatible con destino oficial → GET {oficial}/models con Bearer', async () => {
    seedAuth({ chutes: { type: 'api', key: 'chutes-key-123456' } })
    const { prober, calls } = make(respond(200))
    expect((await prober.test('chutes')).status).toBe('ok')
    expect(calls[0][0]).toBe('https://llm.chutes.ai/v1/models')
    expect(calls[0][1].headers.authorization).toBe('Bearer chutes-key-123456')
  })

  it('un intento por proveedor a la vez y 5 s mínimos entre pruebas', async () => {
    seedAuth({ openai: { type: 'api', key: 'sk-x1234567' }, groq: { type: 'api', key: 'gsk_x1234567' } })
    let release: (r: ProbeResponse) => void = () => undefined
    let sent = 0
    // Antes de enviar se consulta el destino al motor.
    const answer = async (n: number): Promise<void> => {
      await vi.waitFor(() => expect(sent).toBe(n))
      release({ status: 200 })
    }
    let now = 1000
    const prober = new KeyProber({
      userData,
      fetch: () => {
        sent++
        return new Promise((res) => (release = res))
      },
      isOnline: () => true,
      now: () => now,
      providerMeta: async (id) => official(id)
    })
    const first = prober.test('openai')
    await expect(prober.test('openai')).rejects.toBeInstanceOf(KeyProbeBusyError)
    await answer(1)
    await first
    now += 4000
    await expect(prober.test('openai')).rejects.toBeInstanceOf(KeyProbeBusyError)
    now += 1500
    const again = prober.test('openai')
    await answer(2)
    expect((await again).status).toBe('ok')
    // Otro proveedor no se ve afectado.
    const other = prober.test('groq')
    await answer(3)
    expect((await other).status).toBe('ok')
  })

  it('baseOverride (solo E2E) sustituye el origen y conserva la ruta', async () => {
    seedAuth({ openai: { type: 'api', key: 'sk-x1234567' } })
    const { prober, calls } = make(respond(200), { baseOverride: 'http://127.0.0.1:4444' })
    await prober.test('openai')
    expect(calls[0][0]).toBe('http://127.0.0.1:4444/v1/models')
  })

  it('propiedad: con claves aleatorias, ni el resultado ni console.* contienen la clave', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined))
    try {
      for (let i = 0; i < 60; i++) {
        const key = `sk-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`
        seedAuth({ openai: { type: 'api', key }, google: { type: 'api', key: `AIza${key}` } })
        const codes = [200, 401, 403, 429, 503]
        for (const id of ['openai', 'google']) {
          const k = id === 'openai' ? key : `AIza${key}`
          const hostile = i % 2 === 0
          // El error ajeno lleva la clave a propósito: el resultado no puede arrastrarla.
          const { prober } = make(
            hostile
              ? () => Promise.reject(new TypeError(`net::ERR_FAILED https://x/?key=${k} Bearer ${k}`))
              : respond(codes[i % codes.length])
          )
          const r = await prober.test(id)
          expect(JSON.stringify(r)).not.toContain(k)
          expect(JSON.stringify(r)).not.toContain(key)
        }
      }
      for (const s of spies) expect(s).not.toHaveBeenCalled()
    } finally {
      for (const s of spies) s.mockRestore()
    }
  })
})

describe('F8-B558: la clave solo va al destino oficial confirmado', () => {
  const PRIVATE = 'https://interno.invalid/v1'
  const one = (npm: string, url: unknown): ProviderMeta['models'] => [{ npm, url }]

  it('los oficiales validados siguen funcionando, con dirección vacía o declarada', async () => {
    for (const [id, [npm]] of Object.entries(CATALOG)) {
      const target = GENERATED_PROVIDER_TARGETS[id]!
      const base = target.origin + target.pathPrefix
      seedAuth({ [id]: { type: 'api', key: 'FICTICIA-123' } })
      for (const meta of [
        official(id),
        official(id, { source: 'config' }),
        official(id, { baseURL: base }),
        official(id, { baseURL: '', models: one(npm, `${base}/`) })
      ]) {
        const { prober, calls } = make(respond(200), { providerMeta: async () => meta })
        expect((await prober.test(id)).status, id).toBe('ok')
        // La petición sale hacia el mismo destino que se confirmó.
        expect(calls[0][0].startsWith(`${base}/`), id).toBe(true)
      }
    }
    // Groq declara a la vez la dirección vacía de su paquete y la oficial completa.
    const groq = [...one('@ai-sdk/groq', ''), ...one('@ai-sdk/openai', 'https://api.groq.com/openai/v1')]
    expect(confirmedDestination('groq', official('groq', { models: groq }))).toBe('https://api.groq.com/openai/v1')
  })

  it('con destino propio, ambiguo o sin confirmar no se envía nada', async () => {
    for (const [id, [npm, url]] of Object.entries(CATALOG)) {
      const cases: Record<string, ProviderMeta | null> = {
        'dirección propia (motor anterior)': official(id, { baseURL: PRIVATE }),
        'dirección propia (motor nuevo)': official(id, { baseURL: 'personalizado' }),
        'dirección propia en los modelos': official(id, { models: one(npm, PRIVATE) }),
        'marca en los modelos': official(id, { models: one(npm, 'personalizado') }),
        'oficial arriba y propia en un modelo': official(id, { models: [...one(npm, url), ...one(npm, PRIVATE)] }),
        'dirección con otra forma': official(id, { baseURL: 7 }),
        'paquete propio': official(id, { models: one('file:///ficticio.js', url) }),
        'paquete propio (marca)': official(id, { models: one('personalizado', url) }),
        'dirección vacía con otro paquete': official(id, { models: one(COMPATIBLE, '') }),
        'configuración sin aplicar': official(id, { source: 'custom' }),
        'sin origen': official(id, { source: undefined }),
        'sin modelos': official(id, { models: [] }),
        'motor sin respuesta': null
      }
      seedAuth({ [id]: { type: 'api', key: 'FICTICIA-123' } })
      for (const [name, meta] of Object.entries(cases)) {
        const { prober, calls } = make(respond(200), { providerMeta: async () => meta })
        const r = await prober.test(id)
        // Sin sonda propia, un paquete que no es compatible con OpenAI no se puede probar en ningún caso.
        const noProbe = id === 'chutes' && (name.startsWith('paquete propio') || name === 'sin modelos')
        expect(r.status, `${id}: ${name}`).toBe(noProbe ? 'unsupported' : 'destination')
        expect(calls, `${id}: ${name}`).toHaveLength(0)
        expect(JSON.stringify(r)).not.toMatch(/interno|personalizado|https?:/)
      }
      const { prober, calls } = make(respond(200), { providerMeta: () => Promise.reject(new Error(PRIVATE)) })
      expect(JSON.stringify(await prober.test(id))).not.toContain('interno')
      expect(calls).toHaveLength(0)
    }
  })

  it('direcciones parecidas a la oficial no cuentan', () => {
    for (const url of [
      'http://api.groq.com/openai/v1',
      'https://api.groq.com/openai/v1/otra',
      'https://api.groq.com/openai',
      'https://api.groq.com:8443/openai/v1',
      'https://u:p@api.groq.com/openai/v1',
      'https://api.groq.com.interno.invalid/openai/v1',
      'https://api.groq.com/openai/v1?x=1',
      '${GROQ_URL}'
    ])
      expect(confirmedDestination('groq', official('groq', { baseURL: url })), url).toBeNull()
  })

  it('un proveedor propio, o uno del catálogo sin destino validado, no se prueba', async () => {
    seedAuth({ propio: { type: 'api', key: 'FICTICIA-123' }, constructor: { type: 'api', key: 'FICTICIA-123' } })
    const { prober, calls } = make(respond(200), {
      providerMeta: async () => ({ source: 'config', baseURL: undefined, models: one(COMPATIBLE, PRIVATE) })
    })
    expect((await prober.test('propio')).status).toBe('destination')
    expect((await prober.test('constructor')).status).toBe('destination')
    expect(calls).toHaveLength(0)
  })

  it('cada sonda propia apunta dentro del destino validado de su proveedor', () => {
    for (const [id, probe] of Object.entries(PROBES)) {
      const target = GENERATED_PROVIDER_TARGETS[id]!
      expect(probe.url.startsWith(`${target.origin}${target.pathPrefix}/`), id).toBe(true)
    }
  })

  it('de la respuesta del motor solo se toma lo que decide el destino', () => {
    const body = {
      all: [
        {
          id: 'groq',
          source: 'config',
          options: { baseURL: PRIVATE, apiKey: 'FICTICIA' },
          models: { a: { api: { id: 'a', url: '', npm: '@ai-sdk/groq' }, headers: { x: 'FICTICIA' } }, b: null }
        }
      ]
    }
    expect(providerMetaFrom(body, 'groq')).toEqual({
      source: 'config',
      baseURL: PRIVATE,
      models: [
        { url: '', npm: '@ai-sdk/groq' },
        { url: undefined, npm: undefined }
      ]
    })
    for (const bad of [null, 'x', {}, { all: {} }, { all: [null] }, body]) expect(providerMetaFrom(bad, 'otro')).toBeNull()
  })
})

describe('LAZUNOX_E2E_KEY_PROBE_BASE (solo pruebas)', () => {
  it('se honra sin empaquetar y solo con http://127.0.0.1:<puerto>', () => {
    const env = (v: string): Record<string, string> => ({ LAZUNOX_E2E_KEY_PROBE_BASE: v })
    expect(resolveE2eKeyProbeBase({ isPackaged: false, env: env('http://127.0.0.1:5555') })).toBe('http://127.0.0.1:5555')
    for (const bad of [
      'http://localhost:5555',
      'https://127.0.0.1:5555',
      'http://127.0.0.1',
      'http://127.0.0.1:5555/x',
      'http://evil.example:80',
      'http://127.0.0.1.evil.com:80'
    ])
      expect(resolveE2eKeyProbeBase({ isPackaged: false, env: env(bad) }), bad).toBeNull()
    expect(resolveE2eKeyProbeBase({ isPackaged: false, env: {} })).toBeNull()
  })
  it('empaquetada: se ignora siempre', () => {
    expect(resolveE2eKeyProbeBase({ isPackaged: true, env: { LAZUNOX_E2E_KEY_PROBE_BASE: 'http://127.0.0.1:5555' } })).toBeNull()
  })
  it('guardia estática: solo key-probe.ts la lee y lo hace bajo !isPackaged', () => {
    const root = resolve(__dirname, '..', '..')
    const hits: string[] = []
    const walk = (d: string): void => {
      for (const n of readdirSync(d)) {
        const f = join(d, n)
        if (statSync(f).isDirectory()) walk(f)
        else if (/\.(ts|tsx)$/.test(n) && !n.endsWith('.test.ts') && readFileSync(f, 'utf8').includes('LAZUNOX_E2E_KEY_PROBE_BASE'))
          hits.push(f)
      }
    }
    walk(root)
    expect(hits.map((h) => h.slice(root.length).replace(/\\/g, '/'))).toEqual(['/main/providers/key-probe.ts'])
    expect(readFileSync(hits[0], 'utf8')).toMatch(/const base = !i\.isPackaged \? i\.env\.LAZUNOX_E2E_KEY_PROBE_BASE : undefined/)
  })
})

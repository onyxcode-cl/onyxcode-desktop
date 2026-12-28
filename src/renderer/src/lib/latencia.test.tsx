// @vitest-environment jsdom
import type { ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MarcaVentana } from '@shared/latencia'

const call = vi.hoisted(() => vi.fn(() => Promise.resolve()))
vi.mock('./api', () => ({ call, api: {} }))

/** Lo que responde `config/providers`: el catálogo del motor, ya mezclado con la configuración de la persona. */
const proveedor = (id: string, modelos: string[], extra: object = {}, url = ''): object => ({
  id,
  source: 'api',
  options: {},
  models: Object.fromEntries(
    modelos.map((m) => [m, { id: m, providerID: id, api: { id: m, url }, headers: {}, release_date: '2026-01-01' }])
  ),
  ...extra
})
const OFICIALES = [
  proveedor('openai', ['gpt-5.5']),
  proveedor('xai', ['grok-5']),
  proveedor('opencode', ['iceman-free', 'glm-5-free'], { source: 'custom' }, 'https://opencode.ai/inference/openai/v1')
]
const conCatalogo = (providers: object[] = OFICIALES) => {
  const consulta = vi.fn(() => Promise.resolve({ data: { providers, default: {} } }))
  return { client: { config: { providers: consulta } } as never, directory: '/x', consulta }
}
const asentar = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

/** jsdom no maqueta: la geometría la pone cada prueba y `mirar()` entrega lo que entregaría el navegador en el siguiente cuadro. */
let geometria: (el: Element) => { alto: number; visto: number }
const observadores = new Set<{ cb: IntersectionObserverCallback; els: Set<Element> }>()
class Observador {
  private readonly yo: { cb: IntersectionObserverCallback; els: Set<Element> }
  constructor(cb: IntersectionObserverCallback) {
    observadores.add((this.yo = { cb, els: new Set() }))
  }
  observe(el: Element): void {
    this.yo.els.add(el)
  }
  disconnect(): void {
    this.yo.els.clear()
  }
}
const mirar = (): void => {
  for (const { cb, els } of observadores) {
    const entradas = [...els].map((target) => {
      const { alto, visto } = geometria(target)
      const caja = (height: number): object => ({ width: height ? 300 : 0, height })
      return { target, isIntersecting: visto > 0, intersectionRect: caja(visto), boundingClientRect: caja(alto) }
    })
    if (entradas.length) cb(entradas as never, null as never)
  }
}
let visibilidad: 'visible' | 'hidden' = 'visible'
const ventana = (estado: typeof visibilidad): void => {
  visibilidad = estado
  document.dispatchEvent(new Event('visibilitychange'))
}
const visibles = (hito = 'primer_visible'): MarcaVentana[] => marcas().filter((m) => m.hito === hito)

type Modulo = typeof import('./latencia') & {
  useRef: typeof import('react').useRef
  /** Monta un elemento y devuelve cómo volver a pintarlo. */
  render: (el: ReactElement) => (el: ReactElement | null) => void
}
/** La bandera se lee al cargar el módulo: cada caso lo carga de nuevo, con el mismo React que usa su prueba. */
const cargar = async (encendida: boolean): Promise<Modulo> => {
  vi.resetModules()
  ;(window as unknown as { lzxLatencia?: boolean }).lzxLatencia = encendida || undefined
  const m = await import('./latencia')
  const { act, useRef } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const render: Modulo['render'] = (el) => {
    const raiz = createRoot(document.body.appendChild(document.createElement('div')))
    const pintar = (x: ReactElement | null): void => act(() => raiz.render(x))
    pintar(el)
    return pintar
  }
  return { ...m, useRef, render }
}
const marcas = (): MarcaVentana[] => call.mock.calls.map((c) => (c as unknown as [string, MarcaVentana])[1])
const hitos = (): string[] => marcas().map((m) => m.hito)

const SES = 'ses_1'
const modelo = { providerID: 'openai', modelID: 'gpt-5.5' }
const ev = (type: string, properties: unknown): never => ({ id: '', type, properties }) as never
const usuario = (id = 'msg_u', created = Date.now()): never =>
  ev('message.updated', { info: { id, sessionID: SES, role: 'user', time: { created } } })
const asistente = (id = 'msg_a', parentID = 'msg_u', providerID = 'xai', modelID = 'grok-5'): never =>
  ev('message.updated', { info: { id, sessionID: SES, role: 'assistant', parentID, providerID, modelID, variant: 'low' } })
const parte = (type: string, messageID = 'msg_a', extra: object = {}): never =>
  ev('message.part.updated', { part: { id: `p_${type}`, sessionID: SES, messageID, type, text: '', ...extra } })
const delta = (type: string, messageID = 'msg_a'): never =>
  ev('message.part.delta', { sessionID: SES, messageID, partID: `p_${type}`, field: 'text', delta: 'secreto' })
const estado = (status: object): never => ev('session.status', { sessionID: SES, status })

beforeEach(() => {
  vi.unstubAllGlobals() // `src/test/setup.ts` sustituye `document` y `window` por dobles sin DOM
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('IntersectionObserver', Observador)
  call.mockClear()
  observadores.clear()
  document.body.replaceChildren()
  geometria = () => ({ alto: 40, visto: 40 })
  visibilidad = 'visible'
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibilidad })
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => {
    f()
    return 1
  })
  Element.prototype.getClientRects = () => [{}] as unknown as DOMRectList
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const HTTP_BIEN = { data: undefined, response: { status: 204 } }

describe('medición de latencia (ventana)', () => {
  it('apagada: no manda nada, no consulta el catálogo y devuelve el mismo envío', async () => {
    const m = await cargar(false)
    const enviar = (): void => undefined
    const respuesta = Promise.resolve(HTTP_BIEN)
    const catalogo = conCatalogo()
    expect(m.conClic(enviar, 'chat')).toBe(enviar)
    m.latenciaEnvio('chat', SES, modelo, null, catalogo)
    expect(m.latenciaAdmision(SES, respuesta)).toBe(respuesta)
    m.latenciaEvento(usuario())
    await asentar()
    expect(call).not.toHaveBeenCalled()
    expect(catalogo.consulta).not.toHaveBeenCalled()
    expect(observadores.size).toBe(0)
  })

  it('ordena los hitos y separa el acuse, lo pedido y lo que declara el motor', async () => {
    const m = await cargar(true)
    const catalogo = conCatalogo()
    await m.conClic(async () => {
      m.latenciaEnvio('chat', SES, modelo, 'high', catalogo)
      expect(catalogo.consulta).not.toHaveBeenCalled()
      await m.latenciaAdmision(SES, Promise.resolve(HTTP_BIEN))
    }, 'chat')()
    await asentar()
    expect(hitos().sort()).toEqual(['admision', 'clic', 'envio'])
    call.mockClear()
    for (const e of [
      usuario(),
      asistente(),
      parte('reasoning'),
      delta('reasoning'),
      parte('tool'),
      parte('tool'),
      asistente('msg_b'),
      parte('text', 'msg_b'),
      delta('text', 'msg_b'),
      delta('text', 'msg_b'),
      estado({ type: 'retry', attempt: 2, message: 'secreto', next: 1 }),
      estado({ type: 'idle' }),
      ev('session.idle', { sessionID: SES })
    ])
      m.latenciaEvento(e)
    await asentar()
    const todo = marcas()
    expect(hitos().filter((h) => h !== 'vuelta')).toEqual([
      'primer_razonamiento',
      'primera_herramienta',
      'primer_texto',
      'reintento',
      'fin'
    ])
    expect(todo.find((x) => x.hito === 'primer_texto')).toMatchObject({ n: 2 })
    expect(todo.filter((x) => x.hito === 'vuelta').map((x) => x.n)).toEqual([1, 2])
    expect(todo.find((x) => x.hito === 'vuelta')).toMatchObject({ proveedor: 'xai', modelo: 'grok-5', variante: 'low', distinto: true })
    expect(JSON.stringify(todo)).not.toContain('secreto')
  })

  it('un turno anterior que aún escribe no cuenta como respuesta del nuevo', async () => {
    const m = await cargar(true)
    m.latenciaEnvio('code', SES, modelo, null, conCatalogo())
    void m.latenciaAdmision(SES, Promise.resolve(HTTP_BIEN))
    m.latenciaEvento(usuario('msg_viejo', Date.now() - 60_000))
    m.latenciaEvento(asistente('msg_x', 'msg_viejo'))
    m.latenciaEvento(parte('text', 'msg_x', { text: 'hola' }))
    m.latenciaEvento(estado({ type: 'idle' }))
    await asentar()
    expect(hitos().sort()).toEqual(['admision', 'envio'])
  })
})

describe('envíos rechazados', () => {
  it('distingue el error HTTP y la caída de red del acuse aceptado, sin su texto', async () => {
    const m = await cargar(true)
    for (const [respuesta, motivo] of [
      [() => Promise.resolve({ error: { message: 'secreto' }, response: { status: 400 } }), 'http'],
      [() => Promise.resolve({ error: new TypeError('secreto') }), 'red'],
      [() => Promise.reject(new Error('secreto')), 'red']
    ] as const) {
      call.mockClear()
      m.latenciaEnvio('chat', SES, modelo, null, conCatalogo())
      await m.latenciaAdmision(SES, respuesta() as Promise<unknown>).catch(() => undefined)
      await asentar()
      expect(hitos()).not.toContain('admision')
      expect(marcas().filter((x) => x.hito === 'rechazo')).toEqual([expect.objectContaining({ motivo, sesion: SES })])
      expect(JSON.stringify(marcas())).not.toContain('secreto')
    }
  })

  it('una validación que falla antes de llegar al motor se cuenta aparte y su clic no pasa al siguiente', async () => {
    const m = await cargar(true)
    await expect(m.conClic(() => Promise.reject(new Error('secreto')), 'tasks')()).rejects.toThrow('secreto')
    await m.conClic(() => Promise.resolve(false), 'chat')()
    await asentar()
    expect(marcas()).toEqual([
      { hito: 'rechazo', modo: 'tasks', motivo: 'previo', t: expect.any(Number) },
      { hito: 'rechazo', modo: 'chat', motivo: 'previo', t: expect.any(Number) }
    ])
    call.mockClear()
    m.latenciaEnvio('tasks', SES, modelo, null, conCatalogo())
    await m.latenciaAdmision(SES, Promise.resolve(HTTP_BIEN))
    await asentar()
    expect(hitos()).not.toContain('clic')
  })

  it('un envío que quedó en cola no es un rechazo', async () => {
    const m = await cargar(true)
    await m.conClic(() => Promise.resolve(true), 'code')()
    await asentar()
    expect(call).not.toHaveBeenCalled()
  })
})

describe('modelo que responde', () => {
  it('el respaldo cambia el modelo del MISMO mensaje: se anota con su vuelta', async () => {
    const m = await cargar(true)
    m.latenciaEnvio('chat', SES, { providerID: 'opencode', modelID: 'iceman-free' }, null, conCatalogo())
    await m.latenciaAdmision(SES, Promise.resolve(HTTP_BIEN))
    m.latenciaEvento(usuario())
    m.latenciaEvento(asistente('msg_a', 'msg_u', 'opencode', 'iceman-free'))
    m.latenciaEvento(parte('text', 'msg_a', { text: 'hola' }))
    m.latenciaEvento(asistente('msg_a', 'msg_u', 'opencode', 'iceman-free'))
    m.latenciaEvento(asistente('msg_a', 'msg_u', 'opencode', 'glm-5-free'))
    m.latenciaEvento(asistente('msg_a', 'msg_u', 'opencode', 'glm-5-free'))
    await asentar()
    const vuelta = marcas().filter((x) => x.hito === 'vuelta')
    expect(vuelta).toHaveLength(1)
    expect(vuelta[0]).not.toHaveProperty('distinto')
    expect(marcas().filter((x) => x.hito === 'cambio_modelo')).toEqual([
      expect.objectContaining({ n: 1, proveedor: 'opencode', modelo: 'glm-5-free', distinto: true })
    ])
    expect(marcas().find((x) => x.hito === 'envio')).toMatchObject({ modelo: 'iceman-free' })
  })

  it('tras un cambio de modelo a mitad del trabajo sigue contando las vueltas del nuevo', async () => {
    const m = await cargar(true)
    m.latenciaEnvio('code', SES, modelo, null, conCatalogo())
    await m.latenciaAdmision(SES, Promise.resolve(HTTP_BIEN))
    m.latenciaEvento(usuario())
    m.latenciaEvento(asistente('msg_a', 'msg_u', 'openai', 'gpt-5.5'))
    m.latenciaEvento(usuario('msg_motor'))
    m.latenciaEvento(ev('session.modelo.cambiado', { sessionID: SES }))
    m.latenciaEvento(asistente('msg_b', 'msg_motor'))
    await asentar()
    expect(marcas().filter((x) => x.hito === 'vuelta')).toEqual([
      expect.objectContaining({ n: 1, modelo: 'gpt-5.5' }),
      expect.objectContaining({ n: 2, modelo: 'grok-5', distinto: true })
    ])
  })
})

describe('privacidad: solo nombres con destino oficial', () => {
  const nombres = async (m: Modulo, providers: object[], pedido: { providerID: string; modelID: string }): Promise<unknown[]> => {
    call.mockClear()
    m.latenciaEnvio('chat', SES, pedido, null, conCatalogo(providers))
    await m.latenciaAdmision(SES, Promise.resolve(HTTP_BIEN))
    await asentar()
    const envio = marcas().find((x) => x.hito === 'envio')
    return [envio?.proveedor, envio?.modelo]
  }

  it('los gratuitos de opencode y un proveedor sin tocar conservan su nombre', async () => {
    const m = await cargar(true)
    expect(await nombres(m, OFICIALES, { providerID: 'opencode', modelID: 'iceman-free' })).toEqual(['opencode', 'iceman-free'])
    expect(await nombres(m, OFICIALES, modelo)).toEqual(['openai', 'gpt-5.5'])
  })

  it('dirección propia, proveedor configurado a mano, nube por recurso o modelo desconocido: «otro»', async () => {
    const m = await cargar(true)
    for (const [p, id, modelID] of [
      [proveedor('openai', ['gpt-5.5'], { source: 'config' }), 'openai', 'gpt-5.5'],
      [proveedor('openai', ['gpt-5.5'], { options: { baseURL: 'https://ia.empresa.test/v1' } }), 'openai', 'gpt-5.5'],
      [proveedor('openai', ['gpt-5.5'], {}, 'https://ia.empresa.test/v1'), 'openai', 'gpt-5.5'],
      [proveedor('opencode', ['iceman-free'], {}, 'http://127.0.0.1:9/v1'), 'opencode', 'iceman-free'],
      [proveedor('azure', ['gpt-5.5', 'proyecto-interno-ejemplo']), 'azure', 'proyecto-interno-ejemplo'],
      [proveedor('azure', ['gpt-5.5']), 'azure', 'gpt-5.5'],
      [proveedor('google-vertex', ['gemini-3-pro']), 'google-vertex', 'gemini-3-pro'],
      [proveedor('amazon-bedrock', ['gpt-5.5']), 'amazon-bedrock', 'gpt-5.5'],
      [proveedor('mi-compatible', ['gpt-5.5']), 'mi-compatible', 'gpt-5.5'],
      [proveedor('openai', ['gpt-5.5']), 'openai', 'proyecto-interno-ejemplo']
    ] as const)
      expect(await nombres(m, [p], { providerID: id, modelID }), `${id}/${modelID}`).toEqual(['otro', 'otro'])
  })

  it('si no se puede consultar el catálogo, «otro»', async () => {
    const m = await cargar(true)
    m.latenciaEnvio('chat', SES, modelo, null, {
      client: { config: { providers: () => Promise.reject(new Error('x')) } },
      directory: '/'
    } as never)
    await m.latenciaAdmision(SES, Promise.resolve(HTTP_BIEN))
    m.latenciaEnvio('chat', SES, modelo, null, { client: null })
    await m.latenciaAdmision(SES, Promise.resolve(HTTP_BIEN))
    await asentar()
    expect(marcas().filter((x) => x.hito === 'envio')).toEqual([
      expect.objectContaining({ proveedor: 'otro', modelo: 'otro' }),
      expect.objectContaining({ proveedor: 'otro', modelo: 'otro' })
    ])
  })
})

describe('contenido visible de verdad', () => {
  /** Lista como la de los tres modos: contenedor con desplazamiento y, dentro, la respuesta. `plegado`: texto fuera del DOM. */
  const montar = async (): Promise<{
    m: Modulo
    pintar: (p: { texto?: string; plegado?: boolean; sesion?: string }) => void
    quitar: () => void
  }> => {
    const m = await cargar(true)
    const Lista = ({ texto = '', plegado, sesion = SES }: { texto?: string; plegado?: boolean; sesion?: string }): React.JSX.Element => {
      const caja = m.useRef<HTMLDivElement>(null)
      const parts = [{ id: 'p_text', type: 'text', text: texto, messageID: 'msg_a', sessionID: sesion }]
      m.usePrimerVisible([{ info: { id: 'msg_a', sessionID: sesion }, parts: parts as never }], caja)
      return (
        <div ref={caja}>
          <div data-message-id="msg_anterior">
            <div className="markdown">Respuesta anterior</div>
          </div>
          <div data-message-id={sesion === SES ? 'msg_a' : 'msg_z'}>{!plegado && <div className="markdown">{texto}</div>}</div>
        </div>
      )
    }
    m.latenciaEnvio('chat', SES, modelo, null, conCatalogo())
    m.latenciaEvento(usuario())
    m.latenciaEvento(asistente())
    const pintar = m.render(<Lista />)
    return { m, pintar: (p) => pintar(<Lista {...p} />), quitar: () => pintar(null) }
  }
  const llega = (m: Modulo): void => m.latenciaEvento(parte('text', 'msg_a', { text: 'Hola' }))
  const pasan = (ms: number): void => void vi.setSystemTime(Date.now() + ms)
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }))

  it('a la vista: una sola vez y sin marca de espera', async () => {
    const { m, pintar } = await montar()
    mirar()
    expect(visibles()).toEqual([])
    llega(m)
    pintar({ texto: 'Hola' })
    mirar()
    pintar({ texto: 'Hola a' })
    mirar()
    expect(visibles()).toHaveLength(1)
    expect(visibles()[0]).not.toHaveProperty('espero')
  })

  it('ventana oculta: no se anota hasta que se vuelve a ver, y queda marcado', async () => {
    const { m, pintar } = await montar()
    ventana('hidden')
    llega(m)
    pintar({ texto: 'Hola' })
    mirar()
    expect(visibles()).toEqual([])
    pasan(5000)
    ventana('visible')
    mirar()
    expect(visibles()).toEqual([expect.objectContaining({ t: Date.now(), espero: 'oculta' })])
  })

  it('ventana oculta aunque la pintura llegue al volver: también queda marcado', async () => {
    const { m, pintar } = await montar()
    ventana('hidden')
    llega(m)
    pasan(3000)
    ventana('visible')
    pintar({ texto: 'Hola' })
    mirar()
    expect(visibles()).toEqual([expect.objectContaining({ espero: 'oculta' })])
  })

  it('ventana que no se pinta aunque se declare visible: queda marcado como oculta', async () => {
    const { m, pintar } = await montar()
    llega(m)
    pintar({ texto: 'Hola' })
    pasan(1500)
    pintar({ texto: 'Hola a' })
    pasan(1500)
    mirar()
    expect(visibles()).toEqual([expect.objectContaining({ espero: 'oculta' })])
  })

  it('haber estado oculta antes de que llegara el texto no cuenta como espera', async () => {
    const { m, pintar } = await montar()
    ventana('hidden')
    pasan(1000)
    ventana('visible')
    pasan(10)
    llega(m)
    pintar({ texto: 'Hola' })
    mirar()
    expect(visibles()[0]).not.toHaveProperty('espero')
  })

  it('fuera del área visible o recortado por el contenedor: espera al desplazamiento', async () => {
    const { m, pintar } = await montar()
    geometria = (el) => ({ alto: 40, visto: el.textContent === 'Respuesta anterior' ? 40 : 0 })
    llega(m)
    pintar({ texto: 'Hola' })
    mirar()
    expect(visibles()).toEqual([])
    geometria = () => ({ alto: 40, visto: 3 })
    mirar()
    expect(visibles()).toEqual([])
    pasan(2000)
    geometria = () => ({ alto: 40, visto: 40 })
    mirar()
    expect(visibles()).toEqual([expect.objectContaining({ t: Date.now(), espero: 'fuera' })])
  })

  it('texto plegado dentro del trabajo: no es visible hasta que se pinta una respuesta', async () => {
    const { m, pintar } = await montar()
    llega(m)
    pintar({ texto: 'Hola', plegado: true })
    mirar()
    expect(visibles()).toEqual([])
    pasan(2000)
    pintar({ texto: 'Hola' })
    mirar()
    expect(visibles()).toEqual([expect.objectContaining({ espero: 'fuera' })])
  })

  it('otra conversación abierta cuando llegó el texto: se anota al volver y queda marcado', async () => {
    const { m, pintar } = await montar()
    pintar({ sesion: 'ses_2' })
    llega(m)
    mirar()
    pasan(4000)
    pintar({ texto: 'Hola' })
    mirar()
    expect(visibles()).toEqual([expect.objectContaining({ sesion: SES, espero: 'fuera' })])
  })

  it('un envío nuevo deja de esperar por el texto del anterior', async () => {
    const { m, pintar, quitar } = await montar()
    geometria = () => ({ alto: 40, visto: 0 })
    llega(m)
    pintar({ texto: 'Hola' })
    mirar()
    m.latenciaEnvio('chat', SES, modelo, null, conCatalogo())
    geometria = () => ({ alto: 40, visto: 40 })
    mirar()
    expect(visibles()).toEqual([])
    quitar()
  })

  it('tarjeta: solo el MP4 de este turno, cuando se ve su tarjeta y no la de otro archivo', async () => {
    const m = await cargar(true)
    const Tarjeta = (p: { mensaje?: string; mtime?: number; path?: string }): React.JSX.Element => {
      const de = p.mensaje ? { parts: [{ messageID: p.mensaje, sessionID: SES }] as never } : { sesion: SES }
      const path = p.path ?? '/x/a.mp4'
      return (
        <div ref={m.useTarjetaVisible([{ path: '/x/a.docx' }, { path, mtime: p.mtime }], de)}>
          <div role="group">
            <span title="/x/a.docx">a.docx</span>
          </div>
          <div role="group">
            <span title={path}>a.mp4</span>
          </div>
        </div>
      )
    }
    m.latenciaEnvio('chat', SES, modelo, null, conCatalogo())
    m.latenciaEvento(usuario())
    m.latenciaEvento(asistente())
    m.render(<Tarjeta mensaje="msg_anterior" />)
    m.render(<Tarjeta mensaje="msg_a" path="/x/b.docx" />)
    m.render(<Tarjeta mtime={Date.now() - 60_000} />)
    mirar()
    expect(visibles('tarjeta_visible')).toEqual([])
    geometria = (el) => ({ alto: 80, visto: el.textContent === 'a.mp4' ? 10 : 80 })
    m.render(<Tarjeta mensaje="msg_a" />)
    mirar()
    expect(visibles('tarjeta_visible')).toEqual([])
    pasan(1000)
    geometria = () => ({ alto: 80, visto: 80 })
    mirar()
    m.render(<Tarjeta mtime={Date.now() + 5} />)
    mirar()
    expect(visibles('tarjeta_visible')).toEqual([expect.objectContaining({ espero: 'fuera' })])
  })

  it('tarjeta con la ventana oculta: espera y queda marcada', async () => {
    const m = await cargar(true)
    const Tarjeta = (): React.JSX.Element => (
      <ul ref={m.useTarjetaVisible([{ path: '/x/a.mp4', mtime: Date.now() }], { sesion: SES }) as never}>
        <li title="/x/a.mp4">a.mp4</li>
      </ul>
    )
    m.latenciaEnvio('tasks', SES, modelo, null, conCatalogo())
    ventana('hidden')
    m.render(<Tarjeta />)
    mirar()
    expect(visibles('tarjeta_visible')).toEqual([])
    pasan(1000)
    ventana('visible')
    mirar()
    expect(visibles('tarjeta_visible')).toEqual([expect.objectContaining({ espero: 'oculta' })])
  })
})

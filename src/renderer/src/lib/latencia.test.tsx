// @vitest-environment jsdom
import type { ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MarcaVentana } from '@shared/latencia'

const call = vi.hoisted(() => vi.fn(() => Promise.resolve()))
vi.mock('./api', () => ({ call, api: {} }))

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
const asistente = (id = 'msg_a', parentID = 'msg_u'): never =>
  ev('message.updated', { info: { id, sessionID: SES, role: 'assistant', parentID, providerID: 'xai', modelID: 'grok-5', variant: 'low' } })
const parte = (type: string, messageID = 'msg_a', extra: object = {}): never =>
  ev('message.part.updated', { part: { id: `p_${type}`, sessionID: SES, messageID, type, text: '', ...extra } })
const delta = (type: string): never =>
  ev('message.part.delta', { sessionID: SES, messageID: 'msg_a', partID: `p_${type}`, field: 'text', delta: 'secreto' })
const estado = (status: object): never => ev('session.status', { sessionID: SES, status })

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  call.mockClear()
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => {
    f()
    return 1
  })
  Element.prototype.getClientRects = () => [{}] as unknown as DOMRectList
})
afterEach(() => vi.unstubAllGlobals())

describe('medición de latencia (ventana)', () => {
  it('apagada: no manda nada y devuelve el mismo envío', async () => {
    const m = await cargar(false)
    const enviar = (): void => undefined
    expect(m.conClic(enviar)).toBe(enviar)
    m.latenciaEnvio('chat', SES, modelo, null)
    m.latenciaAdmision(SES, true)
    m.latenciaEvento(usuario())
    expect(call).not.toHaveBeenCalled()
  })

  it('ordena los hitos y separa el acuse, lo pedido y lo que declara el motor', async () => {
    const m = await cargar(true)
    await m.conClic(async () => {
      m.latenciaEnvio('chat', SES, modelo, 'high')
      m.latenciaAdmision(SES, true)
    })()
    expect(hitos()).toEqual(['clic', 'envio', 'admision'])
    for (const e of [
      usuario(),
      asistente(),
      parte('reasoning'),
      delta('reasoning'),
      parte('tool'),
      parte('tool'),
      asistente('msg_b'),
      parte('text'),
      delta('text'),
      delta('text'),
      estado({ type: 'retry', attempt: 2, message: 'secreto', next: 1 }),
      estado({ type: 'idle' }),
      ev('session.idle', { sessionID: SES })
    ])
      m.latenciaEvento(e)
    expect(hitos().slice(3)).toEqual(['vuelta', 'primer_razonamiento', 'primera_herramienta', 'vuelta', 'primer_texto', 'reintento', 'fin'])
    const todo = marcas()
    expect(todo[1]).toMatchObject({ proveedor: 'openai', modelo: 'gpt-5.5', variante: 'high' })
    expect(todo[3]).toMatchObject({ proveedor: 'xai', modelo: 'grok-5', variante: 'low', n: 1 })
    expect(todo.map((x) => x.t)).toEqual([...todo.map((x) => x.t)].sort((a, b) => a - b))
    expect(JSON.stringify(todo)).not.toContain('secreto')
  })

  it('un turno anterior que aún escribe no cuenta como respuesta del nuevo', async () => {
    const m = await cargar(true)
    m.latenciaEnvio('code', SES, modelo, null)
    m.latenciaEvento(usuario('msg_viejo', Date.now() - 60_000))
    m.latenciaEvento(asistente('msg_x', 'msg_viejo'))
    m.latenciaEvento(parte('text', 'msg_x', { text: 'hola' }))
    m.latenciaEvento(estado({ type: 'idle' }))
    expect(hitos()).toEqual(['envio'])
  })

  it('un clic cuyo envío falló no se atribuye al siguiente', async () => {
    const m = await cargar(true)
    await expect(m.conClic(() => Promise.reject(new Error('no')))()).rejects.toThrow('no')
    m.latenciaEnvio('tasks', SES, modelo, null)
    expect(hitos()).toEqual(['envio'])
  })

  it('primer texto visible: tras montar la respuesta, una vez, y no con la caja oculta', async () => {
    for (const oculta of [false, true]) {
      call.mockClear()
      const m = await cargar(true)
      if (oculta) Element.prototype.getClientRects = () => [] as unknown as DOMRectList
      const Lista = ({ texto }: { texto: string }): React.JSX.Element => {
        const caja = m.useRef<HTMLDivElement>(null)
        const parts = [{ id: 'p', type: 'text', text: texto, messageID: 'msg_a', sessionID: SES }]
        m.usePrimerVisible([{ info: { id: 'msg_a', sessionID: SES }, parts: parts as never }], caja)
        return <div ref={caja}>{texto}</div>
      }
      m.latenciaEnvio('chat', SES, modelo, null)
      m.latenciaEvento(usuario())
      m.latenciaEvento(asistente())
      const pintar = m.render(<Lista texto="" />)
      expect(hitos()).not.toContain('primer_visible')
      pintar(<Lista texto="Hola" />)
      pintar(<Lista texto="Hola a" />)
      expect(hitos().filter((h) => h === 'primer_visible')).toHaveLength(oculta ? 0 : 1)
      pintar(null)
    }
  })

  it('tarjeta: solo el MP4 de este turno', async () => {
    const m = await cargar(true)
    const Tarjeta = (p: { mensaje?: string; mtime?: number; path?: string }): React.JSX.Element => {
      const de = p.mensaje ? { parts: [{ messageID: p.mensaje, sessionID: SES }] as never } : { sesion: SES }
      return <div ref={m.useTarjetaVisible([{ path: p.path ?? '/x/a.mp4', mtime: p.mtime }], de)} />
    }
    m.latenciaEnvio('chat', SES, modelo, null)
    m.latenciaEvento(usuario())
    m.latenciaEvento(asistente())
    m.render(<Tarjeta mensaje="msg_anterior" />)
    m.render(<Tarjeta mensaje="msg_a" path="/x/a.docx" />)
    m.render(<Tarjeta mtime={Date.now() - 60_000} />)
    expect(hitos()).not.toContain('tarjeta_visible')
    m.render(<Tarjeta mensaje="msg_a" />)
    m.render(<Tarjeta mtime={Date.now() + 5} />)
    expect(hitos().filter((h) => h === 'tarjeta_visible')).toHaveLength(1)
  })
})

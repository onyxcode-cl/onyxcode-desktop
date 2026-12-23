/**
 * Medición de latencia en la ventana (optativa, ver `src/shared/latencia.ts`). Apagada, cada función sale en su primera línea.
 *
 * Solo cuenta lo que pertenece al turno enviado: el mensaje de la persona que abre el motor tras el envío y los del asistente que lo tienen
 * como padre. Así un turno anterior que aún escribe, un ayudante o un mensaje automático no se confunden con la respuesta.
 * Nunca manda texto, títulos, nombres ni rutas; main vuelve a sanear lo que recibe.
 *
 * Los hitos con modelo salen cuando ya se sabe si su destino es el oficial. Ese catálogo se pide después del acuse, para no estorbar al
 * envío que se mide: por eso pueden llegar al archivo detrás de otros posteriores. Manda `t`, no el orden de las líneas.
 */
import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { Part, Provider } from '@opencode-ai/sdk/v2/client'
import type { HitoVentana, MarcaVentana, ModoLatencia } from '@shared/latencia'
import { engineNote } from '@shared/engine-notes'
import { GENERATED_PROVIDER_TARGETS } from '@shared/provider-targets.generated'
import { call } from './api'
import type { OcEvent, OpencodeClient } from './opencode'

/** Lo pone el preload de la ventana principal solo si main está midiendo. La PWA del celular nunca lo tiene. */
const activa = (globalThis as { window?: { lzxLatencia?: unknown } }).window?.lzxLatencia === true

interface ModeloMedido {
  providerID: string
  modelID: string
}
/** Motor y carpeta donde se consulta con qué configuración corre cada proveedor. Sin cliente no se puede saber. */
export type CatalogoMedido = { client: OpencodeClient | null; directory?: string }

/** Contenido ya disponible que la persona todavía no ha visto. */
interface Vigia {
  observador: IntersectionObserver
  elementos: Element[]
  /** Hora en que ya se podía ver. */
  disponible: number
  /** Primera vez que se comprobó que no estaba en la zona visible. */
  fueraDesde?: number
  /** Desde cuándo falta la primera medición del navegador. */
  sinMedir?: number
  /** La medición tardó: la ventana no estaba pintando, aunque la página no se declare oculta. */
  sinPintar?: boolean
}
interface Turno {
  clave: number
  modo: ModoLatencia
  sesion: string
  pedido: string
  /** Mensajes del turno que abren respuesta: el de la persona, cuando el motor lo anuncia, y los que él añade al cambiar de modelo. */
  usuarios: Set<string>
  ultimoUsuario?: string
  /** Mensajes del asistente que responden a `usuarios`: su número de vuelta y el modelo declarado. */
  mensajes: Map<string, { n: number; modelo: string }>
  partes: Map<string, string>
  hechos: Map<string, number>
  vigias: Map<HitoVentana, Vigia>
  /** Pares proveedor/modelo que se pueden nombrar. Se piden con `consultar`. */
  publicos: Promise<ReadonlySet<string>>
  consultar: () => void
}

/** Último turno de cada sesión. */
const turnos = new Map<string, Turno>()
let ultimaClave = 0
let clic: { t: number; turno?: Turno } | null = null
/** Conversaciones con su lista de mensajes montada, y desde cuándo. */
const abiertas = new Map<string, number>()
/** Última vez que la ventana dejó de estar oculta. */
let vueltaALaVista = 0

function mandar(marca: MarcaVentana): void {
  void call('diag:latency', marca).catch(() => undefined)
}

function emitir(turno: Turno, hito: HitoVentana, t = Date.now(), extra: Partial<MarcaVentana> = {}): void {
  mandar({ hito, t, modo: turno.modo, sesion: turno.sesion, turno: turno.clave, ...extra })
}

function unaVez(turno: Turno, hito: HitoVentana, extra?: Partial<MarcaVentana>, clave: string = hito): void {
  if (turno.hechos.has(clave)) return
  const t = Date.now()
  turno.hechos.set(clave, t)
  emitir(turno, hito, t, extra)
}

const par = (m: ModeloMedido): string => `${m.providerID}/${m.modelID}`

/** Los nombres salen solo si el par está acreditado. `distinto` se sabe siempre, aunque los dos nombres queden en `otro`. */
function emitirModelo(
  turno: Turno,
  hito: HitoVentana,
  m: ModeloMedido,
  variante: string | null | undefined,
  extra: Partial<MarcaVentana> = {}
): void {
  const t = Date.now()
  const { providerID, modelID } = m
  const distinto = par(m) !== turno.pedido
  void turno.publicos.then((publicos) =>
    emitir(turno, hito, t, {
      ...extra,
      ...(publicos.has(`${providerID}/${modelID}`) ? { proveedor: providerID, modelo: modelID } : { proveedor: 'otro', modelo: 'otro' }),
      ...(variante ? { variante: variante.slice(0, 60) } : {}),
      ...(distinto ? { distinto } : {})
    })
  )
}

const NADIE: ReadonlySet<string> = new Set()
const ESPERA_CATALOGO = 5000
let catalogos = new WeakMap<OpencodeClient, Map<string, Promise<ReadonlySet<string>>>>()

const oficial = (url: unknown, origen: string): boolean =>
  url === undefined || url === '' || (typeof url === 'string' && URL.canParse(url) && new URL(url).origin === origen)

/**
 * Pares cuyo proveedor va a su destino oficial y que la persona no tocó. El motor marca con `source: 'config'` todo proveedor que aparezca en
 * alguna configuración (dirección propia, modelos o despliegues añadidos): de esos no se nombra ninguno. Los que no tienen un destino fijo
 * conocido (Azure, Vertex, Bedrock, compatibles) tampoco. Que el modelo exista en el catálogo público lo comprueba main.
 */
function paresOficiales(providers: readonly Provider[]): ReadonlySet<string> {
  return new Set(
    providers.flatMap((p) => {
      const origen = p.id === 'opencode' ? 'https://opencode.ai' : GENERATED_PROVIDER_TARGETS[p.id]?.origin
      if (!origen || p.source === 'config' || !oficial(p.options?.baseURL, origen)) return []
      return Object.entries(p.models).flatMap(([id, m]) => (m.id === id && oficial(m.api?.url, origen) ? [`${p.id}/${id}`] : []))
    })
  )
}

function consultarCatalogo({ client, directory }: CatalogoMedido): Promise<ReadonlySet<string>> {
  if (!client) return Promise.resolve(NADIE)
  const porCarpeta = catalogos.get(client) ?? new Map<string, Promise<ReadonlySet<string>>>()
  catalogos.set(client, porCarpeta)
  const clave = directory ?? ''
  let pares = porCarpeta.get(clave)
  if (!pares) {
    pares = client.config.providers(directory ? { directory } : undefined).then((r) => {
      if (!r.data) throw new Error('sin catálogo')
      return paresOficiales(r.data.providers)
    })
    porCarpeta.set(clave, pares)
    pares.catch(() => porCarpeta.delete(clave))
  }
  return Promise.race([pares, new Promise<ReadonlySet<string>>((r) => setTimeout(() => r(NADIE), ESPERA_CATALOGO))]).catch(() => NADIE)
}

/**
 * Envuelve el envío de un compositor: guarda la hora del clic (la del evento de entrada) y la olvida cuando ese envío termina. Si terminó sin
 * que el motor llegara a contestar, es un rechazo previo; `true` sin turno es un mensaje en cola o entregado a otra función.
 */
export function conClic<T>(enviar: () => T, modo: ModoLatencia): () => T {
  if (!activa) return enviar
  const evento = window.event
  const retraso = evento ? performance.now() - evento.timeStamp : 0
  const mio: NonNullable<typeof clic> = { t: Date.now() - (retraso > 0 && retraso < 10_000 ? retraso : 0) }
  return () => {
    clic = mio
    const soltar = (r?: unknown): void => {
      if (clic === mio) clic = null
      if (mio.turno) rechazar(mio.turno, 'previo')
      else if (r !== true) mandar({ hito: 'rechazo', t: Date.now(), modo, motivo: 'previo' })
    }
    const r = enviar()
    void Promise.resolve(r).then(soltar, () => soltar())
    return r
  }
}

/** Justo antes de `prompt_async`: abre el turno. */
export function latenciaEnvio(
  modo: ModoLatencia,
  sesion: string,
  modelo: ModeloMedido,
  variante: string | null | undefined,
  catalogo: CatalogoMedido
): void {
  if (!activa) return
  const t = Date.now()
  ultimaClave = Math.max(t, ultimaClave + 1)
  let consultar = (): void => undefined
  const publicos = new Promise<ReadonlySet<string>>((resolve) => (consultar = () => resolve(consultarCatalogo(catalogo))))
  const turno: Turno = {
    clave: ultimaClave,
    modo,
    sesion,
    pedido: par(modelo),
    usuarios: new Set(),
    mensajes: new Map(),
    partes: new Map(),
    hechos: new Map(),
    vigias: new Map(),
    publicos,
    consultar
  }
  olvidar(sesion)
  turnos.set(sesion, turno)
  if (turnos.size > 100) olvidar(turnos.keys().next().value!)
  if (clic) {
    emitir(turno, 'clic', clic.t)
    clic.turno = turno
    clic = null
  }
  emitirModelo(turno, 'envio', modelo, variante)
  setTimeout(consultar, ESPERA_CATALOGO)
}

/** El turno anterior de esa sesión deja de esperar a que se vea su contenido. */
function olvidar(sesion: string): void {
  for (const v of turnos.get(sesion)?.vigias.values() ?? []) v.observador.disconnect()
  turnos.delete(sesion)
}

function rechazar(turno: Turno, motivo: MarcaVentana['motivo']): void {
  if (!turno.hechos.has('admision')) unaVez(turno, 'rechazo', { motivo })
  turno.consultar()
}

/**
 * Observa la respuesta HTTP de `prompt_async` y la devuelve intacta. Un acuse no es una respuesta del modelo, y un rechazo no es un acuse:
 * cada uno tiene su hito. Sin respuesta del motor es `red`.
 */
export function latenciaAdmision<T>(sesion: string, respuesta: Promise<T>): Promise<T> {
  if (!activa) return respuesta
  const turno = turnos.get(sesion)
  if (!turno) return respuesta
  respuesta.then(
    (r) => {
      const { error, response } = (r ?? {}) as { error?: unknown; response?: unknown }
      if (error) return rechazar(turno, response ? 'http' : 'red')
      unaVez(turno, 'admision', { aceptado: true })
      turno.consultar()
    },
    () => rechazar(turno, 'red')
  )
  return respuesta
}

const esRespuesta = (p: Part): boolean => p.type === 'text' && !p.synthetic && !p.ignored && !!p.text.trim() && !engineNote(p)

/** Cada evento del motor, según llega y antes de repartirlo. Nunca lanza: comparte camino con el stream. */
export function latenciaEvento(ev: OcEvent): void {
  if (!activa) return
  try {
    anotarEvento(ev)
  } catch {
    /* medir nunca debe cortar el stream */
  }
}

function anotarEvento(ev: OcEvent): void {
  // No está en los tipos del SDK. La persona pidió otro modelo a mitad del trabajo: el motor sigue desde un mensaje suyo recién creado.
  if ((ev.type as string) === 'session.modelo.cambiado') {
    const turno = turnos.get((ev as unknown as { properties: { sessionID: string } }).properties.sessionID)
    if (turno?.ultimoUsuario) turno.usuarios.add(turno.ultimoUsuario)
    return
  }
  switch (ev.type) {
    // El motor vuelve a leer su configuración: lo que se sabía de cada proveedor puede haber cambiado.
    case 'global.disposed':
    case 'server.instance.disposed':
      catalogos = new WeakMap()
      return
    case 'message.updated': {
      const info = ev.properties.info
      const turno = turnos.get(info.sessionID)
      if (!turno) return
      if (info.role === 'user') {
        // El motor vuelve a emitir mensajes viejos (resumen, título): solo vale el que nació con este envío.
        if (info.time.created < turno.clave - 2000) return
        turno.ultimoUsuario = info.id
        if (!turno.usuarios.size) turno.usuarios.add(info.id)
        return
      }
      const modelo = par(info)
      const vuelta = turno.mensajes.get(info.id)
      if (vuelta) {
        // Respaldo por cuota o fallo: el motor conserva el mensaje y le cambia el modelo.
        if (vuelta.modelo === modelo) return
        vuelta.modelo = modelo
        emitirModelo(turno, 'cambio_modelo', info, info.variant, { n: vuelta.n })
      } else if (turno.usuarios.has(info.parentID)) {
        const n = turno.mensajes.size + 1
        turno.mensajes.set(info.id, { n, modelo })
        emitirModelo(turno, 'vuelta', info, info.variant, { n })
      }
      return
    }
    case 'message.part.updated': {
      const part = ev.properties.part
      const turno = turnos.get(part.sessionID)
      const n = turno?.mensajes.get(part.messageID)?.n
      if (!turno || !n) return
      if (part.type === 'tool') unaVez(turno, 'primera_herramienta', { n })
      else if (part.type === 'text' || part.type === 'reasoning') {
        turno.partes.set(part.id, part.type)
        if (esRespuesta(part)) unaVez(turno, 'primer_texto', { n })
      }
      return
    }
    case 'message.part.delta': {
      const { sessionID, messageID, partID, field, delta } = ev.properties
      const turno = turnos.get(sessionID)
      if (!turno || field !== 'text' || !delta) return
      const tipo = turno.partes.get(partID)
      if (tipo) unaVez(turno, tipo === 'text' ? 'primer_texto' : 'primer_razonamiento', { n: turno.mensajes.get(messageID)?.n })
      return
    }
    case 'session.status': {
      const { sessionID, status } = ev.properties
      const turno = turnos.get(sessionID)
      if (!turno?.usuarios.size) return
      if (status.type === 'retry')
        unaVez(turno, 'reintento', { n: status.attempt }, `reintento ${turno.mensajes.size} ${status.attempt} ${status.next}`)
      else if (status.type === 'idle') unaVez(turno, 'fin')
      return
    }
    case 'session.idle': {
      const turno = turnos.get(ev.properties.sessionID)
      if (turno?.usuarios.size) unaVez(turno, 'fin')
    }
  }
}

/** Lo que se acepta como «enseguida»: absorbe el ajuste del desplazamiento justo después de pintar. */
const ENSEGUIDA = 100
/** Alto mínimo a la vista (px): una línea de texto. */
const UNA_LINEA = 16
/** Sin una medición en este tiempo, la ventana no se está pintando (una ventana nunca mostrada se declara visible). */
const SIN_PINTAR = 1000
const UMBRALES = [0, 0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 0.75, 1]

function observar(v: Vigia): void {
  // Volver a observar obliga a una medición nueva en el siguiente cuadro, aunque no se cruce ningún umbral.
  v.observador.disconnect()
  if (v.elementos.length) v.sinMedir ??= Date.now()
  for (const el of v.elementos) v.observador.observe(el)
}

if (activa)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return
    vueltaALaVista = Date.now()
    for (const t of turnos.values()) for (const v of t.vigias.values()) observar(v)
  })

/**
 * Anota `hito` en el primer cuadro en que alguno de los elementos está de verdad a la vista. El navegador ya descuenta lo que recortan el
 * contenedor con desplazamiento y la ventana, y lo que no tiene tamaño. Mientras tanto sigue esperando; lo que esperó queda marcado.
 */
function vigilar(turno: Turno, hito: 'primer_visible' | 'tarjeta_visible', elementos: Element[], disponible: number): void {
  if (turno.hechos.has(hito)) return
  let v = turno.vigias.get(hito)
  if (!v) {
    const nuevo: Vigia = {
      elementos,
      disponible,
      observador: new IntersectionObserver(
        (entradas) => {
          if (document.visibilityState !== 'visible' || turno.hechos.has(hito)) return
          const t = Date.now()
          if (nuevo.sinMedir !== undefined && t - nuevo.sinMedir > SIN_PINTAR) nuevo.sinPintar = true
          nuevo.sinMedir = undefined
          const seVe = entradas.some(({ isIntersecting, intersectionRect: visto, boundingClientRect: caja }) => {
            const minimo = hito === 'tarjeta_visible' ? caja.height / 2 : Math.min(caja.height, UNA_LINEA)
            return isIntersecting && visto.width > 0 && visto.height > 0 && visto.height >= minimo
          })
          if (!seVe) {
            nuevo.fueraDesde ??= t
            return
          }
          nuevo.observador.disconnect()
          turno.vigias.delete(hito)
          const fuera =
            (nuevo.fueraDesde !== undefined && t - nuevo.fueraDesde > ENSEGUIDA) || (abiertas.get(turno.sesion) ?? 0) > nuevo.disponible
          const espero = nuevo.sinPintar || vueltaALaVista >= nuevo.disponible ? 'oculta' : fuera ? 'fuera' : undefined
          unaVez(turno, hito, espero && { espero })
        },
        { threshold: UMBRALES }
      )
    }
    turno.vigias.set(hito, (v = nuevo))
  }
  v.elementos = elementos
  // Existe pero no está en la página (plegado, otra vista): también es estar fuera de la vista.
  if (!elementos.length) v.fueraDesde ??= Date.now()
  observar(v)
}

interface Entrada {
  info: { id: string; sessionID: string }
  parts: readonly Part[]
}

/** Texto de la respuesta de este turno que hay ahora en la página: Chat y Code marcan el mensaje; Overdrive, la parte. */
function textosPintados(turno: Turno, caja: Element | null): Element[] {
  return [...(caja?.querySelectorAll('.markdown') ?? [])].filter((el) => {
    if (!el.textContent?.trim()) return false
    const mensaje = el.closest<HTMLElement>('[data-message-id]')?.dataset.messageId
    if (mensaje !== undefined) return turno.mensajes.has(mensaje) || turno.usuarios.has(mensaje)
    return turno.partes.get(el.closest('[id^="cw-block-"]')?.id.slice('cw-block-'.length) ?? '') === 'text'
  })
}

/** En la lista de mensajes de cada modo: primer texto de la respuesta que la persona puede ver. `caja` es su contenedor. */
export function usePrimerVisible(entradas: readonly Entrada[], caja: RefObject<HTMLElement | null>): void {
  const sesion = entradas.at(-1)?.info.sessionID ?? ''
  useLayoutEffect(() => {
    if (!activa || !sesion) return
    abiertas.set(sesion, Date.now())
    return () => void abiertas.delete(sesion)
  }, [sesion])
  useLayoutEffect(() => {
    if (!activa) return
    const turno = turnos.get(sesion)
    if (turno && !turno.hechos.has('primer_visible') && entradas.some((e) => turno.mensajes.has(e.info.id) && e.parts.some(esRespuesta)))
      vigilar(turno, 'primer_visible', textosPintados(turno, caja.current), turno.hechos.get('primer_texto') ?? Date.now())
  }, [entradas, caja, sesion])
}

/** Hora en que terminó la primera herramienta que nombra el archivo; sin ella, ahora. */
function entregado(partes: readonly Part[], ruta: string): number {
  const nombre = ruta.split(/[\\/]/).at(-1)!
  for (const p of partes)
    if (p.type === 'tool' && p.state.status === 'completed' && p.state.output.includes(nombre))
      return Math.min(p.state.time.end, Date.now())
  return Date.now()
}

/** Tarjeta de cada archivo: las tres ponen la ruta como `title` del nombre. */
const tarjetasDe = (caja: Element | null, rutas: ReadonlySet<string>): Element[] =>
  [...(caja?.querySelectorAll('[title]') ?? [])].flatMap((el) =>
    rutas.has(el.getAttribute('title')!) ? [el.closest('[role="group"], li') ?? el] : []
  )

/**
 * Tarjetas de archivos de cada modo: la del MP4 de este turno, ya a la vista. Devuelve la ref de su contenedor. El turno se reconoce por los
 * mensajes de la respuesta o, en Overdrive (la tarjeta es de la tarea entera), porque el archivo se escribió después del envío.
 */
export function useTarjetaVisible(
  archivos: readonly { path: string; mtime?: number }[],
  de: { parts: readonly Part[] } | { sesion: string }
): RefObject<HTMLDivElement | null> {
  const caja = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!activa) return
    const turno = turnos.get('parts' in de ? (de.parts[0]?.sessionID ?? '') : de.sesion)
    if (!turno || turno.hechos.has('tarjeta_visible')) return
    const videos = archivos.filter((f) => /\.mp4$/i.test(f.path) && ('parts' in de || (f.mtime ?? 0) >= turno.clave))
    const partes = 'parts' in de ? de.parts.filter((p) => turno.mensajes.has(p.messageID)) : []
    if (!videos.length || ('parts' in de && !partes.length)) return
    const rutas = new Set(videos.map((f) => f.path))
    const disponible = Math.min(...videos.map((f) => ('parts' in de ? entregado(partes, f.path) : f.mtime!)))
    vigilar(turno, 'tarjeta_visible', tarjetasDe(caja.current, rutas), disponible)
  })
  return caja
}

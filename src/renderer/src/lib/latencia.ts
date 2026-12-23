/**
 * Medición de latencia en la ventana (optativa, ver `src/shared/latencia.ts`). Apagada, cada función sale en su primera línea.
 *
 * Solo cuenta lo que pertenece al turno enviado: el mensaje de la persona que abre el motor tras el envío y los del asistente que lo tienen
 * como padre. Así un turno anterior que aún escribe, un ayudante o un mensaje automático no se confunden con la respuesta.
 * Nunca manda texto, títulos, nombres ni rutas; main vuelve a sanear lo que recibe.
 */
import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { Part } from '@opencode-ai/sdk/v2/client'
import type { HitoVentana, MarcaVentana, ModoLatencia } from '@shared/latencia'
import { engineNote } from '@shared/engine-notes'
import { call } from './api'
import type { OcEvent } from './opencode'

/** Lo pone el preload de la ventana principal solo si main está midiendo. La PWA del celular nunca lo tiene. */
const activa = (globalThis as { window?: { lzxLatencia?: unknown } }).window?.lzxLatencia === true

interface Turno {
  clave: number
  modo: ModoLatencia
  sesion: string
  /** Mensaje de la persona de este turno, cuando el motor lo anuncia. */
  usuario?: string
  /** Mensajes del asistente que responden a `usuario`. */
  mensajes: Set<string>
  partes: Map<string, string>
  hechos: Set<string>
}
interface ModeloMedido {
  providerID: string
  modelID: string
}

/** Último turno de cada sesión. */
const turnos = new Map<string, Turno>()
let ultimaClave = 0
let clic: { t: number } | null = null

function emitir(turno: Turno, hito: HitoVentana, t = Date.now(), extra: Partial<MarcaVentana> = {}): void {
  void call('diag:latency', { hito, t, modo: turno.modo, sesion: turno.sesion, turno: turno.clave, ...extra }).catch(() => undefined)
}

function unaVez(turno: Turno, hito: HitoVentana, extra?: Partial<MarcaVentana>, clave: string = hito): void {
  if (turno.hechos.has(clave)) return
  turno.hechos.add(clave)
  emitir(turno, hito, undefined, extra)
}

const deModelo = (m: ModeloMedido, variante: string | null | undefined): Partial<MarcaVentana> => ({
  proveedor: m.providerID.slice(0, 200),
  modelo: m.modelID.slice(0, 200),
  ...(variante ? { variante: variante.slice(0, 60) } : {})
})

/** Envuelve el envío de un compositor: guarda la hora del clic (la del evento de entrada) y la olvida cuando ese envío termina. */
export function conClic<T>(enviar: () => T): () => T {
  if (!activa) return enviar
  const evento = window.event
  const retraso = evento ? performance.now() - evento.timeStamp : 0
  const mio = { t: Date.now() - (retraso > 0 && retraso < 10_000 ? retraso : 0) }
  return () => {
    clic = mio
    const soltar = (): void => {
      if (clic === mio) clic = null
    }
    const r = enviar()
    void Promise.resolve(r).then(soltar, soltar)
    return r
  }
}

/** Justo antes de `prompt_async`: abre el turno. */
export function latenciaEnvio(modo: ModoLatencia, sesion: string, modelo: ModeloMedido, variante: string | null | undefined): void {
  if (!activa) return
  const t = Date.now()
  ultimaClave = Math.max(t, ultimaClave + 1)
  const turno: Turno = { clave: ultimaClave, modo, sesion, mensajes: new Set(), partes: new Map(), hechos: new Set() }
  turnos.delete(sesion)
  turnos.set(sesion, turno)
  if (turnos.size > 100) turnos.delete(turnos.keys().next().value!)
  if (clic) emitir(turno, 'clic', clic.t)
  clic = null
  emitir(turno, 'envio', t, deModelo(modelo, variante))
}

/** Respuesta HTTP de `prompt_async`. Un acuse no es una respuesta del modelo: tiene su propio hito. */
export function latenciaAdmision(sesion: string, aceptado: boolean): void {
  if (!activa) return
  const turno = turnos.get(sesion)
  if (turno) unaVez(turno, 'admision', { aceptado })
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
  switch (ev.type) {
    case 'message.updated': {
      const info = ev.properties.info
      const turno = turnos.get(info.sessionID)
      if (!turno) return
      if (info.role === 'user') {
        // El motor vuelve a emitir mensajes viejos (resumen, título): solo vale el que nació con este envío.
        if (!turno.usuario && info.time.created >= turno.clave - 2000) turno.usuario = info.id
      } else if (turno.usuario && info.parentID === turno.usuario && !turno.mensajes.has(info.id)) {
        turno.mensajes.add(info.id)
        emitir(turno, 'vuelta', undefined, { n: turno.mensajes.size, ...deModelo(info, info.variant) })
      }
      return
    }
    case 'message.part.updated': {
      const part = ev.properties.part
      const turno = turnos.get(part.sessionID)
      if (!turno?.mensajes.has(part.messageID)) return
      if (part.type === 'tool') unaVez(turno, 'primera_herramienta')
      else if (part.type === 'text' || part.type === 'reasoning') {
        turno.partes.set(part.id, part.type)
        if (esRespuesta(part)) unaVez(turno, 'primer_texto')
      }
      return
    }
    case 'message.part.delta': {
      const { sessionID, partID, field, delta } = ev.properties
      const turno = turnos.get(sessionID)
      if (!turno || field !== 'text' || !delta) return
      const tipo = turno.partes.get(partID)
      if (tipo) unaVez(turno, tipo === 'text' ? 'primer_texto' : 'primer_razonamiento')
      return
    }
    case 'session.status': {
      const { sessionID, status } = ev.properties
      const turno = turnos.get(sessionID)
      if (!turno?.usuario) return
      if (status.type === 'retry')
        unaVez(turno, 'reintento', { n: status.attempt }, `reintento ${turno.mensajes.size} ${status.attempt} ${status.next}`)
      else if (status.type === 'idle') unaVez(turno, 'fin')
      return
    }
    case 'session.idle': {
      const turno = turnos.get(ev.properties.sessionID)
      if (turno?.usuario) unaVez(turno, 'fin')
    }
  }
}

/** En el siguiente frame, y solo si la caja se pinta de verdad: ventana a la vista y conversación no oculta. */
function alPintar(turno: Turno, hito: HitoVentana, caja: RefObject<HTMLElement | null>): void {
  if (turno.hechos.has(hito)) return
  turno.hechos.add(hito)
  if (document.visibilityState !== 'visible') return
  requestAnimationFrame(() => {
    if (caja.current?.getClientRects().length) emitir(turno, hito)
  })
}

interface Entrada {
  info: { id: string; sessionID: string }
  parts: readonly Part[]
}

/** En la lista de mensajes de cada modo: primer texto de la respuesta ya montado. `caja` es su contenedor. */
export function usePrimerVisible(entradas: readonly Entrada[], caja: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    if (!activa) return
    const turno = turnos.get(entradas.at(-1)?.info.sessionID ?? '')
    if (turno && !turno.hechos.has('primer_visible') && entradas.some((e) => turno.mensajes.has(e.info.id) && e.parts.some(esRespuesta)))
      alPintar(turno, 'primer_visible', caja)
  }, [entradas, caja])
}

/**
 * Tarjetas de archivos de cada modo: la del MP4 de este turno ya montada. Devuelve la ref de su contenedor. El turno se reconoce por los
 * mensajes de la respuesta o, en Overdrive (la tarjeta es de la tarea entera), porque el archivo se escribió después del envío.
 */
export function useTarjetaVisible(
  archivos: readonly { path: string; mtime?: number }[],
  de: { parts: readonly Part[] } | { sesion: string }
): RefObject<HTMLDivElement | null> {
  const caja = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!activa) return
    const videos = archivos.filter((f) => /\.mp4$/i.test(f.path))
    if (!videos.length) return
    const turno = turnos.get('parts' in de ? (de.parts[0]?.sessionID ?? '') : de.sesion)
    if (!turno) return
    const suyo = 'parts' in de ? de.parts.some((p) => turno.mensajes.has(p.messageID)) : videos.some((f) => (f.mtime ?? 0) >= turno.clave)
    if (suyo) alPintar(turno, 'tarjeta_visible', caja)
  })
  return caja
}

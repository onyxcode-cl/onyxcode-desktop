#!/usr/bin/env node
// Resume el JSONL de `LAZUNOX_MEDIR_LATENCIA`: mediana y p90 por tramo, separados por modo y modelo.
// Uso: node scripts/latencia/resumen.mjs medicion.jsonl [--json]
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

/** [nombre, desde, hasta]. `admision` es el acuse HTTP: solo aparece en su propio tramo, nunca como respuesta. */
export const TRAMOS = [
  ['clic → envío', 'clic', 'envio'],
  ['envío → acuse HTTP', 'envio', 'admision'],
  ['envío → 1.ª vuelta abierta', 'envio', 'vuelta'],
  ['envío → 1.er razonamiento', 'envio', 'primer_razonamiento'],
  ['envío → 1.er texto', 'envio', 'primer_texto'],
  ['envío → 1.ª herramienta', 'envio', 'primera_herramienta'],
  ['1.er texto → visible', 'primer_texto', 'primer_visible'],
  ['clic → 1.er texto visible', 'clic', 'primer_visible'],
  ['envío → fin del turno', 'envio', 'fin'],
  ['MP4 publicado → tarjeta', 'video_mp4', 'tarjeta_visible'],
  ['clic → tarjeta del MP4', 'clic', 'tarjeta_visible']
]

export const NO_MEDIDO =
  'No medido desde el escritorio: salida real de la petición al proveedor, transporte y clase de servicio (solo los conoce el motor).'

export function percentil(valores, p) {
  const v = [...valores].sort((a, b) => a - b)
  if (!v.length) return null
  const i = (v.length - 1) * p
  const abajo = Math.floor(i)
  return Math.round((v[abajo] + (v[Math.ceil(i)] - v[abajo]) * (i - abajo)) * 10) / 10
}

export function leer(texto) {
  const marcas = []
  let ilegibles = 0
  for (const linea of texto.split('\n')) {
    if (!linea.trim()) continue
    try {
      const m = JSON.parse(linea)
      if (m?.v === 1 && typeof m.hito === 'string' && Number.isFinite(m.t)) marcas.push(m)
      else ilegibles++
    } catch {
      ilegibles++
    }
  }
  return { marcas, ilegibles }
}

export function resumir(marcas) {
  const turnos = new Map()
  const grupos = new Map()
  const anotar = (grupo, tramo, ms) => {
    if (!grupos.has(grupo)) grupos.set(grupo, new Map())
    const g = grupos.get(grupo)
    if (!g.has(tramo)) g.set(tramo, [])
    g.get(tramo).push(ms)
  }
  for (const m of marcas) {
    if (m.hito.startsWith('video_')) anotar(`${m.modo ?? 'sin modo'} · video (${m.operacion ?? '?'})`, m.hito.slice(6), m.ms)
    if (m.turno === undefined) continue
    const clave = `${m.proceso}|${m.turno}`
    if (!turnos.has(clave)) turnos.set(clave, [])
    turnos.get(clave).push(m)
  }
  let fueraDeOrden = 0
  let sinRespuesta = 0
  for (const lista of turnos.values()) {
    const primero = (hito) => lista.find((m) => m.hito === hito)
    const envio = primero('envio')
    if (!envio) continue
    // Modelo declarado por el motor; si no llegó a abrir ninguna vuelta, el pedido, dicho como tal.
    const vuelta = primero('vuelta')
    const de = vuelta ?? envio
    const grupo = `${envio.modo} · ${de.proveedor}/${de.modelo}${de.variante ? ` (${de.variante})` : ''}${vuelta ? '' : ' [pedido, sin vuelta]'}`
    if (!['primer_razonamiento', 'primer_texto', 'primera_herramienta'].some(primero)) sinRespuesta++
    for (const [nombre, desde, hasta] of TRAMOS) {
      const b = primero(hasta)
      const a = desde === 'video_mp4' ? lista.findLast((m) => m.hito === desde && (!b || m.t <= b.t)) : primero(desde)
      if (!a || !b) continue
      if (b.t < a.t) fueraDeOrden++
      else anotar(grupo, nombre, b.t - a.t)
    }
    if (vuelta) anotar(grupo, 'vueltas (n)', lista.filter((m) => m.hito === 'vuelta').length)
    const reintentos = lista.filter((m) => m.hito === 'reintento').length
    if (reintentos) anotar(grupo, 'reintentos (n)', reintentos)
  }
  return {
    turnos: turnos.size,
    sinRespuesta,
    fueraDeOrden,
    tope: marcas.some((m) => m.hito === 'tope'),
    grupos: [...grupos].map(([grupo, tramos]) => ({
      grupo,
      tramos: [...tramos].map(([tramo, v]) => ({ tramo, casos: v.length, mediana: percentil(v, 0.5), p90: percentil(v, 0.9) }))
    }))
  }
}

function imprimir(r, ilegibles) {
  console.log(`${r.turnos} turnos, ${r.sinRespuesta} sin respuesta del modelo. Tiempos en ms.`)
  for (const { grupo, tramos } of r.grupos) {
    console.log(`\n${grupo}`)
    console.table(Object.fromEntries(tramos.map(({ tramo, ...n }) => [tramo, n])))
  }
  if (r.fueraDeOrden) console.log(`\n${r.fueraDeOrden} tramos descartados por ir hacia atrás en el tiempo.`)
  if (ilegibles) console.log(`${ilegibles} líneas ilegibles omitidas.`)
  if (r.tope) console.log('El archivo llegó a su tope: faltan los hitos posteriores.')
  console.log(`\n${NO_MEDIDO}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const archivo = process.argv.slice(2).find((a) => !a.startsWith('--'))
  if (!archivo) {
    console.error('Uso: node scripts/latencia/resumen.mjs medicion.jsonl [--json]')
    process.exitCode = 2
  } else {
    const { marcas, ilegibles } = leer(readFileSync(archivo, 'utf8'))
    const r = resumir(marcas)
    if (process.argv.includes('--json')) console.log(JSON.stringify({ ...r, ilegibles, noMedido: NO_MEDIDO }, null, 2))
    else imprimir(r, ilegibles)
  }
}

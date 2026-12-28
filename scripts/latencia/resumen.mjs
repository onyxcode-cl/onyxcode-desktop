#!/usr/bin/env node
// Resume el JSONL de `LAZUNOX_MEDIR_LATENCIA`: mediana y p90 por tramo, separados por modo y por el modelo que respondió.
// Aparte, sin entrar en esas medianas: envíos rechazados, contenido que esperó a que la persona lo viera y turnos con cambio de modelo.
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

const ESPERAS = { oculta: 'ventana oculta', fuera: 'fuera de la vista' }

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
  let aceptados = 0
  let conCambioDeModelo = 0
  let nuncaVisible = 0
  const rechazados = {}
  const rechazar = (motivo = 'sin detalle') => (rechazados[motivo] = (rechazados[motivo] ?? 0) + 1)
  // Un rechazo previo puede no tener turno.
  for (const m of marcas) if (m.hito === 'rechazo' && m.turno === undefined) rechazar(m.motivo)
  for (const lista of turnos.values()) {
    // Los hitos con modelo se escriben más tarde que ocurren: manda la hora.
    lista.sort((a, b) => a.t - b.t)
    const primero = (hito) => lista.find((m) => m.hito === hito)
    const envio = primero('envio')
    if (!envio) continue
    const vueltas = lista.filter((m) => m.hito === 'vuelta').sort((a, b) => a.n - b.n)
    // Sin acuse pero con respuesta (se cortó la conexión después de entregar): el motor lo aceptó.
    const rechazo = lista.find((m) => m.hito === 'rechazo' || (m.hito === 'admision' && m.aceptado === false))
    if (rechazo && !vueltas.length) {
      rechazar(rechazo.motivo)
      continue
    }
    aceptados++

    // El motor anuncia el respaldo al terminar la vuelta, pero toda su respuesta es de ese modelo.
    const cambios = lista.filter((m) => m.hito === 'cambio_modelo')
    const responde = vueltas.map((v) => cambios.findLast((c) => c.n === v.n) ?? v)
    const nombre = (m) => `${m.proveedor}/${m.modelo}`
    const cambio = cambios.length > 0 || responde.some((m) => m.distinto || nombre(m) !== nombre(envio))
    if (cambio) conCambioDeModelo++
    const grupoDe = (m) =>
      `${envio.modo} · ${nombre(m)}${m.variante ? ` (${m.variante})` : ''}` +
      (!vueltas.length ? ' [pedido, sin vuelta]' : cambio ? ` [turno con cambio de modelo; pedido ${nombre(envio)}]` : '')
    /** Modelo de la vuelta que produjo un hito: su `n` o, sin él, la última abierta hasta entonces. */
    const autor = (m) => {
      const i = m.n !== undefined ? vueltas.findIndex((v) => v.n === m.n) : vueltas.findLastIndex((v) => v.t <= m.t)
      return responde[Math.max(i, 0)] ?? envio
    }
    const texto = primero('primer_texto')
    const ultimo = texto ? autor(texto) : (responde.at(-1) ?? envio)
    const conAutor = ['vuelta', 'primer_razonamiento', 'primer_texto', 'primera_herramienta']

    if (!['primer_razonamiento', 'primer_texto', 'primera_herramienta'].some(primero)) sinRespuesta++
    if (texto && !primero('primer_visible')) nuncaVisible++
    for (const [nombreTramo, desde, hasta] of TRAMOS) {
      const b = primero(hasta)
      const a = desde === 'video_mp4' ? lista.findLast((m) => m.hito === desde && (!b || m.t <= b.t)) : primero(desde)
      if (!a || !b) continue
      if (b.t < a.t) fueraDeOrden++
      else
        anotar(
          grupoDe(conAutor.includes(hasta) ? autor(b) : ultimo),
          b.espero ? `${nombreTramo} [esperó: ${ESPERAS[b.espero] ?? b.espero}]` : nombreTramo,
          b.t - a.t
        )
    }
    const porGrupo = new Map()
    for (const m of responde) porGrupo.set(grupoDe(m), (porGrupo.get(grupoDe(m)) ?? 0) + 1)
    for (const [grupo, n] of porGrupo) anotar(grupo, 'vueltas (n)', n)
    const reintentos = lista.filter((m) => m.hito === 'reintento').length
    if (reintentos) anotar(grupoDe(ultimo), 'reintentos (n)', reintentos)
  }
  return {
    turnos: aceptados,
    sinRespuesta,
    rechazados,
    conCambioDeModelo,
    nuncaVisible,
    fueraDeOrden,
    tope: marcas.some((m) => m.hito === 'tope'),
    grupos: [...grupos].map(([grupo, tramos]) => ({
      grupo,
      tramos: [...tramos].map(([tramo, v]) => ({ tramo, casos: v.length, mediana: percentil(v, 0.5), p90: percentil(v, 0.9) }))
    }))
  }
}

function imprimir(r, ilegibles) {
  console.log(`${r.turnos} turnos aceptados, ${r.sinRespuesta} sin respuesta del modelo. Tiempos en ms.`)
  const motivos = Object.entries(r.rechazados).map(([motivo, n]) => `${motivo}: ${n}`)
  if (motivos.length) console.log(`Envíos rechazados, fuera de las medianas: ${motivos.join(', ')}.`)
  if (r.conCambioDeModelo)
    console.log(`${r.conCambioDeModelo} turnos cambiaron de modelo: van en grupos propios, con el modelo que respondió.`)
  if (r.nuncaVisible) console.log(`${r.nuncaVisible} turnos con texto que no llegó a verse antes de otro envío o del cierre.`)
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

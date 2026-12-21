#!/usr/bin/env node
/**
 * Evalúa un ensayo de Chat con un solo pedido y un solo MP4 archivado.
 * node scripts/video/evaluate-run.mjs <carpeta> --ffprobe <ruta> --seconds 15|libre --size 1080x1920|libre [--audio silent|required|any]
 * 0 = entrega autónoma y comprobaciones técnicas superadas, 2 = ensayo incompleto o fallido, 1 = datos inválidos.
 * Los registros proceden del ejecutor de pruebas. Nunca se ejecuta el HTML ni se siguen rutas de los JSON.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve, win32 } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

function readLog(path) {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.size > 64 * 1024 * 1024) throw Error('Registro inválido')
  return readFileSync(path, 'utf8')
}

function operationRecord(path) {
  const { args = {}, result } = JSON.parse(readLog(path))
  // Un error de narración puede ser texto plano. Aun así hay que auditar los argumentos.
  if (typeof result !== 'string') return { args, result }
  try {
    return { args, result: JSON.parse(result) }
  } catch {
    return { args }
  }
}

function validPreview(args, result) {
  const frames = result?.cuadros
  const times = result?.segundosRevisados ?? args.segundos
  const sent = result?.adjuntos
  return (
    typeof args.formato === 'string' &&
    !!args.formato &&
    typeof result?.composicion === 'string' &&
    !!result.composicion.trim() &&
    (!args.composicion || args.composicion === result.composicion) &&
    Array.isArray(frames) &&
    frames.length > 0 &&
    frames.every((p) => typeof p === 'string' && p.trim()) &&
    Array.isArray(times) &&
    times.length === frames.length &&
    times.every((n) => Number.isFinite(n) && n >= 0 && n < (result.duracion ?? 120)) &&
    Number.isInteger(sent?.enviados) &&
    sent.enviados >= frames.length &&
    sent.enviados === sent.pedidos &&
    Array.isArray(sent.noAdjuntados) &&
    !sent.noAdjuntados.length
  )
}

function reviewChain(dir, tools, errors) {
  const names = readdirSync(dir)
    .filter((n) => /^\d+-(cuadros|render)\.json$/.test(n))
    .sort((a, b) => parseInt(a, 10) - parseInt(b, 10))
  // El motor rechaza antes de llamar a la herramienta una llamada cortada por el límite de salida (finish: length):
  // no llega al servidor de video, así que no deja operación archivada. Sigue contando como error de la IA.
  const notExecuted = (e) => e.status === 'error' && /^La llamada a video_\w+ NO se ejecutó/.test(String(e.error ?? ''))
  const completed = tools.filter((e) => ['video_cuadros', 'video_render'].includes(e.tool) && ['completed', 'error'].includes(e.status) && !notExecuted(e))
  const reviewed = new Map()
  let matched = names.length === completed.length
  let missingReport = false
  let forced = tools.some((e) => e.tool === 'video_render' && e.input?.aceptar_avisos === true)
  let previews = 0,
    valid = 0,
    renders = 0,
    unreviewed = 0,
    final
  for (const [index, name] of names.entries()) {
    const time = parseInt(name, 10)
    const { args, result } = operationRecord(join(dir, name))
    const event = completed[index]
    const preview = name.endsWith('-cuadros.json')
    if (
      event?.tool !== (preview ? 'video_cuadros' : 'video_render') ||
      (event?.input?.formato && event.input.formato !== args.formato) ||
      (event?.input?.composicion && event.input.composicion !== args.composicion)
    )
      matched = false
    if (preview) {
      previews++
      // La misma ruta puede recibir HTML nuevo. Una actualización fallida invalida la previsualización anterior.
      reviewed.delete(args.composicion)
      if (event?.status === 'completed' && validPreview(args, result)) {
        valid++
        reviewed.set(result.composicion, { time, format: args.formato })
      }
      continue
    }
    renders++
    final = result
    // Acreditar una abreviatura solo cuando el servidor deja constancia de ambas rutas
    // y la ruta completa coincide con la composición revisada.
    const resolved =
      typeof args.composicion === 'string' &&
      /^\.?composicion-[a-f0-9-]+\/index\.html$/.test(args.composicion) &&
      result?.composicionRecibida === args.composicion
        ? '.lazunox/trabajo/video/' + args.composicion.replace(/^\./, '')
        : args.composicion
    const previous = reviewed.get(resolved)
    if (
      !previous ||
      previous.time >= time ||
      previous.format !== args.formato ||
      (result?.composicion && result.composicion !== resolved) ||
      (event?.status === 'completed' && result?.composicion !== resolved)
    )
      unreviewed++
    if (args.aceptar_avisos === true || result?.entrega || result?.avisosSinCorregir?.length) forced = true
    if (event?.status === 'completed' && !Array.isArray(result?.avisosSinCorregir)) missingReport = true
  }
  if (!matched) errors.push('Las operaciones archivadas no coinciden con la actividad de la IA')
  if (missingReport) errors.push('Falta el informe de bloqueo en una exportación')
  if (unreviewed) errors.push('Se intentó exportar sin vista previa válida de la misma composición y formato')
  if (forced) errors.push('Hay avisos graves pendientes o se intentó aceptar avisos durante el ensayo')
  return { final, previews, valid, renders, unreviewed }
}

function probeFile(path, ffprobe) {
  const result = spawnSync(
    resolve(ffprobe),
    [
      '-v',
      'error',
      '-protocol_whitelist',
      'file',
      '-f',
      'mov',
      '-threads',
      '1',
      '-count_frames',
      '-show_entries',
      'stream=codec_type,codec_name,width,height,duration,avg_frame_rate,nb_read_frames:format=duration',
      '-of',
      'json',
      '-i',
      path
    ],
    { encoding: 'utf8', timeout: 90000, maxBuffer: 1024 * 1024 }
  )
  if (result.error) throw result.error
  if (result.status !== 0 || result.stderr.trim()) return null
  return JSON.parse(result.stdout)
}

const FORMATS = ['1080x1920', '1080x1080', '1920x1080']

function checkMedia(probe, { seconds, size, audio }) {
  const failures = []
  const streams = probe?.streams ?? []
  const videos = streams.filter((s) => s.codec_type === 'video')
  const audioTracks = streams.filter((s) => s.codec_type === 'audio').length
  const video = videos[0]
  if (videos.length !== 1 || video.codec_name !== 'h264') return { cumple: false, fallos: ['Se esperaba una sola pista de video H.264'] }
  const dimensions = video.width + 'x' + video.height
  const [n, d] = String(video.avg_frame_rate).split('/').map(Number)
  const frames = Number(video.nb_read_frames)
  const duration = Number(video.duration)
  // «libre»: el pedido no fijó formato o duración. Se acepta cualquier formato de la app y la duración que eligió el modelo,
  // siempre que video, contenedor y fotogramas sean coherentes entre sí.
  if (size === 'libre' ? !FORMATS.includes(dimensions) : dimensions !== size) failures.push('Dimensiones distintas al pedido')
  if (n / d !== 30) failures.push('La pista no está a 30 fps')
  const target = seconds === 'libre' ? (Number.isFinite(duration) && duration > 0 && duration <= 120 ? duration : NaN) : seconds
  if (seconds === 'libre' && !(target > 0)) failures.push('Duración del video o del contenedor incorrecta')
  else {
    if (frames !== Math.round(target * 30)) failures.push('Cantidad de fotogramas incorrecta')
    if (![duration, Number(probe.format?.duration)].every((s) => Math.abs(s - target) <= 1 / 30))
      failures.push('Duración del video o del contenedor incorrecta')
  }
  if (audio === 'silent' && audioTracks) failures.push('Se pidió silencio')
  if (audio === 'required' && !audioTracks) failures.push('Falta la pista de audio')
  return {
    cumple: !failures.length,
    fallos: failures,
    dimensiones: dimensions,
    fps: n / d,
    fotogramas: frames,
    segundos: duration,
    pistasAudio: audioTracks
  }
}

async function verifyArchive(dir, entry, result) {
  // Solo el archivo simple anunciado por el ejecutor. La ruta de la herramienta pertenece a un perfil temporal.
  if (typeof entry?.name !== 'string' || !/^\d+-[^/\\:\0]+\.mp4$/i.test(entry.name) || typeof result?.ruta !== 'string') return null
  if (entry.name.replace(/^\d+-/, '').normalize() !== win32.basename(result.ruta).normalize() || entry.bytes !== result.bytes) return null
  const path = join(dir, entry.name)
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat?.isFile() || stat.size !== entry.bytes || stat.size < 16) return null
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex') === entry.sha256 ? path : null
}

function status(sent, limited, archive, errors, technical, code, pendingQuestion) {
  // Un 429 sin MP4 mide disponibilidad. No es una muestra de calidad estética.
  if (!archive && limited) return 'limite_proveedor'
  if (!sent.length) return 'sin_pedido'
  if (!archive && pendingQuestion) return 'espera_respuesta'
  if (!archive && code === 124) return 'tiempo_agotado'
  if (errors.length) return 'entrega_no_acreditada'
  return technical?.cumple ? 'verificacion_tecnica_superada' : 'fallo_tecnico'
}

// Una entrada y salida a cero no bastan para acreditar que una producción larga fue gratuita.
function verifiedZeroPrice(price) {
  const zero = (rate) => rate?.input === 0 && rate.output === 0 && rate.cache?.read === 0 && rate.cache.write === 0
  return (
    zero(price) &&
    (price.unverified === undefined || price.unverified === false) &&
    (price.tiers === undefined || (Array.isArray(price.tiers) && price.tiers.every(zero))) &&
    (price.experimentalOver200K === undefined || zero(price.experimentalOver200K))
  )
}

export async function evaluateRun(folder, { seconds, size, audio = 'any', ffprobe, freeOnly = false }, probe = probeFile) {
  if (
    !(seconds === 'libre' || (seconds > 0 && seconds <= 120)) ||
    !(size === 'libre' || /^[1-9]\d{0,4}x[1-9]\d{0,4}$/.test(size)) ||
    !['silent', 'required', 'any'].includes(audio) ||
    !ffprobe
  )
    throw Error('Parámetros inválidos')
  const dir = resolve(folder)
  const { model, prompt } = JSON.parse(readLog(join(dir, 'prompt.json')))
  if (![model?.providerID, model?.modelID].every((field) => typeof field === 'string' && field.trim())) throw Error('Falta el modelo')
  const expected = model.providerID + '/' + model.modelID
  const lines = readLog(join(dir, 'actividad.jsonl'))
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line))
  const events = (type) => lines.filter(({ event }) => event === type).map(({ value }) => value)
  const sent = events('pedido-enviado')
  const checked = events('pedido-verificado')
  const turns = events('turno')
  const models = [...new Set(turns.map((turn) => turn.provider + '/' + turn.model))]
  const catalog = events('modelo-verificado').at(-1)
  const price = catalog?.cost ?? catalog?.tarifasDeCatalogo
  const completeCosts = turns.length && turns.every(({ cost }) => Number.isFinite(cost) && cost >= 0)
  const zeroPrice = verifiedZeroPrice(price)
  const protectedRequest = checked.length > 0 && checked.every((v) => v.soloGratis === true)
  const zeroTurns = !!completeCosts && turns.every(({ cost }) => cost === 0)
  const finished = lines.findLast(({ event }) => event === 'fin')
  const end = finished?.value
  const files = events('mp4')
  const errors = []
  if (freeOnly) {
    if (!zeroPrice) errors.push('Falta la tarifa completa a cero, incluida la caché y los tramos')
    if (!protectedRequest) errors.push('No consta la protección gratuita en el historial del motor')
    if (!zeroTurns) errors.push('Se desconoce el coste de algún turno o se registró un cargo')
  }
  const tools = events('tool')
  const firstPreview = tools.findIndex((e) => e.tool === 'video_cuadros')
  const questions = tools.filter((e) => e.tool === 'question')
  const pendingQuestion = ['running', 'pending'].includes(questions.at(-1)?.status)
  // La respuesta a una consulta de la herramienta no siempre se registra como mensaje humano.
  if (questions.some((e) => e.status === 'completed')) errors.push('Se respondió una pregunta durante la generación')
  if (pendingQuestion) errors.push('Hay una pregunta pendiente')
  const { final: result, previews, valid, renders, unreviewed } = reviewChain(dir, tools, errors)
  const archive = files.length === 1 ? await verifyArchive(dir, files[0], result) : null
  if (
    !prompt?.trim() ||
    sent.length !== 1 ||
    sent[0].turnosHumanos !== 1 ||
    !checked.length ||
    checked.some((v) => v.mensajesHumanos !== 1)
  )
    errors.push('No se acredita un único pedido humano')
  if (
    models.length !== 1 ||
    models[0] !== expected ||
    catalog?.id !== model.modelID ||
    (catalog?.provider && catalog.provider !== model.providerID) ||
    checked.some((v) => v.modelo && v.modelo !== expected)
  )
    errors.push('No se acredita el modelo solicitado')
  if (end?.code !== 0 || turns.at(-1)?.finish !== 'stop' || turns.at(-1)?.error) errors.push('Sesión sin cierre satisfactorio')
  if (!archive || end?.files?.length !== 1 || end.files[0] !== files[0]?.name)
    errors.push('Falta el MP4 del último render o no coincide con el archivo registrado')
  if (tools.findLast((e) => e.tool === 'video_render')?.status !== 'completed') errors.push('No consta que la IA completara video_render')
  const technical = archive ? checkMedia(probe(archive, ffprobe), { seconds, size, audio }) : null
  const limited = events('cuota').length > 0 || turns.some((turn) => turn.status === 429)
  return {
    estado: status(sent, limited, archive, errors, technical, end?.code, pendingQuestion),
    entregaAutonoma: !errors.length,
    fallosEntrega: errors,
    tecnica: technical,
    revisionVisual: archive
      ? 'Pendiente. Revisar composición, legibilidad, fidelidad al pedido y ritmo en movimiento.'
      : 'Sin MP4 verificable.',
    modeloSolicitado: expected,
    modelosObservados: models,
    tarifaBaseCero: Number.isFinite(price?.input) && Number.isFinite(price.output) ? price.input === 0 && price.output === 0 : null,
    tarifaCompletaCero: zeroPrice,
    proteccionGratuitaVerificada: protectedRequest,
    todosLosTurnosSinCargo: zeroTurns,
    costoReportadoUSD: completeCosts ? Number(turns.reduce((sum, turn) => sum + turn.cost, 0).toPrecision(12)) : null,
    posibleCuota: limited,
    turnosIA: turns.length,
    turnosHumanos: checked.at(-1)?.mensajesHumanos ?? sent[0]?.turnosHumanos ?? null,
    historialVerificado: checked.length > 0,
    segundosEnsayo: Number.isFinite(finished?.ms) ? finished.ms / 1000 : null,
    vistasPrevias: previews,
    vistasPreviasValidas: valid,
    lecturasAntesDeCrear: tools.filter((e, i) => (firstPreview < 0 || i < firstPreview) && e.tool === 'read' && e.status === 'completed')
      .length,
    intentosRender: renders,
    intentosSinVistaPrevia: unreviewed,
    reintentosRender: Math.max(0, renders - 1),
    avisosFinales: result?.avisos?.length ?? null,
    avisosSinCorregir: result?.avisosSinCorregir?.length ?? null,
    porcentajeQuieto: result?.movimiento?.porcentajeQuieto ?? null,
    mp4: archive ? { archivo: files[0].name, bytes: files[0].bytes, sha256: files[0].sha256 } : null
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const str = { type: 'string' }
    const { values, positionals } = parseArgs({
      options: { ffprobe: str, seconds: str, size: str, audio: str, 'free-only': { type: 'boolean' } },
      allowPositionals: true
    })
    if (positionals.length !== 1) throw Error('Falta el directorio')
    const result = await evaluateRun(positionals[0], { ...values, seconds: values.seconds === 'libre' ? 'libre' : Number(values.seconds), freeOnly: values['free-only'] })
    console.log(JSON.stringify(result, null, 2))
    if (!result.entregaAutonoma || !result.tecnica?.cumple) process.exitCode = 2
  } catch {
    console.error(
      'Revisa los registros y los argumentos de evaluate-run.mjs <carpeta> --ffprobe <ruta> --seconds 15 --size 1080x1920 [--audio silent|required|any] [--free-only]'
    )
    process.exitCode = 1
  }
}

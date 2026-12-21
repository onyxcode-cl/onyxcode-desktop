import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { evaluateRun } from './evaluate-run.mjs'

const options = { size: '1080x1920', seconds: 15, audio: 'silent', ffprobe: 'doble' }
function recording(t) {
  const folder = mkdtempSync(join(tmpdir(), 'evaluacion-video-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const write = (file, obj) => writeFileSync(join(folder, file), JSON.stringify(obj))
  write('prompt.json', { prompt: 'Mi encargo confidencial', model: { providerID: 'demo', modelID: 'abc' } })
  const catalog = { id: 'abc', cost: { input: 0, output: 0 } }
  const events = [
    { event: 'modelo-verificado', value: catalog },
    { event: 'pedido-enviado', value: { turnosHumanos: 1 } }
  ]
  const log = () => writeFileSync(join(folder, 'actividad.jsonl'), events.map((evt) => JSON.stringify(evt)).join('\n'))
  return { folder, write, catalog, events, log }
}

function fixture(t) {
  const { folder, write, catalog, events, log } = recording(t)
  const movie = Buffer.alloc(24, 1)
  movie.write('ftyp', 4)
  const name = '1-Animación.mp4'
  const output = { name, bytes: movie.length, sha256: createHash('sha256').update(movie).digest('hex') }
  const composicion = '.lazunox/trabajo/video/composicion-a/index.html'
  const args = { composicion, formato: 'vertical', duracion: 15, fps: 30, nombre: 'Animación' }
  const preview = {
    composicion,
    avisos: [],
    segundosRevisados: [0.5, 12],
    cuadros: ['cuadro-1.png', 'cuadro-2.png'],
    adjuntos: { pedidos: 3, enviados: 3, noAdjuntados: [] },
    hojaContactos: 'hoja.png'
  }
  const first = { args: { ...args }, result: 'Acorta la frase 5 de narracion o dale más tiempo.' }
  const render = {
    composicion,
    ruta: 'C:\\prueba\\Animación.mp4',
    bytes: movie.length,
    avisos: ['Revisión de una transición'],
    avisosSinCorregir: [],
    movimiento: { porcentajeQuieto: 18 }
  }
  const turn = { provider: 'demo', model: 'abc', cost: 0, finish: 'stop' }
  const check = { mensajesHumanos: 1 }
  const previewEvent = { tool: 'video_cuadros', status: 'completed', input: { formato: 'vertical', segundos: [0.5, 12] } }
  events.push(
    { event: 'tool', value: previewEvent },
    { event: 'tool', value: { tool: 'video_render', status: 'error', input: first.args } },
    { event: 'tool', value: { tool: 'video_render', status: 'running', input: args } },
    { event: 'tool', value: { tool: 'video_render', status: 'completed', input: args } },
    { event: 'pedido-verificado', value: check },
    { event: 'turno', value: { ...turn, finish: 'tool-calls' } },
    { event: 'turno', value: turn },
    { event: 'mp4', value: output },
    { event: 'fin', value: { files: [name], code: 0 }, ms: 17000 }
  )
  const video = {
    codec_type: 'video',
    codec_name: 'h264',
    width: 1080,
    height: 1920,
    duration: '15',
    avg_frame_rate: '30/1',
    nb_read_frames: '450'
  }
  const probe = { streams: [video], format: { duration: '15' } }
  writeFileSync(join(folder, name), movie)
  function save() {
    log()
    write('23-cuadros.json', { args: previewEvent.input, result: JSON.stringify(preview) })
    write('91-render.json', first)
    write('111-render.json', { args, result: JSON.stringify(render) })
  }
  const run = (extra = {}, reader = () => probe) => {
    save()
    return evaluateRun(folder, { ...options, ...extra }, reader)
  }
  return { run, turn, events, catalog, check, output, render, args, video, probe, preview, previewEvent, first, write }
}

test('separa la entrega de la valoración estética y cuenta reintentos por operación, no por estado', async (t) => {
  const r = await fixture(t).run()
  assert.equal(r.estado, 'verificacion_tecnica_superada')
  assert.equal(r.entregaAutonoma, true)
  assert.equal(r.tecnica.cumple, true)
  assert.equal(r.tecnica.fotogramas, 450)
  assert.equal(r.turnosIA, 2)
  assert.equal(r.turnosHumanos, 1)
  assert.equal(r.segundosEnsayo, 17)
  assert.equal(r.tarifaBaseCero, true)
  assert.equal(r.costoReportadoUSD, 0)
  assert.equal(r.vistasPrevias, 1)
  assert.equal(r.vistasPreviasValidas, 1)
  assert.equal(r.intentosSinVistaPrevia, 0)
  assert.equal(r.intentosRender, 2)
  assert.equal(r.reintentosRender, 1)
  assert.equal(r.avisosFinales, 1)
  assert.equal(r.porcentajeQuieto, 18)
  assert.match(r.revisionVisual, /Pendiente/)
  assert.doesNotMatch(JSON.stringify(r), /confidencial|prueba/)
})

test('una entrega gratuita exige protección en el motor, tarifas completas y todos los turnos sin cargo', async (t) => {
  const { run, turn, check, catalog } = fixture(t)
  const verify = () => run({ freeOnly: true })
  assert.equal((await verify()).entregaAutonoma, false)
  const zero = { input: 0, output: 0, cache: { read: 0, write: 0 } }
  catalog.cost = zero
  assert.equal((await verify()).entregaAutonoma, false)
  check.soloGratis = true
  const result = await verify()
  assert.equal(result.proteccionGratuitaVerificada, true)
  assert.equal(result.estado, 'verificacion_tecnica_superada')
  for (const cost of [undefined, 0.001, -1]) {
    turn.cost = cost
    assert.equal((await verify()).entregaAutonoma, false)
  }
  turn.cost = 0
  const extra = { ...zero, cache: { read: 0, write: 2 } }
  for (const rate of [extra, { unverified: true }, { tiers: [extra] }, { tiers: {} }, { experimentalOver200K: extra }]) {
    catalog.cost = { ...zero, ...rate }
    const report = await verify()
    assert.equal(report.tarifaBaseCero, true)
    assert.equal(report.tarifaCompletaCero, false)
    assert.equal(report.entregaAutonoma, false)
  }
  assert.equal((await run()).entregaAutonoma, true)
})

test('distingue el vencimiento del ensayo, la espera de una respuesta y la cuota', async (t) => {
  const { folder, events, log } = recording(t)
  events.push({ event: 'tool', value: { tool: 'read', status: 'completed' } }, { event: 'fin', value: { code: 124 } })
  log()
  const timeout = await evaluateRun(folder, options)
  assert.equal(timeout.estado, 'tiempo_agotado')
  assert.equal(timeout.costoReportadoUSD, null)
  assert.equal(timeout.lecturasAntesDeCrear, 1)
  events.splice(-1, 0, { event: 'tool', value: { tool: 'question', status: 'running' } })
  log()
  assert.equal((await evaluateRun(folder, options)).estado, 'espera_respuesta')
})

test('una pregunta contestada también interrumpe la autonomía aunque exista un solo mensaje humano', async (t) => {
  const { run, events } = fixture(t)
  events.splice(2, 0, { event: 'tool', value: { tool: 'question', status: 'completed' } })
  const r = await run()
  assert.equal(r.entregaAutonoma, false)
  assert.equal(r.tecnica.cumple, true)
})

test('una entrega puede incumplir formato, duración, FPS, fotogramas o audio', async (t) => {
  const { run, probe, video } = fixture(t)
  Object.assign(video, { height: 1080, avg_frame_rate: '24/1', nb_read_frames: '360' })
  probe.format.duration = '17'
  probe.streams.push({ codec_type: 'audio' })
  const r = await run()
  assert.equal(r.estado, 'fallo_tecnico')
  assert.equal(r.entregaAutonoma, true)
  assert.equal(r.tecnica.cumple, false)
  assert.equal(r.tecnica.fallos.length, 5)
  assert.equal((await run({ audio: 'required' })).tecnica.fallos.length, 4)
  assert.equal((await run({}, () => null)).tecnica.cumple, false)
})

test('detecta cambios de modelo y distingue tarifas, costos informados y datos ausentes', async (t) => {
  const { run, catalog, turn } = fixture(t)
  catalog.cost.output = 5
  turn.cost = 0.002
  turn.model = 'otro'
  const r = await run()
  assert.equal(r.entregaAutonoma, false)
  assert.deepEqual(r.modelosObservados, ['demo/abc', 'demo/otro'])
  assert.equal(r.tarifaBaseCero, false)
  assert.equal(r.costoReportadoUSD, 0.002)
  delete turn.cost
  delete catalog.cost
  const incomplete = await run()
  assert.equal(incomplete.tarifaBaseCero, null)
  assert.equal(incomplete.costoReportadoUSD, null)
})

test('rechaza una corrección humana, bloqueos y la aceptación forzada por separado', async (t) => {
  const { run, check, render, args } = fixture(t)
  check.mensajesHumanos = 2
  assert.equal((await run()).entregaAutonoma, false)
  check.mensajesHumanos = 1
  render.avisosSinCorregir.push('Título cortado')
  assert.equal((await run()).entregaAutonoma, false)
  render.avisosSinCorregir = []
  args.aceptar_avisos = true
  assert.equal((await run()).entregaAutonoma, false)
})

test('la declaración inicial de un único pedido no sustituye al historial de la sesión', async (t) => {
  const { run, events } = fixture(t)
  events.splice(
    events.findIndex((e) => e.event === 'pedido-verificado'),
    1
  )
  const result = await run()
  assert.equal(result.historialVerificado, false)
  assert.equal(result.estado, 'entrega_no_acreditada')
  assert.equal(result.entregaAutonoma, false)
  assert.equal(result.tecnica.cumple, true)
})

test('una abreviatura exige la ruta confirmada y los cuadros de ese mismo identificador', async (t) => {
  const { run, render, args } = fixture(t)
  args.composicion = '.composicion-a/index.html'
  render.composicionRecibida = args.composicion
  assert.equal((await run()).entregaAutonoma, true)
  delete render.composicionRecibida
  assert.equal((await run()).entregaAutonoma, false)
  args.composicion = 'composicion-b/index.html'
  render.composicionRecibida = args.composicion
  assert.equal((await run()).entregaAutonoma, false)
})
test('cada intento requiere cuadros válidos anteriores de la misma composición y formato', async (t) => {
  const { run, preview, previewEvent, first, args, render } = fixture(t)
  first.args.composicion = 'otra.html'
  assert.equal((await run()).intentosSinVistaPrevia, 1)
  first.args.composicion = args.composicion
  render.composicion = 'otra.html'
  assert.equal((await run()).intentosSinVistaPrevia, 1)
  render.composicion = args.composicion
  previewEvent.input.formato = 'horizontal'
  assert.equal((await run()).intentosSinVistaPrevia, 2)
  previewEvent.input.formato = 'vertical'
  preview.adjuntos.enviados = 0
  assert.equal((await run()).vistasPreviasValidas, 0)
  preview.adjuntos.enviados = 3
  preview.cuadros = []
  assert.equal((await run()).entregaAutonoma, false)
})

test('una actualización fallida de la misma ruta impide usar la revisión anterior o una posterior al render', async (t) => {
  const { run, events, preview, previewEvent, write } = fixture(t)
  const input = { composicion: preview.composicion, formato: 'vertical' }
  const failed = { tool: 'video_cuadros', status: 'error', input }
  const index = events.findIndex((e) => e.value === previewEvent)
  events.splice(index + 1, 0, { event: 'tool', value: failed })
  write('47-cuadros.json', { args: input, result: 'El video superó el tiempo máximo.' })
  events.splice(
    events.findIndex((e) => e.event === 'pedido-verificado'),
    0,
    { event: 'tool', value: { ...previewEvent, input } }
  )
  write('125-cuadros.json', { args: input, result: JSON.stringify(preview) })
  const r = await run()
  assert.equal(r.vistasPreviasValidas, 2)
  assert.equal(r.intentosSinVistaPrevia, 2)
  assert.equal(r.entregaAutonoma, false)
})

test('reconoce un permiso forzado en un intento previo fallido incluso si respondió texto plano', async (t) => {
  const { run, first, events } = fixture(t)
  const tool = events.find((e) => e.value.input === first.args)
  tool.value.input = { ...first.args }
  first.args.aceptar_avisos = true
  assert.equal((await run()).entregaAutonoma, false)
  first.args.aceptar_avisos = false
  tool.value.input.aceptar_avisos = true
  assert.equal((await run()).entregaAutonoma, false)
  tool.value.input.aceptar_avisos = false
  first.result = JSON.stringify({ entrega: 'Hay avisos graves pendientes', avisosSinCorregir: ['Texto tapado'] })
  assert.equal((await run()).entregaAutonoma, false)
})

test('un archivo de resultado aislado no reemplaza la actividad de la IA ni los informes de revisión', async (t) => {
  const { run, render, events } = fixture(t)
  delete render.avisosSinCorregir
  assert.match((await run()).fallosEntrega.join(), /informe de bloqueo/)
  render.avisosSinCorregir = []
  events.splice(
    events.findIndex((e) => e.value.status === 'error'),
    1
  )
  assert.match((await run()).fallosEntrega.join(), /operaciones archivadas/)
})

test('no llama a ffprobe si el archivo cambió o el registro intenta salir de la carpeta', async (t) => {
  const { run, output } = fixture(t)
  output.sha256 = '0'.repeat(64)
  assert.equal((await run({}, assert.fail)).mp4, null)
  output.name = '../1-Animación.mp4'
  assert.equal((await run({}, assert.fail)).entregaAutonoma, false)
})

for (const quota of ['turno', 'cuota'])
  test('la CLI distingue el límite del proveedor con evento ' + quota, (t) => {
    const { log, events, folder } = recording(t)
    const value =
      quota === 'turno' ? { provider: 'demo', model: 'abc', status: 429, cost: 0 } : { status: 'retry', reason: 'rate limit 429' }
    events.push({ event: quota, value }, { event: 'fin', value: { code: 1, files: [] } })
    log()
    const script = fileURLToPath(new URL('./evaluate-run.mjs', import.meta.url))
    const cli = spawnSync(process.execPath, [script, folder, '--seconds', '15', '--size', options.size, '--ffprobe', 'doble'], {
      timeout: 5000,
      encoding: 'utf8'
    })
    assert.equal(cli.status, 2)
    const r = JSON.parse(cli.stdout)
    assert.equal(r.estado, 'limite_proveedor')
    assert.equal(r.posibleCuota, true)
    assert.equal(r.entregaAutonoma, false)
    assert.equal(r.turnosIA, quota === 'cuota' ? 0 : 1)
    assert.equal(r.costoReportadoUSD, quota === 'cuota' ? null : 0)
    assert.equal(r.intentosRender, 0)
    assert.equal(r.tecnica, null)
  })

test('un pedido sin formato ni duración acepta lo que elija el modelo si es coherente', async (t) => {
  const { run, probe, video } = fixture(t)
  Object.assign(video, { width: 1920, height: 1080, duration: '20', nb_read_frames: '600' })
  probe.format.duration = '20'
  const free = await run({ seconds: 'libre', size: 'libre' })
  assert.equal(free.tecnica.cumple, true)
  assert.equal(free.tecnica.dimensiones, '1920x1080')
  assert.equal(free.tecnica.segundos, 20)
  // Lo pedido sigue mandando cuando se indicó.
  assert.equal((await run({ seconds: 15, size: 'libre' })).tecnica.cumple, false)
  assert.equal((await run({ seconds: 'libre', size: '1080x1920' })).tecnica.cumple, false)
  // Incoherente: fotogramas que no corresponden a la duración, o un formato que la app no produce.
  video.nb_read_frames = '590'
  assert.deepEqual((await run({ seconds: 'libre', size: 'libre' })).tecnica.fallos, ['Cantidad de fotogramas incorrecta'])
  Object.assign(video, { width: 720, height: 1280, nb_read_frames: '600' })
  assert.deepEqual((await run({ seconds: 'libre', size: 'libre' })).tecnica.fallos, ['Dimensiones distintas al pedido'])
  await assert.rejects(run({ seconds: 'cualquiera', size: 'libre' }))
})

test('una llamada que el motor no ejecutó por el límite de salida no exige operación archivada', async (t) => {
  const { run, events } = fixture(t)
  events.splice(2, 0, {
    event: 'tool',
    value: { tool: 'video_cuadros', status: 'error', input: {}, error: 'La llamada a video_cuadros NO se ejecutó: la respuesta llegó al límite de salida (finish: length).' }
  })
  const r = await run()
  assert.ok(!r.fallosEntrega.includes('Las operaciones archivadas no coinciden con la actividad de la IA'))
  // Cualquier otro error sin archivo sigue rompiendo la cadena.
  events[2].value.error = 'Error interno'
  assert.ok((await run()).fallosEntrega.includes('Las operaciones archivadas no coinciden con la actividad de la IA'))
})

// Pruebas de la lógica pura del arnés desde la app: node --test scripts/video/banco-app/registro.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  Observador,
  RECORDATORIO_CABECERA,
  RECORDATORIO_CLAVE,
  bloqueoPorReintento,
  cuotaAgotada,
  decidirCierre,
  esRecordatorio,
  fidelidadModo,
  mensajesDeUsuario,
  operacionesVideo,
  resultadoHerramienta,
  turnoDe
} from './lib/registro.mjs'
import { resumenActividad, clasificar } from '../banco/clasificar.mjs'

const repo = join(dirname(fileURLToPath(import.meta.url)), '../../..')

const usuario = (id, text, metadata) => ({ info: { id, role: 'user', time: { created: 1 } }, parts: [{ type: 'text', text, ...(metadata ? { metadata } : {}) }] })
const asistente = (id, parts, extra = {}) => ({
  info: { id, role: 'assistant', providerID: 'opencode', modelID: 'm', cost: 0, finish: 'stop', time: { created: 10, completed: 20 }, ...extra },
  parts
})
const herramienta = (id, tool, status, input, salida, start = 1000) => ({
  type: 'tool',
  id,
  tool,
  state: { status, input, ...(status === 'error' ? { error: salida } : { output: salida }), time: { start } }
})

test('las constantes del recordatorio coinciden con las de la app (src/shared/video-intent.ts)', () => {
  const src = readFileSync(join(repo, 'src/shared/video-intent.ts'), 'utf8')
  assert.match(src, new RegExp(`VIDEO_REMINDER_KEY = '${RECORDATORIO_CLAVE}'`))
  assert.ok(src.includes(`VIDEO_REMINDER_HEAD = '${RECORDATORIO_CABECERA}'`))
})

test('el recordatorio de la app no cuenta como mensaje de la persona', () => {
  const msgs = [
    usuario('u1', 'haz un video', { lazunox_free_only: true }),
    asistente('a1', [{ type: 'text', text: 'idea' }]),
    usuario('u2', RECORDATORIO_CABECERA + ' crea el video', { lazunox: RECORDATORIO_CLAVE }),
    usuario('u3', 'texto con cabecera sin marca: ' + RECORDATORIO_CABECERA)
  ]
  const { humanos, recordatorios } = mensajesDeUsuario(msgs)
  assert.deepEqual(recordatorios.map((r) => r.id), ['u2'])
  assert.deepEqual(humanos.map((h) => h.id), ['u1', 'u3'])
  assert.equal(humanos[0].soloGratis, true)
  assert.equal(humanos[1].soloGratis, false)
  // Por cabecera, aun sin metadatos (historial antiguo), y nunca una parte sintética.
  assert.equal(esRecordatorio([{ type: 'text', text: RECORDATORIO_CABECERA + ' x' }]), true)
  assert.equal(esRecordatorio([{ type: 'text', synthetic: true, text: RECORDATORIO_CABECERA }]), false)
})

test('operaciones de video: orden por inicio, solo terminadas y ejecutadas, nombres únicos y JSON extraído', () => {
  const msgs = [
    asistente('a1', [
      herramienta('t1', 'video_cuadros', 'completed', { formato: 'vertical' }, '{"composicion":"x"}', 5000),
      herramienta('t2', 'video_render', 'error', { composicion: 'x' }, 'Error: {"avisos":["a"],"intento":1}', 6000),
      herramienta('t3', 'video_render', 'running', {}, '', 7000),
      herramienta('t4', 'video_render', 'error', {}, 'La llamada a video_render NO se ejecutó: argumentos cortados', 8000),
      herramienta('t5', 'read', 'completed', {}, 'x', 100)
    ]),
    asistente('a2', [herramienta('t6', 'video_cuadros', 'completed', {}, 'texto sin json', 5000)])
  ]
  const ops = operacionesVideo(msgs, 1000)
  assert.deepEqual(
    ops.map((o) => o.archivo),
    ['4000-cuadros.json', '4001-cuadros.json', '5000-render.json']
  )
  assert.equal(ops[2].result, '{"avisos":["a"],"intento":1}')
  assert.equal(ops[1].result, 'texto sin json')
  assert.equal(resultadoHerramienta({ status: 'completed', output: 'pre {"a":1} post' }), '{"a":1}')
})

test('el observador emite cada cambio de estado una vez, el avance y el recordatorio', () => {
  const ev = []
  const o = new Observador((e, v) => ev.push([e, v]))
  const m1 = [usuario('u1', 'pedido'), asistente('a1', [herramienta('t1', 'video_cuadros', 'running', {}, '')])]
  o.actualizar(m1, { type: 'busy' })
  o.actualizar(m1, { type: 'busy' })
  const m2 = [
    usuario('u1', 'pedido'),
    asistente('a1', [herramienta('t1', 'video_cuadros', 'completed', {}, '{}')]),
    usuario('u2', RECORDATORIO_CABECERA, { lazunox: RECORDATORIO_CLAVE }),
    asistente('a2', [])
  ]
  o.actualizar(m2, { type: 'retry', attempt: 1, message: 'x' })
  assert.deepEqual(
    ev.map(([e, v]) => e + (v.status ? ':' + v.status : '')),
    ['tool:running', 'avance:busy', 'tool:completed', 'recordatorio', 'reintento-motor', 'avance:retry']
  )
  assert.equal(ev.find(([e]) => e === 'recordatorio')[1].pasosAntes, 1)
})

test('cierre: espera el silencio tras el último paso (margen para el recordatorio de la app)', () => {
  const ultimo = asistente('a', [])
  assert.equal(decidirCierre({ estado: { type: 'busy' }, ultimo, ultimoCambioMs: 0, ahoraMs: 99999 }), 'seguir')
  assert.equal(decidirCierre({ estado: { type: 'idle' }, ultimo, ultimoCambioMs: 0, ahoraMs: 10000 }), 'seguir')
  assert.equal(decidirCierre({ estado: { type: 'idle' }, ultimo, ultimoCambioMs: 0, ahoraMs: 25000 }), 'terminado')
  assert.equal(decidirCierre({ estado: { type: 'idle' }, ultimo: { info: { time: {} } }, ultimoCambioMs: 0, ahoraMs: 1e9 }), 'seguir')
  assert.equal(decidirCierre({ estado: { type: 'idle' }, ultimo: null, ultimoCambioMs: 0, ahoraMs: 1e9 }), 'seguir')
})

test('la cuota corta el ensayo; un modelo caído no, porque la app pasa sola al de respaldo', () => {
  // Varios rechazos seguidos mientras el motor prueba otros modelos no cortan; una espera de 2 min sin avance, sí.
  assert.equal(bloqueoPorReintento({ type: 'retry', attempt: 9, message: 'Free usage exceeded' }, 90_000), null)
  assert.equal(bloqueoPorReintento({ type: 'retry', attempt: 1, message: 'Free usage exceeded' }, 120_000).tipo, 'cuota')
  assert.equal(bloqueoPorReintento({ type: 'retry', attempt: 5, message: 'Endpoint is unavailable' }, 600_000), null)
  assert.equal(bloqueoPorReintento({ type: 'busy' }, 600_000), null)
  assert.equal(cuotaAgotada([{ event: 'turno', value: { status: 429 } }]), true)
  assert.equal(cuotaAgotada([{ event: 'turno', value: { error: 'Free usage exceeded, subscribe to Go' } }]), true)
  assert.equal(cuotaAgotada([{ event: 'turno', value: { status: 200 } }]), false)
})

test('turno con el formato del banco y clasificación compatible con clasificar.mjs', () => {
  const t = turnoDe({ info: { providerID: 'opencode', modelID: 'm', cost: 0, finish: 'stop', time: { created: 1, completed: 5 }, error: { data: { message: 'Free usage exceeded', statusCode: 429 } } } })
  assert.equal(t.tiempoMs, 4)
  assert.equal(t.status, 429)
  const actividad = [
    { ms: 1, event: 'pedido-enviado', value: { turnosHumanos: 1 } },
    { ms: 2, event: 'turno', value: t },
    { ms: 3, event: 'fin', value: { code: 1, files: [] } }
  ]
    .map((l) => JSON.stringify(l))
    .join('\n')
  const act = resumenActividad(actividad)
  assert.equal(clasificar({ codigo: 1, act, evaluacion: null, errorEval: null, cierre: null }).clasificacion, 'bloqueado por cuota/disponibilidad')
})

test('un turno hecho con otro modelo guarda el motivo del cambio', () => {
  const cambio = { de: 'opencode/pedido', a: 'opencode/otro', motivo: 'cuota' }
  assert.deepEqual(turnoDe(asistente('m1', [{ type: 'text', synthetic: true, text: '…', metadata: { lazunox_respaldo: cambio } }])).respaldo, cambio)
  assert.equal(turnoDe(asistente('m2', [{ type: 'text', text: 'listo' }])).respaldo, undefined)
})

test('fidelidad declarada por modo', () => {
  assert.equal(fidelidadModo('chat'), 'app-real:chat')
  assert.equal(fidelidadModo('tasks', { aislamiento: 'seatbelt' }), 'app-real:overdrive-seatbelt')
  assert.equal(fidelidadModo('code', { motorFalso: true }), 'app-real-con-motor-falso:code')
})

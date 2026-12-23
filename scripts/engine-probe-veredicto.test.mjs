// Las sondas del motor no dan por bueno lo que no comprobaron: tandas sin pruebas e identificadores repetidos tras un reinicio.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const sonda = (nombre) => fileURLToPath(new URL(`./engine-probe/${nombre}.mjs`, import.meta.url))
// Ninguno de estos casos llega a lanzar el motor: basta un archivo que exista (aquí, el propio Node).
const correr = (env) =>
  spawnSync(process.execPath, [sonda('run'), process.execPath], {
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, PROBE_ONLY: '', PROBE_SLICE: '', PROBE_COUNT: '', PROBE_MOTOR_VIEJO: '', ...env }
  })

test('run.mjs: un rango vacío, invertido o fuera de la lista, o un nombre que no existe, es un error', () => {
  for (const env of [
    { PROBE_SLICE: '1-1' },
    { PROBE_SLICE: '2-1' },
    { PROBE_SLICE: '99999-100000' },
    { PROBE_ONLY: 'no-existe-esta-prueba' }
  ]) {
    const r = correr(env)
    assert.equal(r.status, 2, JSON.stringify(env))
    assert.match(r.stderr, /no incluye ninguna comprobación/)
    assert.doesNotMatch(r.stdout, /Todo OK/)
  }
})

test('run.mjs: PROBE_COUNT sigue contando', () => {
  const r = correr({ PROBE_COUNT: '1' })
  assert.equal(r.status, 0)
  assert.ok(Number(r.stdout.trim()) > 0)
})

test('sesion-real-reinicios: un identificador duplicado tras reiniciar hace fallar el veredicto', async () => {
  const codigo = readFileSync(sonda('sesion-real-reinicios'), 'utf8')
  const tramo = (desde, hasta) => {
    const i = codigo.indexOf(desde)
    const j = codigo.indexOf(hasta, i)
    assert.ok(i >= 0 && j > i, `no se encontró el tramo «${desde}»`)
    return codigo.slice(i, j)
  }
  const revisar = new Function(
    'lecturas',
    'antes',
    [
      'const hash = (x) => x, esperarSalud = async () => true, sleep = async () => {}, guardar = () => {}',
      "const mensajes = async () => lecturas.shift(), sid = 's', q = async () => ({ json: async () => ({}) }), MARCA_OBJETIVO = 'OK'",
      "const objetivoGet = async () => ({ condicion: 'OK' }), resumenObjetivo = (x) => x",
      'const resumen = { reinicios: [], fallosMotor: [], observaciones: [] }',
      tramo('const instantanea =', 'const objetivoGet ='),
      tramo('const trasReinicio = async', 'const control = async'),
      "return trasReinicio('ordenado', instantanea(antes), { huerfanos: 0 }).then(() => resumen.fallosMotor)"
    ].join('\n')
  )
  const m = { info: { id: 'a', role: 'assistant', finish: 'tool-calls', time: { completed: 20 } }, parts: [{ tool: 'read' }] }
  assert.deepEqual(await revisar([[m], [m]], [m]), [])
  // Duplicado ya al volver, o que aparece mientras la sesión espera.
  for (const lecturas of [
    [
      [m, m],
      [m, m]
    ],
    [[m], [m, m]]
  ])
    assert.match((await revisar(lecturas, [m])).join('\n'), /identificadores de mensaje duplicados/)
})

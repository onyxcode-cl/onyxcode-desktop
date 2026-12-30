// Los procesos que miden las sondas del motor, contra procesos reales del sistema donde corre la prueba.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { cerrarArbol, comandoActivo, descendientes, kibDeTasklist, procesos, rssKiB } from './engine-probe/procesos.mjs'

test('kibDeTasklist: entiende el separador de miles de cada idioma', () => {
  assert.equal(kibDeTasklist('"node.exe","12","Services","0","123.456 KB"'), 123456)
  assert.equal(kibDeTasklist('\r\n"node.exe","12","Console","1","1,234,567 K"\r\n'), 1234567)
  assert.equal(kibDeTasklist('INFO: No tasks are running which match the specified criteria.'), 0)
})

test('rssKiB: mide el proceso actual y da 0 si no hay proceso', () => {
  const kib = rssKiB(process.pid)
  assert.ok(kib > 10_000 && kib < 4_000_000, `KiB ${kib}`)
  assert.equal(rssKiB(undefined), 0)
})

test('procesos y descendientes: encuentran al hijo y su orden; un proceso terminado mide 0', async () => {
  const hijo = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', 'marca-sonda-4711'], { stdio: 'ignore' })
  try {
    await once(hijo, 'spawn')
    const lista = procesos()
    assert.ok(descendientes(process.pid, lista).includes(hijo.pid))
    assert.match(lista.find((p) => p.pid === hijo.pid).orden, /marca-sonda-4711/)
  } finally {
    const fin = once(hijo, 'exit')
    hijo.kill('SIGKILL')
    await fin
  }
  assert.equal(rssKiB(hijo.pid), 0)
})

test('descendientes: recorre varios niveles y no se cuelga con un ciclo', () => {
  const lista = [
    { pid: 2, padre: 1 },
    { pid: 3, padre: 2 },
    { pid: 1, padre: 3 },
    { pid: 9, padre: 8 }
  ]
  assert.deepEqual(descendientes(1, lista).sort(), [2, 3])
})

test('cerrarArbol: cierra al hijo lanzado y a sus descendientes, y vuelve cuando ya salió', async () => {
  const nieto =
    "require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});setInterval(()=>{},1000)"
  const hijo = spawn(process.execPath, ['-e', nieto], { stdio: 'ignore', detached: true })
  await once(hijo, 'spawn')
  try {
    let nietos = []
    for (let i = 0; i < 100 && !nietos.length; i++) {
      await new Promise((r) => setTimeout(r, 50))
      nietos = descendientes(hijo.pid)
    }
    assert.ok(nietos.length, 'el nieto no llegó a arrancar')
    assert.equal(await cerrarArbol(hijo), true)
    assert.ok(hijo.exitCode !== null || hijo.signalCode !== null)
    for (let i = 0; i < 100 && nietos.some((p) => procesos().some((x) => x.pid === p)); i++) await new Promise((r) => setTimeout(r, 50))
    assert.ok(!procesos().some((x) => nietos.includes(x.pid)))
  } finally {
    // Si falla ps o la comprobación previa, los dos intervalos de la prueba también deben salir.
    if (hijo.exitCode === null && hijo.signalCode === null) await cerrarArbol(hijo)
  }
})

test('cerrarArbol en Windows: taskkill del árbol propio, nunca de un PID que ya salió', async () => {
  const llamadas = []
  const falso = Object.assign(new EventEmitter(), { pid: 4321, exitCode: null, signalCode: null })
  const run = (cmd, args) => {
    llamadas.push([cmd, ...args])
    setImmediate(() => {
      falso.exitCode = 1
      falso.emit('exit', 1, null)
    })
  }
  const opciones = { platform: 'win32', run, kill: () => assert.fail('en Windows no hay grupos de procesos') }
  assert.equal(await cerrarArbol(falso, opciones), true)
  assert.deepEqual(llamadas, [['taskkill', '/PID', '4321', '/T', '/F']])
  assert.equal(await cerrarArbol(falso, opciones), true)
  assert.equal(llamadas.length, 1)
  assert.equal(await cerrarArbol(undefined, opciones), true)
})

test('las sondas no cierran grupos de procesos por su cuenta', async () => {
  for (const nombre of ['harness', 'sesion-real', 'sesion-real-reinicios', 'diag-resumen-vacio', 'probe-reinicio']) {
    const codigo = await readFile(new URL(`./engine-probe/${nombre}.mjs`, import.meta.url), 'utf8')
    assert.match(codigo, /cerrarArbol\(/, nombre)
    assert.doesNotMatch(codigo, /process\.kill\(-child/, nombre)
  }
})

test('comandoActivo: solo una consulta válida distingue vivo de terminado en Mac y Windows', () => {
  const estado = (platform, status, stdout) => comandoActivo('sleep 298', { platform, run: () => ({ status, stdout, stderr: '' }) })
  assert.equal(estado('darwin', 0, '12\n51\n'), true)
  assert.equal(estado('darwin', 1, ''), false)
  assert.equal(estado('win32', 0, '3\r\n'), true)
  assert.equal(estado('win32', 0, '0\r\n'), false)
})

for (const platform of ['darwin', 'win32']) {
  test('comandoActivo: un error de consulta no prueba el cierre en ' + platform, () => {
    for (const resultado of [
      { status: null, error: { code: 'EPERM' } },
      { status: null, signal: 'SIGTERM' },
      { status: 2, stdout: '' },
      { status: 0, stdout: '' },
      { status: 0, stdout: 'sin datos' },
      { status: 1, stdout: '', stderr: 'acceso denegado' }
    ]) {
      assert.throws(() => comandoActivo('sleep 297', { platform, run: () => resultado }), /No se pudo comprobar/)
    }
  })
}

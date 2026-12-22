// Los procesos que miden las sondas del motor, contra procesos reales del sistema donde corre la prueba.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { test } from 'node:test'
import { descendientes, kibDeTasklist, procesos, rssKiB } from './engine-probe/procesos.mjs'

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

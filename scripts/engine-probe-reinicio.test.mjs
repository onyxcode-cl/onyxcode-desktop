// Reinicios de las sondas del motor: ni éxito falso cuando contesta otro proceso en el mismo puerto, ni motores vivos cuando el arranque falla.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runEngine } from './engine-probe/harness.mjs'
import { cerrarArbol, vigilarMotor } from './engine-probe/procesos.mjs'

/** Proceso de Node que se porta como un motor: intenta abrir el puerto y, solo si lo consigue, lo anuncia. */
const MOTOR = `
const http = require('node:http')
const port = Number(process.argv[1])
const s = http.createServer((q, r) => r.end('{}'))
s.on('error', () => setInterval(() => {}, 1000))
s.listen(port, '127.0.0.1', () => console.log('opencode server listening on http://127.0.0.1:' + port))
`
const lanzar = (port) => spawn(process.execPath, ['-e', MOTOR, String(port)], { stdio: ['ignore', 'pipe', 'pipe'], detached: true })
const esperar = async (listo) => {
  for (let i = 0; i < 100 && !listo(); i++) await new Promise((r) => setTimeout(r, 50))
}

test('vigilarMotor: la salud de un motor anterior en el mismo puerto no vale como la del nuevo', async () => {
  const viejo = http.createServer((q, r) => r.end('{}'))
  await new Promise((r) => viejo.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${viejo.address().port}`
  const nuevo = lanzar(viejo.address().port)
  const vigia = vigilarMotor(nuevo, url)
  try {
    await once(nuevo, 'spawn')
    await new Promise((r) => setTimeout(r, 500))
    assert.equal((await fetch(url + '/global/health')).ok, true)
    assert.equal(vigia.escucha(), false)
  } finally {
    await cerrarArbol(nuevo)
    viejo.close()
  }
  assert.equal(vigia.salio(), true)
})

test('vigilarMotor: reconoce el anuncio del proceso nuevo y deja de valer cuando sale', async () => {
  const s = http.createServer()
  await new Promise((r) => s.listen(0, '127.0.0.1', r))
  const port = s.address().port
  await new Promise((r) => s.close(r))
  const motor = lanzar(port)
  const vigia = vigilarMotor(motor, `http://127.0.0.1:${port}`)
  try {
    await esperar(() => vigia.escucha())
    assert.equal(vigia.escucha(), true)
  } finally {
    await cerrarArbol(motor)
  }
  assert.equal(vigia.escucha(), false)
})

test('vigilarMotor: un binario que no existe cuenta como salido, sin tumbar la sonda', async () => {
  const c = spawn(join(tmpdir(), 'no-existe-lz-motor'), [], { stdio: ['ignore', 'pipe', 'pipe'] })
  const vigia = vigilarMotor(c, 'http://127.0.0.1:1')
  await esperar(() => vigia.salio())
  assert.equal(vigia.salio(), true)
})

// Con un motor falso en un guion de `sh` (en Windows no se puede lanzar como binario).
const soloUnix = { skip: process.platform === 'win32' }
const conMotorFalso = async (codigo, usar) => {
  const dir = mkdtempSync(join(tmpdir(), 'lz-motor-falso-'))
  const pids = join(dir, 'pids')
  const bin = join(dir, 'motor')
  writeFileSync(join(dir, 'motor.cjs'), `require('node:fs').appendFileSync(${JSON.stringify(pids)}, process.pid + '\\n')\n${codigo}`)
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${join(dir, 'motor.cjs')}" "$@"\n`)
  chmodSync(bin, 0o755)
  const lanzados = () => (existsSync(pids) ? readFileSync(pids, 'utf8').trim().split('\n').map(Number) : [])
  const vivos = () =>
    lanzados().filter((p) => {
      try {
        return process.kill(p, 0)
      } catch {
        return false
      }
    })
  try {
    await usar({ bin, lanzados, vivos })
  } finally {
    for (const p of vivos()) process.kill(p, 'SIGKILL')
    rmSync(dir, { recursive: true, force: true })
  }
}

test('runEngine: si el motor anterior no sale, el reinicio falla en vez de aceptar su respuesta', soloUnix, async () => {
  const codigo = `
const port = Number(process.argv[process.argv.indexOf('--port') + 1])
const s = require('node:http').createServer((q, r) => {
  r.end(JSON.stringify(q.url.startsWith('/session?') ? { id: 's' } : q.url.includes('/message') ? [] : {}))
})
s.on('error', () => process.exit(1))
s.listen(port, '127.0.0.1', () => console.log('opencode server listening on http://127.0.0.1:' + port))
`
  await conMotorFalso(codigo, async ({ bin, lanzados, vivos }) => {
    let reinicio = 'no se intentó'
    const r = await runEngine(bin, {
      call: { name: 'ninguna', args: {} },
      skipFirst: true,
      // SIGCONT no termina el proceso: es un motor que no sale cuando se le pide.
      http: async ({ restart }) => {
        await restart({ signal: 'SIGCONT' })
        reinicio = 'dado por bueno'
      }
    })
    assert.equal(reinicio, 'no se intentó')
    assert.match(r.error ?? '', /el motor anterior \(pid \d+\) no salió/)
    assert.equal(lanzados().length, 1)
    assert.deepEqual(vivos(), [])
  })
})

test('probe-reinicio: si el motor no llega a arrancar, no lo deja vivo', soloUnix, async () => {
  await conMotorFalso('setInterval(() => {}, 1000)', async ({ bin, lanzados, vivos }) => {
    const sonda = fileURLToPath(new URL('./engine-probe/probe-reinicio.mjs', import.meta.url))
    const r = spawnSync(process.execPath, [sonda, bin], { encoding: 'utf8', timeout: 90_000 })
    assert.notEqual(r.status, 0)
    assert.match(r.stderr, /el motor no arrancó/)
    assert.equal(lanzados().length, 1)
    await esperar(() => !vivos().length)
    assert.deepEqual(vivos(), [])
  })
})

test('probe-reinicio: un motor que contesta HTTP 503 no cuenta como arrancado', soloUnix, async () => {
  const codigo = `
const port = Number(process.argv[process.argv.indexOf('--port') + 1])
require('node:http').createServer((q, r) => r.writeHead(503).end('{}'))
  .listen(port, '127.0.0.1', () => console.log('opencode server listening on http://127.0.0.1:' + port))
`
  await conMotorFalso(codigo, async ({ bin, lanzados, vivos }) => {
    const sonda = fileURLToPath(new URL('./engine-probe/probe-reinicio.mjs', import.meta.url))
    const r = spawnSync(process.execPath, [sonda, bin], { encoding: 'utf8', timeout: 90_000 })
    assert.notEqual(r.status, 0)
    assert.match(r.stderr, /el motor no arrancó/)
    assert.equal(lanzados().length, 1)
    await esperar(() => !vivos().length)
    assert.deepEqual(vivos(), [])
  })
})

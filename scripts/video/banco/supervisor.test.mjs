import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { describe, it } from 'node:test'
import { supervisar } from './supervisor.mjs'

const vivo = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const esperar = (ms) => new Promise((r) => setTimeout(r, ms))

describe('supervisar (sin red)', () => {
  it('cierra un proceso que no responde al vencer limite+gracia, mata su nieto y no toca a otros', async () => {
    // Ajeno: lo lanza la prueba, fuera del grupo del supervisado. Debe seguir vivo.
    const ajeno = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' })
    // Hijo falso: ignora SIGTERM, lanza un nieto y no responde nunca.
    const codigo = `
      process.on('SIGTERM', () => {})
      const n = require('node:child_process').spawn(process.execPath, ['-e', 'process.on("SIGTERM",()=>{});setInterval(()=>{},1000)'], { stdio: 'ignore' })
      console.log('NIETO ' + n.pid)
      setInterval(() => {}, 1000)`
    let nieto = 0
    const t0 = Date.now()
    try {
      const r = await supervisar({
        comando: process.execPath,
        args: ['-e', codigo],
        stdio: ['ignore', 'pipe', 'inherit'],
        limiteSeg: 2,
        graciaSeg: 1,
        tickMs: 200,
        alIniciar: (h) => h.stdout.on('data', (d) => (nieto = Number(/NIETO (\d+)/.exec(String(d))?.[1] ?? nieto)))
      })
      const seg = (Date.now() - t0) / 1000
      assert.equal(r.causa, 'tiempo-agotado')
      assert.equal(r.codigo, 137)
      assert.ok(seg >= 3 && seg < 8, 'duración ' + seg)
      assert.equal(r.plazoSeg, 3)
      assert.ok(nieto > 0, 'se vio el pid del nieto')
      await esperar(300)
      assert.equal(vivo(nieto), false, 'el nieto del grupo murió')
      assert.equal(vivo(ajeno.pid), true, 'un proceso ajeno al grupo sigue vivo')
    } finally {
      ajeno.kill('SIGKILL')
      if (nieto) try { process.kill(nieto, 'SIGKILL') } catch {}
    }
  })

  it('un proceso que termina a tiempo se informa como normal y con su código', async () => {
    const r = await supervisar({ comando: process.execPath, args: ['-e', 'process.exit(3)'], limiteSeg: 5, tickMs: 100 })
    assert.equal(r.causa, 'normal')
    assert.equal(r.codigo, 3)
  })

  it('detecta suspensión del equipo (reloj de pared avanza, el monotónico no)', async () => {
    let pared = 1_000_000
    let mono = 0
    const r = await supervisar({
      comando: process.execPath,
      args: ['-e', 'setTimeout(()=>{},1500)'],
      limiteSeg: 100,
      graciaSeg: 0,
      tickMs: 100,
      evitarSuspension: false,
      ahora: () => {
        pared += 100
        return pared
      },
      monotono: () => {
        mono += 100
        if (mono === 500) pared += 600_000 // salto: «dormimos» 600 s
        return mono
      }
    })
    assert.ok(r.suspensionSeg >= 500, 'suspensión ' + r.suspensionSeg)
    assert.equal(r.causa, 'tiempo-agotado') // el plazo (100 s de pared) venció durante el «sueño»
    assert.equal(r.congelado, false, 'una suspensión explicada no es congelamiento')
  })

  it('caso normal: sin suspensión ni congelamiento, con horas de pared en ISO', async () => {
    const antes = Date.now()
    const r = await supervisar({ comando: process.execPath, args: ['-e', 'process.exit(0)'], limiteSeg: 30, tickMs: 100 })
    assert.equal(r.causa, 'normal')
    assert.equal(r.suspensionSeg, 0)
    assert.equal(r.congelado, false)
    assert.match(r.inicioISO, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    assert.match(r.finISO, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    assert.ok(Date.parse(r.inicioISO) >= antes - 1000 && Date.parse(r.finISO) >= Date.parse(r.inicioISO))
    assert.equal(r.paredSeg, r.duracionSeg)
  })

  it('congelamiento no detectado: pared 5081 s con plazo 900 s y suspensión 0 → congelado', async () => {
    // Ambos relojes avanzan a la vez (no es un sueño: el monotónico también lo ve), el supervisor no lo detecta como suspensión.
    // Un único tiempo transcurrido alimenta ambos relojes: el salto de 5081 s lo ven los dos por igual (no hay diferencia entre ellos).
    let transcurrido = 0
    const r = await supervisar({
      comando: process.execPath,
      args: ['-e', 'setTimeout(()=>{},1500)'],
      limiteSeg: 900,
      graciaSeg: 90,
      tickMs: 100,
      evitarSuspension: false,
      ahora: () => {
        transcurrido += 100
        if (transcurrido === 500) transcurrido += 5_081_000
        return 1_000_000 + transcurrido
      },
      monotono: () => transcurrido
    })
    assert.equal(r.suspensionSeg, 0)
    assert.equal(r.causa, 'tiempo-agotado')
    assert.equal(r.plazoSeg, 990)
    assert.ok(r.paredSeg >= 5081, 'pared ' + r.paredSeg)
    assert.equal(r.congelado, true)
  })
})

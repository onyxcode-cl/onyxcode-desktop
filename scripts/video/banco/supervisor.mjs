/**
 * Supervisor de un proceso del banco: hace que `--limite-seg` se respete SIEMPRE, también si el proceso hijo no responde.
 *
 * - El hijo corre en su propio grupo de procesos (`detached`): al vencer el plazo se mata ese grupo y nada más
 *   (no se usa `pkill` por nombre ni se toca ningún proceso que el banco no haya lanzado).
 * - Plazo = limiteSeg + graciaSeg, medido con el reloj de pared (Date.now) y comprobado cada segundo: tras una suspensión del
 *   equipo el primer tick posterior lo cierra de inmediato.
 * - Suspensión del equipo: `Date.now` avanza durante el sueño, el reloj monotónico (`process.hrtime`) no. La diferencia entre
 *   ambos es el tiempo suspendido; se informa en `suspensionSeg` para no atribuirlo al proveedor. En macOS se lanza además
 *   `caffeinate -i -s -w PID` (solo evita el sueño por inactividad mientras viva el hijo; se cierra solo al terminar).
 * - Siempre devuelve la causa de cierre: 'normal' | 'tiempo-agotado' | 'senal'.
 * - Congelamiento no detectado: si el reloj de pared de la ventana supera el plazo que el supervisor hace cumplir
 *   (plazoSeg = límite + gracia) en más de 120 s y `suspensionSeg` no lo explica, `congelado` es true. Ese tiempo no lo
 *   vio el supervisor (ni su tick ni el reloj monotónico): es del equipo, no del proveedor ni del producto.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'

const monotonoMs = () => Number(process.hrtime.bigint() / 1000000n)

/**
 * @param {{comando: string, args?: string[], env?: object, cwd?: string, stdio?: any, limiteSeg: number, graciaSeg?: number,
 *   evitarSuspension?: boolean, tickMs?: number, ahora?: () => number, monotono?: () => number, alIniciar?: (hijo: import('node:child_process').ChildProcess) => void}} o
 * @returns {Promise<{codigo: number, causa: 'normal'|'tiempo-agotado'|'senal', duracionSeg: number, suspensionSeg: number, pid: number|undefined, plazoSeg: number,
 *   inicioISO: string, finISO: string, paredSeg: number, congelado: boolean}>}
 */
export async function supervisar(o) {
  const ahora = o.ahora ?? Date.now
  const monotono = o.monotono ?? monotonoMs
  const plazoMs = (o.limiteSeg + (o.graciaSeg ?? 90)) * 1000
  const hijo = spawn(o.comando, o.args ?? [], { stdio: o.stdio ?? 'inherit', env: o.env, cwd: o.cwd, detached: true })
  o.alIniciar?.(hijo)
  const pid = hijo.pid
  let causa = 'normal'
  let cerrado = false
  const matarGrupo = (signal = 'SIGKILL') => {
    if (!pid) return
    try {
      process.kill(-pid, signal)
    } catch {
      /* el grupo ya no existe */
    }
  }
  // Evita el sueño por inactividad mientras viva el hijo (no requiere permisos; falla en silencio si no existe).
  let cafe = null
  if (o.evitarSuspension !== false && process.platform === 'darwin' && pid && existsSync('/usr/bin/caffeinate')) {
    try {
      cafe = spawn('/usr/bin/caffeinate', ['-i', '-s', '-w', String(pid)], { stdio: 'ignore' })
      cafe.on('error', () => {})
      cafe.unref()
    } catch {
      cafe = null
    }
  }
  const t0 = ahora()
  const m0 = monotono()
  let suspensionMs = 0
  let ultimoPared = t0
  let ultimoMono = m0
  const tick = setInterval(() => {
    const p = ahora()
    const m = monotono()
    const salto = p - ultimoPared - (m - ultimoMono)
    if (salto > 5000) suspensionMs += salto // el reloj de pared avanzó más que el monotónico: el equipo estuvo suspendido
    ultimoPared = p
    ultimoMono = m
    if (!cerrado && p - t0 > plazoMs) {
      causa = 'tiempo-agotado'
      cerrado = true
      matarGrupo('SIGKILL')
    }
  }, o.tickMs ?? 1000)
  const onSenal = () => {
    causa = 'senal'
    cerrado = true
    matarGrupo('SIGKILL')
  }
  process.once('SIGINT', onSenal)
  process.once('SIGTERM', onSenal)
  let codigo
  let tFin
  try {
    codigo = await new Promise((ok, fail) => {
      hijo.on('error', fail)
      hijo.on('exit', (c, s) => ok(c ?? (s ? 137 : 1)))
    })
    tFin = ahora()
  } finally {
    clearInterval(tick)
    process.removeListener('SIGINT', onSenal)
    process.removeListener('SIGTERM', onSenal)
    matarGrupo('SIGKILL') // restos del grupo (motor, MCP, render); solo procesos de este grupo
    try {
      cafe?.kill()
    } catch {
      /* ya terminó */
    }
  }
  // Reloj de pared (Date.now o el inyectado): el tiempo que no explica la suspensión detectada por el monotónico es congelamiento.
  const paredMs = tFin - t0
  const sinExplicarSeg = (paredMs - plazoMs - suspensionMs) / 1000
  const congelado = sinExplicarSeg > 120
  return {
    codigo,
    causa,
    duracionSeg: Math.round(paredMs / 100) / 10,
    suspensionSeg: Math.round(suspensionMs / 100) / 10,
    pid,
    plazoSeg: plazoMs / 1000,
    inicioISO: new Date(t0).toISOString(),
    finISO: new Date(tFin).toISOString(),
    paredSeg: Math.round(paredMs / 100) / 10,
    congelado
  }
}

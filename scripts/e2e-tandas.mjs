#!/usr/bin/env node
// Recorrido E2E COMPLETO por tandas: un proceso de vitest por spec, con límite de tiempo por spec, registro por spec
// (log + JSON del reporter) y un resumen reanudable. Evita que un spec colgado o lento consuma el presupuesto de todo el recorrido.
//
//   node scripts/e2e-tandas.mjs --modo dev|prod --salida <carpeta> [--limite-spec 420] [--limite-total 0] [--tanda 1/4]
//        [--specs a.e2e.ts,b.e2e.ts] [--reanudar] [--construir] [--sin-cerrojo] [--listar]
//
// - Por defecto NO construye: usa `out/` ya compilado (E2E_SKIP_BUILD=1). Con --construir cada spec haría `electron-vite build` (lento): mejor
//   ejecutar `npm run build` una vez antes. Esto evita que el globalSetup recompile 67 veces.
// - Adquiere el cerrojo de build/E2E (mkdir de un directorio; AGENTS.md §3) y lo libera siempre. --sin-cerrojo solo si eres el único.
// - Las specs de `e2e/win-skip.json` se omiten en win32 (igual que vitest.e2e.config.ts).
// - Un spec que supera su límite se mata (grupo de procesos entero) y se anota «agotado»; el recorrido sigue con el siguiente.
// - `--listar` no ejecuta nada: muestra el reparto de tandas.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { ESTADOS_FALLO, estadoDeSpec, idDeSpec, seleccionarSpecs } from './tandas-lib.mjs'

const args = process.argv.slice(2)
const val = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d }
const flag = (n) => args.includes(`--${n}`)
const raiz = resolve(import.meta.dirname, '..')
const modo = val('modo', 'dev')
if (!['dev', 'prod'].includes(modo)) { console.error('--modo debe ser dev o prod'); process.exit(2) }
const salida = resolve(val('salida', join(raiz, '..', 'Revision-Lazunox', 'continuacion-2026-12-18', 'distribucion', `e2e-tandas-${modo}`)))
const limiteSpec = Number(val('limite-spec', 420)) * 1000
const limiteTotal = Number(val('limite-total', 0)) * 1000
const cerrojo = val('cerrojo', '/private/tmp/lazunox-e2e.lock')

let specs = readdirSync(join(raiz, 'e2e/specs')).filter((f) => /\.e2e\.(ts|mjs)$/.test(f)).sort()
if (process.platform === 'win32') {
  const skip = JSON.parse(readFileSync(join(raiz, 'e2e/win-skip.json'), 'utf8')).map((e) => e.spec)
  specs = specs.filter((s) => !skip.includes(s))
}
if (val('specs')) {
  // Acepta `boot` o `boot.e2e.ts`. Un nombre que no existe, o una selección vacía, es un error (rc=2), nunca un recorrido «aprobado».
  const { elegidos, sinCoincidencia } = seleccionarSpecs(specs, val('specs').split(','))
  if (sinCoincidencia.length || elegidos.length === 0) {
    console.error(`--specs: sin coincidencia para ${sinCoincidencia.join(', ') || '(lista vacía)'}; hay ${specs.length} specs`)
    process.exit(2)
  }
  specs = elegidos
}
const t = val('tanda')
if (t) { const [i, n] = t.split('/').map(Number); specs = specs.filter((_, k) => k % n === i - 1) }
if (specs.length === 0 && !flag('listar')) { console.error('Ningún spec seleccionado'); process.exit(2) }
if (flag('listar')) { console.log(`${specs.length} specs, modo ${modo}\n` + specs.join('\n')); process.exit(0) }

mkdirSync(salida, { recursive: true })
const rutaResumen = join(salida, 'resumen.json')
const previo = flag('reanudar') && existsSync(rutaResumen) ? JSON.parse(readFileSync(rutaResumen, 'utf8')) : []
const resumen = previo.filter((e) => e.estado === 'aprobado' || e.estado === 'omitido')
const hechos = new Set(resumen.map((e) => e.spec))

// Cerrojo compartido (mkdir atómico), liberado siempre.
if (!flag('sin-cerrojo')) {
  const ini = Date.now()
  while (true) {
    try { mkdirSync(cerrojo); break } catch { if (Date.now() - ini > 30 * 60_000) { console.error('cerrojo ocupado >30 min'); process.exit(3) } await new Promise((r) => setTimeout(r, 3000)) }
  }
  const soltar = () => { try { rmSync(cerrojo, { recursive: true, force: true }) } catch {} }
  process.on('exit', soltar)
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { soltar(); process.exit(130) })
}

const t0 = Date.now()
for (const spec of specs) {
  if (hechos.has(spec)) continue
  if (limiteTotal && Date.now() - t0 > limiteTotal) { resumen.push({ spec, estado: 'no_ejecutado', motivo: 'límite total del recorrido' }); continue }
  const id = idDeSpec(spec)
  const json = join(salida, `${id}.json`)
  rmSync(json, { force: true })
  const env = { ...process.env, E2E_MODE: modo, CI: '' }
  if (!flag('construir')) env.E2E_SKIP_BUILD = '1'
  const t1 = Date.now()
  const r = await new Promise((res) => {
    const p = spawn(process.execPath, [join(raiz, 'node_modules/vitest/vitest.mjs'), 'run', '-c', 'vitest.e2e.config.ts', '--reporter=default', '--reporter=json', `--outputFile.json=${json}`, `e2e/specs/${spec}`], { cwd: raiz, env, detached: true })
    let buf = ''
    p.stdout.on('data', (d) => (buf += d)); p.stderr.on('data', (d) => (buf += d))
    const timer = setTimeout(() => { try { process.kill(-p.pid, 'SIGKILL') } catch {} res({ agotado: true, buf }) }, limiteSpec)
    p.on('close', (code) => { clearTimeout(timer); try { process.kill(-p.pid, 'SIGKILL') } catch {} res({ code, buf }) })
  })
  writeFileSync(join(salida, `${id}.log`), r.buf.replace(/\x1b\[[0-9;]*m/g, ''))
  let ap = 0, fa = 0, om = 0, fallos = []
  if (existsSync(json)) {
    const j = JSON.parse(readFileSync(json, 'utf8'))
    ap = j.numPassedTests; fa = j.numFailedTests; om = j.numPendingTests + (j.numTodoTests || 0)
    for (const s of j.testResults) for (const a of s.assertionResults) if (a.status === 'failed') fallos.push(a.fullName)
  }
  const reintentosLaunch = (r.buf.match(/electron\.launch intento/g) || []).length
  const estado = estadoDeSpec({ agotado: r.agotado, code: r.code, aprobadas: ap, falladas: fa, omitidas: om })
  const e = { spec, estado, aprobadas: ap, falladas: fa, omitidas: om, segundos: Math.round((Date.now() - t1) / 100) / 10, reintentosLaunch, fallos }
  resumen.push(e)
  console.log(JSON.stringify({ ...e, fallos: fallos.length }))
  writeFileSync(rutaResumen, JSON.stringify(resumen, null, 1))
  // Restos de Electron huérfanos de este spec no se matan aquí por patrón (podrían ser de otro agente); el grupo ya cayó.
}
const c = (s) => resumen.filter((e) => e.estado === s).length
const fallos = ESTADOS_FALLO.reduce((n, s) => n + c(s), 0)
console.log(`TOTAL modo=${modo} specs=${specs.length} aprobados=${c('aprobado')} omitidos=${c('omitido')} fallados=${c('fallado')} agotados=${c('agotado')} sin_pruebas=${c('sin_pruebas')} no_ejecutados=${c('no_ejecutado')} seg=${Math.round((Date.now() - t0) / 1000)}`)
process.exit(fallos ? 1 : 0)

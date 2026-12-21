#!/usr/bin/env node
// Ejecuta la suite unitaria por tandas (un directorio de primer/segundo nivel cada una), con límite de tiempo por tanda,
// registro JSON por tanda y resumen final. No toca `out/` ni `dist*/`. Uso:
//   node scripts/vitest-tandas.mjs --salida <carpeta> [--limite 900] [--workers 2] [--excluir src/main/video] [--solo src/main/tasks,src/shared]
import { spawn } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { totalVitest } from './tandas-lib.mjs'

const args = process.argv.slice(2)
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d }
const raiz = resolve(import.meta.dirname, '..')
const salida = resolve(opt('salida', join(raiz, '..', 'Revision-Lazunox', 'continuacion-2026-12-18', 'distribucion', 'vitest-tandas')))
const limite = Number(opt('limite', 900))
const workers = Number(opt('workers', 2))
const excluir = (opt('excluir', 'src/main/video') || '').split(',').filter(Boolean)
const solo = (opt('solo', '') || '').split(',').filter(Boolean)
mkdirSync(salida, { recursive: true })

const esTest = (f) => /\.test\.tsx?$/.test(f)
function recolectar(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules') recolectar(p, out) }
    else if (esTest(e.name)) out.push(relative(raiz, p))
  }
  return out
}
const todos = recolectar(join(raiz, 'src')).filter((f) => !excluir.some((x) => f.startsWith(x + '/') || f === x)).sort()
// Tanda = src/<a>/<b> (o src/<a> si es plano). Los archivos sueltos de src/main van juntos.
const grupos = new Map()
for (const f of todos) {
  const partes = f.split('/')
  const clave = partes.length > 3 ? partes.slice(0, 3).join('/') : partes.slice(0, 2).join('/') + '/_sueltos'
  if (!grupos.has(clave)) grupos.set(clave, [])
  grupos.get(clave).push(f)
}
// Divide tandas grandes (>60 archivos) en trozos para que el límite sea por trozo.
const tandas = []
for (const [k, fs] of [...grupos].sort()) {
  if (solo.length && !solo.some((s) => k.startsWith(s))) continue
  const T = 60
  for (let i = 0; i < fs.length; i += T) tandas.push({ nombre: fs.length > T ? `${k}#${i / T + 1}` : k, archivos: fs.slice(i, i + T) })
}
const resumen = []
for (const t of tandas) {
  const id = t.nombre.replace(/[^\w.-]+/g, '_')
  const json = join(salida, `${id}.json`)
  const log = join(salida, `${id}.log`)
  const ini = Date.now()
  const r = await new Promise((res) => {
    const p = spawn(process.execPath, [join(raiz, 'node_modules/vitest/vitest.mjs'), 'run', '--maxWorkers=' + workers, '--reporter=json', '--outputFile=' + json, ...t.archivos], { cwd: raiz, env: { ...process.env, CI: '' } })
    let buf = ''
    p.stdout.on('data', (d) => (buf += d)); p.stderr.on('data', (d) => (buf += d))
    const timer = setTimeout(() => { p.kill('SIGKILL'); res({ tiempo: true }) }, limite * 1000)
    p.on('close', (code) => { clearTimeout(timer); writeFileSync(log, buf.slice(-20000)); res({ code }) })
  })
  let ap = 0, fa = 0, om = 0, ar = 0, fallos = []
  if (existsSync(json)) {
    const j = JSON.parse(readFileSync(json, 'utf8'))
    ap = j.numPassedTests; fa = j.numFailedTests; om = j.numPendingTests + (j.numTodoTests || 0); ar = j.numTotalTestSuites
    for (const s of j.testResults) {
      if (s.status === 'failed') fallos.push({ archivo: relative(raiz, s.name), mensaje: (s.message || '').slice(0, 300), casos: s.assertionResults.filter((a) => a.status === 'failed').map((a) => a.fullName) })
    }
  }
  const e = { tanda: t.nombre, archivos: t.archivos.length, aprobadas: ap, falladas: fa, omitidas: om, segundos: Math.round((Date.now() - ini) / 100) / 10, agotada: !!r.tiempo, codigo: r.code ?? null, sinInforme: !existsSync(json), fallos }
  resumen.push(e)
  console.log(JSON.stringify({ ...e, fallos: fallos.length }))
  writeFileSync(join(salida, 'resumen.json'), JSON.stringify(resumen, null, 1))
}
const tot = totalVitest(resumen)
console.log('TOTAL', JSON.stringify(tot), 'excluido:', excluir.join(','))
if (!tot.ok) {
  console.error(resumen.length === 0 ? 'Ninguna tanda seleccionada' : `Tandas fallidas, agotadas o caídas: ${tot.tandasFallidas.join(', ')}`)
  process.exit(1)
}

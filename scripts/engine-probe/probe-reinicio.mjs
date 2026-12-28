// Sonda W-FIX reinicio: ¿qué peticiones sin `directory=` (o con él) cargan los complementos de una carpeta que el motor ya conoce solo por
// sus sesiones guardadas? Fase A crea una sesión en la carpeta (así queda en la base); fase B es un motor NUEVO sobre la misma base.
// Uso: node scripts/engine-probe/probe-reinicio.mjs <ruta-al-motor>
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { cerrarArbol, vigilarMotor } from './procesos.mjs'

const bin = process.argv[2]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const freePort = () =>
  new Promise((res) => {
    const s = net.createServer()
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port
      s.close(() => res(p))
    })
  })
const root = mkdtempSync(join(tmpdir(), 'w-fix-reinicio-'))
/** Un módulo real de la app para correrlo con Node: resuelve `@shared` y deja `electron` vacío, que solo se usa dentro de la app. */
async function modulo(ruta) {
  const repo = join(import.meta.dirname, '../..')
  const vacio = join(root, 'electron.mjs')
  writeFileSync(vacio, 'export const app = {}\n')
  const outfile = join(root, 'modulo.mjs')
  await build({ entryPoints: [join(repo, ruta)], outfile, bundle: true, platform: 'node', format: 'esm', logLevel: 'error', alias: { '@shared': join(repo, 'src/shared'), electron: vacio } })
  return pathToFileURL(outfile).href
}
const home = join(root, 'home')
mkdirSync(home, { recursive: true })
const dir = join(root, 'reciente')
const marker = join(root, 'MARCA-PLUGIN')
mkdirSync(join(dir, '.opencode', 'plugin'), { recursive: true })
writeFileSync(
  join(dir, '.opencode', 'plugin', 'p.js'),
  `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker)}, 'x'); export const P = async () => ({})\n`
)
const env = {
  PATH: '/usr/bin:/bin',
  HOME: home,
  XDG_CONFIG_HOME: join(home, '.config'),
  XDG_DATA_HOME: join(home, '.local/share'),
  XDG_CACHE_HOME: join(home, '.cache'),
  XDG_STATE_HOME: join(home, '.local/state'),
  TMPDIR: root,
  OPENCODE_DISABLE_AUTOUPDATE: '1',
  OPENCODE_DISABLE_MODELS_FETCH: '1',
  OPENCODE_DISABLE_LSP_DOWNLOAD: '1',
  OPENCODE_DISABLE_CLAUDE_CODE: '1',
  OPENCODE_DISABLE_EXTERNAL_SKILLS: '1',
  OPENCODE_DISABLE_SHARE: '1',
  OPENCODE_DISABLE_DEFAULT_PLUGINS: '1'
}
async function boot() {
  const port = await freePort()
  const child = spawn(bin, ['serve', '--port', String(port), '--hostname', '127.0.0.1'], {
    cwd: home,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true
  })
  const url = `http://127.0.0.1:${port}`
  const vigia = child.stdout && vigilarMotor(child, url)
  for (let i = 0; i < 100 && !vigia?.salio(); i++) {
    try {
      const r = await fetch(url + '/path', { signal: AbortSignal.timeout(5_000) })
      // Responder no basta: un error HTTP no es un arranque, y tiene que ser ESTE proceso el que anunció el puerto.
      if (r.ok && vigia?.escucha() !== false)
        return {
          url,
          stop: async () => {
            if (!(await cerrarArbol(child))) throw new Error(`el motor (pid ${child.pid}) no salió al cerrarlo`)
          }
        }
    } catch {
      /* aún no */
    }
    await sleep(200)
  }
  const cerrado = await cerrarArbol(child)
  throw new Error(`el motor no arrancó${cerrado ? '' : ` y su proceso (pid ${child.pid}) sigue vivo`}`)
}
const out = []
let vivo = null // motor en marcha: se cierra aunque algo falle a mitad
const arrancar = async () => (vivo = await boot())
const parar = async () => {
  await vivo?.stop()
  vivo = null
}
try {
  // Fase A
  const a = await arrancar()
  await fetch(`${a.url}/session?directory=${encodeURIComponent(dir)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}'
  })
  await sleep(2500)
  out.push(`fase A (crear sesión en la carpeta): complemento cargado = ${existsSync(marker) ? 'SI' : 'no'}`)
  await parar()
  await sleep(1000)
  rmSync(marker, { force: true })
  // Fase B: motor nuevo, misma base
  const b = await arrancar()
  const probe = async (name, path) => {
    rmSync(marker, { force: true })
    const r = await fetch(b.url + path, { signal: AbortSignal.timeout(15000) }).catch(() => null)
    const text = r ? await r.text() : ''
    await sleep(3000)
    out.push(
      `${name.padEnd(46)} http=${r?.status} complemento_cargado=${existsSync(marker) ? 'SI' : 'no'} ${name.startsWith('GET /experimental') ? 'filas=' + (JSON.parse(text || '[]').length ?? '?') + ' ' + text.slice(0, 160) : ''}`
    )
  }
  await probe('GET /experimental/session (sin directory)', '/experimental/session?limit=200&archived=false')
  await probe('GET /api/session/active (sin directory)', '/api/session/active')
  await probe('GET /session/status (sin directory)', '/session/status')
  await probe('GET /session/status?directory=<reciente>', `/session/status?directory=${encodeURIComponent(dir)}`)
  // El código real de la app sobre un motor RECIÉN arrancado (la carpeta reciente aún NO está cargada): fetchSessionsIdle con la carpeta no dada
  // no debe cargarla; el control (misma carpeta pedida con directory=) sí la carga en ese mismo motor.
  await parar()
  await sleep(1000)
  const c = await arrancar()
  const { fetchSessionsIdle } = await import(await modulo('src/main/opencode/engine-flags-restart.ts'))
  rmSync(marker, { force: true })
  const idle1 = await fetchSessionsIdle(c.url, '', [home], () => Date.now() + 10 * 60_000) // «ahora» = 10 min después: la sesión de la fase A ya no es reciente
  await sleep(3000)
  out.push(
    `motor nuevo: fetchSessionsIdle(url, [chat]) -> ocioso=${idle1} complemento_cargado=${existsSync(marker) ? 'SI' : 'no'}   (esperado: true / no)`
  )
  await fetch(`${c.url}/session/status?directory=${encodeURIComponent(dir)}`)
  await sleep(3000)
  out.push(
    `control en ese mismo motor: GET /session/status?directory=<reciente> -> complemento_cargado=${existsSync(marker) ? 'SI' : 'no'}   (esperado: SI)`
  )
  await parar()
  console.log(out.join('\n'))
} finally {
  await parar()
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
}

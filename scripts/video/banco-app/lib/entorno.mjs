/**
 * Preparación del entorno de un ensayo desde la app real: motor verificado por huella, instantánea de `out/`, perfil aislado y
 * limpieza de procesos. Todo en carpetas temporales propias; nunca el perfil real ni `resources/opencode-bin/pin.json`.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, cpSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
export const REPO = resolve(here, '../../../..')
export const RAIZ = resolve(REPO, '..') // …/Lazunox
export const CONT = join(RAIZ, 'Revision-Lazunox/continuacion-2026-12-18')
/** El motor que se mide es SIEMPRE el fijado por la app: `resources/opencode-bin` (pin.json + bin/ de `scripts/fetch-opencode.mjs`). */
export const MOTOR_DIR = process.env.BANCO_APP_MOTOR_DIR || join(REPO, 'resources/opencode-bin')
export const PIEZAS = process.env.BANCO_PIEZAS || join(CONT, 'banco/piezas')
export const EVIDENCIA = process.env.BANCO_APP_EVIDENCIA || join(CONT, 'app-real')
export const CACHE_RUNTIMES = join(EVIDENCIA, '.cache/runtimes')
export const CERROJO = '/private/tmp/lazunox-e2e.lock'

export const sha256Archivo = (path) =>
  new Promise((ok, fail) => {
    const h = createHash('sha256')
    createReadStream(path).on('data', (c) => h.update(c)).on('end', () => ok(h.digest('hex'))).on('error', fail)
  })

/** Carpeta de trabajo del ensayo FUERA de ~/Documents (el motor corre desvinculado de TCC y no podría leerla ahí). */
export function carpetaTrabajo() {
  return realpathSync(mkdtempSync('/private/tmp/lazunox-banco-app-'))
}

/**
 * Motor para el ensayo, copiado a la carpeta de trabajo del ensayo (así sus procesos se reconocen por ruta y se cierran solo los nuestros).
 * Real: el ejecutable instalado por `fetch-opencode.mjs`, cuya marca `.pin-sha256` (huella del zip verificado) debe ser la de `pin.json`;
 * así una versión nueva del motor no exige tocar el arnés ni puede medirse por error un motor anterior.
 * Falso: el OpenCode falso de los E2E (`e2e/fake-opencode`).
 */
export async function prepararMotor(trabajo, { falso = false } = {}) {
  const dir = join(trabajo, 'motor')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (falso) {
    for (const f of ['opencode', 'server.mjs']) cpSync(join(REPO, 'e2e/fake-opencode', f), join(dir, f))
    const bin = join(dir, 'opencode')
    return { bin, dir, tag: 'motor-falso-e2e', zipSha256: null, binSha256: await sha256Archivo(join(dir, 'server.mjs')), falso: true }
  }
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw Error('El arnés cubre darwin-arm64')
  // Motor candidato todavía sin publicar: ejecutable suelto, solo si se da su huella exacta. El resultado lo nombra «candidato».
  const candidato = process.env.BANCO_APP_MOTOR_CANDIDATO
  if (candidato) {
    const bin = join(dir, 'opencode')
    cpSync(candidato, bin)
    chmodSync(bin, 0o755)
    const binSha256 = await sha256Archivo(bin)
    if (binSha256 !== process.env.BANCO_APP_MOTOR_CANDIDATO_SHA256) throw Error('La huella del motor candidato no coincide: ' + binSha256)
    return { bin, dir, tag: 'candidato-' + binSha256.slice(0, 12), zipSha256: null, binSha256, falso: false }
  }
  const asset = JSON.parse(readFileSync(join(MOTOR_DIR, 'pin.json'), 'utf8')).assets?.['darwin-arm64']
  const marca = existsSync(join(MOTOR_DIR, 'bin/.pin-sha256')) ? readFileSync(join(MOTOR_DIR, 'bin/.pin-sha256'), 'utf8').trim() : null
  if (!asset?.sha256 || marca !== asset.sha256) throw Error(`El motor instalado no es el de pin.json (${marca} ≠ ${asset?.sha256}): ejecuta node scripts/fetch-opencode.mjs`)
  const tag = /\/download\/([^/]+)\//.exec(asset.url)?.[1] ?? null
  const bin = join(dir, 'opencode')
  cpSync(join(MOTOR_DIR, 'bin/opencode'), bin)
  chmodSync(bin, 0o755)
  return { bin, dir, tag, zipSha256: asset.sha256, binSha256: await sha256Archivo(bin), falso: false }
}

const dormir = (ms) => new Promise((r) => setTimeout(r, ms))

/** Cerrojo compartido de build/E2E (AGENTS.md §3): `mkdir` atómico; se libera siempre. */
export async function conCerrojo(fn, { esperaMaxMs = 30 * 60_000 } = {}) {
  const t0 = Date.now()
  while (true) {
    try {
      mkdirSync(CERROJO)
      break
    } catch {
      if (Date.now() - t0 > esperaMaxMs) throw Error('No se obtuvo el cerrojo ' + CERROJO + ' en ' + esperaMaxMs / 60000 + ' min')
      await dormir(3000)
    }
  }
  try {
    return await fn()
  } finally {
    rmSync(CERROJO, { recursive: true, force: true })
  }
}

/**
 * Instantánea de la app compilada: `out/` y `package.json` clonados (APFS) en la carpeta del ensayo, bajo el cerrojo, para que una
 * compilación de otro agente durante el ensayo no cambie la app a mitad. `resources/` (salvo `rg`) y `node_modules/` se enlazan (solo lectura).
 * Devuelve la huella agregada de `out/` (qué revisión de la app corrió).
 */
export async function instantaneaApp(trabajo) {
  const app = join(trabajo, 'lazunox') // no «app»: Electron resolvería antes el `app.json` de al lado
  return conCerrojo(async () => {
    if (!existsSync(join(REPO, 'out/main/index.js'))) throw Error('Falta out/main/index.js: compila la app (npm run build) con el cerrojo')
    mkdirSync(app, { recursive: true })
    const r = spawnSync('/bin/cp', ['-c', '-R', join(REPO, 'out'), join(app, 'out')])
    if (r.status !== 0) throw Error('No se pudo copiar out/: ' + r.stderr)
    cpSync(join(REPO, 'package.json'), join(app, 'package.json'))
    symlinkSync(join(REPO, 'node_modules'), join(app, 'node_modules'))
    // `rg` lo ejecuta el motor: enlazado bajo `~/Documents`, macOS puede detenerlo al abrirlo y la tarea queda esperando. Va clonado.
    mkdirSync(join(app, 'resources'))
    for (const n of readdirSync(join(REPO, 'resources'))) {
      if (n === 'ripgrep-bin') {
        const c = spawnSync('/bin/cp', ['-c', '-R', join(REPO, 'resources', n), join(app, 'resources', n)])
        if (c.status !== 0) throw Error('No se pudo copiar ripgrep-bin: ' + c.stderr)
      } else symlinkSync(join(REPO, 'resources', n), join(app, 'resources', n))
    }
    const index = join(REPO, 'out/main/index.js')
    return { dir: app, outSha256: await huellaCarpeta(join(app, 'out')), indexSha256: await sha256Archivo(join(app, 'out/main/index.js')), compiladoEn: statSync(index).mtime.toISOString() }
  })
}

/** Copia propia de la app empaquetada, con su firma y su motor incluidos: la ruta única permite cerrar solo los procesos de este ensayo. */
export async function copiarEmpaquetada(trabajo, origen) {
  const destino = join(trabajo, 'Lazunox.app')
  const r = spawnSync('/usr/bin/ditto', [origen, destino])
  if (r.status !== 0) throw Error('No se pudo copiar la app empaquetada: ' + r.stderr)
  const recursos = join(destino, 'Contents/Resources')
  const bin = join(recursos, 'opencode/Lazunox Motor.app/Contents/MacOS/opencode')
  const binSha256 = await sha256Archivo(bin)
  return {
    motor: { bin, dir: destino, tag: 'incluido-' + binSha256.slice(0, 12), zipSha256: null, binSha256, falso: false },
    app: { empaquetada: destino, outSha256: await sha256Archivo(join(recursos, 'app.asar')), indexSha256: null, compiladoEn: statSync(join(origen, 'Contents/Resources/app.asar')).mtime.toISOString() }
  }
}

export async function huellaCarpeta(dir) {
  const lista = []
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.isFile()) lista.push(p)
    }
  }
  walk(dir)
  const h = createHash('sha256')
  for (const p of lista) h.update(p.slice(dir.length + 1) + ':' + (await sha256Archivo(p)) + '\n')
  return h.digest('hex')
}

/**
 * Perfil aislado. HOME es una carpeta oculta y temporal DENTRO del home real (`~/.lazunox-banco-app-*`): Overdrive solo acepta carpetas
 * bajo el home y rechaza `/private`/`/tmp` como carpetas del sistema, y bajo `~/Documents` el motor no podría leer (TCC). Es el mismo
 * criterio que los E2E de Tareas (`~/.lazunox-e2e-*`). Se borra al terminar.
 */
export function crearPerfil() {
  const raiz = realpathSync(mkdtempSync(join(homedir(), '.lazunox-banco-app-')))
  const d = (...p) => {
    const x = join(raiz, ...p)
    mkdirSync(x, { recursive: true, mode: 0o700 })
    return x
  }
  return {
    raiz,
    home: d('home'),
    userData: d('userData'),
    tmp: d('tmp'),
    xdg: { data: d('xdg/data'), config: d('xdg/config'), cache: d('xdg/cache'), state: d('xdg/state') },
    proyecto: d('home', 'proyecto-video'),
    tarea: d('home', 'tarea-video')
  }
}

/** settings.json mínimo antes de arrancar (si falta, la app intentaría migrar datos de nombres antiguos) con el modelo gratuito elegido. */
export function sembrarAjustes(perfil, modelo) {
  writeFileSync(
    join(perfil.userData, 'settings.json'),
    JSON.stringify({
      // Igual que «Probar gratis»: elección protegida (cada envío exige tarifa cero verificada).
      defaultModel: modelo,
      theme: 'system',
      recentFolders: [],
      tasksGlobalInstructions: '',
      onboarded: true,
      routinesTermsAcknowledged: true,
      language: 'es'
    })
  )
}

/** Piezas de video (Chrome headless, ffmpeg, ffprobe, hyperframes) y runtimes clonados (APFS) en el userData del perfil. */
export function sembrarPiezas(perfil, { falso }) {
  const out = {}
  if (existsSync(join(PIEZAS, 'video'))) {
    const r = spawnSync('/bin/cp', ['-c', '-R', join(PIEZAS, 'video'), join(perfil.userData, 'video')])
    out.video = r.status === 0
  }
  if (existsSync(CACHE_RUNTIMES)) {
    const r = spawnSync('/bin/cp', ['-c', '-R', CACHE_RUNTIMES, join(perfil.userData, 'runtimes')])
    out.runtimes = r.status === 0
  } else if (!falso) throw Error('Falta la caché de runtimes (' + CACHE_RUNTIMES + '): ejecuta banco-app.mjs --preparar')
  return out
}

/** Procesos cuya línea de órdenes contiene `aguja` (ruta única de este ensayo). */
export function procesosCon(aguja) {
  const r = spawnSync('/bin/ps', ['-axww', '-o', 'pid=,ppid=,command='], { encoding: 'utf8' })
  return (r.stdout || '')
    .split('\n')
    .map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
    .filter((m) => m && m[3].includes(aguja) && Number(m[1]) !== process.pid)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), command: m[3] }))
}

/** Mata SOLO los procesos cuya línea de órdenes contiene alguna de las rutas únicas del ensayo. */
export function matarRestos(agujas) {
  const muertos = []
  for (const a of agujas)
    for (const p of procesosCon(a)) {
      try {
        process.kill(p.pid, 'SIGKILL')
        muertos.push(p.pid)
      } catch {
        /* ya terminó */
      }
    }
  return muertos
}

/** Lista (solo lectura) de entradas del perfil real con su fecha, para comprobar al final que el ensayo no lo tocó. */
export function fotoPerfilReal() {
  const base = join(homedir(), 'Library/Application Support')
  const out = {}
  for (const n of existsSync(base) ? readdirSync(base).filter((x) => /^Lazunox/i.test(x)) : []) {
    const p = join(base, n)
    try {
      out[n] = statSync(p).mtimeMs
      for (const e of readdirSync(p)) out[n + '/' + e] = statSync(join(p, e)).mtimeMs
    } catch {
      /* sin permiso */
    }
  }
  return out
}

export function diferenciasPerfilReal(antes, despues) {
  const claves = new Set([...Object.keys(antes), ...Object.keys(despues)])
  return [...claves].filter((k) => antes[k] !== despues[k]).sort()
}

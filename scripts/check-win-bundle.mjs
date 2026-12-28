#!/usr/bin/env node
// Comprueba que `out/main/index.js` (lo que carga Windows al arrancar) NO contiene código de macOS:
// Seatbelt, helper de Control del PC, actualizador (ditto/swap.sh). Rollup debe dejar esos módulos en
// `out/main/chunks/*` cargados con import() dinámico solo en darwin (src/main/index.ts + platform-caps).
// Las cadenas de i18n que mencionan esas palabras (líneas `"clave": "texto"`) se ignoran.
// Además (plan win-C, C7) comprueba la CONFIGURACIÓN de empaquetado de electron-builder.js sobre Control del PC en Windows:
//   - `cu-helper.exe` y `computer.win.md` solo entran por `win.extraResources` y solo con la función activa
//     (`TASKS_WIN_BUILD` a `true`; ya no hace falta `LAZUNOX_COMPUTER_WIN_PACK`) y, activa, el helper compilado debe existir; nunca por `files`, `mac` ni el bloque común;
//   - los fuentes de Rust y `target/` no entran NUNCA (la exclusión de `files` sobre `resources/computer-use/win/**` sigue ahí
//     y win/bin solo permite los filtros exactos del helper y el supervisor del motor, por separado).
// Y (W11) el Python propio de Windows: `win.extraResources` lleva EXACTAMENTE un bloque `resources/python-bin/win-x64 → python-bin/win-x64`
// (sin __pycache__/.pyc; nunca en `mac`/comunes) y deben existir `python.exe` y el sello `.lazunox-python` que deja `npm run fetch:python`.
// Y (beta opcional de Tareas en Windows, decisión del dueño 2026-10-07) el paquete de WSL:
//   - con `TASKS_WIN_BUILD` activo `win.extraResources` lleva EXACTAMENTE tres bloques: `resources/wsl` filtrado a los 5 archivos de la
//     carga → `wsl`, `pin.json` → `wsl/pin.json` y las dos imágenes → `wsl/images`; con la bandera apagada, ninguno;
//   - nada de wsl (pruebas, vectores, `rootfs/`, imágenes) entra nunca en el .asar, ni en `mac`/comunes/asarUnpack;
//   - con la función activa, las dos imágenes de `resources/wsl-images/` deben existir y coincidir (tamaño y sha256) con `pin.json`
//     (falla el empaquetado si no: `npm run stage:wsl-bundle`). Opcional `--asar <app.asar>`: comprueba el .asar ya construido.
//   npm run build && node scripts/check-win-bundle.mjs          (todas las comprobaciones)
//   node scripts/check-win-bundle.mjs --config-only             (configuración e imágenes; no necesita `out/`)
import { gunzipSync } from 'node:zlib'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { STAGING_DIR, bundleFilesFromPin, checkBundleDir } from './wsl-bundle-lib.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const file = join(root, 'out', 'main', 'index.js')

const WIN_SRC = 'resources/computer-use/win'
const HELPER_ENTRY = { from: `${WIN_SRC}/bin`, filter: ['cu-helper.exe'] }
const HOST_NAME = 'lzx-engine-host.exe'
export const HOST_EXE = `${WIN_SRC}/bin/${HOST_NAME}`
const AGENT_ENTRY = { from: 'resources/opencode/agents-win', filter: ['computer.win.md'] }
export const PYTHON_WIN_DIR = 'resources/python-bin/win-x64'
export const PYTHON_WIN_SEAL = `${PYTHON_WIN_DIR}/python/.lazunox-python`
export const PYTHON_WIN_EXE = `${PYTHON_WIN_DIR}/python/python.exe`
const PYTHON_WIN_ENTRY = {
  from: PYTHON_WIN_DIR,
  to: 'python-bin/win-x64',
  filter: ['**/*', '!**/__pycache__', '!**/__pycache__/**', '!**/*.pyc']
}
// ripgrep incluido (1.8.17): `rg.exe` va por win.extraResources a resources\\ripgrep\\rg.exe; el motor lo busca en el PATH (src/main/tasks/ripgrep-runtime.ts).
export const RIPGREP_WIN_EXE = 'resources/ripgrep-bin/bin/rg.exe'
const RIPGREP_WIN_ENTRY = { from: 'resources/ripgrep-bin/bin', to: 'ripgrep', filter: ['rg.exe'] }
const norm = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '')

/** ¿Debe estar activa la función en el paquete? Misma regla que electron-builder.js. */
export function computerWinPackExpected(_env, featureFlagsSource) {
  return /export const TASKS_WIN_BUILD\s*=\s*true\b/.test(featureFlagsSource)
}

/** Ruta del helper compilado (`node scripts/build-native.mjs --win-helper`; gitignored). */
export const HELPER_EXE = `${WIN_SRC}/bin/cu-helper.exe`

/** Con la función activa el helper debe existir (si no, el instalador saldría sin Control del PC). Pura: `exists` inyectado. */
export function checkHelperPresent(active, exists) {
  if (!active || exists(HELPER_EXE)) return []
  return [`falta ${HELPER_EXE} con la función activa (compílalo con: node scripts/build-native.mjs --win-helper)`]
}

/** El supervisor es obligatorio en Windows, incluso sin Control del PC. */
export function checkEngineHost(project, resources) {
  const staged = join(project, HOST_EXE)
  const valid = (path) => {
    const st = lstatSync(path, { throwIfNoEntry: false })
    return st?.isFile() && st.size > 0
  }
  if (!valid(staged)) throw Error(`Falta ${HOST_EXE} (compílalo con: node scripts/build-native.mjs --win-helper)`)
  if (resources) {
    const packaged = join(resources, 'opencode', HOST_NAME)
    if (!valid(packaged)) throw Error(`Falta resources/opencode/${HOST_NAME} en el paquete`)
    if (!readFileSync(staged).equals(readFileSync(packaged))) throw Error(`El paquete contiene otro ${HOST_NAME}`)
  }
}

/**
 * Comprueba la config de electron-builder. Devuelve la lista de problemas (vacía si todo bien). Pura.
 * @param {any} config   lo que exporta electron-builder.js
 * @param {boolean} expectActive   si la función debe estar activa en este paquete
 */
export function checkComputerWinPackaging(config, expectActive) {
  const problems = []
  const files = (config.files ?? []).map(String)
  const sourcesExcluded = files.some(
    (f) => f.startsWith('!resources/computer-use/') && /[{,]win\/\*\*[,}]/.test(f) && /[{,]win[,}]/.test(f)
  )
  if (!sourcesExcluded)
    problems.push('files ya no excluye resources/computer-use/win y win/** (fuentes de Rust y target/ entrarían en el asar)')
  if (!files.includes('!resources/opencode/agents-win/**')) problems.push('files no excluye resources/opencode/agents-win/** del asar')
  // Un patrón positivo de `files` que reintroduzca la carpeta del helper o target/.
  for (const f of files) {
    if (!f.startsWith('!') && /computer-use|target|\.rs\b|Cargo/.test(f)) problems.push(`files incluye «${f}»`)
  }
  const unpack = (config.asarUnpack ?? []).map(String)
  for (const u of unpack) if (/computer-use/.test(u)) problems.push(`asarUnpack toca computer-use: «${u}»`)

  const where = { comun: config.extraResources ?? [], mac: config.mac?.extraResources ?? [], win: config.win?.extraResources ?? [] }
  let hosts = 0
  for (const [plat, list] of Object.entries(where)) {
    for (const e of list) {
      const from = typeof e === 'string' ? e : norm(e.from)
      const filter = typeof e === 'string' ? undefined : e.filter
      const touchesWin = from === WIN_SRC || from.startsWith(`${WIN_SRC}/`)
      const isHelper = touchesWin && from === HELPER_ENTRY.from
      const isAgent = from === AGENT_ENTRY.from && JSON.stringify(filter) === JSON.stringify(AGENT_ENTRY.filter)
      const label = `${plat}.extraResources «${from}»`
      if (plat === 'win' && e.from === HELPER_ENTRY.from && e.to === 'opencode' && JSON.stringify(filter) === JSON.stringify([HOST_NAME])) {
        hosts++
        continue
      }
      if (touchesWin && !isHelper) problems.push(`${label}: solo se permite ${HELPER_ENTRY.from} (nunca fuentes de Rust ni target/)`)
      if (isHelper) {
        if (JSON.stringify(filter) !== JSON.stringify(HELPER_ENTRY.filter))
          problems.push(`${label}: el filtro debe ser exactamente ["cu-helper.exe"]`)
        if (plat !== 'win') problems.push(`${label}: el helper de Windows solo puede ir en win.extraResources`)
        if (!expectActive) problems.push(`${label}: cu-helper.exe entra al paquete con la función apagada`)
      }
      if (from === AGENT_ENTRY.from && (filter ?? []).includes('computer.win.md')) {
        if (!isAgent) problems.push(`${label}: el filtro del agente debe ser exactamente ["computer.win.md"]`)
        if (plat !== 'win') problems.push(`${label}: computer.win.md solo puede ir en win.extraResources`)
        if (!expectActive) problems.push(`${label}: computer.win.md entra al paquete con la función apagada`)
      }
    }
  }
  if (hosts !== 1) problems.push(`win.extraResources debe llevar una sola copia de ${HOST_NAME} en opencode (hay ${hosts})`)
  if (expectActive) {
    const win = where.win.map((e) => `${norm(e.from)}|${JSON.stringify(e.filter)}`)
    if (!win.includes(`${HELPER_ENTRY.from}|${JSON.stringify(HELPER_ENTRY.filter)}`))
      problems.push('función activa pero win.extraResources no lleva cu-helper.exe')
    if (!win.includes(`${AGENT_ENTRY.from}|${JSON.stringify(AGENT_ENTRY.filter)}`))
      problems.push('función activa pero win.extraResources no lleva computer.win.md')
  }
  return problems
}

/** ¿Debe llevar el paquete de WSL (imágenes incluidas)? Misma regla que `wslBundlePack` de electron-builder.js: solo la puerta. */
export function wslBundlePackExpected(featureFlagsSource) {
  return /export const TASKS_WIN_BUILD\s*=\s*true\b/.test(featureFlagsSource)
}

const WSL_PAYLOAD_FILTER = ['launcher.py', 'landlock.py', 'mux.py', 'protocol.py', 'lzx_rm.py', 'wsl.conf']
// Única excepción en macOS: el rm propio de Tareas (`lzx_rm.py`) es la misma fuente en Mac y en WSL y se copia a Resources/wsl.
const isMacOwnRm = (plat, e) =>
  plat === 'mac' && e && e.from === 'resources/wsl' && e.to === 'wsl' && JSON.stringify(e.filter) === JSON.stringify(['lzx_rm.py'])
const isWslEntry = (e) => {
  if (typeof e === 'string') return /wsl|pin\.json/.test(e)
  const from = norm(e.from ?? '')
  const to = norm(e.to ?? '')
  return /(^|\/)wsl(-images)?($|\/)/.test(from) || to === 'wsl' || to.startsWith('wsl/') || (e.filter ?? []).includes('pin.json')
}

/** Los tres bloques que debe llevar `win.extraResources` con la función activa (la imagen se llama según el pin). */
export function expectedWslBlocks(pin) {
  const [rootfs, opencode] = bundleFilesFromPin(pin).files
  return [
    { from: 'resources/wsl', to: 'wsl', filter: WSL_PAYLOAD_FILTER },
    { from: 'resources/opencode-bin', to: 'wsl', filter: ['pin.json'] },
    { from: 'resources/wsl-images', to: 'wsl/images', filter: [rootfs.name, opencode.name] }
  ]
}

/**
 * Comprueba en la config de electron-builder el paquete de WSL. Devuelve la lista de problemas. Pura.
 * @param {any} config
 * @param {boolean} expectActive
 * @param {any} pin   contenido de pin.json (solo hace falta con la función activa, para el nombre de la imagen)
 */
/** Nombres de los miembros de un .tar.gz (cabeceras ustar; sin dependencias). */
export function tgzMemberNames(buf) {
  const tar = gunzipSync(buf)
  const names = []
  for (let off = 0; off + 512 <= tar.length; ) {
    const h = tar.subarray(off, off + 512)
    if (h.every((b) => b === 0)) break
    const name = h.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '')
    const prefix = h.subarray(345, 500).toString('utf8').replace(/\0.*$/s, '')
    const size = parseInt(h.subarray(124, 136).toString('utf8').replace(/\0.*$/s, '').trim() || '0', 8)
    const type = String.fromCharCode(h[156] || 48)
    if (type !== 'x' && type !== 'g') names.push(prefix ? `${prefix}/${name}` : name)
    off += 512 + Math.ceil(size / 512) * 512
  }
  return names
}

/** El instalador de la distro (`resources/wsl/rootfs/lazunox-install`) exige UN solo miembro «opencode»: un `._opencode` de macOS
 *  (tar sin COPYFILE_DISABLE) dejaba Overdrive sin instalar en Windows (1.8.32). */
export function checkOpencodeTgzMembers(path) {
  if (!existsSync(path)) return []
  const names = tgzMemberNames(readFileSync(path))
  return names.length === 1 && names[0] === 'opencode'
    ? []
    : [`${path}: el motor de Linux debe traer solo «opencode» y trae ${JSON.stringify(names)} (empaquétalo con COPYFILE_DISABLE=1)`]
}

export function checkWslBundlePackaging(config, expectActive, pin) {
  const problems = []
  const files = (config.files ?? []).map(String)
  for (const need of ['!resources/wsl/**', '!resources/wsl-images/**'])
    if (!files.includes(need)) problems.push(`files ya no excluye ${need.slice(1)} (entraría en el .asar)`)
  for (const f of files)
    if (!f.startsWith('!') && /wsl|pin\.json/i.test(f)) problems.push(`files incluye «${f}» (nada de wsl va en el .asar)`)
  for (const u of config.asarUnpack ?? []) if (/wsl/i.test(String(u))) problems.push(`asarUnpack toca wsl: «${u}»`)
  for (const [plat, list] of [
    ['comun', config.extraResources ?? []],
    ['mac', config.mac?.extraResources ?? []]
  ])
    for (const e of list)
      if (isWslEntry(e) && !isMacOwnRm(plat, e))
        problems.push(`${plat}.extraResources lleva recursos de WSL (solo win.extraResources): ${JSON.stringify(e)}`)

  const winWsl = (config.win?.extraResources ?? []).filter(isWslEntry)
  if (!expectActive) {
    if (winWsl.length) problems.push('win.extraResources lleva recursos de WSL con la función apagada')
    return problems
  }
  let want
  try {
    want = expectedWslBlocks(pin)
  } catch (e) {
    problems.push(String(e.message))
    return problems
  }
  for (const w of want) {
    const same = winWsl.filter((e) => typeof e === 'object' && norm(e.from) === w.from)
    if (same.length !== 1) problems.push(`función activa: win.extraResources debe llevar UN bloque «${w.from}» (hay ${same.length})`)
    else if (norm(same[0].to) !== w.to || JSON.stringify(same[0].filter) !== JSON.stringify(w.filter))
      problems.push(`win.extraResources «${w.from}»: debe ser to «${w.to}» y filter ${JSON.stringify(w.filter)}`)
  }
  if (winWsl.length !== want.length)
    problems.push(`función activa: win.extraResources lleva ${winWsl.length} bloques de WSL, deben ser ${want.length}`)
  return problems
}

/**
 * Python incluido en Windows (W11). Devuelve los problemas (vacía si todo bien). Pura: `exists` inyectado.
 * @param {any} config   lo que exporta electron-builder.js
 * @param {(p: string) => boolean} exists   ¿existe la ruta (relativa a la raíz del repo)?
 */
export function checkPythonWinPackaging(config, exists) {
  const problems = []
  const isPy = (e) => typeof e === 'object' && /(^|\/)python-bin(\/|$)/.test(norm(e.from ?? ''))
  for (const [plat, list] of [
    ['comun', config.extraResources ?? []],
    ['mac', config.mac?.extraResources ?? []]
  ])
    for (const e of list)
      if (isPy(e) && norm(e.from).includes('win-x64'))
        problems.push(`${plat}.extraResources lleva el Python de Windows (solo win.extraResources)`)
  const files = (config.files ?? []).map(String)
  if (!files.includes('!resources/python-bin/**'))
    problems.push('files ya no excluye resources/python-bin/** (el Python entraría en el .asar)')
  const win = (config.win?.extraResources ?? []).filter(isPy)
  if (win.length !== 1) problems.push(`win.extraResources debe llevar UN bloque ${PYTHON_WIN_DIR} (hay ${win.length})`)
  else if (
    norm(win[0].from) !== PYTHON_WIN_ENTRY.from ||
    norm(win[0].to) !== PYTHON_WIN_ENTRY.to ||
    JSON.stringify(win[0].filter) !== JSON.stringify(PYTHON_WIN_ENTRY.filter)
  )
    problems.push(
      `win.extraResources «${PYTHON_WIN_DIR}»: debe ser to «${PYTHON_WIN_ENTRY.to}» y filter ${JSON.stringify(PYTHON_WIN_ENTRY.filter)}`
    )
  if (!exists(PYTHON_WIN_EXE)) problems.push(`falta ${PYTHON_WIN_EXE} (corre en Windows: npm run fetch:python)`)
  if (!exists(PYTHON_WIN_SEAL)) problems.push(`falta el sello ${PYTHON_WIN_SEAL} (el Python no se instaló completo: npm run fetch:python)`)
  return problems
}

/**
 * ripgrep incluido en Windows (1.8.17). Devuelve los problemas (vacía si todo bien). Pura: `exists` inyectado.
 * @param {any} config   lo que exporta electron-builder.js
 * @param {(p: string) => boolean} exists   ¿existe la ruta (relativa a la raíz del repo)?
 */
export function checkRipgrepWinPackaging(config, exists) {
  const problems = []
  const isRg = (e) => typeof e === 'object' && /(^|\/)ripgrep-bin(\/|$)/.test(norm(e.from ?? ''))
  for (const [plat, list] of [
    ['comun', config.extraResources ?? []],
    ['mac', config.mac?.extraResources ?? []]
  ])
    for (const e of list)
      if (isRg(e) && (e.filter ?? []).includes('rg.exe')) problems.push(`${plat}.extraResources lleva rg.exe (solo win.extraResources)`)
  if (!(config.files ?? []).map(String).includes('!resources/ripgrep-bin/**'))
    problems.push('files ya no excluye resources/ripgrep-bin/** (rg entraría en el .asar)')
  const win = (config.win?.extraResources ?? []).filter(isRg)
  if (win.length !== 1) problems.push(`win.extraResources debe llevar UN bloque de ripgrep (hay ${win.length})`)
  else if (
    norm(win[0].from) !== RIPGREP_WIN_ENTRY.from ||
    norm(win[0].to) !== RIPGREP_WIN_ENTRY.to ||
    JSON.stringify(win[0].filter) !== JSON.stringify(RIPGREP_WIN_ENTRY.filter)
  )
    problems.push(
      `win.extraResources de ripgrep: debe ser from «${RIPGREP_WIN_ENTRY.from}», to «${RIPGREP_WIN_ENTRY.to}» y filter ${JSON.stringify(RIPGREP_WIN_ENTRY.filter)}`
    )
  if (!exists(RIPGREP_WIN_EXE)) problems.push(`falta ${RIPGREP_WIN_EXE} (corre en Windows: npm run fetch:ripgrep)`)
  return problems
}

/** Archivos del .asar que NO deben estar (lista de rutas del paquete). Pura. */
export function wslLeaksInAsar(entries) {
  return entries
    .map((e) => String(e).replace(/\\/g, '/'))
    .filter(
      (e) =>
        /(^|\/)(wsl|wsl-images)(\/|$)/.test(e) ||
        /(^|\/)(test_[^/]*\.py|vectors\.json|payload-vectors\.json)$/.test(e) ||
        /rootfs-[^/]*\.tar\.gz$/.test(e)
    )
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) await main()

async function main() {
  const flags = readFileSync(join(root, 'src', 'shared', 'feature-flags.ts'), 'utf8')
  const config = createRequire(import.meta.url)(join(root, 'electron-builder.js'))
  const expectActive = computerWinPackExpected(process.env, flags)
  const bad = checkComputerWinPackaging(config, expectActive)
  if (bad.length) {
    console.error(`electron-builder.js: empaquetado de Control del PC en Windows incorrecto (${bad.length}):\n- ${bad.join('\n- ')}`)
    process.exit(1)
  }
  console.log(
    `[check-win-bundle] OK: empaquetado de Control del PC en Windows (${expectActive ? 'función ACTIVA: helper y agente en win.extraResources' : 'función apagada: ni helper ni agente'}; sin fuentes de Rust ni target/)`
  )
  const wslActive = wslBundlePackExpected(flags)
  const pin = JSON.parse(readFileSync(join(root, 'resources', 'opencode-bin', 'pin.json'), 'utf8'))
  const wslBad = checkWslBundlePackaging(config, wslActive, pin)
  if (wslActive) wslBad.push(...(await checkBundleDir(join(root, STAGING_DIR), pin)))
  if (wslActive) wslBad.push(...checkOpencodeTgzMembers(join(root, STAGING_DIR, 'opencode-linux-x64.tar.gz')))
  if (wslBad.length) {
    console.error(
      `paquete de WSL (Tareas en Windows) incorrecto (${wslBad.length}):\n- ${wslBad.join('\n- ')}\n(imágenes: npm run stage:wsl-bundle)`
    )
    process.exit(1)
  }
  console.log(
    `[check-win-bundle] OK: paquete de WSL (${wslActive ? 'función ACTIVA: lanzador, pin e imágenes en win.extraResources, imágenes verificadas contra el pin' : 'función apagada: nada de WSL en el instalador'}; nada de wsl en el .asar)`
  )
  const helperBad = checkHelperPresent(expectActive, (p) => existsSync(join(root, p)))
  if (helperBad.length) {
    console.error(`Control del PC en Windows: helper ausente:\n- ${helperBad.join('\n- ')}`)
    process.exit(1)
  }
  checkEngineHost(root)
  const pyBad = checkPythonWinPackaging(config, (p) => existsSync(join(root, p)))
  if (pyBad.length) {
    console.error(`Python incluido en Windows incorrecto (${pyBad.length}):\n- ${pyBad.join('\n- ')}`)
    process.exit(1)
  }
  console.log(
    '[check-win-bundle] OK: Python incluido en Windows (python.exe y sello .lazunox-python presentes; win.extraResources lo lleva)'
  )
  const rgBad = checkRipgrepWinPackaging(config, (p) => existsSync(join(root, p)))
  if (rgBad.length) {
    console.error(`ripgrep incluido en Windows incorrecto (${rgBad.length}):\n- ${rgBad.join('\n- ')}`)
    process.exit(1)
  }
  console.log('[check-win-bundle] OK: ripgrep incluido en Windows (rg.exe presente; win.extraResources lo lleva)')
  const asarArg = process.argv.indexOf('--asar')
  if (asarArg > 0) await checkAsar(process.argv[asarArg + 1])
  if (process.argv.includes('--config-only')) return
  checkOut()
}

function checkOut() {
  const FORBIDDEN = [
    'sandbox-exec',
    // «ditto» ya no se vigila: el código de descarga y del Motor de macOS lo nombra detrás de comprobaciones de plataforma (nunca corre en Windows).
    'swap.sh',
    'buildSandboxProfile',
    'class ComputerService',
    'class TasksManager',
    'class UpdateInstaller'
  ]
  const I18N_LINE = /^\s*"[\w.:-]+":\s*["'`]/

  const lines = readFileSync(file, 'utf8').split('\n')
  const hits = []
  lines.forEach((line, i) => {
    if (I18N_LINE.test(line)) return
    // `cu-helper` ya no es solo de macOS (Control del PC en Windows usa `cu-helper.exe`).
    for (const word of FORBIDDEN) if (line.includes(word)) hits.push(`${i + 1}: «${word}» ${line.trim().slice(0, 120)}`)
  })
  if (hits.length) {
    console.error(`out/main/index.js contiene código de macOS (${hits.length}):\n${hits.join('\n')}`)
    process.exit(1)
  }
  console.log('[check-win-bundle] OK: out/main/index.js sin código de macOS (solo cadenas de i18n)')
}

async function checkAsar(asarPath) {
  const asar = createRequire(import.meta.url)('@electron/asar')
  checkEngineHost(root, dirname(resolve(asarPath)))
  const entries = asar.listPackage(resolve(asarPath))
  if (entries.some((name) => norm(name).split('/').pop().toLowerCase() === HOST_NAME))
    throw Error(`${HOST_NAME} debe quedar fuera del asar`)
  const leaks = wslLeaksInAsar(entries)
  if (leaks.length) {
    console.error(`${asarPath} contiene recursos de WSL (${leaks.length}):\n- ${leaks.slice(0, 20).join('\n- ')}`)
    process.exit(1)
  }
  console.log('[check-win-bundle] OK: el .asar no contiene nada de WSL (pruebas, vectores, rootfs ni imágenes)')
}

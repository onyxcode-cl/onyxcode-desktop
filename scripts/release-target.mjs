// Comprobantes locales y verificación para la entrega estable de escritorio (Mac y Windows).
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readReleasesRepo } from './publish-github.mjs'
import { sha256File } from './update-lib.mjs'

export function artifacts(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Versión estable inválida')
  return [
    'lazunox-' + version + '-arm64.dmg',
    'Lazunox-' + version + '-arm64.zip',
    'Lazunox-Setup-' + version + '-x64.exe',
    'Lazunox-' + version + '-win32-x64.zip',
    'SHA256SUMS',
    'update.json',
    'update.json.sig',
    'update-win32-x64.json',
    'update-win32-x64.json.sig'
  ]
}

export async function inventory(dir, version) {
  const names = artifacts(version)
  const actual = readdirSync(dir)
  if (!lstatSync(dir).isDirectory() || actual.length !== names.length || !names.every((n) => actual.includes(n))) {
    throw new Error('La carpeta debe contener exactamente los nueve archivos de la versión')
  }
  const digests = {}
  for (const name of names) {
    const path = join(dir, name)
    const info = lstatSync(path)
    if (!info.isFile() || !info.size) throw new Error('Archivo ausente, vacío o enlazado en la entrega')
    digests[name] = 'sha256:' + (await sha256File(path))
  }
  const expected = names.filter((n) => /\.(zip|dmg|exe)$/.test(n)).map((n) => digests[n].slice(7) + '  ' + n)
  const rows = readFileSync(join(dir, 'SHA256SUMS'), 'utf8')
    .replace(/\r?\n$/, '')
    .split(/\r?\n/)
  if (rows.length !== expected.length || !expected.every((r) => rows.includes(r)))
    throw new Error('SHA256SUMS no coincide con los cuatro paquetes')
  return digests
}

export function checkTarget({ head, tag, main, matches }) {
  if (!/^[a-f0-9]{40}$/.test(head) || main !== head) throw new Error('El commit local y main de GitHub deben coincidir')
  if (!Array.isArray(matches) || matches.some((row) => typeof row.ref !== 'string' || !row.ref.startsWith('refs/tags/' + tag))) {
    throw new Error('Respuesta de etiquetas incompleta')
  }
  if (matches.some((row) => row.ref === 'refs/tags/' + tag && (row.object?.type !== 'commit' || row.object.sha !== head))) {
    throw new Error('La etiqueta existente no identifica directamente el commit de la entrega')
  }
}

export function draftReceipt(draft, tag, head, files) {
  const { databaseId, isDraft, isPrerelease, targetCommitish, tagName, assets } = draft
  if (
    !Number.isSafeInteger(databaseId) ||
    databaseId <= 0 ||
    isDraft !== true ||
    isPrerelease !== false ||
    targetCommitish !== head ||
    tagName !== tag
  ) {
    throw new Error('El borrador, su etiqueta o su commit no coinciden con esta entrega')
  }
  if (
    !Array.isArray(assets) ||
    assets.length !== Object.keys(files).length ||
    !Object.entries(files).every(([name, digest]) =>
      assets.some((a) => a.name === name && a.digest === digest && a.state === 'uploaded' && Number.isSafeInteger(a.size) && a.size > 0)
    )
  ) {
    throw new Error('Faltan archivos en GitHub o sus nombres y huellas no coinciden')
  }
  return createHash('sha256')
    .update(JSON.stringify([databaseId, tag, head, files]))
    .digest('hex')
}

// Estos comprobantes locales detectan mezclas accidentales entre compilaciones.
// La autenticidad de los archivos se valida aparte mediante los manifiestos firmados.
const steps = {
  mac: ['package', 'sign', 'publish', 'verify', 'bundled', 'smoke'],
  win: ['package', 'fetch', 'publish', 'verify', 'packcheck', 'parity']
}
function platformFiles(version, platform) {
  const names = artifacts(version)
  if (platform === 'mac') return [names[0], names[1], names[5], names[6]]
  if (platform === 'win') return [names[2], names[3], names[7], names[8]]
  throw new Error('Plataforma desconocida')
}
function stateDir(root, version) {
  const dir = join(root, 'release-state', version)
  for (const path of [root, join(root, 'release-state'), dir]) {
    if (existsSync(path) && !lstatSync(path).isDirectory()) throw new Error('Ruta de estado inválida')
  }
  return dir
}
function proofPath(dir, platform) {
  return join(dir, platform + '-paquetes.json')
}
function requireProof(dir, platform, version, head, hashes) {
  const path = proofPath(dir, platform)
  if (!existsSync(path) || !lstatSync(path).isFile())
    throw new Error('Falta el comprobante de ' + platform + '. Repite la fase con --force.')
  if (platform === 'win') {
    for (const check of ['packcheck', 'parity']) {
      const mark = join(dir, 'win-' + check + '.ok')
      if (!existsSync(mark) || !lstatSync(mark).isFile() || readFileSync(mark, 'utf8').trim() !== head)
        throw Error('Prueba de Windows incompleta, repite con --force.')
    }
  }
  const proof = JSON.parse(readFileSync(path, 'utf8'))
  if (
    proof?.head !== head ||
    proof.version !== version ||
    proof.platform !== platform ||
    !platformFiles(version, platform).every((n) => hashes[n] && proof.files?.[n] === hashes[n])
  ) {
    throw new Error('El commit o los archivos de ' + platform + ' cambiaron. Repite la fase con --force.')
  }
}
export function verifyProofs(root, version, head, hashes) {
  artifacts(version)
  const dir = stateDir(root, version)
  for (const platform of ['mac', 'win']) requireProof(dir, platform, version, head, hashes)
}
export async function verifyFetchedWin(root, version, head) {
  const setup = platformFiles(version, 'win')[0]
  const proof = join(stateDir(root, version), 'win-lote.txt')
  const files = [join(root, setup), join(root, 'win-unpacked-pc', 'win-unpacked', 'resources', 'app.asar')]
  for (const p of [proof, ...files]) {
    if (!lstatSync(p).isFile() || !lstatSync(p).size) throw new Error('Archivo de Windows ausente o enlazado')
  }
  const hashes = await Promise.all(files.map((n) => sha256File(n)))
  if (!/^[0-9a-f]{40}$/.test(head) || readFileSync(proof, 'utf8') !== [head, ...hashes].join(' ') + '\n') {
    throw new Error('El instalador o el contenido de Windows no corresponde al lote recibido')
  }
}

export async function packageStep(root, mode, version, head) {
  if (!/^(start|check|finish)-(mac|win)$/.test(mode) || !/^[0-9a-f]{40}$/.test(head)) throw new Error('Operación de paquetes inválida')
  const [action, platform] = mode.split('-')
  const names = platformFiles(version, platform)
  const dir = stateDir(root, version)
  const path = proofPath(dir, platform)
  const marks = steps[platform].map((s) => join(dir, platform + '-' + s + '.ok'))
  if (action === 'start') {
    mkdirSync(dir, { recursive: true })
    for (const f of [path, ...marks, join(dir, 'draft-stage.ok')]) rmSync(f, { force: true })
    return
  }
  for (const mark of marks) {
    if (!existsSync(mark) || !lstatSync(mark).isFile() || readFileSync(mark, 'utf8').trim() !== head) {
      throw new Error('Fase incompleta de ' + platform + '. Repite con --force.')
    }
  }
  const folder = join(root, platform === 'mac' ? 'update' : 'update-win')
  if (!lstatSync(folder).isDirectory()) throw new Error('Carpeta de actualizaciones inválida')
  const files = {}
  for (const name of names) {
    const file = join(name === names[0] ? root : folder, name)
    const info = lstatSync(file)
    if (!info.isFile() || !info.size) throw new Error('Paquete vacío o enlazado')
    files[name] = 'sha256:' + (await sha256File(file))
  }
  if (action === 'check' || existsSync(path)) return requireProof(dir, platform, version, head, files)
  writeFileSync(path, JSON.stringify({ platform, version, head, files }) + '\n', { flag: 'wx', mode: 0o600 })
}

export async function repeatWinChecks(root, version, head) {
  await verifyFetchedWin(root, version, head)
  const dir = stateDir(root, version)
  for (const check of ['packcheck', 'parity']) rmSync(join(dir, 'win-' + check + '.ok'), { force: true })
}

const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8', timeout: 45000, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
async function main() {
  const [mode, tag, head] = process.argv.slice(2)
  const packaging = /^(start|check|finish)-(mac|win)$/.test(mode)
  if (
    (!packaging && !['before', 'draft', 'fetched-win', 'repeat-win', 'packcheck-win', 'parity-win'].includes(mode)) ||
    !/^v\d+\.\d+\.\d+$/.test(tag)
  )
    throw new Error('Argumentos inválidos')
  const version = tag.slice(1)
  const repo = readReleasesRepo()
  if (
    JSON.parse(readFileSync('package.json', 'utf8')).version !== version ||
    run('git', 'rev-parse', 'HEAD') !== head ||
    run('git', 'branch', '--show-current') !== 'main' ||
    run('git', 'status', '--porcelain')
  )
    throw new Error('Se requiere main limpia con la versión y el commit indicados')
  if (mode === 'fetched-win') return verifyFetchedWin('dist', version, head)
  if (mode === 'repeat-win') return repeatWinChecks('dist', version, head)
  if (mode === 'packcheck-win' || mode === 'parity-win') {
    await verifyFetchedWin('dist', version, head)
    const { winCheckPlan } = await import('./win/release-check.mjs')
    const plan = await winCheckPlan('.', version, mode.split('-')[0], true)
    console.log(plan.join(' '))
    return
  }
  if (packaging) return packageStep('dist', mode, version, head)
  const hashes = await inventory('dist/github', version)
  verifyProofs('dist', version, head, hashes)
  const api = (path) => JSON.parse(run('gh', 'api', 'repos/' + repo + '/' + path))
  const branch = api('git/ref/heads/main')
  if (branch.ref !== 'refs/heads/main' || branch.object?.type !== 'commit') throw new Error('No se pudo identificar main')
  checkTarget({ head, tag, main: branch.object.sha, matches: api('git/matching-refs/tags/' + tag) })
  if (mode === 'draft') {
    const draft = JSON.parse(
      run('gh', 'release', 'view', tag, '--repo', repo, '--json', 'databaseId,isDraft,isPrerelease,targetCommitish,tagName,assets')
    )
    console.log(draftReceipt(draft, tag, head, hashes))
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.status === undefined ? error.message : 'No se pudo verificar el destino de la publicación. Revisa Git y GitHub.')
    process.exitCode = 1
  })
}

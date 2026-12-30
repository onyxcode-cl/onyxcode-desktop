import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { readPin } from './fetch-opencode.mjs'
import { files, releaseAssets, releaseSha256 } from './fork-motor/verificar-motor.mjs'
import { MOTOR_ZIP, winMotorReference } from './motor-empaquetado.mjs'
import { publish } from './publish-update.mjs'
import { signUpdate } from './sign-update.mjs'
import { buildWinZip, checkWinApp, checkWinZip, validateManifest } from './update-lib.mjs'

// Todo es ficticio y pequeño: ni motores reales, ni claves, ni red. Llegar a pedir la clave demuestra que el control pasó.
const repo = fileURLToPath(new URL('..', import.meta.url))
const sha = (data) => createHash('sha256').update(data).digest('hex')
const PIN = 'resources/opencode-bin/pin.json'
const APROBADO = 'scripts/fork-motor/motor-aprobado.json'
const EXE = 'resources/opencode/opencode.exe'
const LINUX = 'resources/wsl/images/opencode-linux-x64.tar.gz'
const ROOTFS = 'resources/wsl/images/lazunox-rootfs-2026.11.12-x64.tar.gz'
const KEY = /LAZUNOX_UPDATE_KEY_FILE/
const put = (root, rel, data) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true })
  writeFileSync(join(root, rel), typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data))
}

function asar(version) {
  const body = Buffer.from(JSON.stringify({ name: 'lazunox', version }))
  const json = Buffer.from(JSON.stringify({ files: { 'package.json': { size: body.length, offset: '0' } } }))
  const head = Buffer.alloc(16)
  ;[4, 8 + json.length, 4 + json.length, json.length].forEach((n, i) => head.writeUInt32LE(n, i * 4))
  return Buffer.concat([head, json, body])
}

function fixture(t, version = '2.0.0') {
  const base = mkdtempSync(join(tmpdir(), 'lazunox-motor-win-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = join(base, 'repo')
  const app = join(base, 'app')
  put(base, 'opencode.exe', 'motor ficticio aprobado')
  if (process.platform === 'win32') execFileSync('tar.exe', ['-acf', 'motor.zip', 'opencode.exe'], { cwd: base })
  else execFileSync('zip', ['-q', 'motor.zip', 'opencode.exe'], { cwd: base })
  const zip = readFileSync(join(base, 'motor.zip'))
  const asset = (key, data) => ({ file: files[key], sha256: sha(data), size: data.length })
  const release = (n) => ({
    tag: `v1.19.0-lazunox.${n}`,
    version: '1.19.0',
    assets: { 'darwin-arm64': asset('darwin-arm64', 'mac'), 'win32-x64': asset('win32-x64', zip), 'linux-x64': asset('linux-x64', 'linux') }
  })
  const pinOf = (n) => ({
    version: '1.19.0',
    assets: releaseAssets(release(n), readPin()),
    'wsl-rootfs': { version: '2026.11.12', size: 6, sha256: sha('rootfs') }
  })
  const pin = pinOf(42)
  put(root, 'package.json', { name: 'lazunox', version })
  put(root, 'src/shared/brand.ts', readFileSync(join(repo, 'src/shared/brand.ts')))
  put(root, PIN, pin)
  put(root, APROBADO, { tag: 'v1.19.0-lazunox.42', releaseSha256: releaseSha256(pin), commit: 'ca'.repeat(20) })
  put(root, MOTOR_ZIP, zip)
  put(app, 'Lazunox.exe', 'app')
  put(app, 'resources/app.asar', asar(version))
  put(app, EXE, 'motor ficticio aprobado')
  put(app, 'resources/wsl/pin.json', pin)
  put(app, LINUX, 'linux')
  put(app, ROOTFS, 'rootfs')
  const outDir = join(base, 'out')
  return { base, root, app, outDir, pin, pinOf, version, opts: { platform: 'win32-x64', appPath: app, outDir, root } }
}

/** La misma app por las dos comprobaciones: la carpeta y un ZIP ya armado con ella. */
function rejects(f, reason) {
  const motor = winMotorReference(f)
  assert.throws(() => checkWinApp(f.app, { version: f.version, motor }), reason)
  const zip = join(f.base, 'app.zip')
  buildWinZip(f.app, zip)
  assert.throws(() => checkWinZip(zip, { version: f.version, motor }), reason)
}

test('acepta la carpeta y el ZIP con el motor aprobado y solo entonces pide la clave', async (t) => {
  const f = fixture(t)
  const r = await publish({ ...f.opts, manifestOnly: true })
  assert.equal(r.info.filter((l) => l.startsWith('motor aprobado v1.19.0-lazunox.42')).length, 2)
  await assert.rejects(signUpdate({ dir: f.outDir, platform: 'win32-x64', root: f.root }), KEY)
})

test('rechaza un ejecutable distinto aunque el pin incluido sea el aprobado', async (t) => {
  const f = fixture(t)
  put(f.app, EXE, 'motor ficticio .41')
  rejects(f, /opencode\.exe no es el del motor aprobado/)
  await assert.rejects(publish({ ...f.opts, manifestOnly: true }), /opencode\.exe no es el del motor aprobado/)
  assert.equal(existsSync(f.outDir), false)
})

test('rechaza un pin incluido antiguo, local, ausente, ilegible o distinto del proyecto', (t) => {
  const f = fixture(t)
  const local = { ...f.pin, localCandidate: { platform: 'win32-x64', manifestSha256: releaseSha256(f.pin) } }
  const other = { ...f.pin, 'wsl-rootfs': { ...f.pin['wsl-rootfs'], sha256: 'a'.repeat(64) } }
  for (const [pin, reason] of [
    [f.pinOf(41), /motor antiguo v1\.19\.0-lazunox\.41/],
    [local, /ensayo local \(localCandidate\)/],
    [{ ...f.pin, localCandidate: null }, /ensayo local/],
    [f.pinOf(43), /no al aprobado/],
    [other, /no es el del proyecto/],
    ['{', /no es JSON/],
    ['null', /falta el motor/]
  ]) {
    put(f.app, 'resources/wsl/pin.json', pin)
    rejects(f, reason)
  }
  rmSync(join(f.app, 'resources/wsl/pin.json'))
  rejects(f, /falta resources\/wsl\/pin\.json/)
})

test('rechaza una imagen de WSL distinta o ausente', (t) => {
  for (const rel of [LINUX, ROOTFS]) {
    const f = fixture(t)
    put(f.app, rel, 'otra')
    rejects(f, /no es el del motor aprobado/)
    rmSync(join(f.app, rel))
    rejects(f, /falta resources\/wsl\/images/)
  }
})

test('sin una referencia aprobada y verificable se detiene antes de leer la clave', async (t) => {
  for (const [change, reason] of [
    [(f) => copyFileSync(join(repo, APROBADO), join(f.root, APROBADO)), /todavía no hay un motor aprobado|no al aprobado/],
    [(f) => put(f.root, APROBADO, { tag: 'v1.19.0-lazunox.42', releaseSha256: releaseSha256(f.pinOf(42)) }), /commit/],
    [(f) => put(f.root, APROBADO, { tag: null, releaseSha256: null }), /todavía no hay un motor aprobado/],
    [(f) => put(f.root, PIN, f.pinOf(41)), /motor antiguo/],
    [(f) => put(f.root, PIN, { ...f.pin, localCandidate: {} }), /ensayo local/],
    [(f) => rmSync(join(f.root, MOTOR_ZIP)), /Falta el motor aprobado/],
    [(f) => put(f.root, MOTOR_ZIP, 'otro archivo'), /no es el archivo que fija el pin/]
  ]) {
    const f = fixture(t)
    change(f)
    await assert.rejects(publish(f.opts), reason)
    assert.equal(existsSync(f.outDir), false)
  }
})

test('sign-update vuelve a comprobar el motor del ZIP recibido', async (t) => {
  const f = fixture(t)
  await publish({ ...f.opts, manifestOnly: true })
  // Un ZIP coherente con su manifiesto, pero armado con otro ejecutable.
  put(f.app, EXE, 'motor ficticio .41')
  const manifest = JSON.parse(readFileSync(join(f.outDir, 'update-win32-x64.json'), 'utf8'))
  const zip = join(f.outDir, manifest.zip.name)
  buildWinZip(f.app, zip)
  const bytes = readFileSync(zip)
  put(f.outDir, 'update-win32-x64.json', { ...manifest, zip: { ...manifest.zip, size: bytes.length, sha256: sha(bytes) } })
  await assert.rejects(signUpdate({ dir: f.outDir, platform: 'win32-x64', root: f.root }), /opencode\.exe no es el del motor aprobado/)
})

test('2.x sin referencia se rechaza; la prueba local lo declara y 1.x no cambia', async (t) => {
  const f = fixture(t)
  assert.throws(() => checkWinApp(f.app, { version: '2.0.0' }), /falta la referencia del motor aprobado/)
  assert.match(checkWinApp(f.app, { version: '2.0.0', motor: false }).join('\n'), /motor SIN comprobar/)

  const old = fixture(t, '1.9.3')
  for (const rel of [MOTOR_ZIP, PIN, APROBADO]) rmSync(join(old.root, rel))
  rmSync(join(old.app, 'resources/wsl'), { recursive: true })
  await publish({ ...old.opts, manifestOnly: true })
  await assert.rejects(signUpdate({ dir: old.outDir, platform: 'win32-x64', root: old.root }), KEY)
})

test('la CLI comprueba solo la referencia y el manifiesto debe ser de la versión pedida', async (t) => {
  const cli = (version, ...extra) =>
    spawnSync(process.execPath, [join(repo, 'scripts/motor-empaquetado.mjs'), '--app-version', version, ...extra], { encoding: 'utf8' })
  assert.equal(cli('1.9.3').status, 0)
  const missing = cli('2.0.0', '--motor', join(tmpdir(), 'no-existe.zip'))
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /motor-empaquetado FALLÓ/)

  const f = fixture(t)
  await publish({ ...f.opts, manifestOnly: true })
  const m = JSON.parse(readFileSync(join(f.outDir, 'update-win32-x64.json'), 'utf8'))
  const opts = { appId: m.appId, keyId: m.keyId, current: '0.0.0' }
  assert.equal(validateManifest(m, { ...opts, tag: 'v2.0.0' }), null)
  assert.match(validateManifest(m, { ...opts, tag: 'v2.0.1' }), /el tag no coincide/)
})

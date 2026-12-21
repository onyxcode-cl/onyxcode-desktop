import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readPin } from './fetch-opencode.mjs'
import { verifyMotor } from './fork-motor/verificar-motor.mjs'

const sha = (text) => createHash('sha256').update(text).digest('hex')
const tag = 'v1.19.0-lazunox.2'
const linux = 'lazunox-motor-linux-x64.tar.gz'
const mac = 'lazunox-motor-darwin-arm64.zip'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'lazunox-motor-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'archivos del motor')
  const pinPath = join(root, 'resources/opencode-bin/pin.json')
  mkdirSync(join(root, 'resources/opencode-bin'), { recursive: true })
  mkdirSync(dir)
  const pin = { version: '1.19.0', assets: {}, 'wsl-rootfs': { version: 'base' } }
  writeFileSync(pinPath, JSON.stringify(pin))
  const release = { tag, version: pin.version, assets: {} }
  const sums = []
  for (const [key, file] of [
    ['darwin-arm64', mac],
    ['win32-x64', 'lazunox-motor-windows-x64.zip'],
    ['linux-x64', linux],
    ['linux-x64', 'opencode-linux-x64.tar.gz']
  ]) {
    writeFileSync(join(dir, file), key)
    release.assets[key] = { file, sha256: sha(key), size: key.length }
    sums.push(sha(key) + '  ' + file + '\n')
  }
  writeFileSync(join(dir, 'release.json'), JSON.stringify(release))
  writeFileSync(join(dir, 'SHA256SUMS'), sums.join(''))
  return { root, opts: { dir, tag, pinPath }, pin, release, sums }
}

test('comprueba los cuatro archivos sin red ni cambios en el pin', async (t) => {
  const { opts, pin } = fixture(t)
  const next = await verifyMotor(opts)
  assert.deepEqual(next['wsl-rootfs'], pin['wsl-rootfs'])
  const expected = new URL('../' + tag + '/opencode-linux-x64.tar.gz', readPin().assets['linux-x64'].url)
  assert.equal(next.assets['linux-x64'].url, expected.href)
  assert.deepEqual(JSON.parse(readFileSync(opts.pinPath, 'utf8')), pin)
  await assert.rejects(verifyMotor({ ...opts, tag: tag + '0' }), /etiqueta/)
  for (const localCandidate of [false, null, { platform: 'darwin-arm64' }]) {
    writeFileSync(opts.pinPath, JSON.stringify({ ...pin, localCandidate }))
    await assert.rejects(verifyMotor(opts), /localCandidate/)
  }
})

test('rechaza cambios de versión, plataformas extra, rutas y tamaños falsos en release.json', async (t) => {
  const { opts, release } = fixture(t)
  for (const [change, reason] of [
    [(r) => (r.version = '2.0.0'), /versión/],
    [(r) => (r.assets.extra = {}), /plataformas/],
    [(r) => (r.assets['win32-x64'].file = '../motor.zip'), /win32-x64/],
    [(r) => (r.assets['linux-x64'].size += 1), /Tamaño/]
  ]) {
    const altered = structuredClone(release)
    change(altered)
    writeFileSync(join(opts.dir, 'release.json'), JSON.stringify(altered))
    await assert.rejects(verifyMotor(opts), reason)
  }
})

test('SHA256SUMS exige la lista cerrada y ambos archivos Linux deben ser idénticos', async (t) => {
  const { opts, sums } = fixture(t)
  for (const bad of [sums.slice(1), [...sums, sums[0]], [...sums, sha('otro') + '  ../otro\n'], [sums[1], ...sums.slice(1)]]) {
    writeFileSync(join(opts.dir, 'SHA256SUMS'), bad.join(''))
    await assert.rejects(verifyMotor(opts), /SHA256SUMS/)
  }
  writeFileSync(join(opts.dir, 'SHA256SUMS'), sums.join(''))
  writeFileSync(join(opts.dir, linux), 'linux-xyz')
  await assert.rejects(verifyMotor(opts), /SHA-256/)
  rmSync(join(opts.dir, linux))
  await assert.rejects(verifyMotor(opts), /ENOENT/)
})

test('publicar-motor se detiene antes de gh y desconfía de sumas remotas alteradas', { skip: process.platform === 'win32' }, (t) => {
  const { root, opts, pin, sums } = fixture(t)
  const scripts = join(root, 'scripts')
  mkdirSync(join(scripts, 'fork-motor'), { recursive: true })
  for (const file of ['publicar-motor.sh', 'verificar-motor.mjs'])
    copyFileSync(new URL('./fork-motor/' + file, import.meta.url), join(scripts, 'fork-motor', file))
  // Aunque el flujo avanzara por error, ni la CLI de descarga ni la de GitHub tienen acceso a la red.
  copyFileSync(new URL('./fetch-opencode.mjs', import.meta.url), join(scripts, 'helpers.mjs'))
  writeFileSync(join(scripts, 'fetch-opencode.mjs'), "export * from './helpers.mjs'\n")
  const log = join(root, 'gh.log')
  writeFileSync(log, '')
  writeFileSync(
    join(root, 'gh'),
    `#!/bin/sh
set -eu
echo "$2" >> "$HOME/gh.log"
if [ "$2" = download ]; then
  [ "$6" = --dir ] && [ -d "$7" ] && [ "$7" != / ] || exit 2
  cp "$FROM"/*.zip "$FROM"/*.tar.gz "$7/"
  cp "$FROM/alteradas" "$7/SHA256SUMS"
  printf 'cambio' > "$7/${mac}"
fi
`,
    { mode: 0o755 }
  )
  const run = (label) =>
    spawnSync('bash', ['scripts/fork-motor/publicar-motor.sh', label, opts.dir], {
      cwd: root,
      env: { HOME: root, PATH: root + ':' + process.env.PATH, FROM: opts.dir },
      timeout: 10000,
      encoding: 'utf8'
    })
  const rejected = run(tag + '0')
  assert.equal(rejected.status, 1, rejected.stderr)
  assert.match(rejected.stderr, /etiqueta/)
  assert.equal(readFileSync(log, 'utf8'), '')
  writeFileSync(join(opts.dir, 'alteradas'), sums.join('').replace(sha('darwin-arm64'), sha('cambio')))
  const remote = run(tag)
  assert.equal(remote.status, 1, remote.stderr)
  assert.equal(readFileSync(log, 'utf8'), 'create\ndownload\n')
  copyFileSync(join(opts.dir, 'SHA256SUMS'), join(opts.dir, 'alteradas'))
  const alteredFile = run(tag)
  assert.equal(alteredFile.status, 1, alteredFile.stderr)
  assert.match(alteredFile.stdout, /lazunox-motor-darwin-arm64\.zip: FAILED/)
  assert.deepEqual(JSON.parse(readFileSync(opts.pinPath, 'utf8')), pin)
})

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { readPin } from './fetch-opencode.mjs'
import { files, releaseSha256 } from './fork-motor/verificar-motor.mjs'

// Ejecuta la CLI real contra una copia de los textos públicos. Sin modificar el árbol ni invocar el empaquetador.
const root = fileURLToPath(new URL('..', import.meta.url))
const source = readFileSync(join(root, 'src/shared/brand.ts'), 'utf8')
const appId = 'cl.bentec.lazunox'
const origen = readPin().assets

// Todos los paquetes y la aprobación del ejemplo son sintéticos y se escriben únicamente en el temporal.
const motor = (n) => ({
  version: '1.19.0',
  assets: Object.fromEntries(
    Object.entries(files).map(([platform, file], index) => [
      platform,
      {
        url: new URL(`../v1.19.0-lazunox.${n}/${file}`, origen[platform].url).href,
        size: 1,
        sha256: String(index + 1).repeat(64)
      }
    ])
  )
})
const approval = { tag: 'v1.19.0-lazunox.42', releaseSha256: releaseSha256(motor(42)), commit: 'cd'.repeat(20) }

function verify(
  t,
  { brand = source, author = 'bentec', builder = {}, pin = motor(42), approved = approval, version = '2.0.0', args = [], marker } = {}
) {
  const dir = mkdtempSync(join(tmpdir(), 'lazunox-release-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dest = (file) => {
    const path = join(dir, file)
    mkdirSync(dirname(path), { recursive: true })
    return path
  }
  for (const file of [
    'scripts/verify-release.mjs',
    'scripts/verificar-pin-motor.mjs',
    'scripts/fork-motor/verificar-motor.mjs',
    'scripts/fetch-opencode.mjs',
    'scripts/update-lib.mjs',
    'scripts/license-check.mjs',
    'resources/launcher/build.sh',
    'resources/computer-use/build.sh',
    'resources/updater/swap.sh',
    'LICENSE',
    'THIRD_PARTY_NOTICES.md'
  ]) {
    copyFileSync(join(root, file), dest(file))
  }
  const extraResources = [{ from: 'resources/updater', to: 'updater', filter: ['swap.sh'] }]
  writeFileSync(dest('electron-builder.js'), 'module.exports = ' + JSON.stringify({ appId, extraResources, ...builder }))
  writeFileSync(dest('src/shared/brand.ts'), brand)
  writeFileSync(dest('package.json'), JSON.stringify({ author, version }))
  writeFileSync(dest('scripts/fork-motor/motor-aprobado.json'), JSON.stringify(approved))
  writeFileSync(dest('resources/opencode-bin/pin.json'), JSON.stringify(pin))
  if (marker) writeFileSync(dest(marker), '')
  return spawnSync(process.execPath, ['scripts/verify-release.mjs', ...args], { cwd: dir, encoding: 'utf8', timeout: 10_000 })
}

function rejects(t, options, reason) {
  const result = verify(t, options)
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, reason)
  assert.doesNotMatch(result.stdout, /verify:release OK/)
}

test('la distribución de 2.0 exige el motor mínimo y su aprobación exacta', (t) => {
  rejects(t, { pin: motor(41) }, /motor antiguo/)
  rejects(t, { approved: {} }, /todavía no hay un motor aprobado/)
  rejects(t, { approved: { propuesta: approval, revisionHumana: false, publicacionAutorizada: false } }, /todavía no hay un motor aprobado/)
  rejects(t, { approved: { ...approval, commit: null } }, /falta el commit/)
  const altered = motor(42)
  altered.assets['win32-x64'].size++
  rejects(t, { pin: altered }, /no al aprobado/)
  assert.equal(verify(t, { version: '1.9.2', pin: motor(41), approved: {} }).status, 0)
})

test('una copia de ensayo admite la base anterior, sin declarar que la distribución esté lista', (t) => {
  const options = { pin: motor(41), approved: {}, args: ['--identidad-candidata'] }
  const result = verify(t, options)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /Identidad de ensayo verificada/)
  assert.doesNotMatch(result.stdout, /verify:release OK/)
  rejects(t, { ...options, author: 'otro' }, /package\.json/)
  rejects(t, { ...options, pin: { ...options.pin, localCandidate: false } }, /localCandidate/)
  for (const marker of ['.git', 'dist-local']) rejects(t, { ...options, marker }, /copia sin \.git ni dist-local/)
})

test('acepta la identidad instalada con un crédito visible independiente', (t) => {
  const brand = source.replace(/MADE_BY = '[^']*'/, "MADE_BY = 'Equipo'")
  assert.notEqual(brand, source)
  const result = verify(t, { brand })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /verify:release OK/)
})

test('un cambio coordinado de alias y paquete también necesita migración', (t) => {
  const brand = source.replace("AUTHOR_ALIAS = 'bentec'", "AUTHOR_ALIAS = 'otro'")
  rejects(t, { brand, author: 'otro', builder: { appId: 'cl.otro.lazunox' } }, /AUTHOR_ALIAS/)
})

test('rechaza un alias ausente o provisional y un APP_ID desviado', (t) => {
  for (const alias of ['', 'aliaspendiente']) {
    rejects(t, { brand: source.replace("AUTHOR_ALIAS = 'bentec'", `AUTHOR_ALIAS = '${alias}'`) }, /AUTHOR_ALIAS/)
  }
  rejects(t, { brand: source.replace('cl.${AUTHOR_ALIAS}.lazunox', 'cl.${AUTHOR_ALIAS}.otra') }, /APP_ID/)
})

test('rechaza incoherencias del autor o del identificador de cualquiera de los dos instaladores', (t) => {
  rejects(t, { author: 'otro' }, /package\.json/)
  for (const builder of [{ appId: 'otra' }, { mac: { appId: 'otra' } }, { win: { appId: 'otra' } }]) {
    rejects(t, { builder }, /appId/)
  }
})

test('bloquea el pin de ensayo aunque su marcador sea falso o nulo', (t) => {
  for (const localCandidate of [true, false, null]) rejects(t, { pin: { ...motor(42), localCandidate } }, /localCandidate/)
})

test('Windows verifica la publicación antes de empaquetar y subir el instalador', () => {
  const workflow = readFileSync(join(root, '.github/workflows/windows.yml'), 'utf8')
  const steps = workflow.split(/^ {6}- /m)
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  assert.match(pkg.scripts['package:win'], /^npm run verify:release && /)
  const pack = steps.findIndex((step) => /^ +run: npm run package:win$/m.test(step))
  const upload = steps.findIndex((step) => /^ +path: dist\/Lazunox-Setup-\*-x64\.exe$/m.test(step))
  assert.ok(pack >= 0 && pack < upload, 'Se espera verify:release → package:win → instalador')
  for (const i of [pack, upload]) assert.match(steps[i], /^ +if: steps\.wsl\.outputs\.hay == 'true'$/m)
  assert.doesNotMatch(steps[pack], /continue-on-error:/)
})

test('conserva las comprobaciones del actualizador', (t) => {
  rejects(t, { builder: { extraResources: [] } }, /swap\.sh/)
  rejects(t, { brand: source.replace(/UPDATE_PUBLIC_KEY = '[^']*'/, "UPDATE_PUBLIC_KEY = 'incorrecta'") }, /UPDATE_PUBLIC_KEY/)
})

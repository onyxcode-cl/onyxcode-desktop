import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { readPin } from './fetch-opencode.mjs'
import { releaseSha256 } from './fork-motor/verificar-motor.mjs'
import { HUELLAS_ANTERIORES, HUELLAS_CON_RUTAS, MOTOR_MINIMO, pinProblems } from './verificar-pin-motor.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const RC = '2.0.0-rc.1'
const FILES = {
  'darwin-arm64': 'lazunox-motor-darwin-arm64.zip',
  'win32-x64': 'lazunox-motor-windows-x64.zip',
  'linux-x64': 'opencode-linux-x64.tar.gz'
}
const pinOf = (n, sha = (i) => String(i + 1).repeat(64)) => ({
  version: '1.19.0',
  assets: Object.fromEntries(
    Object.entries(FILES).map(([key, file], i) => [
      key,
      { url: new URL(`../v1.19.0-lazunox.${n}/${file}`, readPin().assets[key].url).href, size: 1, sha256: sha(i) }
    ])
  )
})

const approve = (pin) => ({
  commit: 'f1'.repeat(20),
  tag: /download\/([^/]+)/.exec(pin.assets['darwin-arm64'].url)[1],
  releaseSha256: releaseSha256(pin)
})
const local = (pin, manifestSha256 = releaseSha256(pin)) => ({ ...pin, localCandidate: { platform: 'darwin-arm64', manifestSha256 } })

test('Lazunox 2 rechaza el motor .41 y uno anterior; acepta el siguiente', () => {
  for (const n of [36, 41]) {
    const p = pinProblems({ appVersion: RC, pin: pinOf(n) })
    assert.equal(p.length, 3, p.join('\n'))
    for (const x of p) assert.match(x, /motor antiguo/)
  }
  for (const [appVersion, pin] of [
    [RC, pinOf(MOTOR_MINIMO)],
    ['2.0.0', pinOf(100)]
  ])
    assert.deepEqual(pinProblems({ appVersion, pin, aprobado: approve(pin), distribucion: true }), [])
})

test('un recibo de preparación no se acepta como aprobación aunque incluya los tres valores correctos', () => {
  const pin = pinOf(42)
  for (const extra of [{ propuesta: approve(pin) }, { publicacionAutorizada: false }, { revisionHumana: false }]) {
    const aprobado = { ...approve(pin), ...extra }
    assert.match(pinProblems({ appVersion: RC, pin, aprobado, distribucion: true }).join('\n'), /informe de ensayo/)
  }
})

test('el número de etiqueta no basta: el pin debe ser el manifiesto aprobado', () => {
  const pin = pinOf(42)
  const other = pinOf(42, (i) => String(i + 4).repeat(64))
  for (const aprobado of [undefined, { tag: null, releaseSha256: null }, { tag: 'v1.19.0-lazunox.42' }])
    assert.match(pinProblems({ appVersion: RC, pin, aprobado }).join('\n'), /todavía no hay un motor aprobado/)
  assert.match(pinProblems({ appVersion: RC, pin: other, aprobado: approve(pin) }).join('\n'), /no al aprobado/)
  assert.match(pinProblems({ appVersion: RC, pin, aprobado: { ...approve(pin), tag: 'v1.19.0-lazunox.43' } }).join('\n'), /no al aprobado/)
  // Un solo archivo cambiado, en cualquier plataforma, también rompe la huella.
  for (const key of Object.keys(FILES)) {
    const altered = structuredClone(pin)
    altered.assets[key].sha256 = '9'.repeat(64)
    assert.match(pinProblems({ appVersion: RC, pin: altered, aprobado: approve(pin) }).join('\n'), /no al aprobado/, key)
  }
})

test('para distribuir se exige el commit completo junto con la etiqueta y el manifiesto', () => {
  const pin = pinOf(42)
  for (const commit of [undefined, null, 'main', '0'.repeat(40), 'f'.repeat(39), 'Z'.repeat(40), ['a'.repeat(40)]]) {
    const aprobado = { ...approve(pin), commit }
    assert.match(pinProblems({ appVersion: '2.0.0', pin, aprobado, distribucion: true }).join('\n'), /commit/)
  }
})

test('el ensayo local se coteja con la huella de su preparación y nunca se distribuye', () => {
  const pin = pinOf(42)
  const other = pinOf(42, (i) => String(i + 4).repeat(64))
  const releaseSha = releaseSha256(pin)
  // No necesita la aprobación de publicación, pero tampoco la sustituye.
  assert.deepEqual(pinProblems({ appVersion: RC, pin: local(pin) }), [])
  assert.deepEqual(pinProblems({ appVersion: RC, pin: local(pin), releaseSha: releaseSha.toUpperCase() }), [])
  assert.match(pinProblems({ appVersion: RC, pin: local(other), releaseSha }).join('\n'), /no al indicado/)
  assert.match(pinProblems({ appVersion: RC, pin: local(other, releaseSha) }).join('\n'), /al preparar el ensayo/)
  for (const localCandidate of [null, false, {}])
    assert.match(pinProblems({ appVersion: RC, pin: { ...pin, localCandidate } }).join('\n'), /al preparar el ensayo/)
  assert.match(
    pinProblems({ appVersion: RC, pin: local(pin), aprobado: approve(pin), distribucion: true }).join('\n'),
    /localCandidate\) y no se distribuye/
  )
})

test('la entrega con rutas personales se rechaza aunque su huella esté aprobada', () => {
  const pin = pinOf(42, (i) => (i === 0 ? HUELLAS_CON_RUTAS[0] : String(i).repeat(64)))
  for (const p of [pin, local(pin)])
    assert.match(pinProblems({ appVersion: RC, pin: p, aprobado: approve(pin) }).join('\n'), /rutas personales/)
})

test('las versiones 1.x conservan su motor', () => {
  assert.deepEqual(pinProblems({ appVersion: '1.9.3', pin: pinOf(41, (i) => HUELLAS_ANTERIORES[i]) }), [])
})

test('el archivo del .41 con una etiqueta nueva se reconoce por su huella', () => {
  const p = pinProblems({ appVersion: RC, pin: pinOf(43, (i) => HUELLAS_ANTERIORES[i]) })
  assert.equal(p.length, 3)
  for (const x of p) assert.match(x, /aunque la etiqueta/)
})

test('rechaza un pin actualizado a medias, sin una plataforma o con otra versión del SDK', () => {
  const mixed = pinOf(43)
  mixed.assets['linux-x64'] = pinOf(41).assets['linux-x64']
  assert.match(pinProblems({ appVersion: RC, pin: mixed }).join('\n'), /linux-x64: motor antiguo[\s\S]*mezclan motores/)
  const missing = pinOf(43)
  delete missing.assets['win32-x64']
  assert.match(pinProblems({ appVersion: RC, pin: missing }).join('\n'), /falta el motor de win32-x64/)
  assert.match(pinProblems({ appVersion: RC, pin: { ...pinOf(43), version: '1.20.0' } }).join('\n'), /no corresponde a la versión/)
  assert.match(pinProblems({ appVersion: 'dos', pin: pinOf(43) }).join('\n'), /no válida/)
})

test('la CLI termina con error ante el motor antiguo o sin aprobar y con 0 ante un ensayo cotejado', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lzx-pin-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'pin.json')
  const cli = (...extra) =>
    spawnSync(process.execPath, [join(root, 'scripts/verificar-pin-motor.mjs'), '--pin', file, '--app-version', RC, ...extra], {
      encoding: 'utf8'
    })
  writeFileSync(file, JSON.stringify(pinOf(41)))
  assert.equal(cli().status, 1)
  assert.match(cli().stderr, /motor antiguo v1\.19\.0-lazunox\.41/)
  writeFileSync(file, JSON.stringify(pinOf(43)))
  assert.equal(cli().status, 1)
  const trial = local(pinOf(43))
  writeFileSync(file, JSON.stringify(trial))
  const ok = cli('--release-sha256', trial.localCandidate.manifestSha256)
  assert.equal(ok.status, 0, ok.stderr)
  assert.equal(cli('--release-sha256', 'a'.repeat(64)).status, 1)
  assert.equal(cli('--distribucion').status, 1)
})

test('todos los caminos de empaquetado y publicación pasan por el control antes de construir', () => {
  const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  for (const name of ['package', 'package:win']) {
    const at = scripts[name].indexOf('node scripts/verificar-pin-motor.mjs --distribucion && ')
    assert.ok(at >= 0 && at < scripts[name].indexOf('fetch-opencode.mjs'), name)
  }
  const win = readFileSync(join(root, 'scripts/fork-motor/candidata-win.mjs'), 'utf8')
  const guard = win.indexOf("run('scripts/verificar-pin-motor.mjs', '--release-sha256', sha256)")
  assert.ok(guard > win.indexOf('await prepareCandidate(') && guard < win.indexOf("'run', 'build'"))
  assert.equal(readFileSync(join(root, 'scripts/release.sh'), 'utf8').match(/scripts\/verificar-pin-motor\.mjs --distribucion/g)?.length, 2)
  // El ensayo de Mac no reutiliza `package`: pasa la huella externa antes de construir.
  assert.equal(scripts['package:mac:local'], 'node scripts/fork-motor/candidata-mac.mjs')
  const mac = readFileSync(join(root, 'scripts/fork-motor/candidata-mac.mjs'), 'utf8')
  const macGuard = mac.indexOf("run('scripts/verificar-pin-motor.mjs', '--release-sha256', sha256)")
  assert.ok(macGuard > 0 && macGuard < mac.indexOf('fetch-opencode.mjs', macGuard) && macGuard < mac.indexOf("'run', 'build'"))
})

test('la CI de Windows comprueba el pin aunque omita el paquete por falta de las imágenes de WSL', () => {
  const steps = readFileSync(join(root, '.github/workflows/windows.yml'), 'utf8').split(/^      - /m)
  const guard = steps.findIndex((s) => /run: node scripts\/verificar-pin-motor\.mjs --distribucion$/m.test(s))
  assert.ok(guard > 0)
  assert.doesNotMatch(steps[guard], /^\s+(if|continue-on-error):/m)
  assert.ok(guard < steps.findIndex((s) => /steps\.wsl|id: wsl/.test(s)))
})

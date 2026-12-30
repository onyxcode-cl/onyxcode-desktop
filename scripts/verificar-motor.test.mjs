import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { readPin } from './fetch-opencode.mjs'
import { files, releaseAssets, releaseSha256, requireNeutral, verifyMotor } from './fork-motor/verificar-motor.mjs'

const sha = (text) => createHash('sha256').update(text).digest('hex')
const tag = 'v1.19.0-lazunox.42'
const linux = 'lazunox-motor-linux-x64.tar.gz'
const mac = 'lazunox-motor-darwin-arm64.zip'

function fixture(t, contents = {}) {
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
    const name = key === 'win32-x64' ? 'opencode.exe' : 'opencode'
    if (file === 'opencode-linux-x64.tar.gz') copyFileSync(join(dir, linux), join(dir, file))
    else {
      writeFileSync(join(root, name), contents[key] ?? key)
      const cwd = { cwd: root, env: { ...process.env, COPYFILE_DISABLE: '1' }, timeout: 10000 }
      const to = join('archivos del motor', file)
      if (key === 'linux-x64') execFileSync('tar', ['-czf', to, name], cwd)
      else if (process.platform === 'win32') execFileSync('tar.exe', ['-acf', to, name], cwd)
      else execFileSync('zip', ['-q', to, name], cwd)
    }
    const bytes = readFileSync(join(dir, file))
    release.assets[key] = { file, sha256: sha(bytes), size: bytes.length }
    sums.push(sha(bytes) + '  ' + file + '\n')
  }
  const manifest = JSON.stringify(release, null, 2) + '\n'
  writeFileSync(join(dir, 'release.json'), manifest)
  writeFileSync(join(dir, 'SHA256SUMS'), sums.join(''))
  return { root, opts: { dir, tag, pinPath }, pin, release, sums, approved: sha(manifest) }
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
  const bytes = readFileSync(join(opts.dir, linux))
  bytes[bytes.length - 1] ^= 1
  writeFileSync(join(opts.dir, linux), bytes)
  await assert.rejects(verifyMotor(opts), /SHA-256/)
  rmSync(join(opts.dir, linux))
  await assert.rejects(verifyMotor(opts), /ENOENT/)
})

test('la misma etiqueta con otros archivos no pasa: decide la huella aprobada', async (t) => {
  const first = fixture(t)
  const second = fixture(t, { 'darwin-arm64': 'otro motor de Mac' })
  assert.equal(first.release.tag, second.release.tag)
  assert.notEqual(first.approved, second.approved)
  const pin = await verifyMotor({ ...first.opts, sha256: first.approved.toUpperCase() })
  // El pin que se escribe conserva la identidad del manifiesto aprobado.
  assert.equal(releaseSha256(pin), first.approved)
  await assert.rejects(verifyMotor({ ...second.opts, sha256: first.approved }), /no es el manifiesto aprobado/)
  const cli = fileURLToPath(new URL('./fork-motor/verificar-motor.mjs', import.meta.url))
  const noHash = spawnSync(process.execPath, [cli, tag, first.opts.dir], { encoding: 'utf8', timeout: 10000 })
  assert.equal(noHash.status, 1)
  assert.match(noHash.stderr, /Falta la huella aprobada/)
})

test('la huella reconstruida desde el pin cambia con cualquiera de los tres archivos o con la etiqueta', (t) => {
  const { pin, release, approved } = fixture(t)
  const full = { ...pin, assets: releaseAssets(release, pin) }
  assert.equal(releaseSha256(full), approved)
  for (const platform of Object.keys(files)) {
    const altered = structuredClone(full)
    altered.assets[platform].sha256 = 'a'.repeat(64)
    assert.notEqual(releaseSha256(altered), approved, platform)
  }
  const relabeled = structuredClone(full)
  for (const a of Object.values(relabeled.assets)) a.url = a.url.replace(tag, tag + '9')
  assert.notEqual(releaseSha256(relabeled), approved)
})

test('rechaza un motor con rutas personales en cualquiera de las tres plataformas', async (t) => {
  const home = '/Users/persona-de-prueba'
  for (const platform of Object.keys(files)) {
    const { opts, approved } = fixture(t, { [platform]: 'motor ' + home + '/src/index.ts' })
    await assert.rejects(verifyMotor({ ...opts, sha256: approved, home }), new RegExp(platform + ' contiene rutas personales'))
    await verifyMotor({ ...opts, sha256: approved, home: '/Users/otra-cuenta' })
  }
  assert.throws(() => requireNeutral(Buffer.from('x' + home, 'utf16le').subarray(2), 'win32-x64', home), /rutas personales/)
})

test('publicar-motor se detiene antes de gh y desconfía de sumas remotas alteradas', { skip: process.platform === 'win32' }, (t) => {
  const { root, opts, pin, release, sums, approved } = fixture(t)
  const scripts = join(root, 'scripts')
  // En máquinas no incluidas en la entrega se ensaya el ZIP de Mac sin ejecutarlo.
  const platform = process.platform === 'linux' && process.arch === 'x64' ? 'linux-x64' : 'darwin-arm64'
  mkdirSync(join(scripts, 'fork-motor'), { recursive: true })
  for (const file of ['publicar-motor.sh', 'verificar-motor.mjs', 'instalar-publicado.mjs'])
    copyFileSync(new URL('./fork-motor/' + file, import.meta.url), join(scripts, 'fork-motor', file))
  // Aunque el flujo avanzara por error, ni la CLI de descarga ni la de GitHub tienen acceso a la red.
  copyFileSync(new URL('./fetch-opencode.mjs', import.meta.url), join(scripts, 'helpers.mjs'))
  copyFileSync(new URL('./update-lib.mjs', import.meta.url), join(scripts, 'update-lib.mjs'))
  writeFileSync(
    join(scripts, 'fetch-opencode.mjs'),
    `export * from './helpers.mjs'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
export const platformKey = () => process.env.PLATFORM
export const binaryVersion = async () => {
  // Solo dentro de este subproceso. Simula un respaldo que Windows aún considera en uso.
  if (process.env.MODE.includes('ocupado')) {
    const remove = fs.rmSync
    fs.rmSync = (path, opts) => {
      if (String(path).includes('.adoptar-')) throw Object.assign(new Error('en uso'), { code: 'EBUSY' })
      remove(path, opts)
    }
    syncBuiltinESMExports()
  }
  return process.env.MODE.startsWith('version') ? '0.0.0' : '1.19.0'
}
`
  )
  copyFileSync(new URL('./verificar-pin-motor.mjs', import.meta.url), join(scripts, 'verificar-pin-motor.mjs'))
  writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '2.0.0' }))
  const log = join(root, 'gh.log')
  const approval = join(scripts, 'fork-motor/motor-aprobado.json')
  const commit = 'ca'.repeat(20)
  const expected = { tag, releaseSha256: approved, commit }
  const approve = (fields) => writeFileSync(approval, JSON.stringify(fields))
  const assets = [...sums.map((line) => ({ name: line.slice(66).trim() })), { name: 'SHA256SUMS' }]
  const draft = { databaseId: 17, tagName: tag, isDraft: true, targetCommitish: commit, assets }
  // Ninguna prueba usa la CLI real ni una credencial. El supuesto servidor solo lee esta carpeta.
  writeFileSync(
    join(root, 'gh'),
    `#!/bin/sh
set -eu
echo "$2" >> "$HOME/gh.log"
case "$1:$2" in
  api:*/git/commits/*) printf '%s\\n' "$REMOTE" ;;
  api:*/git/matching-refs/*)
    if [ "$MODE" = error ]; then exit 2; fi
    if [ "$MODE" = ocupada ] || { [ "$MODE" = carrera ] && [ -f "$HOME/download" ]; }; then echo "refs/tags/$TAG"; fi ;;
  release:create)
    [ "$3" = "$TAG" ] && [ "$6" = --draft ] && [ "$7" = --target ] && [ "$8" = "$COMMIT" ] || exit 4 ;;
  release:view)
    if [ -f "$HOME/publicado" ]; then
      printf '%s\\n' "$PUBLICADA"
      exit 0
    fi
    printf '%s\\n' "$DRAFT" ;;
  release:download)
    [ "$6" = --dir ] && [ -d "$7" ] && [ "$7" != / ] || exit 2
    case "$7" in "$HOME"/lazunox-motor.*/*) ;; *) exit 6 ;; esac
    touch "$HOME/download"
    cp "$FROM"/*.zip "$FROM"/*.tar.gz "$7/"
    cp "$FROM/SHA256SUMS" "$7/"
    if [ "$MODE" = sumas ]; then cp "$FROM/alteradas" "$7/SHA256SUMS"; fi
    if [ "$MODE" = etiqueta-final ] && [ -f "$HOME/publicado" ]; then touch "$HOME/movida"; fi
    if [ "$MODE" = red-final ] && [ -f "$HOME/publicado" ]; then exit 8; fi
    if [ "$MODE" = archivo ] || { [ "$MODE" = cambio-final ] && [ -f "$HOME/publicado" ]; }; then printf 'cambio' > "$7/${mac}"; fi ;;
  api:--method)
    [ "$3" = PATCH ] && [ "$4" = repos/onyxcode-cl/lazunox-motor/releases/17 ] &&
      [ "$6" = draft=false ] && [ "$8" = "target_commitish=$COMMIT" ] || exit 5
    touch "$HOME/publicado" ;;
  api:*/git/ref/tags/*)
    if [ "$MODE" = etiqueta-final ] && [ -f "$HOME/movida" ]; then echo otro; exit 0; fi
    printf '%s\\n' "$REF" ;;
  *) exit 3 ;;
esac
`,
    { mode: 0o755 }
  )
  function run({ label = tag, hash = approved, mode = '', remote = commit, ref = commit, view = draft, recovery, extra = [] } = {}) {
    writeFileSync(log, '')
    rmSync(join(root, 'download'), { force: true })
    if (recovery == null) rmSync(join(root, 'publicado'), { force: true })
    const flags = recovery == null ? [] : ['--recuperar', recovery]
    const result = spawnSync('bash', ['scripts/fork-motor/publicar-motor.sh', ...flags, label, opts.dir, hash, ...extra], {
      cwd: root,
      env: {
        HOME: root,
        // La descarga de ensayo debe quedarse dentro de este directorio, también en macOS.
        TMPDIR: root,
        PATH: root + ':' + process.env.PATH,
        FROM: opts.dir,
        PLATFORM: platform,
        MODE: mode,
        TAG: tag,
        REMOTE: remote,
        COMMIT: commit,
        REF: ref,
        DRAFT: JSON.stringify(view),
        PUBLICADA: JSON.stringify({ ...draft, isDraft: false, databaseId: mode === 'cambio-id' ? 18 : draft.databaseId })
      },
      timeout: 10000,
      encoding: 'utf8'
    })
    return { ...result, calls: readFileSync(log, 'utf8') }
  }
  function blocked(options, forbidden = '--method') {
    const result = run(options)
    assert.ok(result.status > 0, result.stderr)
    if (forbidden) assert.ok(!result.calls.includes(forbidden), result.calls)
    assert.deepEqual(JSON.parse(readFileSync(opts.pinPath, 'utf8')), pin)
    return result
  }
  assert.match(blocked({ label: tag + '0' }, 'repos').stderr, /etiqueta/)
  assert.match(blocked({ hash: 'a'.repeat(64) }, 'repos').stderr, /no es el manifiesto aprobado/)
  for (const bad of [{}, { tag: tag + '0', commit }, { releaseSha256: sha('otro'), commit }, { commit: 'main' }, { commit: null }]) {
    approve({ ...expected, commit: undefined, ...bad })
    const failure = blocked({}, 'repos')
    assert.match(failure.stderr, /Falta la aprobación/)
    assert.equal(failure.calls, '')
  }
  approve(expected)
  blocked({ extra: ['--recuperar'] }, 'repos')
  for (const recovery of ['0', ' 17', '-17', 'main', '']) blocked({ recovery }, 'repos')
  // Ni publicar ni instalar si el ID indicado todavía corresponde a un borrador.
  assert.doesNotMatch(blocked({ recovery: '17' }).calls, /create|download/)
  blocked({ remote: 'ab'.repeat(20) }, 'create')
  blocked({ mode: 'ocupada' }, 'create')
  blocked({ mode: 'error' }, 'create')
  blocked({ mode: 'carrera' })
  for (const wrong of [{ isDraft: false }, { targetCommitish: 'main' }, { tagName: 'otro' }, { assets: [] }, { databaseId: 0 }])
    blocked({ view: { ...draft, ...wrong } }, 'download')
  writeFileSync(join(opts.dir, 'alteradas'), sums.join('').replace(release.assets['darwin-arm64'].sha256, sha('cambio')))
  const alteradas = blocked({ mode: 'sumas' })
  assert.match(alteradas.calls, /download/, alteradas.stderr)
  assert.match(blocked({ mode: 'archivo' }).stderr, /lazunox-motor-darwin-arm64\.zip: FAILED/)
  const moved = blocked({ ref: 'ab'.repeat(20) }, null)
  assert.match(moved.calls, /--method/)
  assert.match(moved.stderr, /etiqueta publicada/)
  const resources = join(root, 'resources/opencode-bin')
  const bin = join(resources, 'bin/opencode')
  const marker = join(resources, 'bin/.pin-sha256')
  const cache = join(resources, platform === 'linux-x64' ? '.motor-cache.tar.gz' : '.motor-cache.zip')
  mkdirSync(join(resources, 'bin'))
  for (const f of [bin, marker, cache]) writeFileSync(f, 'previo')
  for (const mode of ['version', 'cambio-id', 'etiqueta-final', 'cambio-final', 'red-final']) {
    assert.match(blocked({ mode }, null).calls, /--method/)
    for (const f of [bin, marker, cache]) assert.equal(readFileSync(f, 'utf8'), 'previo')
  }
  // El último caso dejó una entrega pública sin instalar. Recuperar solo puede consultar y descargar.
  for (const options of [
    { recovery: '18' },
    { ref: 'ab'.repeat(20) },
    { mode: 'cambio-final' },
    { mode: 'red-final' },
    { mode: 'version' }
  ]) {
    assert.doesNotMatch(blocked({ recovery: '17', ...options }).calls, /create/)
    for (const f of [bin, marker, cache]) assert.equal(readFileSync(f, 'utf8'), 'previo')
  }
  // El marcador defectuoso se descubre después de mover la caché y el binario. Se deben recuperar ambos.
  rmSync(marker)
  mkdirSync(marker)
  assert.match(blocked({}, null).stderr, /Destino no regular/)
  for (const f of [bin, cache]) assert.equal(readFileSync(f, 'utf8'), 'previo')
  rmSync(marker, { recursive: true })
  const success = run()
  assert.equal(success.status, 0, success.stderr)
  assert.match(success.calls, /create\nview\ndownload\n.*\n--method\n.*git\/ref\/tags\//)
  assert.equal(releaseSha256(readPin(opts.pinPath)), approved)
  assert.match(success.calls, /--method\n.*git\/ref\/tags\/.*\nview\ndownload/)
  assert.equal(sha(readFileSync(cache)), readFileSync(marker, 'utf8').trim())
  assert.equal(readFileSync(bin, 'utf8'), platform)
  writeFileSync(opts.pinPath, JSON.stringify(pin))
  for (const f of [bin, marker, cache]) writeFileSync(f, 'previo')
  const badVersion = blocked({ recovery: '17', mode: 'version-ocupado' })
  assert.match(badVersion.stderr, /versión local difiere/)
  assert.match(badVersion.stderr, /Limpieza pendiente.*EBUSY/)
  const recovered = run({ recovery: '17', mode: 'ocupado' })
  assert.match(recovered.stderr, /Limpieza pendiente.*EBUSY/)
  assert.equal(recovered.status, 0, recovered.stderr)
  assert.doesNotMatch(recovered.calls, /create|--method|matching-refs/)
  assert.match(recovered.calls, /git\/ref\/tags\/.*\nview\ndownload/)
  assert.equal(releaseSha256(readPin(opts.pinPath)), approved)
  assert.equal(sha(readFileSync(cache)), readFileSync(marker, 'utf8').trim())
  assert.equal(readFileSync(bin, 'utf8'), platform)
})

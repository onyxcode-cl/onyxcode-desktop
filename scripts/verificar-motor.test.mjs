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

test('publicar-motor se detiene ante duplicados y exige los ID de entrega y adjuntos', { skip: process.platform === 'win32' }, (t) => {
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
  const assets = [...sums.map((line) => line.slice(66).trim()), 'SHA256SUMS'].map((name, i) => {
    const data = readFileSync(join(opts.dir, name))
    return { name, id: 180 + i, state: 'uploaded', size: data.length, digest: 'sha256:' + sha(data) }
  })
  const draft = { id: 17, tag_name: tag, draft: true, prerelease: false, target_commitish: commit, assets }
  // Doble local: no ejecuta gh ni usa credenciales. Solo admite rutas de API fijadas por ID.
  async function fakeGithub() {
    const fs = await import('node:fs')
    const { HOME, FROM, TAG, COMMIT, MODE, REMOTE, REF, DRAFT, PUBLICADA, GH_HOST } = process.env
    const [api, ...args] = process.argv.slice(2)
    const draftPath = 'repos/onyxcode-cl/lazunox-motor/releases/17'
    const releases = draftPath.slice(0, draftPath.lastIndexOf('/'))
    const files = JSON.parse(PUBLICADA).assets
    const flag = (name) => args[args.indexOf(name) + 1]
    const mark = (name) => fs.writeFileSync(HOME + '/' + name, '')
    const exists = (name) => fs.existsSync(HOME + '/' + name)
    const log = (name) => fs.appendFileSync(HOME + '/gh.log', name + '\n')
    const send = (obj) => process.stdout.write(JSON.stringify(obj))
    const check = (ok) => {
      if (!ok) throw Error('Llamada inesperada a gh')
    }
    const after = exists('publicado')
    const downloaded = exists('download')
    check(api === 'api' && GH_HOST === 'github.com')
    const path = args[0]
    if (path.endsWith('/git/commits/' + COMMIT)) {
      log('repos/commit')
      console.log(REMOTE)
    } else if (path.includes('/git/matching-refs/')) {
      log('matching-refs')
      if (MODE === 'error') process.exit(2)
      if (MODE === 'ocupada' || (MODE === 'carrera' && downloaded)) console.log('refs/tags/' + TAG)
    } else if (path === releases + '?per_page=100') {
      log('list')
      check(args.includes('--paginate') && flag('--jq').includes(TAG))
      if (MODE === 'error-lista') process.exit(2)
      if (MODE === 'duplicado' || (MODE === 'duplicado-tardio' && downloaded)) console.log('18')
      if (exists('created') || after) console.log(MODE === 'otro-borrador' ? '18' : '17')
    } else if (path === '--method' && args[1] === 'POST' && args[2] === releases) {
      log('create')
      const body = JSON.parse(fs.readFileSync(0, 'utf8'))
      check(body.draft === true && body.tag_name === TAG && body.target_commitish === COMMIT && flag('--input') === '-')
      mark('created')
      send({ ...body, id: MODE === 'id-crear' ? 19 : 17, assets: [] })
    } else if (path === '--method' && args[1] === 'POST') {
      log('upload')
      const prefix = 'https://uploads.github.com/' + draftPath + '/assets?name='
      check(args[2].startsWith(prefix) && flag('-H') === 'Content-Type: application/octet-stream')
      const name = args[2].slice(prefix.length)
      const asset = files.find((f) => f.name === name)
      check(asset && fs.readFileSync(flag('--input')).equals(fs.readFileSync(FROM + '/' + name)))
      send(MODE === 'id-subida' ? { ...asset, id: asset.id + 1000 } : asset)
    } else if (path === draftPath) {
      log(after ? 'publicada/17' : 'borrador/17')
      const data = JSON.parse(after ? PUBLICADA : DRAFT)
      if (!after && downloaded && MODE === 'cambio-previo') data.assets[0].id += 40
      if (after && exists('descarga-final') && MODE === 'otro-adjunto-final') data.assets[0].id += 40
      send(data)
    } else if (path.startsWith(releases + '/assets/')) {
      log('download')
      check(flag('-H') === 'Accept: application/octet-stream')
      const asset = files.find((f) => path === releases + '/assets/' + f.id)
      check(asset)
      mark('download')
      if (after) mark('descarga-final')
      if (MODE === 'etiqueta-final' && after) mark('movida')
      if (MODE === 'red-final' && after) process.exit(8)
      const source = MODE === 'sumas' && asset.name === 'SHA256SUMS' ? 'alteradas' : asset.name
      if ((MODE === 'archivo' || (MODE === 'cambio-final' && after)) && asset.id === files[0].id) process.stdout.write('cambio')
      else process.stdout.write(fs.readFileSync(FROM + '/' + source))
    } else if (path === '--method' && args[1] === 'PATCH') {
      log('--method')
      check(args[2] === draftPath && flag('--input') === '-')
      const body = JSON.parse(fs.readFileSync(0, 'utf8'))
      check(body.draft === false && body.target_commitish === COMMIT)
      mark('publicado')
      send({ ...JSON.parse(PUBLICADA), id: MODE === 'id-patch' ? 19 : 17 })
    } else if (path.endsWith('/git/ref/tags/' + TAG)) {
      log('git/ref/tags/' + TAG)
      console.log(MODE === 'etiqueta-final' && exists('movida') ? 'otro' : REF)
    } else check(false)
  }
  writeFileSync(join(root, 'gh'), '#!/usr/bin/env node\n(' + fakeGithub.toString() + ')()\n', { mode: 0o755 })

  function run({ label = tag, hash = approved, mode = '', remote = commit, ref = commit, view = draft, recovery, extra = [] } = {}) {
    writeFileSync(log, '')
    for (const f of ['download', 'created', 'movida', 'descarga-final']) rmSync(join(root, f), { force: true })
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
        PUBLICADA: JSON.stringify({ ...draft, draft: false, id: mode === 'cambio-id' ? 18 : draft.id })
      },
      timeout: 10000,
      encoding: 'utf8'
    })
    return { ...result, calls: readFileSync(log, 'utf8') }
  }
  function blocked(options, forbidden = '--method') {
    const result = run(options)
    assert.ok(result.status > 0, result.stderr)
    if (forbidden) {
      assert.ok(!result.calls.includes(forbidden), result.calls)
      assert.ok(!result.calls.includes('--method'), result.calls)
    }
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
  for (const mode of ['duplicado', 'error-lista']) blocked({ mode }, 'create')
  for (const mode of ['otro-borrador', 'id-crear']) assert.match(blocked({ mode }, 'upload').calls, /create/)
  assert.match(blocked({ mode: 'cambio-previo' }).calls, /download\nmatching-refs\nlist\nborrador\/17/)
  assert.match(blocked({ mode: 'duplicado-tardio' }).calls, /download\nmatching-refs\nlist/)
  assert.match(blocked({ mode: 'id-subida' }, 'download').calls, /upload/)
  blocked({ mode: 'carrera' })
  for (const wrong of [
    { draft: false },
    { target_commitish: 'main' },
    { tag_name: 'otro' },
    { assets: [] },
    { id: 0 },
    { id: 18 },
    { prerelease: true },
    { assets: [assets[0], ...assets.slice(0, -1)] },
    { assets: [{ ...assets[0], digest: 'sha256:' + sha('otro') }, ...assets.slice(1)] }
  ])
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
  for (const mode of ['version', 'cambio-id', 'etiqueta-final', 'cambio-final', 'id-patch', 'otro-adjunto-final', 'red-final']) {
    assert.match(blocked({ mode }, null).calls, /--method/)
    for (const f of [bin, marker, cache]) assert.equal(readFileSync(f, 'utf8'), 'previo')
  }
  // El último caso dejó una entrega pública sin instalar. Recuperar solo puede consultar y descargar.
  for (const options of [
    { recovery: '18' },
    { mode: 'duplicado' },
    { ref: 'ab'.repeat(20) },
    { mode: 'cambio-final' },
    { mode: 'red-final' },
    { mode: 'version' }
  ]) {
    assert.doesNotMatch(blocked({ recovery: '17', ...options }).calls, /create|upload|--method/)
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
  assert.match(
    success.calls,
    /create\nlist\n(upload\n){5}list\nborrador\/17\n(download\n){5}matching-refs\nlist\nborrador\/17\n--method\n.*git\/ref\/tags\//
  )
  assert.equal(releaseSha256(readPin(opts.pinPath)), approved)
  assert.match(success.calls, /--method\n.*git\/ref\/tags\/.*\nlist\npublicada\/17\n(download\n){5}list\npublicada\/17/)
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
  assert.doesNotMatch(recovered.calls, /create|upload|--method|matching-refs/)
  assert.match(recovered.calls, /git\/ref\/tags\/.*\nlist\npublicada\/17\ndownload/)
  assert.equal(releaseSha256(readPin(opts.pinPath)), approved)
  assert.equal(sha(readFileSync(cache)), readFileSync(marker, 'utf8').trim())
  assert.equal(readFileSync(bin, 'utf8'), platform)
})

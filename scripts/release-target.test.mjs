import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync, symlinkSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { verifyFetchedWin, packageStep, verifyProofs, artifacts, checkTarget, draftReceipt, inventory } from './release-target.mjs'

const version = '2.0.0'
const tag = 'v' + version
const head = 'abcde'.repeat(8)
function stage(t) {
  const dir = mkdtempSync(join(tmpdir(), 'entrega-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const sums = []
  for (const name of artifacts(version)) {
    if (name === 'SHA256SUMS') continue
    writeFileSync(join(dir, name), name)
    if (/\.(dmg|exe|zip)$/.test(name)) sums.push(createHash('sha256').update(name).digest('hex') + '  ' + name)
  }
  writeFileSync(join(dir, 'SHA256SUMS'), sums.join('\n') + '\n')
  return dir
}

test('la punta de main y una etiqueta preexistente deben identificar la compilación', () => {
  const input = { tag, head, main: head, matches: [] }
  const ref = { ref: 'refs/tags/' + tag, object: { type: 'commit', sha: head } }
  checkTarget(input)
  checkTarget({ ...input, matches: [ref] })
  checkTarget({ ...input, matches: [{ ...ref, ref: ref.ref + '-rc.1', object: {} }] })
  for (const change of [
    { main: 'b'.repeat(40) },
    { head: 'main', main: 'main' },
    { matches: null },
    { matches: [{}] },
    { matches: [{ ...ref, object: { type: 'commit', sha: 'c'.repeat(40) } }] },
    { matches: [{ ...ref, object: { type: 'tag', sha: head } }] }
  ]) {
    assert.throws(() => checkTarget({ ...input, ...change }))
  }
})

test('el lote exige cuatro sumas, dos manifiestos, sus firmas y nombres exactos', async (t) => {
  const dir = stage(t)
  const files = await inventory(dir, version)
  assert.equal(Object.keys(files).length, 9)
  for (const name of Object.keys(files)) {
    const path = join(dir, name)
    const original = readFileSync(path)
    rmSync(path)
    await assert.rejects(inventory(dir, version))
    writeFileSync(path, original)
  }
  for (const name of Object.keys(files).filter((n) => /\.(dmg|exe|zip)$/.test(n))) {
    const path = join(dir, name)
    writeFileSync(path, 'otro contenido')
    await assert.rejects(inventory(dir, version), /SHA256SUMS/)
    writeFileSync(path, name)
  }
  writeFileSync(join(dir, 'archivo.extra'), 'dato')
  await assert.rejects(inventory(dir, version))
})

test('los paquetes enlazados no se aceptan como archivos regulares', { skip: process.platform === 'win32' }, async (t) => {
  const dir = stage(t)
  const sig = join(dir, 'update.json.sig')
  rmSync(sig)
  symlinkSync('update.json', sig)
  await assert.rejects(inventory(dir, version), /enlazado/)
})

test('el comprobante detecta sustitución de borrador o variación de archivos durante la espera', async (t) => {
  const files = await inventory(stage(t), version)
  const assets = Object.entries(files).map(([name, digest]) => ({ name, digest, state: 'uploaded', size: 10 }))
  const initial = { databaseId: 10, isDraft: true, isPrerelease: false, targetCommitish: head, tagName: tag, assets }
  const check = (props) => draftReceipt({ ...initial, ...props }, tag, head, files)
  const before = check({})
  assert.match(before, /^[a-f0-9]{64}$/)
  assert.equal(before, check({ assets: assets.slice().reverse() }))
  assert.notEqual(before, check({ databaseId: 11 }))
  for (const change of [
    { databaseId: null },
    { tagName: 'v1.9.2' },
    { targetCommitish: 'main' },
    { isDraft: false },
    { isPrerelease: true },
    { assets: assets.slice(1) },
    { assets: [...assets, assets[0]] },
    { assets: [...assets.slice(1), assets[1]] },
    { assets: [{ ...assets[0], digest: null }, ...assets.slice(1)] },
    { assets: [{ ...assets[0], state: 'new' }, ...assets.slice(1)] },
    { assets: [{ ...assets[0], size: 0 }, ...assets.slice(1)] }
  ])
    assert.throws(() => check(change))
  const local = { ...files, 'update.json': 'sha256:' + 'a'.repeat(64) }
  const altered = assets.map((a) => ({ ...a, digest: local[a.name] }))
  assert.notEqual(before, draftReceipt({ ...initial, assets: altered }, tag, head, local))
})

function pack(t) {
  const dir = stage(t)
  const root = mkdtempSync(join(tmpdir(), 'paquetes-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const prepare = async (name) => {
    await packageStep(root, 'start-' + name, version, head)
    const update = join(root, name === 'mac' ? 'update' : 'update-win')
    mkdirSync(update, { recursive: true })
    for (const n of artifacts(version)) {
      if (n === 'SHA256SUMS') continue
      const win = /-x64\.|-win32-/.test(n)
      if (win !== (name === 'win')) continue
      copyFileSync(join(dir, n), join(/\.(dmg|exe)$/.test(n) ? root : update, n))
    }
    const steps =
      name === 'mac'
        ? ['package', 'sign', 'publish', 'verify', 'bundled', 'smoke']
        : ['package', 'fetch', 'publish', 'verify', 'packcheck', 'parity']
    for (const step of steps) writeFileSync(join(root, 'release-state', version, name + '-' + step + '.ok'), head)
    await packageStep(root, 'finish-' + name, version, head)
  }
  return { root, dir, prepare }
}
test('los ocho archivos deben provenir de las fases verificadas del mismo commit', async (t) => {
  const { root, dir, prepare } = pack(t)
  const files = await inventory(dir, version)
  await prepare('mac')
  assert.throws(() => verifyProofs(root, version, head, files), /Falta el comprobante de win/)
  await prepare('win')
  verifyProofs(root, version, head, files)
  assert.throws(() => verifyProofs(root, version, 'b'.repeat(40), files), /commit/)
  for (const name of Object.keys(files)) {
    if (name === 'SHA256SUMS') continue
    assert.throws(() => verifyProofs(root, version, head, { ...files, [name]: 'sha256:' + '1'.repeat(64) }), /cambiaron/)
  }
  await packageStep(root, 'check-win', version, head)
  const setup = 'Lazunox-Setup-' + version + '-x64.exe'
  writeFileSync(join(root, setup), 'distinto')
  await assert.rejects(() => packageStep(root, 'check-win', version, head), /cambiaron/)
  await assert.rejects(() => packageStep(root, 'finish-win', version, head), /cambiaron/)
})
test('un reempaquetado fallido invalida la fase anterior y evita mezclar archivos', async (t) => {
  const { root, dir, prepare } = pack(t)
  await prepare('mac')
  await prepare('win')
  const files = await inventory(dir, version)
  writeFileSync(join(root, 'release-state', version, 'draft-stage.ok'), head)
  await packageStep(root, 'start-mac', version, head)
  assert.equal(existsSync(join(root, 'release-state', version, 'draft-stage.ok')), false)
  await assert.rejects(() => packageStep(root, 'finish-mac', version, head), /incompleta/)
  assert.throws(() => verifyProofs(root, version, head, files), /Falta el comprobante de mac/)
  await packageStep(root, 'check-win', version, head)
})
test('el instalador reemplazado sigue siendo rechazado aunque se vuelva a calcular SHA256SUMS', async (t) => {
  const { root, dir, prepare } = pack(t)
  await prepare('mac')
  await prepare('win')
  const name = 'Lazunox-Setup-' + version + '-x64.exe'
  const sums = join(dir, 'SHA256SUMS')
  const content = 'otra compilación'
  writeFileSync(join(dir, name), content)
  writeFileSync(
    sums,
    readFileSync(sums, 'utf8').replace(createHash('sha256').update(name).digest('hex'), createHash('sha256').update(content).digest('hex'))
  )
  const files = await inventory(dir, version)
  assert.throws(() => verifyProofs(root, version, head, files), /win cambiaron/)
})

test('Windows exige el instalador y el asar de la misma compilación remota antes de firmar', async (t) => {
  const { root, prepare } = pack(t)
  await prepare('win')
  const dir = join(root, 'win-unpacked-pc', 'win-unpacked', 'resources')
  mkdirSync(dir, { recursive: true })
  const hash = (data) => createHash('sha256').update(data).digest('hex')
  const setup = 'Lazunox-Setup-' + version + '-x64.exe'
  const asar = join(dir, 'app.asar')
  writeFileSync(asar, 'contenido A')
  const receipt = join(root, 'release-state', version, 'win-lote.txt')
  writeFileSync(receipt, [head, hash(setup), hash('contenido A')].join(' ') + '\n')
  await verifyFetchedWin(root, version, head)
  await assert.rejects(() => verifyFetchedWin(root, version, 'f'.repeat(40)), /lote/)
  writeFileSync(asar, 'contenido B')
  await assert.rejects(() => verifyFetchedWin(root, version, head), /lote/)
  writeFileSync(asar, 'contenido A')
  writeFileSync(join(root, setup), 'otro instalador')
  await assert.rejects(() => verifyFetchedWin(root, version, head), /lote/)
})

test('una repetición invalida los controles previos hasta que ambas pruebas vuelvan a pasar', async (t) => {
  const { repeatWinChecks } = await import('./release-target.mjs')
  const { root, dir, prepare } = pack(t)
  await prepare('mac')
  await prepare('win')
  const files = await inventory(dir, version)
  const state = join(root, 'release-state', version)
  const setup = 'Lazunox-Setup-' + version + '-x64.exe'
  const dest = join(root, 'win-unpacked-pc', 'win-unpacked', 'resources')
  mkdirSync(dest, { recursive: true })
  writeFileSync(join(dest, 'app.asar'), 'archivo')
  const sha = (value) => createHash('sha256').update(value).digest('hex')
  writeFileSync(join(state, 'win-lote.txt'), [head, sha(setup), sha('archivo')].join(' ') + '\n')
  await repeatWinChecks(root, version, head)
  assert.throws(() => verifyProofs(root, version, head, files), /incompleta/)
  writeFileSync(join(state, 'win-packcheck.ok'), head)
  assert.throws(() => verifyProofs(root, version, head, files), /incompleta/)
  writeFileSync(join(state, 'win-parity.ok'), head)
  verifyProofs(root, version, head, files)
  writeFileSync(join(dest, 'app.asar'), 'cambiado')
  await assert.rejects(() => repeatWinChecks(root, version, head), /lote/)
})

for (const step of ['packcheck', 'parity']) {
  test('prueba el mismo instalador y el mismo código antes y después de ' + step, async (t) => {
    const { checkBatch, winCheckPlan } = await import('./win/release-check.mjs')
    const root = mkdtempSync(join(tmpdir(), 'mismo-lote-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const paths = [
      'scripts/win/release-check.mjs',
      'scripts/win/pack-check.ps1',
      'scripts/win/pty-probe.mjs',
      'scripts/fetch-python.mjs',
      'scripts/fetch-opencode.mjs',
      'scripts/fetch-ripgrep.mjs',
      'scripts/check-win-bundle.mjs',
      'scripts/wsl-bundle-lib.mjs',
      'scripts/win/parity-check.mjs',
      'scripts/win/parity-lib.mjs',
      'docs/PARIDAD-WINDOWS.json',
      'electron-builder.js',
      'build/sign-common.js',
      'src/shared/feature-flags.ts',
      'resources/opencode-bin/pin.json',
      'resources/ripgrep-bin/pin.json',
      'resources/python-bin/pin.json',
      'dist/Lazunox-Setup-2.0.0-x64.exe',
      'dist/win-unpacked/Lazunox.exe',
      'dist/win-unpacked/resources/app.asar'
    ]
    const put = (file, contents = file) => {
      mkdirSync(join(root, file, '..'), { recursive: true })
      writeFileSync(join(root, file), contents)
    }
    for (const path of paths) {
      put(path)
      if (path.startsWith('dist/win-unpacked/')) put(path.replace('dist/', 'dist/win-unpacked-pc/'), path)
    }
    put('dist/Lazunox-Setup-2.9.0-x64.exe')
    const [runner, expected] = await winCheckPlan(root, version, step, true)
    assert.equal(runner, createHash('sha256').update(paths[0]).digest('hex'))
    const calls = []
    await checkBatch(root, version, step, expected, (_, args) => calls.push(args))
    assert.equal(calls.length, step === 'packcheck' ? 1 : 4)
    if (step === 'packcheck') assert.deepEqual(calls[0].slice(-2), ['-ReleaseVersion', version])
    else assert.match(calls.at(-1)[0], /parity-check\.mjs$/)
    assert.doesNotMatch(JSON.stringify(calls), /run\.ps1|sync\.sh|Bypass/)
    for (const path of [paths[0], paths[step === 'packcheck' ? 1 : 8], ...paths.slice(-3)]) {
      put(path, 'otro')
      let ran = false
      await assert.rejects(
        () =>
          checkBatch(root, version, step, expected, () => {
            ran = true
          }),
        /lote/
      )
      assert.equal(ran, false)
      put(path)
      await assert.rejects(() => checkBatch(root, version, step, expected, () => put(path, 'distinto')), /lote/)
      put(path)
    }
    await assert.rejects(() => winCheckPlan(root, '../otra', step, true), /inválida/)
    await assert.rejects(() => winCheckPlan(root, version, 'inbox'), /inválida/)
    await assert.rejects(
      () =>
        checkBatch(root, version, step, expected, () => {
          throw Error('Fallo del paso')
        }),
      /Fallo del paso/
    )
  })
}

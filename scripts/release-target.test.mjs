import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { mkdirSync, copyFileSync, cpSync, existsSync, mkdtempSync, rmSync, writeFileSync, symlinkSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  verifyFetchedWin,
  packageStep,
  verifyProofs,
  artifacts,
  checkTarget,
  draftReceipt,
  inventory,
  desktopRelease,
  uniqueRelease
} from './release-target.mjs'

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

const repo = 'prueba/simulacion'
const root = 'repos/' + repo + '/releases'
const repoInfo = { full_name: repo, visibility: 'public', private: false, permissions: { push: true } }
const emptyRelease = { id: 73, tag_name: tag, target_commitish: head, draft: true, prerelease: false, assets: [] }

async function delivery(t) {
  const src = stage(t)
  const dir = join(src, 'github')
  mkdirSync(dir)
  for (const name of artifacts(version)) copyFileSync(join(src, name), join(dir, name))
  writeFileSync(join(src, 'notas-' + version + '.md'), 'Notas')
  const files = await inventory(dir, version)
  const assets = Object.entries(files).map(([name, digest], index) => ({
    id: index + 1,
    name,
    digest,
    state: 'uploaded',
    size: readFileSync(join(dir, name)).length
  }))
  const invoke = (mode, api) => desktopRelease({ mode, repo, tag, head, files, dir, api })
  return { dir, assets, invoke }
}

test('solo una respuesta completa y sin coincidencias permite crear un borrador', async (t) => {
  assert.equal(uniqueRelease([[], [emptyRelease]], tag), 73)
  assert.equal(uniqueRelease([[]], tag), null)
  const { invoke } = await delivery(t)
  for (const pages of [
    null,
    [],
    {},
    [null],
    [[{}]],
    [[{ ...emptyRelease, id: 0 }]],
    [[emptyRelease], [emptyRelease]],
    [[emptyRelease, { ...emptyRelease, id: 81 }]],
    new Error('HTTP 403')
  ]) {
    const called = []
    await assert.rejects(
      invoke('create', (path, ...args) => {
        called.push([path, ...args])
        if (path === 'repos/' + repo) return repoInfo
        if (pages instanceof Error) throw pages
        return pages
      })
    )
    assert.deepEqual(called, [['repos/' + repo], [root + '?per_page=100', '--paginate', '--slurp']])
  }
  for (const override of [{ full_name: 'otro/repo' }, { private: true }, { visibility: 'private' }, { permissions: { push: false } }]) {
    const calls = []
    await assert.rejects(
      invoke('create', (path) => {
        calls.push(path)
        return { ...repoInfo, ...override }
      }),
      /repositorio público/
    )
    assert.deepEqual(calls, ['repos/' + repo])
  }
})

test('crear, verificar y confirmar usan el mismo ID y nueve adjuntos, sin reescribir al repetir', async (t) => {
  const { invoke, dir, assets } = await delivery(t)
  let current
  const writes = []
  const api = (path, ...args) => {
    if (path === 'repos/' + repo) return repoInfo
    if (path === root + '?per_page=100') return current ? [[], [current]] : [[]]
    if (path === root + '/73' || path === root + '/latest') return current
    if (path === 'repos/' + repo + '/git/ref/tags/' + tag) return { ref: 'refs/tags/' + tag, object: { type: 'commit', sha: head } }
    writes.push(path)
    assert.deepEqual(args.slice(0, 2), ['--method', 'POST'])
    if (path === root) {
      assert.ok(args.includes('draft=true') && args.includes('prerelease=false'))
      assert.ok(args.includes('tag_name=' + tag) && args.includes('target_commitish=' + head))
      assert.ok(args.includes('body=@' + join(dir, '..', 'notas-' + version + '.md')))
      current = { ...emptyRelease, assets: [] }
      return current
    }
    const next = assets[current.assets.length]
    assert.equal(path, 'https://uploads.github.com/' + root + '/73/assets?name=' + encodeURIComponent(next.name))
    assert.deepEqual(args.slice(-2), ['--input', join(dir, next.name)])
    current.assets.push(next)
    return next
  }
  assert.equal(await invoke('prepare', api), 'ausente')
  const first = await invoke('create', api)
  assert.equal(await invoke('prepare', api), 'borrador 73')
  assert.match(first, /^73 [0-9a-f]{64}$/)
  assert.equal(await invoke('create', api), first)
  current.assets.reverse()
  assert.equal(await invoke('draft', api), first)
  current.draft = false
  assert.equal(await invoke('published', api), first)
  await assert.rejects(invoke('create', api), /identidad/)
  assert.equal(writes.length, 10)
})

test('un cambio de ID, destino, estado o adjuntos impide confirmar el mismo lote', async (t) => {
  const { invoke, assets } = await delivery(t)
  const check = (changes) =>
    invoke('draft', (path) => {
      if (path === 'repos/' + repo) return repoInfo
      if (path === root + '?per_page=100') return [[emptyRelease]]
      assert.equal(path, root + '/73')
      return { ...emptyRelease, assets, ...changes }
    })
  const stable = await check({})
  for (const change of [
    { id: 5 },
    { draft: false },
    { tag_name: 'v1.9.2' },
    { target_commitish: 'main' },
    { prerelease: true },
    { assets: assets.slice(1) },
    { assets: [...assets, assets[0]] }
  ]) {
    await assert.rejects(check(change))
  }
  const modified = (change) => [{ ...assets[0], ...change }, ...assets.slice(1)]
  for (const change of [{ id: 0 }, { id: assets[1].id }, { size: 9000 }, { digest: 'otro' }, { state: 'starter' }]) {
    await assert.rejects(check({ assets: modified(change) }))
  }
  assert.notEqual(await check({ assets: modified({ id: 100 }) }), stable)
})

test('la validación tras publicar exige la etiqueta y Latest por el mismo ID', async (t) => {
  const { invoke, assets } = await delivery(t)
  const published = { ...emptyRelease, assets, draft: false }
  const check = (sha, change) =>
    invoke('published', (path) => {
      if (path === 'repos/' + repo) return repoInfo
      if (path === root + '?per_page=100') return [[published]]
      if (path === root + '/73') return published
      if (path === root + '/latest') return { ...published, ...change }
      assert.equal(path, 'repos/' + repo + '/git/ref/tags/' + tag)
      return { ref: 'refs/tags/' + tag, object: { type: 'commit', sha } }
    })
  await assert.rejects(check('b'.repeat(40), {}))
  for (const change of [{ draft: true }, { id: 16 }, { prerelease: true }, { assets: [] }, { tag_name: 'v1.9.2' }])
    await assert.rejects(check(head, change))
})

test('un ID distinto al crear o un error al subir detienen las cargas sin reintento', async (t) => {
  const { invoke } = await delivery(t)
  for (const moved of [true, false]) {
    let created = false,
      uploads = 0
    await assert.rejects(
      invoke('create', (path) => {
        if (path === 'repos/' + repo) return repoInfo
        if (path === root + '?per_page=100') return created ? [[{ ...emptyRelease, id: moved ? 80 : 73 }]] : [[]]
        if (path === root) {
          created = true
          return emptyRelease
        }
        uploads++
        throw new Error('HTTP 503')
      }),
      moved ? /único/ : /HTTP 503/
    )
    assert.equal(uploads, moved ? 0 : 1)
  }
})

test(
  'la CLI fija github.com y bloquea una etiqueta desviada antes de crear o publicar',
  { skip: process.platform === 'win32' },
  async (t) => {
    const { root: dist, dir, prepare } = pack(t)
    await prepare('mac')
    await prepare('win')
    const folder = mkdtempSync(join(tmpdir(), 'cli-release-'))
    t.after(() => rmSync(folder, { recursive: true, force: true }))
    cpSync(dist, join(folder, 'dist'), { recursive: true })
    cpSync(dir, join(folder, 'dist', 'github'), { recursive: true })
    writeFileSync(join(folder, 'package.json'), JSON.stringify({ version }))
    writeFileSync(
      join(folder, 'git'),
      `#!/bin/sh
case "$1" in rev-parse) echo ${head} ;; branch) echo main ;; status) exit 0 ;; *) exit 7 ;; esac
`,
      { mode: 0o700 }
    )
    writeFileSync(
      join(folder, 'gh'),
      `#!/bin/sh
echo "$*" >> llamadas
case "$4" in
  */git/ref/heads/main) echo '{"ref":"refs/heads/main","object":{"type":"commit","sha":"${head}"}}' ;;
  */git/matching-refs/tags/${tag}) echo '[{"ref":"refs/tags/${tag}","object":{"type":"commit","sha":"${'d'.repeat(40)}"}}]' ;;
  *) exit 8 ;;
esac
`,
      { mode: 0o700 }
    )
    for (const mode of ['prepare', 'before', 'create', 'draft']) {
      writeFileSync(join(folder, 'llamadas'), '')
      const r = spawnSync(process.execPath, [fileURLToPath(new URL('./release-target.mjs', import.meta.url)), mode, tag, head], {
        cwd: folder,
        encoding: 'utf8',
        env: { HOME: folder, GH_HOST: 'otro.example', PATH: folder },
        timeout: 10000
      })
      assert.equal(r.status, 1, r.stderr)
      assert.match(r.stderr, /La etiqueta existente/)
      const calls = readFileSync(join(folder, 'llamadas'), 'utf8').trim().split('\n')
      assert.equal(calls.length, 2)
      for (const line of calls) assert.match(line, /^api --hostname github\.com repos\/[^ ]+\/git\//)
    }
  }
)

test(
  'solo prepare permite ensayar en una rama nombrada que contiene el commit remoto de main',
  { skip: process.platform === 'win32' },
  (t) => {
    const folder = mkdtempSync(join(tmpdir(), 'prepare-rama-'))
    t.after(() => rmSync(folder, { recursive: true, force: true }))
    const sha = 'e'.repeat(40)
    writeFileSync(join(folder, 'package.json'), JSON.stringify({ version }))
    writeFileSync(
      join(folder, 'git'),
      `#!/bin/sh
case "$1" in
  branch) echo "$BRANCH" ;;
  rev-parse) echo ${head} ;;
  status) exit 0 ;;
  merge-base) echo "$*" >> llamadas; exit "$ANCESTOR" ;;
  *) exit 7 ;;
esac
`,
      { mode: 0o700 }
    )
    writeFileSync(
      join(folder, 'gh'),
      `#!/bin/sh
echo "$*" >> llamadas
case "$4" in
  */git/ref/heads/main) printf '{"ref":"refs/heads/main","object":{"type":"commit","sha":%s}}' "$MAIN_SHA" ;;
  */git/matching-refs/tags/${tag}) echo "$MATCHES" ;;
  */releases?per_page=100) echo '[[]]' ;;
  repos/*/*) printf '{"full_name":"%s","visibility":"public","private":false,"permissions":{"push":true}}' "\${4#repos/}" ;;
  *) exit 8 ;;
esac
`,
      { mode: 0o700 }
    )
    function run({ mode = 'prepare', branch = 'prueba/nueva', allow = '1', main = sha, ancestor = 0, match } = {}) {
      writeFileSync(join(folder, 'llamadas'), '')
      const matches = match ? [{ ref: 'refs/tags/' + tag, object: { type: 'commit', sha: match } }] : []
      const r = spawnSync(process.execPath, [fileURLToPath(new URL('./release-target.mjs', import.meta.url)), mode, tag, head], {
        cwd: folder,
        encoding: 'utf8',
        timeout: 10000,
        env: {
          HOME: folder,
          PATH: folder,
          RELEASE_ALLOW_BRANCH: allow,
          BRANCH: branch,
          MAIN_SHA: JSON.stringify(main),
          ANCESTOR: String(ancestor),
          MATCHES: JSON.stringify(matches)
        }
      })
      const calls = readFileSync(join(folder, 'llamadas'), 'utf8')
      assert.doesNotMatch(calls, /--method|--input/)
      return { ...r, calls }
    }
    const ok = run({ match: head })
    assert.equal(ok.status, 0, ok.stderr)
    assert.equal(ok.stdout.trim(), 'ausente')
    assert.ok(ok.calls.includes('merge-base --is-ancestor ' + sha + ' ' + head + '\n'))
    assert.equal(run({ ancestor: 1 }).status, 1)
    assert.equal(run({ ancestor: 128 }).status, 1)
    assert.match(run({ match: sha }).stderr, /La etiqueta existente/)
    for (const main of ['main', sha.slice(0, 7), null, [sha], '-'.repeat(40)]) {
      const r = run({ main })
      assert.equal(r.status, 1)
      assert.doesNotMatch(r.calls, /merge-base/)
    }
    for (const opts of [
      { branch: '' },
      { allow: '0' },
      ...['before', 'create', 'draft', 'published', 'start-mac', 'finish-win', 'repeat-win'].map((mode) => ({ mode }))
    ]) {
      const r = run(opts)
      assert.equal(r.status, 1)
      assert.match(r.stderr, /main limpia/)
      assert.equal(r.calls, '')
    }
    const outOfDate = run({ branch: 'main' })
    assert.equal(outOfDate.status, 1)
    assert.doesNotMatch(outOfDate.calls, /merge-base/)
    assert.equal(run({ branch: 'main', main: head }).status, 0)
  }
)

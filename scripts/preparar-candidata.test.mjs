import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { fetchOpencode, PIN_MARKER, readPin } from './fetch-opencode.mjs'
import { packageWinLocal } from './fork-motor/candidata-win.mjs'
import { prepareCandidate } from './fork-motor/preparar-candidata.mjs'
import { stageMotorApp } from './stage-motor-app.mjs'
import { STAGING_DIR, checkBundleDir } from './wsl-bundle-lib.mjs'

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const version = '1.19.0'

function fakeExe(platform) {
  const data = Buffer.alloc(256)
  if (platform === 'darwin-arm64') {
    data.writeUInt32LE(0xfeedfacf)
    data.writeUInt32LE(0x0100000c, 4)
    data.writeUInt32LE(2, 12)
  } else if (platform === 'win32-x64') {
    data.writeUInt16LE(0x5a4d)
    data.writeUInt32LE(128, 0x3c)
    data.writeUInt32LE(0x4550, 128)
    data.writeUInt16LE(0x8664, 132)
    data.writeUInt16LE(0x20b, 152)
  } else {
    data.writeUInt32BE(0x7f454c46)
    data[4] = 2
    data[5] = 1
    data.writeUInt16LE(62, 18)
  }
  return data
}

function fixture(t, platform = 'darwin-arm64', { badArch, extra } = {}) {
  const from = mkdtempSync(join(tmpdir(), 'lazunox-candidata-'))
  t.after(() => rmSync(from, { recursive: true, force: true }))
  const project = join(from, 'copia')
  const binDir = join(project, 'resources/opencode-bin/bin')
  mkdirSync(binDir, { recursive: true })
  writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'lazunox', devDependencies: { '@opencode-ai/sdk': version } }))
  const rootfs = join(from, 'rootfs')
  writeFileSync(rootfs, 'base')
  const base = { version, assets: {}, 'wsl-rootfs': { version: '2026.11.12', size: 4, sha256: sha('base') } }
  const release = { tag: 'v1.19.0-lazunox.35', version, assets: {} }
  for (const [key, file] of Object.entries({
    'darwin-arm64': 'lazunox-motor-darwin-arm64.zip',
    'win32-x64': 'lazunox-motor-windows-x64.zip',
    'linux-x64': 'opencode-linux-x64.tar.gz'
  })) {
    const name = key === 'win32-x64' ? 'opencode.exe' : 'opencode'
    writeFileSync(join(from, name), key === badArch ? Buffer.alloc(256) : fakeExe(key))
    const opts = { cwd: from, env: { ...process.env, COPYFILE_DISABLE: '1' }, timeout: 10000 }
    const inputs = extra ? [name, 'rootfs'] : [name]
    if (key === 'linux-x64') execFileSync('tar', ['-czf', file, ...inputs], opts)
    else if (process.platform === 'win32') execFileSync('tar.exe', ['-acf', file, ...inputs], opts)
    else execFileSync('zip', ['-q', file, ...inputs], opts)
    const bytes = readFileSync(join(from, file))
    release.assets[key] = { file, size: bytes.length, sha256: sha(bytes) }
    base.assets[key] = {
      url: new URL(file, readPin().assets[key].url).href,
      size: 1,
      sha256: 'f'.repeat(64)
    }
  }
  const original = join(from, 'original.json')
  const pinPath = join(project, 'resources/opencode-bin/pin.json')
  writeFileSync(original, JSON.stringify(base))
  linkSync(original, pinPath)
  const manifest = JSON.stringify(release)
  writeFileSync(join(from, 'release.json'), manifest)
  const opts = { project, from, platform, rootfs, sha256: sha(manifest), versionOf: async () => version }
  return { opts, binDir, base, original, pinPath, release }
}

for (const key of ['darwin-arm64', 'win32-x64'])
  test('prepara sin red, relee y comprueba el paquete de ' + key, async (t) => {
    const { opts, original, pinPath, base, binDir, release } = fixture(t, key)
    const result = await prepareCandidate(opts)
    const pin = readPin(pinPath)
    assert.deepEqual(readPin(original), base)
    assert.deepEqual(pin['wsl-rootfs'], base['wsl-rootfs'])
    assert.equal(result.tag, release.tag)
    assert.equal(pin.localCandidate.binarySha256, sha(fakeExe(key)))
    assert.equal(pin.localCandidate.manifestSha256, opts.sha256)
    assert.equal(readFileSync(join(binDir, PIN_MARKER), 'utf8').trim(), release.assets[key].sha256)
    const args = { pin, binDir, key, platform: key.split('-')[0], ifMissing: true, versionOf: opts.versionOf, log: () => {} }
    const loaded = await fetchOpencode(args)
    assert.equal(loaded.status, 'present')
    assert.deepEqual(readFileSync(loaded.path), fakeExe(key))
    if (key === 'win32-x64') {
      assert.deepEqual(await checkBundleDir(join(opts.project, STAGING_DIR), pin), [])
    } else {
      mkdirSync(join(opts.project, 'src/shared'), { recursive: true })
      writeFileSync(join(opts.project, 'src/shared/brand.ts'), "export const AUTHOR_ALIAS = 'test'")
      const { outApp } = stageMotorApp({ rootDir: opts.project })
      assert.deepEqual(readFileSync(join(outApp, 'Contents/MacOS/opencode')), fakeExe(key))
    }
    await assert.rejects(fetchOpencode({ ...args, ifMissing: false }), /Candidata local inválida/)
    writeFileSync(loaded.path, 'alterado')
    await assert.rejects(
      fetchOpencode({ ...args, versionOf: () => assert.fail('se invocó un ejecutable alterado') }),
      /Candidata local inválida/
    )
  })

test('rechaza el árbol de desarrollo, un manifiesto alterado y un archivo con huella incorrecta', async (t) => {
  const { opts, pinPath, base, release } = fixture(t)
  await assert.rejects(prepareCandidate({ ...opts, sha256: '9'.repeat(64) }), /SHA-256/)
  await assert.rejects(prepareCandidate({ ...opts, versionOf: async () => '0.0.1' }), /versión del SDK/)
  const zip = join(opts.from, release.assets[opts.platform].file)
  writeFileSync(zip, Buffer.alloc(readFileSync(zip).length))
  await assert.rejects(prepareCandidate(opts), /SHA-256/)
  writeFileSync(join(opts.project, '.git'), 'gitdir: worktree')
  await assert.rejects(prepareCandidate(opts), /sin .git/)
  assert.deepEqual(readPin(pinPath), base)
})

test('la validación del ZIP y de las arquitecturas precede al reemplazo del motor y de las imágenes', async (t) => {
  for (const [key, options, why] of [
    ['darwin-arm64', { extra: true }, /ZIP inválido/],
    ['darwin-arm64', { badArch: 'darwin-arm64' }, /Arquitectura/],
    ['win32-x64', { badArch: 'win32-x64' }, /Arquitectura/],
    ['win32-x64', { badArch: 'linux-x64' }, /linux-x64/],
    ['win32-x64', {}, /sha256/]
  ]) {
    const { opts, pinPath, base, binDir } = fixture(t, key, options)
    if (!options.badArch && !options.extra) writeFileSync(opts.rootfs, 'otra')
    await assert.rejects(prepareCandidate(opts), why)
    assert.deepEqual(readPin(pinPath), base)
    assert.ok(!existsSync(join(binDir, PIN_MARKER)))
    assert.ok(!existsSync(join(opts.project, STAGING_DIR)))
  }
})

// En estas pruebas no se llama a npm, al empaquetador ni a la red. El motor y WSL son los binarios ficticios del fixture.
function windowsFixture(t, change) {
  const { opts, original, base, pinPath, binDir } = fixture(t, 'win32-x64')
  const calls = []
  const run = (...args) => {
    calls.push(args)
    if (args[2] === 'verify:release') assert.deepEqual(readPin(pinPath), base)
    if (args[0] !== 'node_modules/electron-builder/cli.js') return
    const app = join(opts.project, 'dist-local/win-unpacked')
    const res = join(app, 'resources')
    mkdirSync(join(res, 'wsl'), { recursive: true })
    writeFileSync(join(app, 'Lazunox.exe'), 'app')
    cpSync(binDir, join(res, 'opencode'), { recursive: true })
    cpSync(pinPath, join(res, 'wsl/pin.json'))
    cpSync(join(opts.project, STAGING_DIR), join(res, 'wsl/images'), { recursive: true })
    change?.(res)
  }
  return { args: { ...opts, npm: 'npm-cli.js', run }, calls, original, base, pinPath }
}

test('la revisión Windows verifica primero la identidad y solo genera una carpeta local', async (t) => {
  const { args, calls, original, base, pinPath } = windowsFixture(t)
  assert.equal(await packageWinLocal(args), join(args.project, 'dist-local/win-unpacked'))
  assert.deepEqual(calls, [
    ['npm-cli.js', 'run', 'verify:release'],
    ['scripts/check-node-modules.mjs'],
    ['npm-cli.js', 'run', 'fetch:ripgrep'],
    ['npm-cli.js', 'run', 'fetch:python', '--', '--if-missing'],
    ['npm-cli.js', 'run', 'build'],
    ['scripts/check-win-bundle.mjs', '--config-only'],
    [
      'node_modules/electron-builder/cli.js',
      '--win',
      'dir',
      '--x64',
      '--publish',
      'never',
      '--config.directories.output=dist-local',
      '--config.electronDist=node_modules/electron/dist'
    ]
  ])
  assert.deepEqual(readPin(original), base)
  assert.equal(readPin(pinPath).localCandidate.manifestSha256, args.sha256)
  await assert.rejects(packageWinLocal(args), /copia limpia/)
})

test('la revisión Windows se detiene antes de preparar si fallan los controles de producción', async (t) => {
  const { args, calls, base, pinPath } = windowsFixture(t)
  await assert.rejects(packageWinLocal({ ...args, platform: 'darwin-arm64' }), /Windows x64/)
  await assert.rejects(
    packageWinLocal({
      ...args,
      run: () => {
        throw Error('verify:release FALLÓ')
      }
    }),
    /verify:release FALLÓ/
  )
  assert.deepEqual(readPin(pinPath), base)
  writeFileSync(join(args.project, '.git'), 'gitdir: worktree')
  await assert.rejects(packageWinLocal(args), /copia limpia/)
  assert.deepEqual(calls, [])
})

test('una candidata alterada dentro de la carpeta Windows falla aunque responda con la versión prevista', async (t) => {
  for (const [file, reason] of [
    ['opencode/opencode.exe', /motor esperado/],
    ['wsl/pin.json', /pin de WSL/],
    ['wsl/images/opencode-linux-x64.tar.gz', /Imágenes WSL/],
    ['wsl/images/lazunox-rootfs-2026.11.12-x64.tar.gz', /Imágenes WSL/]
  ]) {
    const { args } = windowsFixture(t, (res) => writeFileSync(join(res, file), 'alterado'))
    await assert.rejects(packageWinLocal(args), reason)
  }
})

test('el comando local no reenvía opciones para publicar o cambiar de destino', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.scripts['package:win:local'], 'node scripts/fork-motor/candidata-win.mjs')
  const cli = fileURLToPath(new URL('./fork-motor/candidata-win.mjs', import.meta.url))
  for (const arg of ['--publish', '--win', '--config.directories.output']) {
    assert.throws(
      () => execFileSync(process.execPath, [cli, arg, 'siempre'], { timeout: 10000, stdio: 'pipe' }),
      /ERR_PARSE_ARGS_UNKNOWN_OPTION/
    )
  }
})

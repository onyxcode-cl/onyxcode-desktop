import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { fetchOpencode, PIN_MARKER, readPin } from './fetch-opencode.mjs'
import { HELPER_EXE } from './check-win-bundle.mjs'
import { packageMacLocal } from './fork-motor/candidata-mac.mjs'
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
const ELECTRON_EXE = 'node_modules/electron/dist/electron.exe'
const PTY_DIR = 'node_modules/node-pty/prebuilds/win32-x64'
const PTY_FILES = ['conpty.node', 'conpty/conpty.dll', 'conpty/OpenConsole.exe']
function windowsFixture(t, change, { active = true, helper = true, electron = true } = {}) {
  const { opts, original, base, pinPath, binDir } = fixture(t, 'win32-x64')
  mkdirSync(join(opts.project, 'src/shared'), { recursive: true })
  writeFileSync(join(opts.project, 'src/shared/feature-flags.ts'), `export const TASKS_WIN_BUILD = ${active}\n`)
  const compileHelper = () => {
    mkdirSync(join(opts.project, HELPER_EXE, '..'), { recursive: true })
    writeFileSync(join(opts.project, HELPER_EXE), 'helper ficticio')
  }
  if (helper) compileHelper()
  const installElectron = () => {
    mkdirSync(join(opts.project, ELECTRON_EXE, '..'), { recursive: true })
    writeFileSync(join(opts.project, ELECTRON_EXE), 'electron ficticio')
  }
  if (electron) installElectron()
  const pty = join(opts.project, PTY_DIR)
  mkdirSync(join(pty, 'conpty'), { recursive: true })
  for (const file of PTY_FILES) writeFileSync(join(pty, file), 'ConPTY ficticio')
  const calls = []
  const run = (...args) => {
    calls.push(args)
    if (args[0] === 'scripts/verify-release.mjs') assert.deepEqual(readPin(pinPath), base)
    if (args[0] !== 'node_modules/electron-builder/cli.js') return
    const app = join(opts.project, 'dist-local/win-unpacked')
    const res = join(app, 'resources')
    mkdirSync(join(res, 'wsl'), { recursive: true })
    writeFileSync(join(app, 'Lazunox.exe'), 'app')
    cpSync(binDir, join(res, 'opencode'), { recursive: true })
    cpSync(pty, join(res, 'app.asar.unpacked', PTY_DIR), { recursive: true })
    cpSync(pinPath, join(res, 'wsl/pin.json'))
    cpSync(join(opts.project, STAGING_DIR), join(res, 'wsl/images'), { recursive: true })
    change?.(res)
  }
  return { args: { ...opts, npm: 'npm-cli.js', run }, calls, original, base, pinPath, compileHelper, installElectron }
}

test('la revisión Windows verifica primero la identidad y solo genera una carpeta local', async (t) => {
  const { args, calls, original, base, pinPath } = windowsFixture(t)
  assert.equal(await packageWinLocal(args), join(args.project, 'dist-local/win-unpacked'))
  assert.deepEqual(calls, [
    ['scripts/verify-release.mjs', '--identidad-candidata'],
    ['scripts/check-node-modules.mjs'],
    ['scripts/verificar-pin-motor.mjs', '--release-sha256', args.sha256],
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

test('la revisión Windows se detiene antes de preparar si falla la identidad de ensayo', async (t) => {
  const { args, calls, base, pinPath } = windowsFixture(t)
  await assert.rejects(packageWinLocal({ ...args, platform: 'darwin-arm64' }), /Windows x64/)
  await assert.rejects(
    packageWinLocal({
      ...args,
      run: () => {
        throw Error('Identidad de ensayo FALLÓ')
      }
    }),
    /Identidad de ensayo FALLÓ/
  )
  assert.deepEqual(readPin(pinPath), base)
  writeFileSync(join(args.project, '.git'), 'gitdir: worktree')
  await assert.rejects(packageWinLocal(args), /copia limpia/)
  assert.deepEqual(calls, [])
})

test('sin un cu-helper.exe normal y con contenido la revisión Windows se detiene antes de tocar nada y se puede repetir', async (t) => {
  for (const [name, put] of [
    ['ausente', () => {}],
    ['carpeta', (path) => mkdirSync(path, { recursive: true })],
    ['vacío', (path) => (mkdirSync(join(path, '..'), { recursive: true }), writeFileSync(path, ''))]
  ]) {
    const { args, calls, pinPath, compileHelper } = windowsFixture(t, undefined, { helper: false })
    const helper = join(args.project, HELPER_EXE)
    put(helper)
    const pinBytes = readFileSync(pinPath)
    await assert.rejects(
      packageWinLocal(args),
      /falta resources\/computer-use\/win\/bin\/cu-helper\.exe.*node scripts\/build-native\.mjs --win-helper/,
      name
    )
    assert.deepEqual(calls, [], name)
    assert.ok(readFileSync(pinPath).equals(pinBytes), name)
    assert.ok(!existsSync(join(pinPath, '../bin', PIN_MARKER)), name)
    assert.ok(!existsSync(join(args.project, STAGING_DIR)), name)

    rmSync(helper, { recursive: true, force: true })
    compileHelper()
    assert.equal(await packageWinLocal(args), join(args.project, 'dist-local/win-unpacked'), name)
  }
})

test('sin el Electron de Windows la revisión se detiene antes de tocar nada y se puede repetir', async (t) => {
  for (const [name, put] of [
    ['ausente', () => {}],
    ['de Mac', (path) => mkdirSync(join(path, '../Electron.app'), { recursive: true })],
    ['carpeta', (path) => mkdirSync(path, { recursive: true })],
    ['vacío', (path) => (mkdirSync(join(path, '..'), { recursive: true }), writeFileSync(path, ''))]
  ]) {
    const { args, calls, pinPath, installElectron } = windowsFixture(t, undefined, { electron: false })
    const exe = join(args.project, ELECTRON_EXE)
    put(exe)
    const pinBytes = readFileSync(pinPath)
    await assert.rejects(
      packageWinLocal(args),
      /^Error: falta node_modules\/electron\/dist\/electron\.exe.*node node_modules\/electron\/install\.js/,
      name
    )
    assert.deepEqual(calls, [], name)
    assert.ok(readFileSync(pinPath).equals(pinBytes), name)
    assert.ok(!existsSync(join(pinPath, '../bin', PIN_MARKER)), name)
    assert.ok(!existsSync(join(args.project, STAGING_DIR)), name)

    rmSync(join(exe, '..'), { recursive: true, force: true })
    installElectron()
    assert.equal(await packageWinLocal(args), join(args.project, 'dist-local/win-unpacked'), name)
  }
})

test('la revisión Windows avisa a la vez de cu-helper.exe y de Electron, y pide Electron aunque la función esté apagada', async (t) => {
  const both = windowsFixture(t, undefined, { helper: false, electron: false })
  await assert.rejects(packageWinLocal(both.args), /cu-helper\.exe.*electron\.exe/)
  assert.deepEqual(both.calls, [])
  const off = windowsFixture(t, undefined, { active: false, helper: false, electron: false })
  await assert.rejects(packageWinLocal(off.args), (error) => /electron\.exe/.test(error.message) && !/cu-helper/.test(error.message))
  assert.deepEqual(off.calls, [])
})

test('con la función apagada la revisión Windows no pide cu-helper.exe', async (t) => {
  const { args, calls } = windowsFixture(t, undefined, { active: false, helper: false })
  assert.equal(await packageWinLocal(args), join(args.project, 'dist-local/win-unpacked'))
  assert.ok(calls.some(([script]) => script === 'scripts/check-win-bundle.mjs'))
})

test('con cu-helper.exe presente, un fallo de check-win-bundle sigue impidiendo empaquetar', async (t) => {
  const { args, calls } = windowsFixture(t)
  const run = (...a) => {
    args.run(...a)
    if (a[0] === 'scripts/check-win-bundle.mjs') throw Error('CONTROL_FINAL')
  }
  await assert.rejects(packageWinLocal({ ...args, run }), /CONTROL_FINAL/)
  assert.ok(!calls.some(([script]) => script === 'node_modules/electron-builder/cli.js'))
})

test('la candidata de Windows exige los tres argumentos antes de ejecutar otros comandos', async (t) => {
  for (const key of ['from', 'sha256', 'rootfs']) {
    const { args, calls, pinPath, base } = windowsFixture(t)
    await assert.rejects(packageWinLocal({ ...args, [key]: undefined }), /--from, --sha256 y --rootfs/)
    assert.deepEqual(calls, [])
    assert.deepEqual(readPin(pinPath), base)
  }
})

test('sin node-pty de Windows la revisión se detiene antes de preparar el motor', async (t) => {
  const { args, calls, pinPath, base } = windowsFixture(t)
  rmSync(join(args.project, 'node_modules/node-pty'), { recursive: true })
  await assert.rejects(packageWinLocal(args), /ConPTY.*node-pty.*conpty\.node.*conpty\.dll.*OpenConsole\.exe/)
  assert.deepEqual(calls, [])
  assert.deepEqual(readPin(pinPath), base)
})

for (const file of PTY_FILES) {
  test('la carpeta de Windows debe incluir en disco el archivo x64 ' + file, async (t) => {
    const { args } = windowsFixture(t, (res) => rmSync(join(res, 'app.asar.unpacked', PTY_DIR, file)))
    await assert.rejects(packageWinLocal(args), (e) => /ConPTY.*app\.asar\.unpacked/.test(e.message) && e.message.includes(file))
  })
}

test('un archivo vacío o una carpeta no sirven como componentes de ConPTY', async (t) => {
  const { args } = windowsFixture(t, (res) => {
    const pty = join(res, 'app.asar.unpacked', PTY_DIR)
    writeFileSync(join(pty, 'conpty.node'), '')
    const dll = join(pty, 'conpty/conpty.dll')
    rmSync(dll)
    mkdirSync(dll)
  })
  await assert.rejects(packageWinLocal(args), /ConPTY.*app\.asar\.unpacked.*conpty\.node.*conpty\.dll/)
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

// Mac: solo se anotan las órdenes. No se llama a npm, al empaquetador, a la firma ni a la red.
function macFixture(t, change) {
  const { opts, pinPath } = fixture(t)
  const calls = []
  const run = (...args) => {
    calls.push(args)
    change?.(args, pinPath)
  }
  return { args: { project: opts.project, sha256: opts.sha256, platform: 'darwin-arm64', npm: 'npm-cli.js', run }, calls }
}

test('el ensayo de Mac pasa la huella externa antes de construir y solo genera una carpeta local', (t) => {
  for (const [options, reference] of [
    [{}, []],
    [{ migrateAdhoc: true }, ['--migrate-adhoc']],
    [{ baseline: '/tmp/Anterior.app' }, ['--baseline', '/tmp/Anterior.app']]
  ]) {
    const { args, calls } = macFixture(t)
    assert.equal(packageMacLocal({ ...args, ...options }), join(args.project, 'dist-local/mac-arm64/Lazunox.app'))
    assert.deepEqual(calls, [
      ['scripts/check-node-modules.mjs'],
      ['scripts/verificar-pin-motor.mjs', '--release-sha256', args.sha256],
      ['scripts/fetch-opencode.mjs', '--if-missing'],
      ['npm-cli.js', 'run', 'fetch:ripgrep'],
      ['scripts/stage-motor-app.mjs'],
      ['npm-cli.js', 'run', 'fetch:python'],
      ['npm-cli.js', 'run', 'build'],
      ['node_modules/electron-builder/cli.js', '--mac', '--arm64', '--dir', '--publish', 'never', '--config.directories.output=dist-local'],
      ['scripts/sign-local-build.mjs', 'dist-local/mac-arm64/Lazunox.app', ...reference]
    ])
  }
})

test('el ensayo de Mac no empieza sin huella externa y se detiene si la guardia falla o el pin cambia', (t) => {
  const { args, calls } = macFixture(t)
  for (const sha256 of [undefined, '', 'abc', 'g'.repeat(64)]) assert.throws(() => packageMacLocal({ ...args, sha256 }), /--sha256 HUELLA/)
  assert.throws(() => packageMacLocal({ ...args, platform: 'win32-x64' }), /macOS arm64/)
  assert.throws(() => packageMacLocal({ ...args, baseline: '/tmp/A.app', migrateAdhoc: true }), /no las dos/)
  assert.deepEqual(calls, [])

  const stop = macFixture(t, ([script]) => {
    if (script === 'scripts/verificar-pin-motor.mjs') throw Error('HUELLA_AJENA')
  })
  assert.throws(() => packageMacLocal(stop.args), /HUELLA_AJENA/)
  assert.equal(stop.calls.length, 2)

  for (const step of ['npm-cli.js', 'node_modules/electron-builder/cli.js']) {
    const altered = macFixture(t, ([script], pinPath) => {
      if (script === step) writeFileSync(pinPath, '{}')
    })
    assert.throws(() => packageMacLocal(altered.args), /pin del motor cambió/)
    assert.ok(!altered.calls.some(([script]) => script === 'scripts/sign-local-build.mjs'))
  }
})

test('los comandos locales no reenvían opciones para publicar o cambiar de destino', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  for (const [platform, args] of [
    ['win', ['--publish', '--win', '--config.directories.output']],
    ['mac', ['--publish', '--mac', '--dir', '--config.directories.output']]
  ]) {
    assert.equal(pkg.scripts[`package:${platform}:local`], `node scripts/fork-motor/candidata-${platform}.mjs`)
    const cli = fileURLToPath(new URL(`./fork-motor/candidata-${platform}.mjs`, import.meta.url))
    for (const arg of args)
      assert.throws(
        () => execFileSync(process.execPath, [cli, arg, 'siempre'], { timeout: 10000, stdio: 'pipe' }),
        /ERR_PARSE_ARGS_UNKNOWN_OPTION/
      )
  }
})

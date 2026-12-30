// Las sondas de una entrega usan wt tal como se empaquetó, sin reextraer el inbox compartido.
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createReadStream, lstatSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const runner = 'scripts/win/release-check.mjs'
const checks = {
  packcheck: ['scripts/win/pack-check.ps1', 'scripts/win/pty-probe.mjs'],
  parity: [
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
    'resources/python-bin/pin.json'
  ]
}

async function digest(file) {
  const info = lstatSync(file)
  if (!info.isFile() || !info.size) throw Error('Entrada ausente, vacía o enlazada en la prueba de Windows')
  const h = createHash('sha256')
  for await (const data of createReadStream(file)) h.update(data)
  return h.digest('hex')
}

export async function winCheckPlan(root, version, step, local = false) {
  if (!/^\d+\.\d+\.\d+$/.test(version) || !Object.hasOwn(checks, step)) throw Error('Prueba o versión inválida')
  const unpacked = 'dist/win-unpacked/'
  const paths = [
    runner,
    ...checks[step],
    'dist/Lazunox-Setup-' + version + '-x64.exe',
    unpacked + 'resources/app.asar',
    unpacked + 'Lazunox.exe'
  ]
  const hashes = []
  for (const path of paths) {
    const file = local && path.startsWith(unpacked) ? 'dist/win-unpacked-pc/' + path.slice(5) : path
    hashes.push([path, await digest(join(root, file))])
  }
  return [
    hashes[0][1],
    createHash('sha256')
      .update(JSON.stringify([step, hashes]))
      .digest('hex')
  ]
}

export async function checkBatch(root, version, step, expected, run) {
  const verify = async () => {
    const [, signature] = await winCheckPlan(root, version, step)
    if (signature !== expected) throw Error('Las pruebas o el paquete de Windows cambiaron de lote')
  }
  await verify()
  if (step === 'packcheck') {
    run('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'RemoteSigned',
      '-File',
      checks.packcheck[0],
      '-Branch',
      'main',
      '-ReleaseVersion',
      version
    ])
  } else {
    run(process.execPath, ['scripts/fetch-python.mjs', '--if-missing'])
    run(process.execPath, ['scripts/fetch-ripgrep.mjs', '--if-missing'])
    run(process.execPath, ['scripts/check-win-bundle.mjs'])
    run(process.execPath, ['scripts/win/parity-check.mjs'])
  }
  await verify()
}

async function main() {
  const [version, step, expected] = process.argv.slice(2)
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
  if (process.platform !== 'win32' || root.toLowerCase() !== 'c:\\onyx\\wt') throw Error('Se requiere el PC de compilación')
  const env = { ...process.env, CI: '1', npm_config_update_notifier: 'false' }
  await checkBatch(root, version, step, expected, (exe, args) => {
    const child = spawnSync(exe, args, {
      env,
      cwd: root,
      stdio: 'inherit',
      timeout: step === 'packcheck' ? 1400000 : 300000,
      windowsHide: true
    })
    if (child.status !== 0) throw Error('Falló la comprobación de Windows ' + step)
  })
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })

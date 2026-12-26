#!/usr/bin/env node
// Ensayo en una copia limpia. El objetivo y la carpeta son fijos y nunca se pasan argumentos libres al empaquetador.
import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { fetchOpencode, platformKey, readPin, sha256File } from '../fetch-opencode.mjs'
import { checkBundleDir } from '../wsl-bundle-lib.mjs'
import { prepareCandidate } from './preparar-candidata.mjs'

const root = fileURLToPath(new URL('../..', import.meta.url))
const present = (path) => lstatSync(path, { throwIfNoEntry: false })

export async function packageWinLocal({ project, from, sha256, rootfs, platform = platformKey(), versionOf, run, npm }) {
  if (platform !== 'win32-x64') throw Error('Requiere Windows x64.')
  if (!npm || !rootfs) throw Error('Usa npm run package:win:local con --from, --sha256 y --rootfs.')
  if (present(join(project, '.git')) || present(join(project, 'dist-local'))) throw Error('Usa una copia limpia sin .git ni dist-local.')
  const assets = join(project, 'resources/opencode-bin')
  const pinPath = join(assets, 'pin.json')
  if (Object.hasOwn(readPin(pinPath), 'localCandidate')) throw Error('La copia ya tiene una candidata local.')

  // Ejecutar el control normal ANTES de alterar el pin de la copia. El control sigue rechazando toda candidata.
  run(npm, 'run', 'verify:release')
  run('scripts/check-node-modules.mjs')
  const expected = await prepareCandidate({ project, from, sha256, rootfs, platform, versionOf })
  const pinBytes = readFileSync(pinPath)
  const pin = readPin(pinPath)
  if (pin.localCandidate?.binarySha256 !== expected.binarySha256 || pin.localCandidate?.manifestSha256 !== expected.manifestSha256)
    throw Error('La candidata no coincide con la preparación.')
  await fetchOpencode({ pin, binDir: join(assets, 'bin'), key: platform, platform: 'win32', ifMissing: true, versionOf })
  run(npm, 'run', 'fetch:ripgrep')
  run(npm, 'run', 'fetch:python', '--', '--if-missing')
  run(npm, 'run', 'build')
  run('scripts/check-win-bundle.mjs', '--config-only')
  if (!readFileSync(pinPath).equals(pinBytes)) throw Error('El pin de la candidata cambió al compilar.')
  run(
    'node_modules/electron-builder/cli.js',
    '--win',
    'dir',
    '--x64',
    '--publish',
    'never',
    '--config.directories.output=dist-local',
    '--config.electronDist=node_modules/electron/dist'
  )

  const app = join(project, 'dist-local/win-unpacked')
  const res = join(app, 'resources')
  const exe = join(res, 'opencode/opencode.exe')
  if (!present(join(app, 'Lazunox.exe'))?.isFile() || !present(exe)?.isFile() || (await sha256File(exe)) !== expected.binarySha256)
    throw Error('La carpeta de Windows no contiene la app con el motor esperado.')
  if (!readFileSync(pinPath).equals(pinBytes) || !readFileSync(join(res, 'wsl/pin.json')).equals(pinBytes))
    throw Error('El pin de WSL ha cambiado.')
  const problems = await checkBundleDir(join(res, 'wsl/images'), pin)
  if (problems.length) throw Error('Imágenes WSL incorrectas: ' + problems.join(', '))
  return app
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const str = { type: 'string' }
  const { values } = parseArgs({ options: { from: str, sha256: str, rootfs: str } })
  const run = (...args) => execFileSync(process.execPath, args, { cwd: root, stdio: 'inherit', timeout: 1_500_000 })
  console.log('Carpeta de revisión verificada:', await packageWinLocal({ ...values, project: root, npm: process.env.npm_execpath, run }))
}

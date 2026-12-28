#!/usr/bin/env node
// Ensayo en macOS: npm run package:mac:local -- --sha256 <huella de release.json> [--baseline <app anterior> | --migrate-adhoc]
// Solo produce dist-local/mac-arm64/Lazunox.app. El objetivo y la carpeta son fijos y nunca se pasan argumentos libres al empaquetador.
// Para distribuir se usa `npm run package`, que rechaza todo pin con `localCandidate`.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { platformKey } from '../fetch-opencode.mjs'

const root = fileURLToPath(new URL('../..', import.meta.url))
const APP = 'dist-local/mac-arm64/Lazunox.app'

export function packageMacLocal({ project, sha256, baseline, migrateAdhoc = false, platform = platformKey(), run, npm }) {
  if (platform !== 'darwin-arm64') throw Error('Requiere macOS arm64.')
  if (!npm || !/^[0-9a-fA-F]{64}$/.test(sha256 ?? ''))
    throw Error('Usa npm run package:mac:local -- --sha256 HUELLA, con la huella SHA-256 de release.json que recibiste con el motor.')
  if (migrateAdhoc && baseline !== undefined) throw Error('Usa --baseline o --migrate-adhoc, no las dos.')
  const pinPath = join(project, 'resources/opencode-bin/pin.json')
  const pinBytes = readFileSync(pinPath)
  const pinIntacto = () => {
    if (!readFileSync(pinPath).equals(pinBytes)) throw Error('El pin del motor cambió durante el ensayo.')
  }

  run('scripts/check-node-modules.mjs')
  // La huella llega de quien pidió el ensayo, no del pin que se está comprobando.
  run('scripts/verificar-pin-motor.mjs', '--release-sha256', sha256)
  run('scripts/fetch-opencode.mjs', '--if-missing')
  run(npm, 'run', 'fetch:ripgrep')
  run('scripts/stage-motor-app.mjs')
  run(npm, 'run', 'fetch:python')
  run(npm, 'run', 'build')
  pinIntacto()
  run('node_modules/electron-builder/cli.js', '--mac', '--arm64', '--dir', '--publish', 'never', '--config.directories.output=dist-local')
  pinIntacto()
  const reference = migrateAdhoc ? ['--migrate-adhoc'] : baseline !== undefined ? ['--baseline', baseline] : []
  run('scripts/sign-local-build.mjs', APP, ...reference)
  return join(project, APP)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const str = { type: 'string' }
  const { values } = parseArgs({ options: { sha256: str, baseline: str, 'migrate-adhoc': { type: 'boolean' } } })
  const run = (...args) => execFileSync(process.execPath, args, { cwd: root, stdio: 'inherit', timeout: 1_500_000 })
  const { 'migrate-adhoc': migrateAdhoc, ...rest } = values
  console.log('App de ensayo:', packageMacLocal({ ...rest, migrateAdhoc, project: root, npm: process.env.npm_execpath, run }))
}

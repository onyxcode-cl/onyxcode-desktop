#!/usr/bin/env node
// Comprobaciones SOLO para releases (no forma parte de `npm run verify`):
// La identidad ya instalada debe conservarse en cada actualización.
import { createPublicKey } from 'node:crypto'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { readPin } from './fetch-opencode.mjs'
import { checkLicenseCoherence, checkMotorNotice } from './license-check.mjs'
import { pinProblems } from './verificar-pin-motor.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const errors = []
const { values } = parseArgs({ options: { 'identidad-candidata': { type: 'boolean' } } })
const candidate = values['identidad-candidata']
if (candidate && ['.git', 'dist-local'].some((name) => lstatSync(resolve(root, name), { throwIfNoEntry: false })))
  errors.push('Solo se puede preparar una candidata en una copia sin .git ni dist-local.')

const brand = readFileSync(resolve(root, 'src/shared/brand.ts'), 'utf8')
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
const cfg = createRequire(import.meta.url)(resolve(root, 'electron-builder.js'))
// Mismo contrato que identity-freeze.test.ts. Un cambio coordinado de alias y paquete
// también requiere una migración de las instalaciones existentes.
const installedId = 'cl.bentec.lazunox'
const alias = /^export const AUTHOR_ALIAS = '([^'\r\n]*)'$/m.exec(brand)?.[1]
const appId = /^export const APP_ID = `([^`\r\n]*)`$/m.exec(brand)?.[1]
if (!alias) errors.push('No se encontró AUTHOR_ALIAS en src/shared/brand.ts')
else if (`cl.${alias}.lazunox` !== installedId)
  errors.push(`AUTHOR_ALIAS debe conservar la identidad instalada ${installedId}. Un cambio requiere migración.`)
else if (appId?.replace('${AUTHOR_ALIAS}', alias) !== installedId)
  errors.push(`APP_ID en src/shared/brand.ts debe corresponder a ${installedId}`)
if (pkg.author !== alias) errors.push('El autor de package.json debe coincidir con AUTHOR_ALIAS')
if (cfg.appId !== installedId || [cfg.mac, cfg.win].some((p) => p?.appId !== undefined && p.appId !== installedId))
  errors.push(`El appId de electron-builder.js para Mac y Windows debe ser ${installedId}`)

const pin = readPin()
if (Object.hasOwn(pin, 'localCandidate'))
  errors.push('El motor localCandidate es solo de prueba. Usa el pin de una publicación verificada del motor.')
else if (!candidate) {
  const aprobado = JSON.parse(readFileSync(resolve(root, 'scripts/fork-motor/motor-aprobado.json'), 'utf8'))
  errors.push(...pinProblems({ appVersion: pkg.version, pin, aprobado, distribucion: true }))
}

// Misma regla que isValidRepo de src/shared/update-check.ts (este script no importa TS).
const repo = /export const RELEASES_REPO = '([^']*)'/.exec(brand)?.[1] ?? ''
const repoName = repo.split('/')[1]
if (!/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(repo) || repoName === '.' || repoName === '..')
  errors.push('RELEASES_REPO está vacío o no es «owner/repo»: publica el repositorio y defínelo en src/shared/brand.ts')

// Clave pública del actualizador (src/main/update/signature.ts hace lo mismo): SPKI DER de 44 bytes o 32 crudos.
const updateKey = /export const UPDATE_PUBLIC_KEY = '([^']*)'/.exec(brand)?.[1] ?? ''
function validUpdateKey(b64) {
  try {
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return false
    const raw = Buffer.from(b64, 'base64')
    const der = raw.length === 32 ? Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]) : raw
    return der.length === 44 && createPublicKey({ key: der, format: 'der', type: 'spki' }).asymmetricKeyType === 'ed25519'
  } catch {
    return false
  }
}
if (updateKey === '')
  errors.push(
    'UPDATE_PUBLIC_KEY está vacía: genera el par Ed25519 (docs/DISTRIBUCION.md §10) y pon la clave pública en src/shared/brand.ts'
  )
else if (!validUpdateKey(updateKey)) errors.push('UPDATE_PUBLIC_KEY no decodifica a una clave pública Ed25519 válida (SPKI DER en base64)')

// El script de reemplazo del actualizador debe viajar sellado dentro del .app (extraResources).
if (!existsSync(resolve(root, 'resources/updater/swap.sh'))) errors.push('Falta resources/updater/swap.sh')
else {
  // swap.sh va en mac.extraResources (solo macOS); se aceptan también las comunes.
  const has = [...(cfg.extraResources ?? []), ...(cfg.mac?.extraResources ?? [])].some(
    (r) => r && r.from === 'resources/updater' && r.to === 'updater' && (r.filter ?? []).includes('swap.sh')
  )
  if (!has) errors.push('electron-builder.js no incluye resources/updater/swap.sh en extraResources')
}

for (const f of [
  'src/shared/brand.ts',
  'electron-builder.js',
  'package.json',
  'resources/computer-use/build.sh',
  'resources/launcher/build.sh'
]) {
  if (readFileSync(resolve(root, f), 'utf8').includes('aliaspendiente')) errors.push(`${f} contiene el placeholder «aliaspendiente»`)
}

const licensePath = resolve(root, 'LICENSE')
if (!existsSync(licensePath)) errors.push('Falta el fichero LICENSE')
else {
  // LICENSE y THIRD_PARTY_NOTICES.md no deben contradecirse (no decide ninguna licencia: solo detecta incoherencias).
  const noticesPath = resolve(root, 'THIRD_PARTY_NOTICES.md')
  if (!existsSync(noticesPath)) errors.push('Falta THIRD_PARTY_NOTICES.md')
  else {
    const notices = readFileSync(noticesPath, 'utf8')
    errors.push(...checkLicenseCoherence(readFileSync(licensePath, 'utf8'), notices), ...checkMotorNotice(notices, pin))
  }
}

if (errors.length) {
  console.error((candidate ? 'Identidad de ensayo' : 'verify:release') + ' FALLÓ:\n - ' + errors.join('\n - '))
  process.exit(1)
}
console.log(candidate ? 'Identidad de ensayo verificada. Queda pendiente comprobar el motor de la candidata.' : 'verify:release OK')

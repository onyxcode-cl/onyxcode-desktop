#!/usr/bin/env node
// Reproduce la verificación del cliente sobre una carpeta con update.json, update.json.sig y el ZIP (la salida de
// publish-update.mjs, o una release descargada a mano). No hace peticiones de red ni toca la app instalada.
//
//   node scripts/verify-update.mjs --dir dist/update [--current 0.3.0] [--pubkey <base64>] [--platform win32-x64] [--motor <zip>] [--tag vX.Y.Z]
//
// Windows: en vez de ditto/codesign/plutil revisa el ZIP en JS puro (nombres, imprescindibles, versión del app.asar), igual que el cliente. Desde 2.x
// comprueba además el motor aprobado (`--motor`, por defecto dist/motor/; ver scripts/motor-empaquetado.mjs), que el cliente no mira.
// `--tag` exige esa versión; sin él se acepta la que declare el manifiesto.
// `--staged-mac` exige --tag, el DMG y SHA256SUMS. Comprueba el pin y la misma app en ambos canales.
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  MANIFEST_MAX_BYTES,
  SIGNATURE_MAX_BYTES,
  ZIP_MAX_BYTES,
  checkBundle,
  checkWinZip,
  decodePublicKey,
  listZip,
  parseManifest,
  platformSpec,
  readBrand,
  run,
  sha256File,
  validateManifest,
  verifyBytes
} from './update-lib.mjs'
import { winMotorReference } from './motor-empaquetado.mjs'
import { checkMacStage, needsMacIdentity, verifyMacZip } from './verify-mac-release.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * Parte sin herramientas del sistema (ni ditto, ni zipinfo, ni codesign): tamaños, firma Ed25519 sobre los bytes exactos,
 * forma del manifiesto, anti-downgrade/appId/keyId/tag y tamaño + SHA-256 del ZIP. Devuelve las líneas y el manifiesto;
 * lanza Error con el motivo si el cliente rechazaría la actualización.
 */
export async function verifyManifestAndZip({ dir, current, pubkey, appId, keyId, tag, platform = 'darwin-arm64' }) {
  const log = []
  const spec = platformSpec(platform)
  const mPath = join(dir, spec.manifestName)
  const sPath = join(dir, spec.manifestSigName)
  for (const f of [mPath, sPath]) if (!existsSync(f)) throw new Error(`falta ${f}`)
  const bytes = readFileSync(mPath)
  const sig = readFileSync(sPath, 'utf8')
  if (bytes.length > MANIFEST_MAX_BYTES) throw new Error(`${spec.manifestName} supera los 16 KB`)
  if (Buffer.byteLength(sig) > SIGNATURE_MAX_BYTES) throw new Error(`${spec.manifestSigName} supera 1 KB`)

  const key = decodePublicKey(pubkey)
  if (!key) throw new Error('clave pública no válida (UPDATE_PUBLIC_KEY / --pubkey)')
  // 1. Firma sobre los bytes exactos; solo después se interpreta el JSON.
  if (!verifyBytes(bytes, sig, key)) throw new Error('la firma Ed25519 del manifiesto NO verifica')
  log.push('firma Ed25519 del manifiesto: válida')
  let json
  try {
    json = JSON.parse(bytes.toString('utf8'))
  } catch {
    throw new Error(`${spec.manifestName} no es JSON`)
  }
  const m = parseManifest(json, platform)
  if (!m) throw new Error(`${spec.manifestName} con forma no válida o de otra plataforma (se esperaba ${platform})`)
  const err = validateManifest(m, { appId, current, tag: tag ?? m.tag, keyId })
  if (err) throw new Error(`manifiesto rechazado: ${err}`)
  log.push(`manifiesto: ${m.tag} (${m.version}), appId ${m.appId}, keyId ${m.keyId}`)

  const zip = join(dir, m.zip.name)
  if (!existsSync(zip)) throw new Error(`falta ${zip}`)
  const size = statSync(zip).size
  if (size !== m.zip.size || size > ZIP_MAX_BYTES) throw new Error(`tamaño del ZIP ${size} distinto del firmado (${m.zip.size})`)
  if ((await sha256File(zip)) !== m.zip.sha256) throw new Error('SHA-256 del ZIP distinto del firmado')
  log.push(`ZIP: ${size} bytes, SHA-256 coincide`)
  return { log, manifest: m, zip }
}

/** Devuelve las líneas de la comprobación; lanza Error con el motivo si el cliente rechazaría la actualización. */
export async function verifyUpdate(opts) {
  if (opts.stagedMac && (!opts.tag || opts.platform === 'win32-x64'))
    throw new Error('La comprobación de distribución de Mac necesita su plataforma y --tag.')
  const { log, manifest: m, zip } = await verifyManifestAndZip(opts)
  if (m.platform === 'win32-x64') {
    const motor = winMotorReference({ root: opts.root ?? root, version: m.version, motorZip: opts.motorZip })
    log.push(...checkWinZip(zip, { version: m.version, motor }))
    return log
  }
  if (opts.stagedMac || needsMacIdentity(m.version)) {
    const stage = opts.stagedMac ? await checkMacStage(opts.dir, m.version, m.zip.sha256) : null
    log.push(...(await verifyMacZip({ zip, version: m.version, sha256: m.zip.sha256, dmg: stage?.dmg })))
    if (stage) {
      const after = await verifyManifestAndZip(opts)
      const checked = await checkMacStage(opts.dir, m.version, m.zip.sha256)
      if (after.manifest.zip.sha256 !== m.zip.sha256 || checked.hash !== stage.hash)
        throw new Error('Los artefactos de Mac cambiaron durante la verificación.')
      log.push('Huella de publicación del DMG: ' + checked.hash)
    }
    return log
  }
  const entries = listZip(zip)
  log.push(`listado del ZIP: ${entries.length} entradas, todas dentro de Lazunox.app/`)

  const tmp = mkdtempSync(join(tmpdir(), 'lazunox-verify-update-'))
  try {
    const ex = run('/usr/bin/ditto', ['-x', '-k', zip, tmp])
    if (ex.status !== 0) throw new Error(`ditto -x -k falló: ${(ex.stderr || '').trim()}`)
    log.push(...checkBundle(join(tmp, 'Lazunox.app'), { appId: m.appId, version: m.version }))
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
  return log
}

function arg(name) {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const brand = readBrand(root)
  const dir = resolve(arg('--dir') ?? join(root, 'dist/update'))
  verifyUpdate({
    dir,
    stagedMac: process.argv.includes('--staged-mac'),
    current: arg('--current') ?? '0.0.0',
    pubkey: arg('--pubkey') ?? brand.publicKey,
    appId: brand.appId,
    keyId: brand.keyId,
    platform: arg('--platform') ?? 'darwin-arm64',
    tag: arg('--tag'),
    motorZip: arg('--motor') ? resolve(arg('--motor')) : undefined
  })
    .then((log) => {
      for (const l of log) console.log(`OK   ${l}`)
      console.log('verify-update OK')
    })
    .catch((e) => {
      console.error(`FALLA ${e.message}`)
      console.error('verify-update FALLÓ')
      process.exit(1)
    })
}

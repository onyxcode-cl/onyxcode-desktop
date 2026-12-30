#!/usr/bin/env node
// Identidad histórica de Lazunox 2.x. El pin es parte de la distribución, no una opción
// de entorno. Migrar a Developer ID exige cambiar explícitamente esta política y el instalador.
// node scripts/verify-mac-release.mjs --app /ruta/Lazunox.app --version 2.0.0
// node scripts/verify-mac-release.mjs --dmg /ruta/instalador.dmg --version 2.0.0
import { createHash, X509Certificate } from 'node:crypto'
import { closeSync, lstatSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, rmdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { checkBundle, listZip, run, sha256File } from './update-lib.mjs'
import { idsFromBrand, verifySigned } from './verify-signed.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
export const needsMacIdentity = (version) => !/^[01]\.\d+\.\d+(?:[-+]|$)/.test(String(version))

export function installerIdentity(source = readFileSync(join(root, 'scripts/install/install.sh'), 'utf8')) {
  const lines = source.split(/\r?\n/).filter((l) => /^\s*(?:export\s+)?PINNED_CERT_SHA1\s*=/.test(l))
  const pin = /^PINNED_CERT_SHA1="([a-f0-9]{40})"$/.exec(lines[0])?.[1]
  if (lines.length !== 1 || !pin) throw new Error('El instalador necesita una única huella PINNED_CERT_SHA1 válida.')
  return pin
}

function regular(path) {
  if (!lstatSync(path).isFile()) throw new Error('Se requiere un archivo normal: ' + path)
}

// El instalador toma el primer DMG de SHA256SUMS. Rechazar copias adicionales y
// entradas ambiguas tanto en el índice como en la carpeta que se va a subir.
export async function checkMacStage(dir, version, zipHash) {
  const dmgName = 'lazunox-' + version + '-arm64.dmg'
  const zipName = 'Lazunox-' + version + '-arm64.zip'
  const names = readdirSync(dir)
  const macFiles = names.filter((n) => /\.dmg$|-arm64\.zip$/i.test(n))
  if (macFiles.length !== 2 || !macFiles.includes(dmgName) || !macFiles.includes(zipName))
    throw new Error('La carpeta debe contener exactamente el DMG y ZIP de Mac de ' + version)
  const sums = join(dir, 'SHA256SUMS')
  for (const n of ['update.json', 'update.json.sig', 'SHA256SUMS', dmgName, zipName]) regular(join(dir, n))
  const entries = new Map()
  for (const l of readFileSync(sums, 'utf8').trimEnd().split('\n')) {
    const row = /^([0-9a-f]{64})  ([A-Za-z0-9._-]+)$/.exec(l)
    if (!row || entries.has(row[2]) || !names.includes(row[2])) throw new Error('SHA256SUMS: entrada inválida, repetida o inexistente.')
    entries.set(row[2], row[1])
  }
  const dmg = join(dir, dmgName)
  if (entries.get(zipName) !== zipHash || entries.get(dmgName) !== (await sha256File(dmg)))
    throw new Error('SHA256SUMS difiere del ZIP o DMG de Mac.')
  return { dmg, hash: entries.get(dmgName) }
}

export function verifyMacApp(app, version) {
  if (!version || !lstatSync(app).isDirectory()) throw new Error('Se requiere una .app real y la versión esperada.')
  const ids = idsFromBrand(root)
  const pinnedLeaf = installerIdentity()
  const log = checkBundle(app, { appId: ids.appId, version })
  const failures = verifySigned({ app, ids, expect: 'self', pinnedLeaf }).filter((r) => r.ok === false)
  if (failures.length) throw new Error('Firma de Mac incompatible con el instalador: ' + failures.map((r) => r.name).join(', '))
  const cert = join(app, 'Contents/Resources/signing/LazunoxLocalSigning.cer')
  regular(cert)
  const fp = new X509Certificate(readFileSync(cert)).fingerprint.replaceAll(':', '').toLowerCase()
  if (fp !== pinnedLeaf) throw new Error('El certificado público incluido difiere del instalador.')
  return [...log, 'Identidad de la app, los cinco auxiliares y el certificado público: ' + pinnedLeaf]
}

// Compara el contenido entregado por ambos canales. Los metadatos del volumen
// y las fechas pueden variar. Las rutas, permisos de ejecución, enlaces y bytes deben coincidir.
export function appContentHash(app) {
  const h = createHash('sha256')
  const buf = Buffer.allocUnsafe(256 * 1024)
  const record = (fields) => h.update(JSON.stringify(fields) + '\n')
  function visit(dir) {
    for (const name of readdirSync(join(app, dir)).sort()) {
      const rel = join(dir, name)
      const path = join(app, rel)
      const st = lstatSync(path)
      if (st.isSymbolicLink()) record(['link', rel, readlinkSync(path)])
      else if (st.isDirectory()) {
        record(['dir', rel])
        visit(rel)
      } else if (st.isFile()) {
        const file = createHash('sha256')
        const fd = openSync(path, 'r')
        try {
          let n
          while ((n = readSync(fd, buf, 0, buf.length, null)) > 0) file.update(buf.subarray(0, n))
        } finally {
          closeSync(fd)
        }
        record(['file', rel, st.mode & 0o111, file.digest('hex')])
      } else throw new Error('Tipo de archivo inesperado en la app: ' + rel)
    }
  }
  visit('')
  return h.digest('hex')
}

export function inspectDmg(dmg, inspect, execute = run) {
  regular(dmg)
  const mount = mkdtempSync(join(tmpdir(), 'lazunox-dmg-'))
  let mounted = false
  try {
    const r = execute('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount, resolve(dmg)])
    if (r.status !== 0) throw new Error('No se pudo montar el DMG de solo lectura.')
    mounted = true
    return inspect(join(mount, 'Lazunox.app'))
  } finally {
    if (mounted && execute('/usr/bin/hdiutil', ['detach', mount]).status !== 0)
      throw new Error('No se pudo desmontar el volumen de verificación en ' + mount)
    // Nunca borrar recursivamente una ruta de montaje.
    rmdirSync(mount)
  }
}

export async function verifyMacZip({ zip, version, sha256, dmg }) {
  regular(zip)
  const entries = listZip(zip)
  const tmp = mkdtempSync(join(tmpdir(), 'lazunox-verificar-'))
  try {
    const ex = run('/usr/bin/ditto', ['-x', '-k', resolve(zip), tmp])
    if (ex.status !== 0) throw new Error('No se pudo extraer el ZIP de Mac.')
    const app = join(tmp, 'Lazunox.app')
    const log = [`listado del ZIP: ${entries.length} entradas`, ...verifyMacApp(app, version)]
    if (dmg) {
      const zipApp = appContentHash(app)
      inspectDmg(dmg, (mounted) => {
        verifyMacApp(mounted, version)
        if (appContentHash(mounted) !== zipApp) throw new Error('La app del DMG no coincide con la del ZIP.')
      })
      log.push('Aplicaciones idénticas en ZIP y DMG: ' + zipApp)
    }
    // La huella anterior la calculó el llamador al generar o comprobar el manifiesto.
    if ((await sha256File(zip)) !== sha256) throw new Error('El ZIP de Mac cambió durante la verificación.')
    return log
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const {
      values: { app, dmg, version }
    } = parseArgs({ options: { app: { type: 'string' }, dmg: { type: 'string' }, version: { type: 'string' } } })
    if (Boolean(app) === Boolean(dmg) || !version) throw new Error('Indica --app o --dmg y --version.')
    const log = app ? verifyMacApp(resolve(app), version) : inspectDmg(dmg, (path) => verifyMacApp(path, version))
    for (const line of log) console.log('OK   ' + line)
  } catch (err) {
    console.error('Verificación Mac fallida: ' + err.message)
    process.exitCode = 1
  }
}

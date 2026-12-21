#!/usr/bin/env node
// Integra en una copia local desechable el release.json de armar-release.sh sin publicar ni descargar.
// node scripts/fork-motor/preparar-candidata.mjs --project <copia> --from <motor> --sha256 <huella de release.json> [--rootfs <archivo>]
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { binaryName, binaryVersion, platformKey, PIN_MARKER, readPin } from '../fetch-opencode.mjs'
import { readZipEntryJs, readZipIndexJs } from '../update-lib.mjs'
import { stageBundle } from '../stage-wsl-bundle.mjs'
import { STAGING_DIR } from '../wsl-bundle-lib.mjs'
import { files, releaseAssets } from './verificar-motor.mjs'

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const MiB = 1024 ** 2

function readVerified(path, hash, size) {
  const st = lstatSync(path)
  if (!st.isFile() || (size === undefined ? st.size > 16384 : st.size !== size)) throw Error('Archivo o tamaño incorrecto en ' + path)
  const data = readFileSync(path)
  if (sha(data) !== hash) throw Error('SHA-256 incorrecto en ' + path)
  return data
}

// Solo se materializan los bytes del único ejecutable esperado. El ZIP no elige rutas en el disco.
function unpack(bytes, name) {
  const src = { size: bytes.length, read: (offset, length) => bytes.subarray(offset, offset + length) }
  const entries = readZipIndexJs(src)
  const item = entries[0]
  if (entries.length !== 1 || item.name !== name || item.isSymlink || item.isDirectory) throw Error('ZIP inválido para ' + name)
  return readZipEntryJs(src, item, 512 * MiB)
}

function checkArchitecture(data, platform) {
  if (data.length >= 64) {
    if (
      platform === 'darwin-arm64' &&
      data.readUInt32LE(0) === 0xfeedfacf &&
      data.readUInt32LE(4) === 0x0100000c &&
      data.readUInt32LE(12) === 2
    )
      return
    if (platform === 'win32-x64' && data.readUInt16LE(0) === 0x5a4d) {
      const pe = data.readUInt32LE(0x3c)
      if (
        pe + 26 <= data.length &&
        data.readUInt32LE(pe) === 0x4550 &&
        data.readUInt16LE(pe + 4) === 0x8664 &&
        data.readUInt16LE(pe + 24) === 0x20b
      )
        return
    }
    if (platform === 'linux-x64' && data.readUInt32BE(0) === 0x7f454c46 && data[4] === 2 && data[5] === 1 && data.readUInt16LE(18) === 62)
      return
  }
  throw Error('Arquitectura del ejecutable incompatible con ' + platform)
}

function checkLinux(path) {
  const tar = process.platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar'
  const opts = { timeout: 60000, windowsHide: true }
  const entries = execFileSync(tar, ['-tf', path], opts).toString().trimEnd()
  if (entries !== 'opencode') throw Error('El archivo WSL debe incluir solo opencode.')
  checkArchitecture(execFileSync(tar, ['-xOf', path, 'opencode'], { ...opts, maxBuffer: 512 * MiB }), 'linux-x64')
}

function requireDir(path) {
  if (!lstatSync(path).isDirectory()) throw Error('Se requiere una carpeta real en ' + path)
}

export async function prepareCandidate({ project, from, sha256, rootfs, platform = platformKey(), versionOf = binaryVersion }) {
  if (!project || !from || !/^[0-9a-fA-F]{64}$/.test(sha256))
    throw Error('Se requieren --project, --from y --sha256 del manifiesto de confianza.')
  if (platform !== 'darwin-arm64' && platform !== 'win32-x64') throw Error('Plataforma no soportada: ' + platform)
  const root = realpathSync(project)
  if (lstatSync(join(root, '.git'), { throwIfNoEntry: false })) throw Error('Usa una copia de empaquetado sin .git.')
  const resources = join(root, 'resources')
  const engines = join(resources, 'opencode-bin')
  const bin = join(engines, 'bin')
  const pinPath = join(engines, 'pin.json')
  requireDir(resources)
  requireDir(engines)
  if (!lstatSync(pinPath).isFile()) throw Error('Se requiere un pin local regular.')
  const base = readPin(pinPath)
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  if (pkg.name !== 'lazunox' || pkg.devDependencies?.['@opencode-ai/sdk'] !== base.version)
    throw Error('La copia de escritorio no coincide con el SDK.')
  const manifestSha256 = sha256.toLowerCase()
  const release = JSON.parse(readVerified(join(from, 'release.json'), manifestSha256))
  const assets = releaseAssets(release, base)
  const name = binaryName(platform.split('-')[0])
  const asset = assets[platform]
  const data = unpack(readVerified(join(from, files[platform]), asset.sha256, asset.size), name)
  checkArchitecture(data, platform)
  const localCandidate = { platform, manifestSha256, binarySha256: sha(data) }
  const pin = { ...base, assets, localCandidate }
  const work = mkdtempSync(join(resources, '.motor-local-'))
  try {
    const exe = join(work, name)
    writeFileSync(exe, data, { mode: 0o755 })
    if ((await versionOf(exe)) !== base.version) throw Error('La versión del binario difiere de la versión del SDK.')
    writeFileSync(join(work, PIN_MARKER), asset.sha256 + '\n')
    writeFileSync(join(work, 'pin.json'), JSON.stringify(pin, null, 2) + '\n')
    if (platform === 'win32-x64') {
      const to = join(work, 'wsl')
      const { staged } = await stageBundle({ pin, from, to, rootfsPath: rootfs })
      checkLinux(join(to, files['linux-x64']))
      const images = join(root, STAGING_DIR)
      mkdirSync(images, { recursive: true })
      requireDir(images)
      for (const file of staged) renameSync(join(to, file), join(images, file))
    }
    // Nunca reescribir archivos de la copia en su sitio. Pueden compartir un enlace duro con el árbol de desarrollo.
    mkdirSync(bin, { recursive: true })
    requireDir(bin)
    renameSync(join(work, PIN_MARKER), join(bin, PIN_MARKER))
    renameSync(exe, join(bin, name))
    renameSync(join(work, 'pin.json'), pinPath)
    return { tag: release.tag, ...localCandidate }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const str = { type: 'string' }
    const { values } = parseArgs({ options: { project: str, from: str, sha256: str, rootfs: str } })
    console.log('Candidata local de revisión', await prepareCandidate(values))
  } catch (error) {
    console.error('[preparar-candidata] ' + error.message)
    process.exitCode = 1
  }
}

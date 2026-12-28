#!/usr/bin/env node
// Solo lectura, sin red. Valida la salida de armar-release.sh antes de que se invoque gh.
// node scripts/fork-motor/verificar-motor.mjs <etiqueta> <carpeta-armada> <huella aprobada de release.json>
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PIN_PATH, binaryName, readPin, verifyDownload } from '../fetch-opencode.mjs'
import { readZipEntryJs, readZipIndexJs } from '../update-lib.mjs'

const MAX_BINARY = 512 * 1024 ** 2

export const files = Object.freeze({
  'darwin-arm64': 'lazunox-motor-darwin-arm64.zip',
  'win32-x64': 'lazunox-motor-windows-x64.zip',
  'linux-x64': 'opencode-linux-x64.tar.gz'
})

function exactFields(value, names) {
  return value && Object.keys(value).length === names.length && names.every((name) => Object.hasOwn(value, name))
}

// La candidata y la publicación deben aceptar el mismo manifiesto y producir las mismas URL.
export function releaseAssets(release, base) {
  if (!exactFields(release, ['tag', 'version', 'assets']) || !exactFields(release.assets, Object.keys(files)))
    throw Error('Campos o plataformas inesperados en release.json.')
  if (
    release.version !== base.version ||
    typeof release.tag !== 'string' ||
    !/^v\d+\.\d+\.\d+-lazunox\.\d+$/.test(release.tag) ||
    !release.tag.startsWith('v' + base.version + '-lazunox.')
  )
    throw Error('Etiqueta o versión incompatible con el motor de escritorio.')
  const url = 'https://github.com/onyxcode-cl/lazunox-motor/releases/download/' + release.tag + '/'
  return Object.fromEntries(
    Object.entries(files).map(([platform, name]) => {
      const a = release.assets[platform]
      if (
        !exactFields(a, ['file', 'sha256', 'size']) ||
        a.file !== name ||
        typeof a.sha256 !== 'string' ||
        !/^[0-9a-f]{64}$/.test(a.sha256) ||
        !Number.isSafeInteger(a.size) ||
        a.size <= 0 ||
        a.size > 400 * 1024 ** 2
      )
        throw Error('Definición de archivo inválida para ' + platform)
      return [platform, { url: url + name, size: a.size, sha256: a.sha256 }]
    })
  )
}

/** Huella del release.json que produjo este pin: mismo contenido y formato que escribe armar-release.sh. */
export function releaseSha256(pin) {
  const tags = new Set()
  const assets = {}
  for (const [platform, file] of Object.entries(files)) {
    const { url, sha256, size } = pin.assets?.[platform] ?? {}
    const m = /\/releases\/download\/([^/]+)\/([^/]+)$/.exec(url ?? '')
    if (m?.[2] !== file) throw Error('Archivo inesperado en el pin para ' + platform)
    tags.add(m[1])
    assets[platform] = { file, sha256, size }
  }
  if (tags.size !== 1) throw Error('El pin mezcla etiquetas de motor.')
  const text = JSON.stringify({ tag: [...tags][0], version: pin.version, assets }, null, 2) + '\n'
  return createHash('sha256').update(text).digest('hex')
}

// Solo se lee el único ejecutable esperado. El ZIP no elige rutas en el disco.
export function unpackZip(bytes, name) {
  const src = { size: bytes.length, read: (offset, length) => bytes.subarray(offset, offset + length) }
  const entries = readZipIndexJs(src)
  const item = entries[0]
  if (entries.length !== 1 || item.name !== name || item.isSymlink || item.isDirectory) throw Error('ZIP inválido para ' + name)
  return readZipEntryJs(src, item, MAX_BINARY)
}

export function unpackLinux(path) {
  const tar = process.platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar'
  const opts = { timeout: 60000, windowsHide: true }
  if (execFileSync(tar, ['-tf', path], opts).toString().trimEnd() !== 'opencode') throw Error('El archivo WSL debe incluir solo opencode.')
  return execFileSync(tar, ['-xOf', path, 'opencode'], { ...opts, maxBuffer: MAX_BINARY })
}

/** Rechaza un ejecutable compilado en la carpeta personal de esta cuenta. En otro equipo no puede reconocer la cuenta que lo compiló. */
export function requireNeutral(data, platform, home = homedir()) {
  if (home.length > 3 && ['utf8', 'utf16le'].some((encoding) => data.includes(Buffer.from(home, encoding))))
    throw Error('El motor de ' + platform + ' contiene rutas personales de esta cuenta.')
}

function regularFile(path, limit = Infinity) {
  const st = lstatSync(path)
  if (!st.isFile() || st.size > limit) throw Error('Archivo o tamaño incorrecto en ' + path)
  return path
}

export async function verifyMotor({ tag, dir, sha256, pinPath = PIN_PATH, home }) {
  if (!tag || !dir) throw Error('Se requieren la etiqueta y la carpeta de armar-release.sh.')
  const pin = readPin(regularFile(pinPath))
  if (Object.hasOwn(pin, 'localCandidate')) throw Error('No se publica desde una copia localCandidate.')
  const manifest = readFileSync(regularFile(join(dir, 'release.json'), 16384))
  // La etiqueta no identifica un motor: varias candidatas llevaron la misma. Lo identifica la huella aprobada, que llega de fuera.
  if (sha256 !== undefined && createHash('sha256').update(manifest).digest('hex') !== String(sha256).toLowerCase())
    throw Error('release.json no es el manifiesto aprobado.')
  const release = JSON.parse(manifest.toString('utf8'))
  if (release?.tag !== tag) throw Error('La etiqueta solicitada no coincide con release.json.')
  const assets = releaseAssets(release, pin)

  // armar-release.sh genera dos nombres para el mismo archivo Linux. SHA256SUMS se reconstruye
  // con la lista cerrada, sin interpretar rutas ni aceptar entradas adicionales o repetidas.
  const entries = [
    [files['darwin-arm64'], assets['darwin-arm64']],
    [files['win32-x64'], assets['win32-x64']],
    ['lazunox-motor-linux-x64.tar.gz', assets['linux-x64']],
    [files['linux-x64'], assets['linux-x64']]
  ]
  const expected = entries.map(([name, asset]) => asset.sha256 + '  ' + name + '\n').join('')
  const sums = readFileSync(regularFile(join(dir, 'SHA256SUMS'), 16384), 'utf8')
  if (sums !== expected) throw Error('SHA256SUMS difiere de la lista de armar-release.sh o de las huellas de release.json.')
  for (const [name, asset] of entries) await verifyDownload(regularFile(join(dir, name)), asset)
  for (const [platform, name] of Object.entries(files)) {
    const path = join(dir, name)
    const data = platform === 'linux-x64' ? unpackLinux(path) : unpackZip(readFileSync(path), binaryName(platform.split('-')[0]))
    requireNeutral(data, platform, home)
  }
  return { ...pin, assets }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [, , tag, dir, sha256] = process.argv
    if (!/^[0-9a-fA-F]{64}$/.test(sha256 ?? '')) throw Error('Falta la huella aprobada de release.json (SHA-256).')
    await verifyMotor({ tag, dir, sha256 })
    console.log('Motor verificado localmente: ' + tag + ', manifiesto ' + sha256.toLowerCase())
  } catch (error) {
    console.error('[verificar-motor] ' + error.message)
    process.exitCode = 1
  }
}

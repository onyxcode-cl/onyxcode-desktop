#!/usr/bin/env node
// Solo lectura, sin red. Valida la salida de armar-release.sh antes de que se invoque gh.
// node scripts/fork-motor/verificar-motor.mjs <etiqueta> <carpeta-armada>
import { lstatSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PIN_PATH, readPin, verifyDownload } from '../fetch-opencode.mjs'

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

function regularFile(path, limit = Infinity) {
  const st = lstatSync(path)
  if (!st.isFile() || st.size > limit) throw Error('Archivo o tamaño incorrecto en ' + path)
  return path
}

export async function verifyMotor({ tag, dir, pinPath = PIN_PATH }) {
  if (!tag || !dir) throw Error('Se requieren la etiqueta y la carpeta de armar-release.sh.')
  const pin = readPin(regularFile(pinPath))
  if (Object.hasOwn(pin, 'localCandidate')) throw Error('No se publica desde una copia localCandidate.')
  const release = JSON.parse(readFileSync(regularFile(join(dir, 'release.json'), 16384), 'utf8'))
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
  return { ...pin, assets }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [, , tag, dir] = process.argv
    await verifyMotor({ tag, dir })
    console.log('Motor verificado localmente: ' + tag)
  } catch (error) {
    console.error('[verificar-motor] ' + error.message)
    process.exitCode = 1
  }
}

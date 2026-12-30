#!/usr/bin/env node
// Comprueba que resources/opencode-bin/pin.json no apunta por error a un motor anterior al que necesita esta versión de la app.
// Solo lectura y sin red. Lo ejecutan `npm run package`, `npm run package:win`, las candidatas locales de Mac y Windows y scripts/release.sh.
//
//   node scripts/verificar-pin-motor.mjs [--distribucion] [--release-sha256 <huella>] [--pin <pin.json>] [--app-version X.Y.Z]
//
// Ni la versión del SDK (1.19.0) ni la etiqueta identifican un motor: varias candidatas de prueba llevaron `lazunox.42`. Lo identifica la
// huella de su release.json, que se reconstruye desde el pin y cubre la etiqueta y los tres archivos. Se coteja con una que llega de fuera:
//   - Pin de una publicación: la de scripts/fork-motor/motor-aprobado.json, que se escribe a mano tras la revisión.
//   - Ensayo con `localCandidate`: la que recibió preparar-candidata.mjs y, si se pasa, la de `--release-sha256`.
// `--distribucion` rechaza además cualquier `localCandidate`.
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { PIN_PATH, readPin } from './fetch-opencode.mjs'
import { releaseSha256 } from './fork-motor/verificar-motor.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** Lazunox 2.x necesita un motor posterior al .41 (el último que se publicó con 1.9.x). */
export const MOTOR_MINIMO = 42
const APROBADO = join(root, 'scripts/fork-motor/motor-aprobado.json')
const PLATAFORMAS = ['darwin-arm64', 'win32-x64', 'linux-x64']
/** Entrega de prueba cuyo motor de Mac contiene rutas personales. No se acepta aunque alguien apruebe su huella. */
export const HUELLAS_CON_RUTAS = Object.freeze(['b2d37ed0194d251d76a75f61dce9f081ef09a7445f4167dd01d2799022a35c7a'])
/** Archivos del .41. Se rechazan también si alguien los vuelve a subir o a armar con otra etiqueta. */
export const HUELLAS_ANTERIORES = Object.freeze([
  '531dc31ccae1057387f13ed507f7a70c205f378f1abd0787f61e1372645461e1',
  'b8936b3d6ce22ce20685e5ed3b909faea1a34fef14a45b3a1515e8c964974665',
  '4a7eb77a429087447ea581b51aea5d751abf0ae9918efc4bf611272bf206179f'
])

/**
 * Motivos por los que el pin no sirve para `appVersion` (vacío = correcto). Las versiones 1.x no cambian de regla.
 * Que el ejecutable extraído sea el del pin lo comprueba aparte `fetch-opencode.mjs`, por su huella.
 */
export function pinProblems({ appVersion, pin, aprobado, releaseSha, distribucion = false }) {
  const major = /^(\d+)\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.exec(String(appVersion))?.[1]
  if (major === undefined) return [`versión de la app no válida «${appVersion}»`]
  if (Number(major) < 2) return []
  const problems = []
  const tags = new Set()
  for (const key of PLATAFORMAS) {
    const asset = pin.assets?.[key]
    if (!asset) {
      problems.push(`falta el motor de ${key}`)
      continue
    }
    const tag = /\/releases\/download\/([^/]+)\//.exec(asset.url)?.[1] ?? ''
    const m = /^v(\d+\.\d+\.\d+)-lazunox\.(\d+)$/.exec(tag)
    tags.add(tag)
    if (!m) problems.push(`${key}: etiqueta de motor no reconocida «${tag}»`)
    else {
      if (m[1] !== pin.version) problems.push(`${key}: la etiqueta ${tag} no corresponde a la versión ${pin.version} del pin`)
      if (Number(m[2]) < MOTOR_MINIMO) problems.push(`${key}: motor antiguo ${tag} (se necesita lazunox.${MOTOR_MINIMO} o posterior)`)
    }
    if (HUELLAS_ANTERIORES.includes(asset.sha256))
      problems.push(`${key}: el archivo es el del motor lazunox.41, aunque la etiqueta diga otra cosa`)
    if (HUELLAS_CON_RUTAS.includes(asset.sha256)) problems.push(`${key}: este motor contiene rutas personales y no se puede usar`)
  }
  if (tags.size > 1) problems.push(`las plataformas mezclan motores distintos: ${[...tags].join(', ')}`)
  const local = Object.hasOwn(pin, 'localCandidate')
  if (local && distribucion) problems.push('el pin es de un ensayo local (localCandidate) y no se distribuye')
  // Con el pin ya roto, la huella solo repetiría el mismo fallo.
  if (problems.length) return problems
  let actual
  try {
    actual = releaseSha256(pin)
  } catch (error) {
    return [error.message]
  }
  if (releaseSha !== undefined && releaseSha.toLowerCase() !== actual)
    problems.push(`el pin corresponde al manifiesto ${actual}, no al indicado ${releaseSha}`)
  if (local) {
    if (pin.localCandidate?.manifestSha256 !== actual)
      problems.push(`el pin corresponde al manifiesto ${actual}, no al que se aprobó al preparar el ensayo`)
  } else if (!/^[0-9a-f]{64}$/.test(aprobado?.releaseSha256 ?? ''))
    problems.push('todavía no hay un motor aprobado en scripts/fork-motor/motor-aprobado.json')
  else if (aprobado.releaseSha256 !== actual || !tags.has(aprobado.tag))
    problems.push(`el pin corresponde al manifiesto ${actual}, no al aprobado ${aprobado.releaseSha256} (${aprobado.tag})`)
  else if (typeof aprobado.commit !== 'string' || !/^(?!0{40}$)[a-f0-9]{40}$/.test(aprobado.commit))
    problems.push('falta el commit completo revisado en scripts/fork-motor/motor-aprobado.json')
  else if (Object.keys(aprobado).some((key) => !['commit', 'tag', 'releaseSha256'].includes(key)))
    problems.push('la aprobación solo admite commit, tag y releaseSha256. No admite un informe de ensayo.')
  return problems
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const str = { type: 'string' }
    const { values } = parseArgs({ options: { pin: str, 'app-version': str, 'release-sha256': str, distribucion: { type: 'boolean' } } })
    const appVersion = values['app-version'] ?? JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
    const problems = pinProblems({
      appVersion,
      pin: readPin(resolve(values.pin ?? PIN_PATH)),
      aprobado: JSON.parse(readFileSync(APROBADO, 'utf8')),
      releaseSha: values['release-sha256'],
      distribucion: values.distribucion
    })
    if (problems.length) throw new Error(problems.join('\n - '))
    console.log(`verificar-pin-motor OK para Lazunox ${appVersion}`)
  } catch (error) {
    console.error('verificar-pin-motor FALLÓ:\n - ' + error.message)
    process.exitCode = 1
  }
}

// Comprueba que una app de Windows 2.x YA empaquetada (carpeta win-unpacked o ZIP) lleva el motor aprobado para distribuir.
// Solo lectura y sin red. Lo usan publish-update, sign-update y verify-update por medio de checkWinApp y checkWinZip.
//
// `--version` no distingue motores (el .41 y los siguientes responden 1.19.0) y el pin fija el archivo comprimido, no el ejecutable.
// La cadena es: motor-aprobado.json (lo escribe una persona) → pin.json del proyecto → lazunox-motor-windows-x64.zip → opencode.exe.
//
//   node scripts/motor-empaquetado.mjs --app-version X.Y.Z [--motor <zip>]   comprueba solo la referencia (lo usa release.sh)
//
// Por eso hace falta ese ZIP: se coteja con el pin aprobado y de él sale la huella del ejecutable. Si falta algo, no se sigue.
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { readPin } from './fetch-opencode.mjs'
import { files, unpackZip } from './fork-motor/verificar-motor.mjs'
import { needsWinMotorCheck } from './update-lib.mjs'
import { pinProblems } from './verificar-pin-motor.mjs'

const WIN = 'win32-x64'
/** Dónde se busca el archivo aprobado si no se pasa `--motor`. `dist/` está fuera de git y del paquete. */
export const MOTOR_ZIP = `dist/motor/${files[WIN]}`
const sha = (data) => createHash('sha256').update(data).digest('hex')

function assertPin(pin, aprobado, appVersion, what) {
  const problems = pinProblems({ appVersion, pin, aprobado, distribucion: true })
  if (problems.length) throw new Error(`${what} no sirve para distribuir:\n - ${problems.join('\n - ')}`)
}

/**
 * Referencia para checkWinApp y checkWinZip, o `undefined` en las versiones 1.x, que no cambian de regla.
 * Lanza si no hay motor aprobado, si el pin del proyecto es otro o si falta el ZIP del motor o no es el del pin.
 */
export function winMotorReference({ root, version, motorZip }) {
  if (!needsWinMotorCheck(version)) return undefined
  const pin = readPin(join(root, 'resources/opencode-bin/pin.json'))
  const aprobado = JSON.parse(readFileSync(join(root, 'scripts/fork-motor/motor-aprobado.json'), 'utf8'))
  assertPin(pin, aprobado, version, 'El pin del proyecto')

  const path = motorZip ?? join(root, MOTOR_ZIP)
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile())
    throw new Error(
      `Falta el motor aprobado para cotejar el ejecutable: ${path}. Copia ahí ${files[WIN]} de la entrega aprobada o usa --motor.`
    )
  const zip = readFileSync(path)
  if (zip.length !== pin.assets[WIN].size || sha(zip) !== pin.assets[WIN].sha256)
    throw new Error(`${path} no es el archivo que fija el pin aprobado.`)
  const exe = sha(unpackZip(zip, 'opencode.exe'))

  return {
    /** `read(ruta)` devuelve los bytes de un archivo de la app, o `undefined` si no está. */
    check(read) {
      const need = (rel) => {
        const data = read(rel)
        if (!data) throw new Error(`falta ${rel}: no se puede comprobar el motor de la app`)
        return data
      }
      let own
      try {
        own = JSON.parse(need('resources/wsl/pin.json').toString('utf8'))
      } catch (e) {
        if (e instanceof SyntaxError) throw new Error('el pin incluido en la app no es JSON', { cause: e })
        throw e
      }
      assertPin(own ?? {}, aprobado, version, 'El pin incluido en la app')
      // La huella aprobada no cubre la imagen de WSL: el resto del pin también debe ser el del proyecto.
      if (!isDeepStrictEqual(own, pin)) throw new Error('el pin incluido en la app no es el del proyecto')
      const same = (rel, expected) => {
        const actual = sha(need(rel))
        if (actual !== expected) throw new Error(`${rel} no es el del motor aprobado: ${actual} (esperado ${expected})`)
      }
      same('resources/opencode/opencode.exe', exe)
      same(`resources/wsl/images/${files['linux-x64']}`, pin.assets['linux-x64'].sha256)
      const rootfs = pin['wsl-rootfs']
      same(`resources/wsl/images/lazunox-rootfs-${rootfs?.version}-x64.tar.gz`, rootfs?.sha256)
      return [`motor aprobado ${aprobado.tag}: opencode.exe ${exe}, pin e imágenes de WSL coinciden`]
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const str = { type: 'string' }
    const { values } = parseArgs({ options: { 'app-version': str, motor: str } })
    const version = values['app-version']
    if (!version) throw new Error('Usa --app-version X.Y.Z.')
    const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
    const motor = winMotorReference({ root, version, motorZip: values.motor && resolve(values.motor) })
    console.log(`motor-empaquetado OK: ${motor ? 'referencia aprobada y verificada' : `Lazunox ${version} no la necesita`}`)
  } catch (e) {
    console.error(`motor-empaquetado FALLÓ: ${e.message}`)
    process.exitCode = 1
  }
}

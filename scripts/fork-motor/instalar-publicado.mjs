// El publicador ya descargó y cotejó los cuatro archivos. Preparamos una copia
// al lado del pin, sin tocar el motor actual hasta comprobar también su versión.
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { binaryName, binaryVersion, PIN_MARKER, PIN_PATH, platformKey } from '../fetch-opencode.mjs'
import { files, unpackLinux, unpackZip, verifyMotor } from './verificar-motor.mjs'
import { pinProblems } from '../verificar-pin-motor.mjs'

export async function instalarPublicado({ tag, dir, sha256, commit }) {
  const destino = dirname(PIN_PATH)
  const pinAnterior = readFileSync(PIN_PATH)
  const pin = await verifyMotor({ tag, dir, sha256 })
  const plataforma = platformKey()
  const asset = pin.assets[plataforma]
  if (!asset) throw Error('La plataforma local no está en la entrega.')
  const nombre = binaryName()
  const paquete = join(dir, files[plataforma])
  const datos = readFileSync(paquete)
  if (createHash('sha256').update(datos).digest('hex') !== asset.sha256) throw Error('Cambió el paquete descargado.')
  const temporal = mkdtempSync(join(destino, '.adoptar-'))
  let conservar = false
  try {
    const cache = plataforma === 'linux-x64' ? '.motor-cache.tar.gz' : '.motor-cache.zip'
    writeFileSync(join(temporal, cache), datos)
    const binario = join('bin', nombre)
    mkdirSync(join(temporal, 'bin'))
    const bytes = plataforma === 'linux-x64' ? unpackLinux(join(temporal, cache)) : unpackZip(datos, nombre)
    writeFileSync(join(temporal, binario), bytes, { mode: 0o755 })
    if ((await binaryVersion(join(temporal, binario))) !== pin.version) throw Error('La versión local difiere del SDK.')
    writeFileSync(join(temporal, 'bin', PIN_MARKER), asset.sha256 + '\n')
    writeFileSync(join(temporal, 'pin.json'), JSON.stringify(pin, null, 2) + '\n')

    const aprobado = JSON.parse(readFileSync(new URL('./motor-aprobado.json', import.meta.url), 'utf8'))
    const appVersion = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version
    const problemas = pinProblems({ appVersion, pin, aprobado, distribucion: true, releaseSha: sha256 })
    if (problemas.length || aprobado.commit !== commit || !readFileSync(PIN_PATH).equals(pinAnterior))
      throw Error('Cambió la aprobación o la referencia local durante la publicación.')

    const carpeta = join(destino, 'bin')
    mkdirSync(carpeta, { recursive: true })
    if (!lstatSync(carpeta).isDirectory()) throw Error('El directorio de binarios no es una carpeta regular.')
    const cambios = []
    try {
      // El pin se reemplaza al final, en una sola operación. Conserva cualquier otro archivo de bin/.
      for (const ruta of [cache, binario, join('bin', PIN_MARKER)]) {
        const actual = join(destino, ruta)
        const previo = lstatSync(actual, { throwIfNoEntry: false })
        if (previo && !previo.isFile()) throw Error('Destino no regular en ' + ruta)
        const respaldo = previo && join(temporal, 'anterior-' + cambios.length)
        if (respaldo) renameSync(actual, respaldo)
        cambios.push({ actual, respaldo })
        renameSync(join(temporal, ruta), actual)
      }
      renameSync(join(temporal, 'pin.json'), PIN_PATH)
    } catch (error) {
      const fallos = []
      for (const { actual, respaldo } of cambios.reverse()) {
        try {
          if (respaldo) renameSync(respaldo, actual)
          else rmSync(actual, { force: true })
        } catch (fallo) {
          fallos.push(fallo)
        }
      }
      if (fallos.length) {
        conservar = true
        throw new AggregateError([error, ...fallos], 'Revisa los respaldos en ' + temporal)
      }
      throw error
    }
  } finally {
    if (!conservar) {
      try {
        rmSync(temporal, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
      } catch (error) {
        // Un respaldo aún en uso no debe ocultar el fallo original ni invalidar un pin ya instalado.
        console.warn('Limpieza pendiente de ' + temporal + ' (' + (error.code ?? 'error de disco') + ').')
      }
    }
  }
}

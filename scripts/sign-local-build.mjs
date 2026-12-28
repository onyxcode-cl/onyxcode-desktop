// Uso local en macOS. La identidad de desarrollo no participa en el instalador ni en la publicación.
// --init es explícito. Una compilación normal nunca crea, sustituye o cambia la confianza de una clave.
import { spawnSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { mkdtempSync, realpathSync, renameSync, rmSync, existsSync, lstatSync } from 'node:fs'
import { dirname, join, resolve, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import common from '../build/sign-common.js'
import { parseCodesignInfo } from './verify-signed.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const name = 'Lazunox Development Local'
const security = '/usr/bin/security'
const codesign = '/usr/bin/codesign'
const openssl = '/usr/bin/openssl'

function command(program, args, input) {
  const result = spawnSync(program, args, { input, timeout: program === codesign ? 300_000 : 90_000, stdio: ['pipe', 'pipe', 'pipe'] })
  if (result.status !== 0) {
    // No imprimir argumentos, buffers o datos del llavero al fallar la importación.
    if (result.error?.code === 'ETIMEDOUT') throw new Error('Tiempo agotado. Comprueba si el llavero está esperando autorización.')
    const message = program === codesign ? ': ' + result.stderr?.toString().slice(-480) : ''
    throw new Error('Falló ' + program + ' (' + (result.status ?? 'sin respuesta') + ')' + message)
  }
  // codesign -d escribe los datos de la firma en stderr incluso cuando tiene éxito.
  return program === codesign ? result.stderr : result.stdout
}

export function localIdentity(list) {
  const ids = new Set()
  for (const row of list.split('\n')) {
    const match = /^\s*\d+\)\s+([a-f0-9]{40})\s+"([^"]+)"/i.exec(row)
    if (match && match[2] === name) ids.add(match[1].toUpperCase())
  }
  if (ids.size > 1) throw new Error('Hay más de una identidad local. Comprueba las huellas en Acceso a Llaveros.')
  return [...ids][0]
}
const lookup = () => localIdentity(command(security, ['find-identity', '-p', 'codesigning']).toString())

function initialize() {
  if (lookup()) throw new Error('La identidad local ya existe. Se conserva la clave actual.')
  const key = command(openssl, ['genrsa', '3072'])
  let input
  try {
    const cert = command(
      openssl,
      [
        'req',
        '-x509',
        '-new',
        '-sha256',
        '-days',
        '3650',
        '-key',
        '/dev/stdin',
        '-subj',
        '/CN=' + name,
        '-addext',
        'basicConstraints=critical,CA:FALSE',
        '-addext',
        'keyUsage=critical,digitalSignature',
        '-addext',
        'extendedKeyUsage=critical,codeSigning'
      ],
      key
    )
    const fingerprint = new X509Certificate(cert).fingerprint.replaceAll(':', '')
    // Sin archivos de claves ni contraseñas en argumentos. Se autoriza a codesign como herramienta de firma. El llavero puede pedir confirmación.
    input = Buffer.concat([key, cert])
    command(security, ['import', '/dev/stdin', '-f', 'pemseq', '-x', '-T', codesign], input)
    if (lookup() !== fingerprint) throw new Error('No se pudo confirmar la identidad recién importada. Revisa el llavero.')
    console.log('Identidad local creada y verificada. No se cambió la política de confianza.')
  } finally {
    key.fill(0)
    input?.fill(0)
  }
}

export function validateStage(rel) {
  if (!/^dist(?:-[a-z0-9-]+)?\/mac-(?:arm64|x64|universal)\/Lazunox\.app$/.test(rel))
    throw new Error('Solo se firman paquetes de Lazunox en dist dentro del proyecto.')
}

const installed = '/Applications/Lazunox.app'
const usage = 'Uso: node scripts/sign-local-build.mjs --init | <app> [--baseline <app anterior> | --migrate-adhoc]'

export function localBaseline(options, { app, identifier, identity }, { stat = lstatSync, realpath = realpathSync, run = command } = {}) {
  const migrate = options.length === 1 && options[0] === '--migrate-adhoc'
  const explicit = options.length === 2 && options[0] === '--baseline' && options[1] && !options[1].startsWith('-')
  if (options.length && !migrate && !explicit) throw new Error(usage)
  // Solo la ausencia real de una instalación permite empezar sin una referencia.
  if (!explicit && !stat(installed, { throwIfNoEntry: false })) {
    if (migrate) throw new Error('No hay una instalación ad hoc que migrar.')
    return []
  }
  const baseline = realpath(explicit ? options[1] : installed)
  if (baseline === app) throw new Error('El paquete de referencia debe ser distinto.')
  const verify = (rule) => run(codesign, ['--verify', '--strict', '--deep', '-R=' + rule, baseline])
  const info = parseCodesignInfo(run(codesign, ['-dvv', baseline]).toString())
  if (info.adhoc && !info.team && !info.authorities.length) {
    verify(identifier)
    if (!migrate)
      throw new Error(
        'La referencia usa firma ad hoc. Para migrar la instalada, ejecuta npm run package:mac:local -- --sha256 HUELLA --migrate-adhoc.'
      )
    return []
  }
  if (migrate) throw new Error('Solo se permite migrar una instalación ad hoc. Conserva la identidad existente.')
  try {
    verify(identifier + ' and certificate leaf = H"' + identity + '"')
  } catch (cause) {
    throw new Error('La firma de referencia no es válida o usa otra identidad. No reemplaces la app instalada.', { cause })
  }
  return ['--baseline', baseline]
}

function sign(appPath, options) {
  const app = realpathSync(appPath)
  validateStage(relative(realpathSync(root), app))
  const identity = lookup()
  if (!identity) throw new Error('Falta la identidad local. Puedes crearla una vez con --init.')
  const ids = common.readIds(root)
  const identifier = 'identifier "' + ids.appId + '"'
  command(codesign, ['--verify', '--strict', '--deep', '-R=' + identifier, app])
  const args = localBaseline(options, { app, identifier, identity })
  // Un aviso del llavero cancelado puede dejar binarios parcialmente firmados. Trabajar en una copia.
  const tmp = mkdtempSync(join(dirname(app), '.firma-local-'))
  const copy = join(tmp, 'Lazunox.app')
  const prior = join(tmp, 'anterior.app')
  try {
    command('/usr/bin/ditto', [app, copy])
    command(codesign, ['--force', '--deep', '--sign', identity, copy])
    common.resignBundle({ appPath: copy, identity, ids, mode: 'self', run: command })
    const check = spawnSync(process.execPath, [join(root, 'scripts/verify-signed.mjs'), '--expect', 'self', '--app', copy, ...args], {
      stdio: 'inherit',
      timeout: 90000
    })
    if (check.status !== 0) throw new Error('No se confirmó la firma de este paquete. No instalar.')
    renameSync(app, prior)
    try {
      renameSync(copy, app)
    } catch (error) {
      renameSync(prior, app)
      throw error
    }
  } finally {
    if (existsSync(app)) rmSync(tmp, { force: true, recursive: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  if (process.platform !== 'darwin') throw new Error('Este flujo es exclusivo de macOS.')
  if (args.length === 1 && args[0] === '--init') initialize()
  else if (args[0] && !args[0].startsWith('-')) sign(args[0], args.slice(1))
  else throw new Error(usage)
}

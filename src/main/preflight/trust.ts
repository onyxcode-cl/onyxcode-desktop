/**
 * «Confiar en la firma de Lazunox» (solo macOS). Lazunox se firma con el certificado autofirmado «Lazunox Local Signing»; mientras macOS no lo
 * considere confiable para firma de código, no reconoce los permisos (Accesibilidad, Grabación de pantalla…) tras reiniciar ni entre
 * actualizaciones. Este módulo:
 *  - decide si la pieza se ofrece: solo en macOS, con el certificado público empaquetado válido (huella fijada, sin llave privada) y SOLO si
 *    la app que corre está firmada con ESE certificado (`codesign -dr -`); en una build de desarrollo, ad-hoc o con otra firma NO aparece;
 *  - lee el estado SIN pedir contraseña (exporta los ajustes de confianza del usuario, solo lectura, y busca la huella);
 *  - confía con `security add-trusted-cert -r trustRoot -p codeSign <cert>` en el dominio de USUARIO (sin `-d`, sin sudo, sin shell; macOS
 *    muestra su propio aviso de contraseña) y lo quita con `security remove-trusted-cert <cert>`.
 * Nunca toca el llavero del sistema ni sube privilegios. Todo se inyecta (`TrustDeps`) para probarlo sin tocar el llavero real.
 */
import { createHash } from 'node:crypto'

/** Huella SHA-1 del certificado público de firma, la misma que fija `scripts/install/install.sh` (PINNED_CERT_SHA1). */
export const PINNED_CERT_SHA1 = '8446c25f2c710d66701c262f048390d8f6edba31'

export const SECURITY_BIN = '/usr/bin/security'
export const CODESIGN_BIN = '/usr/bin/codesign'
export const PLUTIL_BIN = '/usr/bin/plutil'

/** Cuánto se espera al aviso de contraseña de macOS (la persona puede tardar). */
export const TRUST_PROMPT_TIMEOUT_MS = 5 * 60_000

export interface RunResult {
  code: number
  stdout: string
  stderr: string
}

export interface TrustDeps {
  platform: string
  /** `process.execPath` de la app que corre. */
  execPath: string
  /** Ruta ABSOLUTA del certificado público empaquetado, o `null` si no está. */
  certPath: string | null
  /** `execFile` sin shell: archivo + argumentos. No lanza: devuelve el código de salida. */
  run: (file: string, args: readonly string[], timeoutMs?: number) => Promise<RunResult>
  readFile: (path: string) => Promise<string>
  /** Espera entre relecturas (por defecto `setTimeout`); se inyecta en pruebas. */
  sleep?: (ms: number) => Promise<void>
  /** Archivo temporal único donde exportar los ajustes de confianza (y su borrado). */
  tempFile: () => Promise<{ path: string; cleanup: () => Promise<void> }>
}

export type TrustRead = 'trusted' | 'untrusted' | 'external' | 'custom' | 'denied' | 'unknown'
export type TrustState = 'hidden' | TrustRead

/** DER del certificado, o `null` si el archivo no es un único certificado público (p. ej. trae una llave privada). */
export function certDer(pem: string): Buffer | null {
  if (/PRIVATE KEY/.test(pem)) return null
  const blocks = [...pem.matchAll(/-----BEGIN CERTIFICATE-----([\s\S]*?)-----END CERTIFICATE-----/g)]
  if (blocks.length !== 1) return null
  const b64 = blocks[0][1].replace(/\s+/g, '')
  return /^[A-Za-z0-9+/=]+$/.test(b64) && b64.length > 0 ? Buffer.from(b64, 'base64') : null
}

export function certSha1(pem: string): string | null {
  const der = certDer(pem)
  return der ? createHash('sha1').update(der).digest('hex') : null
}

/** `/…/Lazunox.app/Contents/MacOS/Lazunox` → `/…/Lazunox.app`; `null` si no corre dentro de un `.app`. */
export function appBundleOf(execPath: string): string | null {
  const m = /^(.*?\.app)(?:\/|$)/.exec(execPath)
  return m ? m[1] : null
}

/** ¿La salida de `codesign -dr -` dice que la hoja es el certificado fijado? */
export function leafIsPinned(out: string): boolean {
  const m = /certificate leaf\s*=\s*H"([0-9a-fA-F]{40})"/.exec(out)
  return m !== null && m[1].toLowerCase() === PINNED_CERT_SHA1
}

/** ¿Hay un certificado empaquetado, válido y con la huella fijada? (`null` = no) */
export async function packagedCertOk(d: Pick<TrustDeps, 'certPath' | 'readFile'>): Promise<boolean> {
  if (!d.certPath) return false
  try {
    return certSha1(await d.readFile(d.certPath)) === PINNED_CERT_SHA1
  } catch {
    return false
  }
}

/** ¿La app que corre está firmada con el certificado fijado? */
export async function runningAppSignedWithPinned(d: Pick<TrustDeps, 'execPath' | 'run'>): Promise<boolean> {
  const bundle = appBundleOf(d.execPath)
  if (!bundle) return false
  const r = await d.run(CODESIGN_BIN, ['-dr', '-', bundle]).catch(() => null)
  if (!r || r.code !== 0 || !leafIsPinned(`${r.stdout}\n${r.stderr}`)) return false
  // El requisito declarado no demuestra que la firma real sea válida y corresponda a esa hoja.
  const verified = await d
    .run(CODESIGN_BIN, ['--verify', '--strict', `-R=certificate leaf = H"${PINNED_CERT_SHA1}"`, bundle])
    .catch(() => null)
  return verified?.code === 0
}

/** Valor de un plist en XML (solo lo que hace falta: sin `<data>` ni fechas útiles, que aquí no se leen). */
export type PlistValue = string | number | boolean | null | PlistValue[] | { [key: string]: PlistValue }

/**
 * Lector mínimo y estricto de plist XML (`plutil -convert xml1`): dict, array, string, integer, real, true, false, data y date. Lanza si el
 * documento está roto. `plutil -convert json` NO sirve: los ajustes de confianza traen `<data>` y fechas que JSON no representa.
 */
export function parsePlistXml(xml: string): PlistValue {
  const body = xml
    .replace(/<\?xml[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[\s\S]*?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
  const tokens = [...body.matchAll(/<(\/?)([A-Za-z]+)(?:\s+[^>]*?)?(\/?)>|([^<]+)/g)]
  let i = 0
  const unescape = (t: string): string =>
    t
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, '&')
  const next = (): RegExpMatchArray | undefined => {
    while (i < tokens.length) {
      const t = tokens[i++]
      if (t[4] !== undefined && t[4].trim() === '') continue
      return t
    }
    return undefined
  }
  const text = (name: string): string => {
    let out = ''
    for (;;) {
      const t = tokens[i++]
      if (!t) throw new Error(`plist: falta </${name}>`)
      if (t[4] !== undefined) out += t[4]
      else if (t[1] === '/' && t[2] === name) return unescape(out).trim()
      else throw new Error(`plist: contenido inesperado en <${name}>`)
    }
  }
  const value = (open: RegExpMatchArray | undefined): PlistValue => {
    if (!open || open[4] !== undefined || open[1] === '/') throw new Error('plist: se esperaba un valor')
    const name = open[2]
    const selfClosed = open[3] === '/'
    switch (name) {
      case 'true':
        return true
      case 'false':
        return false
      case 'string':
        return selfClosed ? '' : text(name)
      case 'data':
      case 'date':
        if (!selfClosed) text(name)
        return null
      case 'integer':
      case 'real': {
        const n = Number(text(name))
        if (Number.isNaN(n)) throw new Error('plist: número inválido')
        return n
      }
      case 'array': {
        const arr: PlistValue[] = []
        if (selfClosed) return arr
        for (;;) {
          const t = next()
          if (!t) throw new Error('plist: falta </array>')
          if (t[1] === '/' && t[2] === 'array') return arr
          arr.push(value(t))
        }
      }
      case 'dict': {
        const obj: { [key: string]: PlistValue } = {}
        if (selfClosed) return obj
        for (;;) {
          const k = next()
          if (!k) throw new Error('plist: falta </dict>')
          if (k[1] === '/' && k[2] === 'dict') return obj
          if (k[1] === '/' || k[2] !== 'key' || k[4] !== undefined) throw new Error('plist: se esperaba <key>')
          const key = text('key')
          obj[key] = value(next())
        }
      }
      default:
        throw new Error(`plist: etiqueta desconocida <${name}>`)
    }
  }
  const root = next()
  if (!root || root[2] !== 'plist') throw new Error('plist: no es un plist')
  const v = value(next())
  const end = next()
  if (!end || end[1] !== '/' || end[2] !== 'plist') throw new Error('plist: falta </plist>')
  return v
}

const asObj = (v: PlistValue | undefined): { [key: string]: PlistValue } | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? v : null

// SecTrustSettings.h. El certificado fijado es autofirmado (TrustRoot). TrustAsRoot (2) es solo para certificados no raíz.
const TRUST_ROOT = 1
const DENY = 3
const CODE_KEYS = new Set(['kSecTrustSettingsPolicyName', 'kSecTrustSettingsPolicy', 'kSecTrustSettingsResult'])

/** Eliminar la confianza afecta a la entrada entera. Solo se puede retirar aquí una regla exclusiva de firma de código. */
function classifyTrust(plist: PlistValue): TrustRead {
  const list = asObj(asObj(plist)?.trustList)
  if (!list) return 'unknown'
  const matches = Object.keys(list).filter((key) => key.toLowerCase() === PINNED_CERT_SHA1)
  if (!matches.length) return 'untrusted'
  if (matches.length !== 1) return 'unknown'
  const settings = asObj(list[matches[0]])?.trustSettings
  if (!Array.isArray(settings)) return 'unknown'
  // Un array vacío da confianza global a esta raíz. Es distinto de no tener entrada.
  if (settings.length === 0) return 'external'
  let grant: TrustRead = 'custom'
  for (const item of settings) {
    const st = asObj(item)
    if (!st) return 'unknown'
    const policy = st.kSecTrustSettingsPolicyName
    if (typeof policy === 'string' && policy !== 'CodeSigning') continue
    if (st.kSecTrustSettingsResult === DENY) return 'denied'
    if (st.kSecTrustSettingsResult !== undefined && st.kSecTrustSettingsResult !== TRUST_ROOT) continue
    // Una excepción por aplicación, uso o política opaca no acredita confianza general para la firma.
    if (Object.keys(st).some((k) => !CODE_KEYS.has(k))) continue
    if (policy === 'CodeSigning') grant = settings.length === 1 ? 'trusted' : 'external'
    else if (!('kSecTrustSettingsPolicy' in st) && policy === undefined) grant = 'external'
  }
  return grant
}

export function isTrustedIn(plist: unknown): boolean {
  const state = classifyTrust(plist as PlistValue)
  return state === 'trusted' || state === 'external'
}

export async function readTrust(d: Pick<TrustDeps, 'run' | 'tempFile'>): Promise<TrustRead> {
  const tmp = await d.tempFile().catch(() => null)
  if (!tmp) return 'unknown'
  try {
    const exp = await d.run(SECURITY_BIN, ['trust-settings-export', tmp.path])
    if (exp.code !== 0) return /no trust settings/i.test(`${exp.stderr}\n${exp.stdout}`) ? 'untrusted' : 'unknown'
    const conv = await d.run(PLUTIL_BIN, ['-convert', 'xml1', '-o', '-', '--', tmp.path])
    if (conv.code !== 0) return 'unknown'
    return classifyTrust(parsePlistXml(conv.stdout))
  } catch {
    return 'unknown'
  } finally {
    await tmp.cleanup().catch(() => undefined)
  }
}

/** `hidden` si la pieza no corresponde (no macOS, sin certificado válido o la app no está firmada con él). */
export async function trustState(d: TrustDeps): Promise<TrustState> {
  if (d.platform !== 'darwin') return 'hidden'
  if (!(await packagedCertOk(d))) return 'hidden'
  if (!(await runningAppSignedWithPinned(d))) return 'hidden'
  return readTrust(d)
}

export interface TrustOutcome {
  ok: boolean
  /** macOS aceptó el comando (código 0) pero no se pudo releer el estado para confirmarlo. */
  unverified?: boolean
  /** `cancelled`: la persona canceló el aviso de macOS (no es un error). `failed`: macOS lo rechazó. `unavailable`: la pieza no corresponde. */
  error?: 'cancelled' | 'failed' | 'unavailable'
  message?: string
}

const CANCELLED = /cancel|-60006|-60007|user interaction|errAuthorizationCanceled/i

/** Argumentos EXACTOS (sin shell): dominio de usuario (sin `-d`), raíz de confianza, solo para firma de código. */
export function addTrustArgs(certPath: string): string[] {
  return ['add-trusted-cert', '-r', 'trustRoot', '-p', 'codeSign', certPath]
}
export function removeTrustArgs(certPath: string): string[] {
  return ['remove-trusted-cert', certPath]
}

async function changeTrust(d: TrustDeps, args: (cert: string) => string[], expect: TrustRead): Promise<TrustOutcome> {
  const state = await trustState(d)
  if (state === expect || (state === 'external' && expect === 'trusted')) return { ok: true }
  if ((state !== 'trusted' && state !== 'untrusted') || !d.certPath) return { ok: false, error: 'unavailable' }
  const r = await d
    .run(SECURITY_BIN, args(d.certPath), TRUST_PROMPT_TIMEOUT_MS)
    .catch((): RunResult => ({ code: 1, stdout: '', stderr: 'no se pudo ejecutar security' }))
  if (r.code !== 0) {
    const text = `${r.stderr}\n${r.stdout}`.trim()
    return CANCELLED.test(text) ? { ok: false, error: 'cancelled' } : { ok: false, error: 'failed', message: text.slice(0, 500) }
  }
  // macOS puede tardar en reflejar el cambio. El código de salida no basta para mostrar «Listo».
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((res) => setTimeout(res, ms)))
  let read: TrustRead = 'unknown'
  for (let i = 0; i < 3; i++) {
    read = await readTrust(d)
    if (read === expect) return { ok: true }
    if (i < 2) await sleep(300)
  }
  return read === 'unknown'
    ? { ok: false, error: 'failed', unverified: true, message: 'macOS aceptó el cambio pero no se pudo comprobar' }
    : { ok: false, error: 'failed', message: 'macOS no aplicó el cambio' }
}

/** Confía en la firma (macOS pide su contraseña una vez). Si ya confía, no hace nada. */
export async function trustCertificate(d: TrustDeps): Promise<TrustOutcome> {
  return changeTrust(d, addTrustArgs, 'trusted')
}

/** Quita la confianza (botón de Ajustes). */
export async function untrustCertificate(d: TrustDeps): Promise<TrustOutcome> {
  return changeTrust(d, removeTrustArgs, 'untrusted')
}

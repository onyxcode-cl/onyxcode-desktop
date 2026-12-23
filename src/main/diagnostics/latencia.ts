/**
 * Medición de latencia optativa y local (ver `src/shared/latencia.ts`). Una línea JSON por hito en el archivo que indique
 * `LAZUNOX_MEDIR_LATENCIA`; sin esa variable no se crea nada y cada llamada es una comparación con `null`.
 *
 * - Nunca escribe texto libre: `sanear` copia solo campos conocidos y cada uno pasa por una lista cerrada o un número acotado.
 * - Las sesiones y los turnos salen como contadores de este proceso; `proceso` es aleatorio y solo separa un arranque de otro.
 * - No usa la red, no borra ni rota: al llegar al tope escribe `tope` y deja de anotar. Nunca lanza.
 */
import { randomBytes } from 'node:crypto'
import { appendFileSync, closeSync, lstatSync, openSync, readSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { HITOS_VENTANA, HITOS_VIDEO, LATENCIA_ARG, MODOS_LATENCIA, type MarcaLatencia, type ModoLatencia } from '@shared/latencia'
import { SANDBOX_PROVIDER_IDS } from '@shared/sandbox-providers'

const HITOS: ReadonlySet<unknown> = new Set([...HITOS_VENTANA, ...HITOS_VIDEO])
/** Proveedores del catálogo público más los que no usan clave propia. Uno puesto por la persona sale como `otro`. */
const PROVEEDORES: ReadonlySet<unknown> = new Set([
  ...SANDBOX_PROVIDER_IDS,
  'amazon-bedrock',
  'azure',
  'cloudflare-workers-ai',
  'github-copilot',
  'google-vertex',
  'google-vertex-anthropic'
])
const VARIANTES: ReadonlySet<unknown> = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'thinking'])
const DIA = 86_400_000
/** Prefijo de toda línea: también sirve para no añadir a un archivo que no es una medición. */
const CABECERA = '{"v":1,'

const entero = (v: unknown, max: number): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? Math.round(v) : undefined

/** Un id de modelo público, o `otro`: ni rutas, ni claves, ni nombres de cuenta (ajustes finos, ARN, despliegues). */
export function modeloPublico(v: unknown): string {
  if (typeof v !== 'string' || !/^[a-z0-9][a-z0-9._:/@+-]{0,79}$/i.test(v)) return 'otro'
  const privado =
    /^(?:ft|arn):|:ft-|:\/|\/\/|\.\.|@.*\.[a-z]+$|\.(?:gguf|bin|safetensors|onnx|pt)$/i.test(v) ||
    /^(?:users|home|private|var|tmp|mnt|opt|volumes)\//i.test(v) ||
    /(?:^|\/)accounts\/(?!fireworks\/)/i.test(v) ||
    /(?:^|[^a-z])(?:(?:sk|pk|rk|key|token|xox[abpr]|glpat)[-_]|gh[pousr]_|akia|aiza|eyj)[a-z0-9_-]{8,}/i.test(v) ||
    /\d{9,}|[a-z0-9]{28,}/i.test(v) ||
    v.split('/').length > 4
  return privado ? 'otro' : v
}

export interface MedidorOptions {
  archivo: string
  now?: () => number
  maxBytes?: number
}

export class MedidorLatencia {
  private readonly now: () => number
  private readonly maxBytes: number
  private readonly proceso = randomBytes(3).toString('hex')
  private readonly sesiones = new Map<string, { n: number; modo?: ModoLatencia; turno?: number }>()
  private readonly turnos = new Map<string, number>()
  private bytes: number
  private lleno = false

  constructor(private readonly o: MedidorOptions) {
    this.now = o.now ?? Date.now
    this.maxBytes = o.maxBytes ?? 5 * 1024 * 1024
    this.bytes = lstatSync(o.archivo, { throwIfNoEntry: false })?.size ?? 0
  }

  registrar(marca: MarcaLatencia): void {
    if (this.lleno) return
    try {
      const limpia = this.sanear(marca)
      if (!limpia) return
      const linea = `${CABECERA}${JSON.stringify(limpia).slice(1)}\n`
      if (this.bytes + linea.length > this.maxBytes) {
        this.lleno = true
        this.escribir(`${CABECERA}${JSON.stringify({ proceso: this.proceso, t: this.now(), hito: 'tope' }).slice(1)}\n`)
        return
      }
      this.escribir(linea)
    } catch {
      /* medir nunca debe romper la app */
    }
  }

  private escribir(linea: string): void {
    appendFileSync(this.o.archivo, linea, { encoding: 'utf8', mode: 0o600 })
    this.bytes += linea.length
  }

  /** Copia SOLO los campos conocidos y ya comprobados. Lo que no encaja se omite; sin hito u hora válidos no hay línea. */
  private sanear(marca: MarcaLatencia): Record<string, string | number | boolean> | null {
    const m = marca as unknown as Record<string, unknown>
    const t = m.t
    if (!HITOS.has(m.hito) || typeof t !== 'number' || !(Math.abs(t - this.now()) < DIA)) return null
    const out: Record<string, string | number | boolean> = { proceso: this.proceso, t: Math.round(t), hito: m.hito as string }
    let modo = MODOS_LATENCIA.find((x) => x === m.modo)
    if (typeof m.sesion === 'string' && m.sesion) {
      let s = this.sesiones.get(m.sesion)
      if (!s) this.sesiones.set(m.sesion, (s = { n: this.sesiones.size + 1 }))
      if (typeof m.turno === 'number') {
        const clave = `${s.n}|${m.turno}`
        if (!this.turnos.has(clave)) this.turnos.set(clave, this.turnos.size + 1)
        s.turno = this.turnos.get(clave)
        s.modo = modo ?? s.modo
      }
      // El video llega de main sin turno: hereda el último de su sesión, si la ventana lo anunció.
      modo ??= s.modo
      out.sesion = s.n
      if (s.turno !== undefined) out.turno = s.turno
    }
    if (modo) out.modo = modo
    const n = entero(m.n, 10_000)
    if (n !== undefined) out.n = n
    const ms = entero(m.ms, DIA)
    if (ms !== undefined) out.ms = ms
    if (typeof m.aceptado === 'boolean') out.aceptado = m.aceptado
    if (m.operacion === 'cuadros' || m.operacion === 'render') out.operacion = m.operacion
    if (m.proveedor !== undefined) {
      const conocido = PROVEEDORES.has(m.proveedor)
      out.proveedor = conocido ? (m.proveedor as string) : 'otro'
      if (m.modelo !== undefined) out.modelo = conocido ? modeloPublico(m.modelo) : 'otro'
    }
    if (m.variante !== undefined) out.variante = VARIANTES.has(m.variante) ? (m.variante as string) : 'otra'
    return out
  }
}

/** El archivo sirve si es nuevo, está vacío o ya es una medición. Nunca se añade a un archivo ajeno ni a través de un enlace. */
function archivoValido(archivo: string): boolean {
  if (!isAbsolute(archivo) || !archivo.endsWith('.jsonl')) return false
  const st = lstatSync(archivo, { throwIfNoEntry: false })
  if (!st) return true
  if (!st.isFile()) return false
  if (st.size === 0) return true
  const inicio = Buffer.alloc(CABECERA.length)
  const fd = openSync(archivo, 'r')
  try {
    readSync(fd, inicio, 0, inicio.length, 0)
  } finally {
    closeSync(fd)
  }
  return inicio.toString('utf8') === CABECERA
}

let medidor: MedidorLatencia | null = null

/** Se llama una vez al arrancar. Sin la variable (o con una ruta que no sirve) la medición queda apagada. */
export function initLatencia(archivo = process.env.LAZUNOX_MEDIR_LATENCIA): boolean {
  medidor = null
  if (!archivo) return false
  try {
    if (archivoValido(archivo)) medidor = new MedidorLatencia({ archivo })
  } catch {
    /* apagada */
  }
  if (!medidor) console.warn('[latencia] LAZUNOX_MEDIR_LATENCIA no sirve: usa una ruta absoluta .jsonl nueva o de otra medición.')
  return medidor !== null
}

/** Argumento para el preload de la ventana principal; vacío si no se mide. */
export const latenciaArgs = (): string[] => (medidor ? [LATENCIA_ARG] : [])

export function medirLatencia(marca: MarcaLatencia): void {
  medidor?.registrar(marca)
}

/** Final (epoch ms) de cada fase, según el propio proceso de render. Solo llega si se pidió con `medir`. */
export interface FasesRender {
  navegador?: number
  revision?: number
  codificacion?: number
  verificacion?: number
}

export interface MedidaVideo {
  /** Todo listo: se lanza el proceso de render. */
  lanzar(modo: ModoLatencia, sesion: string | null): void
  fases(f: FasesRender | undefined): void
  publicado(): void
  /** Siempre al terminar: sin `publicado` cuenta como llamada sin entrega. */
  cerrar(): void
}

/** Mide una llamada de video, o `undefined` si la medición está apagada. */
export function medirVideo(operacion: 'cuadros' | 'render'): MedidaVideo | undefined {
  if (!medidor) return undefined
  const inicio = Date.now()
  let previo = inicio
  let listo = false
  let de: { modo?: ModoLatencia; sesion?: string } = {}
  const tramo = (hito: Extract<MarcaLatencia, { ms: number }>['hito'], t: number, desde: number): void =>
    medirLatencia({ hito, t, ms: t - desde, operacion, ...de })
  return {
    lanzar(modo, sesion) {
      de = { modo, ...(sesion ? { sesion } : {}) }
      previo = Date.now()
      tramo('video_preparacion', previo, inicio)
    },
    fases(f) {
      for (const fase of ['navegador', 'revision', 'codificacion', 'verificacion'] as const) {
        const t = f?.[fase]
        if (typeof t !== 'number' || !(t >= previo)) continue
        tramo(`video_${fase}`, t, previo)
        previo = t
      }
    },
    publicado() {
      listo = true
      tramo(operacion === 'render' ? 'video_mp4' : 'video_previsualizacion', Date.now(), inicio)
    },
    cerrar() {
      if (!listo) tramo('video_sin_entrega', Date.now(), inicio)
    }
  }
}

/**
 * Avisos que deja el motor en los metadatos de las partes, dichos en lenguaje llano para la persona (P6 de la 1.8.9).
 *
 *  - Comandos en segundo plano (motor publicado): `metadata.running === true` + `metadata.shellId` en la parte `bash`.
 *  - Modelo de respaldo (`lazunox_respaldo`, lazunox.15; paquete B6): «El modelo X no respondió; este turno se hizo con Y».
 *  - Reintentos anotados y cambio de modelo (motor aún sin publicar, `lazunox_reintento` / `lazunox_cambio_modelo`): hoy no llegan;
 *    cuando lleguen ya se pintan. Todo lo que viene del motor es dato no confiable: se valida la forma y se recortan los textos.
 *
 * Puro (sin React) para poder probarlo con partes de ejemplo.
 */
import { t, type MsgKey } from './i18n'

type Meta = Record<string, unknown>

const asMeta = (v: unknown): Meta => (v && typeof v === 'object' ? (v as Meta) : {})

/** ¿Esta parte es un comando lanzado en segundo plano que sigue funcionando? */
export function isBackgroundShell(part: { tool?: string; state?: { status?: string; metadata?: unknown } }): boolean {
  if (part.tool !== 'bash' && part.tool !== 'shell') return false
  const meta = asMeta(part.state?.metadata)
  return meta.running === true && typeof meta.shellId === 'string' && meta.shellId.length > 0
}

/** Cuántos comandos siguen en segundo plano en estos mensajes (cada `shellId` cuenta una vez, aunque se haya consultado varias veces). */
export function liveShellCount(messages: ReadonlyArray<{ parts: ReadonlyArray<unknown> }> | undefined): number {
  if (!messages) return 0
  const live = new Set<string>()
  const ended = new Set<string>()
  for (const m of messages)
    for (const raw of m.parts) {
      const p = raw as { type?: string; tool?: string; state?: { status?: string; metadata?: unknown } }
      if (p.type !== 'tool') continue
      const meta = asMeta(p.state?.metadata)
      const id = typeof meta.shellId === 'string' ? meta.shellId : ''
      if (!id) continue
      // `shell_wait` y el propio `bash` repiten el `shellId`: la última lectura manda.
      if (meta.running === true) {
        live.add(id)
        ended.delete(id)
      } else {
        ended.add(id)
        live.delete(id)
      }
    }
  return live.size
}

const CAUSE: Record<string, MsgKey> = {
  cuota: 'engine.retry.cause.cuota',
  limite: 'engine.retry.cause.limite',
  sobrecarga: 'engine.retry.cause.sobrecarga',
  red: 'engine.retry.cause.red'
}

function modelName(ref: unknown): string {
  const o = asMeta(ref)
  const id = typeof o.modelID === 'string' ? o.modelID : ''
  return id.replace(/\s+/g, ' ').trim().slice(0, 60)
}

/** `proveedor/modelo` del motor, recortado y sin saltos; el proveedor solo se nombra si cambió (`de` y `a` son de servicios distintos). */
function fallbackRef(ref: unknown, otherSide: unknown): string {
  const clean = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 100) : '')
  const full = clean(ref)
  const i = full.indexOf('/')
  if (i <= 0 || i === full.length - 1) return full
  const other = clean(otherSide)
  return other.startsWith(full.slice(0, i + 1)) ? full.slice(i + 1) : full
}

/** Texto llano de una parte-anotación del motor (reintento o cambio de modelo), o `null` si la parte no es una. */
export function engineNote(part: { type: string; metadata?: unknown }): string | null {
  if (part.type !== 'text') return null
  const meta = asMeta(part.metadata)

  const rawRetry = meta.lazunox_reintento
  if (rawRetry !== undefined) {
    let o: Meta = {}
    try {
      o = asMeta(typeof rawRetry === 'string' ? JSON.parse(rawRetry) : rawRetry)
    } catch {
      return null
    }
    if (typeof o.attempt !== 'number') return null
    const cause = t(CAUSE[typeof o.cause === 'string' ? o.cause : ''] ?? 'engine.retry.cause.otro')
    const seconds = typeof o.waitMs === 'number' && o.waitMs > 0 ? Math.max(1, Math.round(o.waitMs / 1000)) : 0
    return t(seconds ? 'engine.retry.wait' : 'engine.retry.nowait', {
      attempt: o.attempt,
      max: typeof o.max === 'number' ? o.max : o.attempt,
      cause,
      seconds
    })
  }

  // Modelo de respaldo (lazunox.15): el modelo gratuito se quedó sin cuota (o sin servicio) y este turno se hizo con otro.
  const fallback = meta.lazunox_respaldo
  if (fallback !== undefined) {
    const o = asMeta(fallback)
    const from = fallbackRef(o.de, o.a)
    const to = fallbackRef(o.a, o.de)
    if (!from || !to) return null
    return t('engine.respaldo.note', { from, to })
  }

  const change = meta.lazunox_cambio_modelo
  if (change !== undefined) {
    const o = asMeta(change)
    const from = modelName(o.anterior)
    const to = modelName(o.nuevo)
    if (!from || !to) return null
    const why = o.motivo === 'compactacion-fallida' ? 'engine.model.why.compact' : 'engine.model.why.other'
    return t('engine.model.notApplied', { to, from, why: t(why) })
  }
  return null
}

/**
 * Resumen de emergencia (motor lazunox, `compaction.ts`): si el modelo no devolvió ningún resumen, el motor guarda uno determinista y
 * marca su parte de texto con `metadata.lazunox_resumen = "degradado"`. A diferencia de las demás notas, el texto del resumen SE SIGUE
 * mostrando (la persona puede leerlo): esta función solo devuelve la nota breve que va junto a él, o `null` si la parte no lleva la marca
 * (también con `"incompleto"` u otro valor: no se inventa un aviso que el motor no pidió).
 */
export function degradedSummaryNote(part: { type: string; metadata?: unknown }): string | null {
  if (part.type !== 'text') return null
  return asMeta(part.metadata).lazunox_resumen === 'degradado' ? t('interfazAjustes.resumenDegradado') : null
}

/** La primera nota de resumen de emergencia entre las partes de unos mensajes (la tarjeta de compactación solo muestra una). */
export function degradedSummaryNoteOf(
  messages: ReadonlyArray<{ parts: ReadonlyArray<{ type: string; metadata?: unknown }> }>
): string | null {
  for (const m of messages)
    for (const p of m.parts) {
      const n = degradedSummaryNote(p)
      if (n) return n
    }
  return null
}

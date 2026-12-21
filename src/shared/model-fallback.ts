/**
 * «Modelo de respaldo» (paquete B6, motor lazunox.15; encendido por defecto desde motor-respaldo): cuando el modelo gratuito en uso se queda
 * sin cuota, cae o no empieza a responder, el motor cambia solo a otro modelo GRATUITO y avisa en la conversación («El modelo X no
 * respondió; este turno se hizo con Y»). Funciones puras, sin Electron.
 *
 * Qué escribe la app en la config en línea (`OPENCODE_CONFIG_CONTENT`):
 * - Encendido (defecto) y sin lista propia → `respaldo: { automatico: true, preferencia: FREE_MODEL_PREFERENCE }`. La app no conoce el
 *   catálogo al arrancar el motor, así que la lista concreta la arma el MOTOR con su catálogo: modelos de tarifa cero verificada, con
 *   herramientas, vigentes y del MISMO servicio que el modelo del turno, en el orden de `preferencia` (los no nombrados, después).
 * - Encendido con lista elegida por la persona → `respaldo: { modelos: ["proveedor/modelo", …], otro_proveedor }` (hasta 3), como antes.
 * - Apagado (`enabled: false`) → no se escribe la clave.
 * El motor vuelve a comprobar por su cuenta que cada modelo sea de coste 0 (y de otro servicio solo con `otro_proveedor: true`), y nunca
 * conmuta DESDE un modelo de pago.
 */
import type { ModelFallback } from './types'

export const MODEL_FALLBACK_MAX = 3
export const MODEL_FALLBACK_REF_MAX = 400
/** `proveedor/modelo`: los dos lados no vacíos, sin espacios ni controles. El id del modelo puede llevar más barras (p. ej. `openrouter/x/y:free`). */
export const MODEL_FALLBACK_REF_RE = /^[^\s/\u0000-\u001f]+\/[^\s\u0000-\u001f]+$/

/**
 * Modelos gratuitos del servicio preinstalado (`opencode`) en orden de preferencia. Lo usan «Probar gratis» y la sustitución de un modelo
 * que desaparece (`ai-availability.ts`) y el orden del respaldo automático del motor. Un id que no esté en el catálogo se ignora.
 *
 * Orden revisado el 2026-12-20 con las entregas de video autónomas de los ensayos guardados en `Revision-Lazunox/continuacion-2026-12-18/`
 * (motor .36: `app-real/CAUSAS-37-ENSAYOS.md`; motor .37: `banco/m37-*` y `app-real/app-*`; sin contar los ensayos marcados como inválidos
 * o descartados por defecto del arnés): muse-ember-1.1 11/14 (.36 5/8 + .37 6/6), hy4-flash 8/11 (.36 5/7 + .37 3/4; aparte, 2 ensayos
 * `cuota1-m37` bloqueados por cuota antes de empezar), deepseek-v4.1-flash 3/6 (.36 2/5 + .37 1/1), flint-v1.1 2/4 (.36 2/3 + .37 0/1).
 * Con 0 entregas (no se nombran; quedan detrás, en el orden del catálogo): nemotron-3.5-lightning 0/6, mimo-v2.6-flash 0/2 (sin operar en
 * minutos), subq-savant 0/2, nemotron-3.5-super-vl 0/2 («Endpoint is unavailable»), big-pickle 0/1, iceman 0/1. Son MUESTRAS PEQUEÑAS
 * (de 4 a 14 ensayos por modelo, pedidos distintos): el orden es indicativo y hay que revisarlo con más ensayos. Los de antes (`ling-3.1-flash`,
 * ya retirado del catálogo, y `mimo`) iban primero sin datos a favor.
 */
export const FREE_MODEL_PREFERENCE: readonly string[] = [
  'muse-ember-1.1-free',
  'hy4-flash-free',
  'deepseek-v4.1-flash-free',
  'flint-v1.1-free'
]

export const MODEL_FALLBACK_DEFAULTS: ModelFallback = { enabled: true, models: [], otherProvider: false }

/**
 * Lee lo guardado o recibido: solo textos `proveedor/modelo` válidos, sin repetidos, como mucho 3; `otherProvider` solo con `true` exacto;
 * `enabled` solo se apaga con `false` exacto (ausente = encendido: el valor de antes de este ajuste no tenía forma de decir «apagado»; una
 * lista guardada se conserva tal cual). Nunca lanza.
 */
export function normalizeModelFallback(raw: unknown): ModelFallback {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const models: string[] = []
  if (Array.isArray(r.models)) {
    for (const v of r.models) {
      if (typeof v !== 'string' || v.length > MODEL_FALLBACK_REF_MAX || !MODEL_FALLBACK_REF_RE.test(v) || models.includes(v)) continue
      models.push(v)
      if (models.length >= MODEL_FALLBACK_MAX) break
    }
  }
  return { enabled: r.enabled !== false, models, otherProvider: r.otherProvider === true }
}

export type ModelFallbackInline = { modelos: string[]; otro_proveedor: boolean } | { automatico: true; preferencia: string[] }

/** Bloque `respaldo` de la config en línea del motor, o `null` si está apagado (no se escribe la clave). */
export function modelFallbackInline(raw: unknown): ModelFallbackInline | null {
  const n = normalizeModelFallback(raw)
  if (!n.enabled) return null
  if (n.models.length) return { modelos: n.models, otro_proveedor: n.otherProvider }
  return { automatico: true, preferencia: [...FREE_MODEL_PREFERENCE] }
}

/** Texto estable de la parte de respaldo, para la huella de la config inline (cambia → hay que relanzar el motor). */
export function modelFallbackKey(raw: unknown): string {
  const b = modelFallbackInline(raw)
  return b ? JSON.stringify(b) : 'sin-respaldo'
}

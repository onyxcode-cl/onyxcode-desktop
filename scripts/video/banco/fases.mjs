/**
 * Fases de pared de un ensayo: preparación (antes de arrancar el supervisor), ventana supervisada y evaluación (después).
 * Función pura: los instantes llegan como milisegundos epoch (el reloj de pared, Date.now) y no se lee ningún reloj salvo que
 * se inyecte `ahora`.
 *
 * Umbral: 600 s por fase. Medido en 36 ensayos reales con cierre (`duracionEnsayoSeg − cierre.duracionSeg`): el máximo normal
 * fue 3,9 s; 600 s = máximo × 3 con mínimo de 600 s. Solo es una advertencia para quien lee el resultado: NO cambia la clasificación,
 * porque la ventana supervisada fue válida por sí misma.
 */
export const UMBRAL_FASE_SEG = 600

const seg = (ms) => Math.round(ms / 100) / 10
const iso = (ms) => new Date(ms).toISOString()

/**
 * @param {{inicioEnsayoMs: number, ventana: {inicioMs: number, finMs: number} | null, finEnsayoMs?: number,
 *   ahora?: () => number, umbralSeg?: number}} o
 */
export function calcularFases(o) {
  const umbralSeg = o.umbralSeg ?? UMBRAL_FASE_SEG
  const finEnsayoMs = o.finEnsayoMs ?? (o.ahora ?? Date.now)()
  const totalSeg = seg(finEnsayoMs - o.inicioEnsayoMs)
  if (!o.ventana) {
    // El supervisor no llegó a arrancar: no hay ventana que separar del resto.
    return { totalSeg, preparacion: null, ventana: null, evaluacion: null, umbralSeg, congeladoFuera: false, advertencias: [] }
  }
  const { inicioMs, finMs } = o.ventana
  const preparacion = { inicioISO: iso(o.inicioEnsayoMs), finISO: iso(inicioMs), seg: seg(inicioMs - o.inicioEnsayoMs) }
  const ventana = { inicioISO: iso(inicioMs), finISO: iso(finMs), seg: seg(finMs - inicioMs) }
  const evaluacion = { inicioISO: iso(finMs), finISO: iso(finEnsayoMs), seg: seg(finEnsayoMs - finMs) }
  const congeladoFuera = preparacion.seg > umbralSeg || evaluacion.seg > umbralSeg
  const advertencias = []
  if (congeladoFuera) {
    const fuera = Math.round(preparacion.seg + evaluacion.seg)
    advertencias.push(`El ensayo pasó ${fuera} s fuera de la ventana vigilada (preparación o evaluación); causa no determinada`)
  }
  return { totalSeg, preparacion, ventana, evaluacion, umbralSeg, congeladoFuera, advertencias }
}

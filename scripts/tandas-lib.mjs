// Lógica pura de `e2e-tandas.mjs` y `vitest-tandas.mjs` (con prueba en `tandas-lib.test.mjs`): qué cuenta como aprobado, qué como fallo y
// qué specs/tandas selecciona un filtro. Un recorrido «verde» nunca puede salir de ejecutar 0 pruebas ni de una tanda caída.

/** Nombre de spec sin la extensión `.e2e.ts|mjs` (para aceptar `--specs boot` además de `boot.e2e.ts`). */
export const idDeSpec = (spec) => spec.replace(/\.e2e\.(ts|mjs)$/, '')

/**
 * Filtra `specs` por la lista pedida (con o sin extensión). Devuelve también lo que no casó con ninguno: pedir un spec que no existe, o
 * dejar la selección en 0 specs, es un error del llamador, no un recorrido aprobado.
 */
export function seleccionarSpecs(specs, pedidos) {
  const quiere = new Set(pedidos.map((p) => p.trim()).filter(Boolean))
  const elegidos = specs.filter((s) => quiere.has(s) || quiere.has(idDeSpec(s)))
  const sinCoincidencia = [...quiere].filter((p) => !specs.some((s) => s === p || idDeSpec(s) === p))
  return { elegidos, sinCoincidencia }
}

/**
 * Estado de un spec. `aprobado` exige código 0 y al menos una prueba aprobada; si todo se omitió es `omitido`; código 0 sin ninguna
 * prueba ejecutada ni omitida (filtro que no casa, archivo vacío, JSON ausente) es `sin_pruebas` y cuenta como fallo.
 */
export function estadoDeSpec({ agotado, code, aprobadas, falladas, omitidas }) {
  if (agotado) return 'agotado'
  if (code !== 0 || falladas > 0) return 'fallado'
  if (aprobadas > 0) return 'aprobado'
  return omitidas > 0 ? 'omitido' : 'sin_pruebas'
}

/** Estados que hacen fallar el recorrido. */
export const ESTADOS_FALLO = ['fallado', 'agotado', 'sin_pruebas']

/** ¿Cuenta como fallo la tanda de la suite unitaria? (pruebas falladas, tiempo agotado, proceso caído o sin informe). */
export const tandaFallida = (t) => t.falladas > 0 || t.agotada === true || t.codigo !== 0 || t.sinInforme === true

/** Totales de la suite unitaria: las tandas agotadas o caídas cuentan como fallo aunque no informaran pruebas falladas. */
export function totalVitest(resumen) {
  const base = resumen.reduce((a, e) => ({ ap: a.ap + e.aprobadas, fa: a.fa + e.falladas, om: a.om + e.omitidas, ar: a.ar + e.archivos }), {
    ap: 0,
    fa: 0,
    om: 0,
    ar: 0
  })
  const tandasFallidas = resumen.filter(tandaFallida).map((e) => e.tanda)
  return { ...base, tandasFallidas, ok: tandasFallidas.length === 0 && resumen.length > 0 }
}

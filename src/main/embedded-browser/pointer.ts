/**
 * Entrada del puntero que no es de una persona. Cuando la página carga, se repinta o se mueve bajo un puntero quieto, Chromium fabrica
 * `mouseMove`/`mouseLeave`. Contaban como «el usuario está usando el navegador»: con el ratón apoyado sobre el panel, el agente quedaba
 * rechazado después de cada recarga. Un movimiento de verdad cambia la posición del puntero en la pantalla; clics, rueda y teclas cuentan
 * siempre.
 */
const MOTION = new Set(['mouseMove', 'mouseEnter', 'mouseLeave'])

let last: { x: number; y: number } | null = null

/** ¿Es movimiento con el puntero donde ya estaba? `at` es su posición en la pantalla. Recuerda la última, también entre pestañas. */
export function isRestingPointer(type: string, at: { x: number; y: number }): boolean {
  const still = last !== null && last.x === at.x && last.y === at.y
  last = { x: at.x, y: at.y }
  return still && MOTION.has(type)
}

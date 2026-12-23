/**
 * Compara directorios tras quitar la barra final (sin realpath: no existe en el renderer).
 *
 * LÍMITE CONOCIDO (F7-B20, se deja así a propósito): no resuelve symlinks ni diferencias de mayúsculas/minúsculas
 * (macOS es insensible por defecto) ni `..`/`.`. Si el servidor reporta el directorio de otra forma que
 * `chatDirectory`, `shouldApplyToSessions` cae en su respaldo por sesión conocida (fail-open) y en desarrollo
 * avisa con `console.warn` (ver `routeEventToSessions`). Normalizar de más aquí arriesga unir directorios distintos.
 */
export function sameDir(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false
  const n = (p: string): string => (p.length > 1 ? p.replace(/[\\/]+$/, '') : p)
  return n(a) === n(b)
}

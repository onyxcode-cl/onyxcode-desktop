/**
 * Dos preguntas distintas sobre una ruta, que no se responden con la misma función de Node:
 *
 *  - `hasNoLinks`: ¿pasa por algún enlace (simbólico o junction)? `realpathSync` (la versión en JS) solo sustituye enlaces y respeta la
 *    forma en que se escribió el resto. Una ruta sin enlaces vuelve igual.
 *  - `canonicalPath`: ¿qué sitio es? La versión nativa (la misma que usa `fs/promises.realpath`) devuelve además la forma del disco:
 *    expande los nombres cortos 8.3 de Windows (`RUNNER~1`), las unidades de `subst` o de red, y corrige mayúsculas y acentos.
 *
 * Comparar el resultado de una con el de la otra rechaza archivos legítimos: Windows entrega `%TEMP%` en 8.3 cuando el nombre de usuario
 * es largo o lleva espacios, y en macOS basta con escribir `Fotos` donde el disco dice `fotos`.
 */
import { realpathSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'

/** Forma única del disco. Lanza si no existe. Solo para comparar con otra ruta que pasó por aquí (o por `fs/promises.realpath`). */
export function canonicalPath(path: string): string {
  return realpathSync.native(path)
}

/**
 * `true` si la ruta existe y ningún tramo es un enlace, sin importar cómo esté escrita. Dos miradas, porque ninguna basta sola:
 *  - la versión en JS no sustituye nada (ve los enlaces simbólicos y las junctions corrientes, también hacia una carpeta hermana);
 *  - en la forma del disco, cada tramo cuelga del anterior. Una junction hacia `\\?\Volume{GUID}\…` no la reconoce `lstat` como enlace, pero
 *    su destino real queda en otra carpeta.
 */
export function hasNoLinks(path: string): boolean {
  try {
    const full = resolve(path)
    if (realpathSync(full) !== full) return false
    let child = full
    let real = canonicalPath(child)
    for (let parent = dirname(child); parent !== child; parent = dirname(child)) {
      const realParent = canonicalPath(parent)
      if (relative(realParent, dirname(real)) !== '') return false
      child = parent
      real = realParent
    }
    return true
  } catch {
    return false
  }
}

/**
 * ¿`canonical` es `root` o cuelga de ella? `canonical` ya viene de `canonicalPath` y NO se vuelve a resolver: se juzga la misma resolución
 * que después se usa, sin dar ocasión a cambiar un enlace entre medias. Lanza si `root` no existe.
 */
export function isInsideCanonical(root: string, canonical: string): boolean {
  const rel = relative(canonicalPath(root), canonical)
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel))
}

/**
 * ¿Los programas de Windows abrirían OTRO archivo al recibir esta ruta? Al normalizarla quitan los puntos y espacios finales de cada nombre
 * (`x.exe.` pasa a ser `x.exe`) y leen `:` como un flujo del mismo archivo (`x.exe::$DATA`). Node usa la ruta literal, así que ve un archivo
 * distinto del que se terminaría abriendo. En los demás sistemas esos nombres son normales.
 */
export function windowsReadsOtherFile(path: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== 'win32') return false
  return path.split(/[\\/]/).some((name) => name !== '.' && name !== '..' && !/^[a-z]:$/i.test(name) && /[. ]$|:/.test(name))
}

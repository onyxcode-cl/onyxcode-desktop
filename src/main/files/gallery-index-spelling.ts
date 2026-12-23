/**
 * Forma del disco de las rutas ya guardadas en el índice de la galería. Hasta F8-B470 se guardaban como llegaban (nombre corto 8.3 de
 * Windows, otra caja); ahora mandan las de `canonicalPath`. Se resuelve de arriba abajo y cada carpeta una sola vez: con un disco sin
 * montar basta un intento para todo lo que cuelga de él.
 */
import { lstatSync } from 'node:fs'
import { basename, dirname, join, parse, relative } from 'node:path'
import { canonicalPath } from '../util/real-path'

export interface DiskSpelling {
  path: string
  /**
   * `missing`: no está (borrado o disco sin montar); solo se corrigen las carpetas que sí existen.
   * `linked`: ahora pasa por un enlace. El índice se guardó sin enlaces, así que ya no es otra grafía: se deja igual y no se sigue.
   */
  state: 'found' | 'missing' | 'linked'
}

/** ¿Ruta completa? En Windows `/x` depende de la unidad actual y no dice de qué archivo habla. */
export function isFullPath(path: string): boolean {
  return parse(path).root.length > (process.platform === 'win32' ? 1 : 0)
}

/** Devuelve una función que recuerda lo que ya resolvió; sirve para una sola pasada. No lanza. */
export function diskSpeller(): (path: string) => DiskSpelling {
  const seen = new Map<string, DiskSpelling>()
  const look = (path: string): DiskSpelling => {
    const parent = dirname(path)
    const isRoot = parent === path
    const up = isRoot ? null : spell(parent)
    if (up?.state === 'linked') return { path, state: 'linked' }
    const guess = up ? join(up.path, basename(path)) : path
    if (up?.state === 'missing') return { path: guess, state: 'missing' }
    try {
      const real = canonicalPath(path)
      // Además del enlace corriente, una junction hacia un volumen: `lstat` no la ve, pero su destino cuelga de otra carpeta.
      const linked = up !== null && (lstatSync(path).isSymbolicLink() || relative(up.path, dirname(real)) !== '')
      return linked ? { path, state: 'linked' } : { path: real, state: 'found' }
    } catch {
      return { path: guess, state: 'missing' }
    }
  }
  const spell = (path: string): DiskSpelling => {
    const known = seen.get(path)
    if (known) return known
    const found = look(path)
    seen.set(path, found)
    return found
  }
  return spell
}

import type { BigIntStats } from 'node:fs'

/** Versión barata de un archivo (sin leerlo): cambia al reemplazarlo o reescribirlo. Abrirlo o etiquetarlo no la cambia. */
export function fileVersion(st: BigIntStats): string {
  return `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}`
}

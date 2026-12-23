import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Funciones exactas de un recurso del worker, sin copia de su código ni piezas instaladas. */
export function readFunctions(file: string, names: readonly string[]): unknown {
  const source = readFileSync(join(__dirname, '../../../../resources/video', file), 'utf8').replace(/^export /gm, '')
  return new Function(`${source};return {${names.join(',')}}`)()
}

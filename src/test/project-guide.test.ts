import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = resolve(__dirname, '../..')
const read = (path: string): string => readFileSync(resolve(root, path), 'utf8')

describe('navegación del proyecto', () => {
  it('la guía completa cabe en los 32 KiB del motor sin incluir otros documentos automáticamente', () => {
    const guide = read('AGENTS.md')
    expect(Buffer.byteLength(guide, 'utf8')).toBeLessThanOrEqual(32 * 1024)
    expect(guide).not.toMatch(/^[ \t]*@\S+[ \t]*$/m)
    expect(guide).toContain('docs/MAPA-DE-CAMBIOS.md')
  })

  it('las rutas del mapa existen y los textos de búsqueda siguen en el archivo indicado', () => {
    const map = read('docs/MAPA-DE-CAMBIOS.md')
    for (const mode of ['Chat', 'Code', 'Overdrive', 'Rutinas', 'Galería']) expect(map).toContain('## ' + mode)
    const rows = map.split(/\r?\n/).filter((line) => line.startsWith('| ') && !/^\| (Cambio \||---)/.test(line))
    expect(rows.length).toBeGreaterThan(0)
    for (const row of rows) {
      const [, , entry, next, test] = row.split('|')
      const [first, symbol] = [...entry.matchAll(/`([^`]+)`/g)].map((match) => match[1])
      const source = read(first)
      if (symbol) expect(source.includes(symbol), row).toBe(true)
      for (const cell of [next, test]) {
        const path = cell.trim().slice(1, -1)
        expect(statSync(resolve(root, path)).isFile(), row).toBe(true)
      }
    }
  })
})

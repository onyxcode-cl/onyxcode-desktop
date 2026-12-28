// Guardia de `e2e/win-skip.json` (specs E2E que NO corren en Windows): cada entrada lleva motivo, el archivo existe y no
// puede ser una spec de la v1 de Windows (Chat, Code, Rutinas en modo Code, Ajustes, sin cuenta, idioma, Diagnóstico, catálogo
// MCP, puntos de restauración/Git de Code, accesibilidad, aviso de versión nueva). Si una spec de la lista necesita saltarse, se parte o se usa
// `describe.skipIf(IS_WIN)` solo en los bloques de Tareas/Control/actualizador, con comentario.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(__dirname, '..', '..')
const list = JSON.parse(readFileSync(join(root, 'e2e', 'win-skip.json'), 'utf8')) as { spec: string; reason: string }[]

/** Specs que cubren la v1: no se pueden excluir enteras en Windows. */
const V1_SPECS = [
  'boot',
  'calidad-r2b',
  'calidad-r3a',
  'calidad-r3b-discard',
  'calidad-r3b',
  'calidad-ra',
  'calidad-rc',
  'calidad-t1',
  'calidad-t2',
  'calidad-t3',
  'calidad-t4',
  'calidad-t5',
  'chat',
  'diagnostics',
  'fase6',
  'harness',
  'i18n-main',
  'i18n',
  'instance',
  'key-test',
  'lotes',
  'lru',
  'mcp-catalog',
  'no-ai',
  'onboarding',
  'own-auth',
  'sin-cuenta',
  'update-check',
  'perf',
  'routines-terms'
]

describe('e2e/win-skip.json', () => {
  it('cada entrada tiene motivo, existe y no es una spec de la v1', () => {
    const files = new Set(readdirSync(join(root, 'e2e', 'specs')))
    for (const e of list) {
      expect(e.reason.length, e.spec).toBeGreaterThan(40)
      expect(files.has(e.spec), `${e.spec} no existe`).toBe(true)
      expect(existsSync(join(root, 'e2e', 'specs', e.spec))).toBe(true)
      expect(V1_SPECS, `${e.spec} es de la v1`).not.toContain(e.spec.replace(/\.e2e\.(ts|mjs)$/, ''))
    }
    expect(new Set(list.map((e) => e.spec)).size).toBe(list.length)
  })

  it('las pruebas que cada motivo da como cobertura existen', () => {
    const tests = new Set(readdirSync(join(root, 'src'), { recursive: true, encoding: 'utf8' }).map((p) => basename(p)))
    for (const e of list)
      for (const name of e.reason.match(/[\w.-]+\.test\.tsx?/g) ?? []) expect(tests.has(name), `${e.spec}: ${name}`).toBe(true)
  })

  it('un recorrido dado como equivalente existe y no está excluido', () => {
    for (const e of list)
      for (const name of e.reason.match(/[\w.-]+\.e2e\.ts/g) ?? []) {
        expect(existsSync(join(root, 'e2e', 'specs', name)), `${e.spec}: ${name}`).toBe(true)
        expect(
          list.map((x) => x.spec),
          `${e.spec}: ${name}`
        ).not.toContain(name)
      }
  })

  it('cada motivo dice dónde se cubre y ninguno se apoya en el alcance antiguo: Tareas y el actualizador ya están en Windows', () => {
    for (const e of list) {
      expect(e.reason, e.spec).toMatch(/\.test\.tsx?/)
      expect(e.reason, e.spec).not.toMatch(/fuera de la v1/)
    }
  })
})

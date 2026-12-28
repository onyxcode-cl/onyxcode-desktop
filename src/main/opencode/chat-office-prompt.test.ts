import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { buildInlineConfig } from './config'

const root = resolve(__dirname, '../../..')
const raw = readFileSync(resolve(root, 'resources/opencode/agents/chat.md'), 'utf8')
const inline = (buildInlineConfig() as { agent: { chat: { prompt: string } } }).agent.chat.prompt
const rule =
  'Si piden editar un Word, Excel o PowerPoint adjunto, no lo reconstruyas ni lo sustituyas por uno nuevo: indica que la edición del original se hace en Overdrive.'

// F8-B514: única frase de la guía de Excel autorizada a cambiar. Mandaba citar el valor del archivo aunque nadie lo hubiera comprobado.
const before =
  'La revisión compara cada value que declaras con el que calcula el programa: si no coincide, en tu resumen usa el valor del archivo, no el tuyo.'
const now =
  'La revisión compara cada value que declaras con el del archivo: solo cuenta como comprobado el que ella recalcula y, si no coincide, en tu resumen usa ese, no el tuyo. Si un valor queda sin comprobar, verifícalo por separado antes de citarlo o di que no está comprobado.'

/** El texto con esa frase como estaba. Si falta o se repite, la huella no serviría de prueba. */
function reverted(source: string): string {
  const parts = source.split(now)
  expect(parts).toHaveLength(2)
  return parts.join(before)
}

it('Chat, su copia integrada y la skill de Excel solo dan por comprobado lo recalculado', () => {
  const skill = readFileSync(resolve(root, 'resources/opencode/skills/xlsx/SKILL.md'), 'utf8')
  for (const text of [raw, inline, skill]) {
    expect(text.split(now)).toHaveLength(2)
    expect(text).not.toContain(before)
    expect(text).not.toMatch(/usa(?:r)? (?:siempre )?el (?:valor )?(?:del archivo|guardado)/i)
  }
})

it('la regla de edición es una sola frase idéntica al final de ambas guías, lejos de las presentaciones', () => {
  expect(raw.trimEnd().split('\n').at(-1)).toBe(`- ${rule}`)
  for (const text of [raw, inline]) {
    expect(text.trimEnd().endsWith(rule)).toBe(true)
    expect(text.split(rule)).toHaveLength(2)
    expect(text).not.toContain('Hacer esto en Overdrive')
    expect(text).not.toContain('Si el usuario pide editar un Word')
    expect(text.indexOf(rule)).toBeGreaterThan(text.indexOf('En TODO bloque de documento'))
    expect(text).toContain('pregunta de formato y NADA más')
  }
})

it.each([
  {
    path: 'resources/opencode/agents/chat.md',
    end: '- Si eligen la opción HTML/CSS',
    sha256: '93a9903c1bc3cdac9d25ac0cd49035f5dea56d15df357270a50553b51f162727'
  },
  {
    path: 'src/main/opencode/config.ts',
    end: "          'Si eligen la opción HTML/CSS",
    sha256: '99b5c3dd3ad00308a7d52f1ef5a35a11ce81cfbd7371ddf9f7687db298c13604'
  }
])('$path: conserva el prefijo de guía aprobado en V26 y la regla de formato', ({ path, end, sha256 }) => {
  const source = readFileSync(resolve(root, path), 'utf8')
  const endIndex = source.indexOf(end)
  expect(endIndex).toBeGreaterThan(source.indexOf('REGLA OBLIGATORIA'))
  // V26 autoriza identidad y fotos preparadas (tres permisos específicos). Huellas del prefijo actualizado;
  // F8-B334 añade el bloque MCP video y su opción al prefijo de config; la guía de formato no cambia.
  // F8-B338 paso 10 importa path para las rutas relativas de video; no cambia ninguna frase de la guía.
  // F8-B367 añade una marca de inicio antes del manual cuando hay MCP de video. Se conserva el texto.
  // El cambio de marca en chat.md afecta solo a un comentario del encabezado YAML.
  // F8-B514 cambia una sola frase, la de los valores declarados del Excel: al revertirla sale la huella anterior, sin tocarla.
  // La pregunta original de formato se congela además por separado abajo.
  expect(
    createHash('sha256')
      .update(reverted(source.slice(0, endIndex)))
      .digest('hex')
  ).toBe(sha256)
})

// Esta pregunta no está autorizada a cambiar en V26.
it.each([
  {
    path: 'resources/opencode/agents/chat.md',
    end: '- Si eligen la opción HTML/CSS',
    sha256: '36a2050fcd4a0e845d762257a2d3279f8a3f4d8558492887cbd1226415d73c97'
  },
  {
    path: 'src/main/opencode/config.ts',
    end: "          'Si eligen la opción HTML/CSS",
    sha256: '7f00d2ee0cccfee38053e0efb3de7ad9f1a7951bf6ed58d561d2452e97f3efbe'
  }
])('$path: pregunta de formato idéntica a la anterior', ({ path, end, sha256 }) => {
  const source = readFileSync(resolve(root, path), 'utf8')
  expect(
    createHash('sha256')
      .update(source.slice(source.indexOf('REGLA OBLIGATORIA'), source.indexOf(end)))
      .digest('hex')
  ).toBe(sha256)
})

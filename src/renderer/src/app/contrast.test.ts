// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Contraste WCAG 2.x de los tokens de globals.css contra los fondos reales de cada tema. Se calcula la razón
 * (L1 + 0.05) / (L2 + 0.05) con la luminancia relativa sRGB: sin dependencias ni navegador, así que falla en
 * `npm test` en cuanto alguien baja un color por debajo del umbral (texto normal 4,5:1; texto grande/iconos 3:1).
 */
const css = readFileSync(join(__dirname, 'globals.css'), 'utf8')

function tokens(selector: string): Record<string, string> {
  const start = css.indexOf(selector)
  const end = css.indexOf('}', start)
  return Object.fromEntries([...css.slice(start, end).matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\b/g)].map((m) => [m[1], m[2]]))
}

const THEMES: Record<string, Record<string, string>> = {
  light: tokens(":root,\n[data-theme='light']"),
  dark: tokens("[data-theme='dark'] {")
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/** Superficies donde puede caer texto de la interfaz. */
const SURFACES = ['bg', 'bg-sidebar', 'bg-elevated', 'bg-hover', 'bg-code', 'bg-inset', 'user-bubble']
const TEXT = ['fg', 'fg-muted', 'fg-subtle', 'accent', 'success', 'warning', 'danger', 'gold-text']

describe('contraste de tokens (WCAG AA)', () => {
  it('lee los tokens de ambos temas', () => {
    for (const t of Object.values(THEMES)) expect(Object.keys(t).length).toBeGreaterThan(20)
  })
  for (const [theme, t] of Object.entries(THEMES)) {
    for (const fg of TEXT) {
      for (const bg of SURFACES) {
        it(`${theme}: ${fg} sobre ${bg} >= 4,5`, () => {
          expect(contrast(t[fg], t[bg])).toBeGreaterThanOrEqual(4.5)
        })
      }
    }
    it(`${theme}: texto sobre fondos suaves y botón primario >= 4,5`, () => {
      expect(contrast(t['accent'], t['accent-soft'])).toBeGreaterThanOrEqual(4.5)
      expect(contrast(t['gold-text'], t['gold-soft'])).toBeGreaterThanOrEqual(4.5)
      expect(contrast(t['accent-fg'], t['accent'])).toBeGreaterThanOrEqual(4.5)
    })
    it(`${theme}: sobre la fila seleccionada (bg-active) el texto secundario usa --fg-muted >= 4,5`, () => {
      expect(css).toContain('.bg-active .text-subtle')
      expect(contrast(t['fg-muted'], t['bg-active'])).toBeGreaterThanOrEqual(4.5)
      expect(contrast(t['fg'], t['bg-active'])).toBeGreaterThanOrEqual(4.5)
    })
    it(`${theme}: icono de acento de la fila activa de la barra lateral (accent sobre bg-active) >= 4,5`, () => {
      expect(contrast(t['accent'], t['bg-active'])).toBeGreaterThanOrEqual(4.5)
    })
    it(`${theme}: --gold (iconos/decoración) >= 3 sobre las superficies`, () => {
      for (const bg of ['bg', 'bg-elevated']) expect(contrast(t['gold'], t[bg])).toBeGreaterThanOrEqual(3)
    })
    it(`${theme}: botón deshabilitado de escritorio (texto muted sobre bg-hover >= 4,5; nada de blanco sobre acento atenuado)`, () => {
      expect(contrast(t['fg-muted'], t['bg-hover'])).toBeGreaterThanOrEqual(4.5)
      // El fondo del botón deshabilitado tiene que distinguirse del compositor/panel donde vive (icono >= 3 contra su propio fondo ya lo da muted).
      expect(contrast(t['fg-muted'], t['bg-elevated'])).toBeGreaterThanOrEqual(4.5)
    })
    it(`${theme}: la jerarquía se mantiene (fg > muted > subtle)`, () => {
      expect(contrast(t['fg'], t['bg'])).toBeGreaterThan(contrast(t['fg-muted'], t['bg']))
      expect(contrast(t['fg-muted'], t['bg'])).toBeGreaterThan(contrast(t['fg-subtle'], t['bg']))
    })
  }
})

/**
 * Los botones de acento (enviar de los compositores, Commit del panel Cambios, Button primario/peligro) en escritorio no se
 * atenúan con `opacity` cuando están deshabilitados (blanco sobre lila ≈ 2:1): pasan a superficie neutra con texto `muted`.
 */
describe('botones de acento deshabilitados (escritorio)', () => {
  const DISABLED = 'desk:disabled:bg-hover desk:disabled:text-muted desk:disabled:opacity-100'
  const src = (p: string): string => readFileSync(join(__dirname, '..', p), 'utf8')
  for (const file of [
    'components/Button.tsx',
    'components/composer/ComposerBar.tsx',
    'features/code/impl/panels/ChangesPanel.tsx',
    'features/tasks/impl/TasksComposer.tsx',
    'features/tasks/impl/SideChat.tsx'
  ]) {
    it(`${file} usa el estado deshabilitado neutro`, () => {
      expect(src(file)).toContain(DISABLED)
    })
  }
})

/**
 * Compositor de escritorio (F8-B516): usa los colores de Lazunox, que siguen el tema y el acento de la persona. El contraste de
 * esos tokens se mide arriba; aquí, que la caja los use y que nadie le ponga una paleta propia.
 */
describe('compositor de escritorio: colores del tema', () => {
  const read = (p: string): string => readFileSync(join(__dirname, p), 'utf8')
  const desk = read('desktop/conversation.css')
  const bar = read('../components/composer/ComposerBar.tsx')
  const block = desk.slice(desk.indexOf('/* El cuadro de escritura'), desk.indexOf('@media (forced-colors: active)'))
  it('fondo, borde, sombra, degradado y foco salen de los tokens', () => {
    expect(block).toContain('background-color: var(--bg-elevated);')
    expect(block).toContain('--composer-edge: color-mix(in srgb, var(--fg) 10%, transparent);')
    expect(block).toContain('inset 0 1px var(--glass-edge, var(--composer-edge)), var(--shadow-md)')
    expect(block).toContain('linear-gradient(135deg, color-mix(in srgb, var(--accent) 3%, transparent), transparent 40%)')
    expect(block).toContain('border-color: color-mix(in srgb, var(--accent) 54%, transparent);')
    expect(block).toContain('0 0 0 3px color-mix(in srgb, var(--accent) 13%, transparent)')
  })
  it('no hay colores fijos ni desenfoque en la caja, el esfuerzo o los botones', () => {
    expect(block).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|backdrop-filter/i)
    expect(read('desktop/tokens.css')).not.toMatch(/--(composer-(bg|edge|send)|effort)\b/)
    expect(read('../components/EffortPicker.tsx')).not.toContain('--effort')
  })
  it('enviar usa el acento; detener, el texto sobre el fondo, y se lee en los dos temas', () => {
    expect(bar).toContain('bg-accent text-accent-fg hover:opacity-90')
    expect(bar).toContain('bg-accent text-accent-fg opacity-70')
    expect(bar).toContain('bg-fg text-bg hover:opacity-85')
    for (const t of Object.values(THEMES)) expect(contrast(t['fg'], t['bg'])).toBeGreaterThanOrEqual(4.5)
  })
})

/**
 * Resaltado de selección (`::selection`): fondo opaco por tema y por acento. Tiene que verse claramente sobre todas las
 * superficies (antes era acento al 18-28 % y en oscuro casi no se notaba) y el texto seleccionado, que pasa a --fg,
 * debe mantener >= 4,5:1.
 */
describe('resaltado de selección', () => {
  const ACCENTS = ['violet', 'green', 'teal', 'rose']
  const variants: [string, Record<string, string>][] = [
    ['light', THEMES.light],
    ['dark', THEMES.dark],
    ...ACCENTS.flatMap((a): [string, Record<string, string>][] => [
      [`light/${a}`, { ...THEMES.light, ...tokens(`[data-accent='${a}'] {`) }],
      [`dark/${a}`, { ...THEMES.dark, ...tokens(`[data-theme='dark'][data-accent='${a}'] {`) }]
    ])
  ]
  it('el texto seleccionado usa --fg', () => {
    expect(css).toMatch(/::selection \{\s*background: var\(--selection\);\s*color: var\(--fg\);/)
  })
  for (const [name, t] of variants) {
    it(`${name}: --selection es opaco, texto >= 4,5 y se distingue de las superficies (>= 1,3)`, () => {
      expect(t['selection']).toMatch(/^#[0-9a-f]{6}$/i)
      expect(contrast(t['fg'], t['selection'])).toBeGreaterThanOrEqual(4.5)
      for (const bg of SURFACES) expect(contrast(t['selection'], t[bg])).toBeGreaterThanOrEqual(1.3)
    })
  }
})

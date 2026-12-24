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
 * Compositor simple de escritorio (F8-B515): el vidrio deja ver el fondo, así que se mide compuesto sobre el más claro y el más
 * oscuro que puede haber detrás.
 */
describe('compositor simple de escritorio', () => {
  const desk = readFileSync(join(__dirname, 'desktop/tokens.css'), 'utf8')
  const vars = (dark: boolean): Record<string, string> => {
    const block = (sel: string): string => desk.slice(desk.indexOf(sel), desk.indexOf('\n}', desk.indexOf(sel)))
    const css = block(":root[data-shell='desktop'] {") + (dark ? block(":root[data-shell='desktop'][data-theme='dark'] {") : '')
    return Object.fromEntries([...css.matchAll(/--((?:composer|effort)[\w-]*):\s*([^;]+);/g)].map((m) => [m[1], m[2]]))
  }
  const hex = (rgb: number[]): string => '#' + rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')
  const rgbOf = (h: string): number[] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
  const mix = (top: number[], alpha: number, under: string): string => hex(rgbOf(under).map((c, i) => top[i] * alpha + c * (1 - alpha)))
  for (const theme of ['light', 'dark'] as const) {
    const t = THEMES[theme]
    const v = vars(theme === 'dark')
    const [cr, cg, cb, alpha] = v['composer-bg'].match(/[\d.]+/g)!.map(Number)
    const boxes = ['bg', 'bg-sidebar', 'bg-elevated'].map((under) => mix([cr, cg, cb], alpha, t[under]))
    it(`${theme}: el vidrio es neutro y el texto, el permiso, el esfuerzo y los avisos llegan a 4,5 sobre la caja`, () => {
      expect(cr === cg && cg === cb).toBe(true)
      for (const box of boxes) {
        for (const ink of [t['fg'], t['fg-muted'], t['warning'], t['danger'], v['effort']]) {
          expect(contrast(ink, box), `${ink} sobre ${box}`).toBeGreaterThanOrEqual(4.5)
        }
      }
    })
    it(`${theme}: el botón de enviar se distingue de la caja y su flecha se lee, también deshabilitado`, () => {
      const send = v['composer-send'] === 'var(--fg)' ? t['fg'] : v['composer-send']
      expect(contrast(v['composer-send-fg'], send)).toBeGreaterThanOrEqual(4.5)
      for (const box of boxes) {
        expect(contrast(send, box)).toBeGreaterThanOrEqual(3)
        expect(contrast(t['fg-muted'], mix(rgbOf(t['fg']), 0.14, box))).toBeGreaterThanOrEqual(3)
      }
    })
  }
  it('oscuro: gris neutro de referencia, ≈ #353535', () => {
    const [cr, cg, cb, alpha] = vars(true)
      ['composer-bg'].match(/[\d.]+/g)!
      .map(Number)
    for (const c of rgbOf(mix([cr, cg, cb], alpha, THEMES.dark['bg']))) expect(Math.abs(c - 0x35)).toBeLessThanOrEqual(3)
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

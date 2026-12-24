// @vitest-environment jsdom
/** «+» del compositor (F8-B515): foco, teclado y Esc, también en un panel y con todas las filas no disponibles. */
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { click, mount, pressKey, type Mounted } from '../../../../test/dom-render'
import { useLang } from '../../lib/i18n'
import { ComposerPlus, type ComposerAction } from './ComposerPlus'

let m: Mounted
/** Hace de atajo global (`keybindings/dispatch`): en `window`, y solo actúa si nadie consumió la tecla. */
const global = vi.fn()
const onWindow = (e: KeyboardEvent): void => {
  if (e.key === 'Escape' && !e.defaultPrevented) global()
}
beforeEach(() => {
  useLang.setState({ lang: 'es' })
  global.mockClear()
  window.addEventListener('keydown', onWindow)
})
afterEach(() => {
  m.unmount()
  window.removeEventListener('keydown', onWindow)
})

const plus = (): HTMLButtonElement => m.q<HTMLButtonElement>('[data-composer-plus]')!
const menu = (): HTMLElement | null => m.q('[data-testid="composer-menu"]')
const row = (id: string): HTMLButtonElement => m.q<HTMLButtonElement>(`[data-action="${id}"]`)!
const key = (k: string): void => pressKey(document.activeElement ?? document.body, k)

const attach = vi.fn()
const pick = vi.fn()
const ACTIONS: ComposerAction[] = [
  { id: 'attach', label: 'Adjuntar', icon: null, run: attach },
  {
    id: 'mode',
    label: 'Modo',
    icon: null,
    value: 'Dos',
    menu: {
      options: [
        { id: '1', label: 'Uno' },
        { id: '2', label: 'Dos' }
      ],
      value: '2',
      onSelect: pick
    }
  },
  {
    id: 'usage',
    label: 'Espacio de conversación',
    icon: null,
    panel: () => <button type="button">Detalle</button>
  }
]

describe('«+» del compositor', () => {
  it('tiene nombre, se anuncia como menú y abre con el foco en la primera fila; ↓ ↑ Inicio Fin recorren', () => {
    m = mount(<ComposerPlus actions={ACTIONS} />)
    expect(plus().getAttribute('aria-label')).toBe('Más opciones')
    expect(plus().getAttribute('aria-haspopup')).toBe('menu')
    click(plus())
    expect(plus().getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(row('attach'))
    key('ArrowUp')
    expect(document.activeElement).toBe(row('usage'))
    key('Home')
    key('ArrowDown')
    expect(document.activeElement).toBe(row('mode'))
  })

  it('una acción cierra el menú, devuelve el foco al «+» y se ejecuta', () => {
    m = mount(<ComposerPlus actions={ACTIONS} />)
    click(plus())
    click(row('attach'))
    expect(attach).toHaveBeenCalledTimes(1)
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(plus())
  })

  it('submenú: entra en la opción vigente; elegir otra avisa, elegir la misma no', () => {
    m = mount(<ComposerPlus actions={ACTIONS} />)
    click(plus())
    key('End')
    key('ArrowUp')
    key('ArrowRight')
    expect(document.activeElement?.getAttribute('aria-checked')).toBe('true')
    click(document.activeElement)
    expect(pick).not.toHaveBeenCalled()
    click(plus())
    click(row('mode'))
    key('1')
    expect(pick).toHaveBeenCalledWith('1')
  })

  it('panel: el foco entra en «volver»; Esc vuelve a su fila, otro Esc cierra y devuelve el foco, sin llegar al atajo global', () => {
    m = mount(<ComposerPlus actions={ACTIONS} />)
    click(plus())
    click(row('usage'))
    expect(menu()!.getAttribute('role')).toBe('dialog')
    expect((document.activeElement as HTMLElement).dataset.back).toBe('')
    key('Escape')
    expect(menu()!.getAttribute('role')).toBe('menu')
    expect(document.activeElement).toBe(row('usage'))
    key('Escape')
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(plus())
    expect(global).not.toHaveBeenCalled()
    // Cerrado, Esc vuelve a ser del atajo global.
    key('Escape')
    expect(global).toHaveBeenCalledTimes(1)
  })

  it('aunque el foco se pierda al fondo de la página, Esc cierra el menú y no llega al atajo global', () => {
    m = mount(<ComposerPlus actions={ACTIONS} />)
    click(plus())
    act(() => (document.activeElement as HTMLElement).blur())
    expect(document.activeElement).toBe(document.body)
    pressKey(document.body, 'Escape')
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(plus())
    expect(global).not.toHaveBeenCalled()
  })

  it('si el foco está en otra ventana de la app (una petición de permiso), Esc no es del menú', () => {
    m = mount(
      <>
        <ComposerPlus actions={ACTIONS} />
        <button type="button" id="permiso" />
      </>
    )
    click(plus())
    act(() => m.q('#permiso')!.focus())
    key('Escape')
    expect(menu()).not.toBeNull()
    expect(global).toHaveBeenCalledTimes(1)
  })

  it('Tab recorre los botones del panel y sale de él al pasar el último o el primero', () => {
    m = mount(<ComposerPlus actions={ACTIONS} />)
    click(plus())
    click(row('usage'))
    key('Tab')
    expect(menu()).not.toBeNull()
    act(() => m.qa('[data-testid="composer-menu"] button').at(-1)!.focus())
    key('Tab')
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(plus())
  })

  it('con todas las filas no disponibles también entra el foco, dice por qué y no ejecuta nada', () => {
    const run = vi.fn()
    m = mount(<ComposerPlus actions={[{ id: 'attach', label: 'Adjuntar', icon: null, disabled: true, title: 'Elige una carpeta', run }]} />)
    click(plus())
    expect(document.activeElement).toBe(row('attach'))
    expect(row('attach').getAttribute('aria-disabled')).toBe('true')
    expect(row('attach').title).toBe('Elige una carpeta')
    click(row('attach'))
    expect(run).not.toHaveBeenCalled()
    key('Escape')
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(plus())
    click(plus())
    key('Tab')
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(plus())
  })

  it('sin acciones no se pinta', () => {
    m = mount(<ComposerPlus actions={[]} />)
    expect(m.host.innerHTML).toBe('')
  })
})

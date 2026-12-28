// @vitest-environment jsdom
import { vi } from 'vitest'

vi.hoisted(() => vi.unstubAllGlobals())
const native = vi.hoisted(() => ({
  git: { currentBranch: vi.fn((_dir: string) => Promise.resolve('feat/caja')) },
  dialog: { revealInFinder: vi.fn((_dir: string) => Promise.resolve()) }
}))
const pickAndOpen = vi.hoisted(() => vi.fn(() => Promise.resolve()))
vi.mock('./client', async (orig) => ({ ...(await orig<typeof import('./client')>()), nativeCode: () => native }))
vi.mock('./new-code-session', () => ({ pickAndOpenFolder: pickAndOpen }))
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useLang } from '../../../lib/i18n'
import { ComposerPlus } from '../../../components/composer/ComposerPlus'
import { folderAction, ProjectChip, useCodeFolder } from './ComposerControls'
import { useCode } from './store'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** Como en el compositor: UNA consulta de carpeta repartida entre la fila del «+» y el aviso de carpeta distinta. */
function Folder(): React.JSX.Element {
  const folder = useCodeFolder()
  const action = folderAction(folder)
  return (
    <>
      <div id="aviso">
        <ProjectChip folder={folder} />
      </div>
      <ComposerPlus actions={action ? [action] : []} />
    </>
  )
}

let host: HTMLDivElement
let root: Root
const focusProject = vi.fn((_dir: string) => Promise.resolve())

beforeEach(async () => {
  useLang.setState({ lang: 'es' })
  focusProject.mockClear()
  pickAndOpen.mockClear()
  native.dialog.revealInFinder.mockClear()
  useCode.setState({
    directory: '/Users/yo/app-uno',
    openDirectories: ['/Users/yo/app-uno', '/Users/yo/app-dos'],
    activeSessionID: null,
    sessions: {},
    focusProject
  } as never)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  native.git.currentBranch.mockClear()
  await act(async () => root.render(createElement(Folder)))
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const plus = (): HTMLButtonElement => host.querySelector('[data-composer-plus]') as HTMLButtonElement
const chip = (): HTMLButtonElement | null => host.querySelector('#aviso button')
const menu = (): HTMLElement => document.querySelector('[data-testid="composer-menu"]') as HTMLElement
const row = (): HTMLButtonElement => menu().querySelector('[data-action="project"]') as HTMLButtonElement
const radios = (): HTMLButtonElement[] => Array.from(menu().querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'))
const actions = (): HTMLButtonElement[] => Array.from(menu().querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([data-back])'))
const open = (): void => {
  act(() => plus().click())
  act(() => row().click())
}
const press = (key: string): void =>
  act(() => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })

describe('Proyecto en el «+» (Code)', () => {
  it('la fila muestra la carpeta; la rama está en su descripción y dentro del menú', () => {
    act(() => plus().click())
    expect(row().textContent).toContain('Proyecto')
    expect(row().textContent).toContain('app-uno')
    expect(row().title).toBe('app-uno · rama feat/caja')
    act(() => row().click())
    expect(menu().querySelector('[role="note"]')!.textContent).toBe('rama feat/caja')
    // Es la carpeta que ya dice la cabecera: no se repite sobre el texto.
    expect(chip()).toBeNull()
  })

  it('si la sesión trabaja en otra carpeta (p. ej. un worktree), se avisa a la vista con su rama', async () => {
    await act(async () =>
      useCode.setState({ activeSessionID: 's1', sessions: { s1: { id: 's1', directory: '/Users/yo/app-uno-wt' } } } as never)
    )
    expect(chip()!.getAttribute('aria-label')).toBe('Proyecto: app-uno-wt (rama feat/caja)')
    expect(chip()!.textContent).toContain('app-uno-wt')
    expect(native.git.currentBranch).toHaveBeenLastCalledWith('/Users/yo/app-uno-wt')
    act(() => plus().click())
    expect(row().textContent).toContain('app-uno-wt')
  })

  it('consulta la rama UNA vez por cambio de archivos, también con el aviso a la vista', async () => {
    expect(native.git.currentBranch).toHaveBeenCalledTimes(1)
    await act(async () =>
      useCode.setState({ activeSessionID: 's1', sessions: { s1: { id: 's1', directory: '/Users/yo/app-uno-wt' } } } as never)
    )
    native.git.currentBranch.mockClear()
    for (let i = 1; i <= 3; i++) {
      await act(async () => useCode.setState((s) => ({ fsVersion: s.fsVersion + 1 })))
      expect(native.git.currentBranch).toHaveBeenCalledTimes(i)
    }
    expect(chip()).not.toBeNull()
  })

  it('en el celular no consulta la rama ni ofrece la carpeta', async () => {
    act(() => root.render(null))
    const had = Object.getOwnPropertyDescriptor(window, 'api')
    Object.defineProperty(window, 'api', { configurable: true, value: { platform: 'remote' } })
    try {
      native.git.currentBranch.mockClear()
      await act(async () => root.render(createElement(Folder)))
      await act(async () => useCode.setState((s) => ({ fsVersion: s.fsVersion + 1 })))
      expect(native.git.currentBranch).not.toHaveBeenCalled()
      expect(host.querySelector('button')).toBeNull()
    } finally {
      if (had) Object.defineProperty(window, 'api', had)
      else delete (window as unknown as { api?: unknown }).api
    }
  })

  it('el menú lista los proyectos abiertos (el actual marcado), «Agregar proyecto…» y «Mostrar en Finder»', () => {
    open()
    expect(radios().map((r) => r.dataset.option)).toEqual(['/Users/yo/app-uno', '/Users/yo/app-dos'])
    expect(radios().map((r) => r.getAttribute('aria-checked'))).toEqual(['true', 'false'])
    expect(actions().length).toBe(2)
    expect(actions()[0]!.textContent).toContain('Agregar proyecto…')
  })

  it('elegir otro proyecto abierto le da el foco; no lo repite si es el actual', () => {
    open()
    act(() => radios()[0]!.click())
    expect(focusProject).not.toHaveBeenCalled()
    open()
    act(() => radios()[1]!.click())
    expect(focusProject).toHaveBeenCalledWith('/Users/yo/app-dos')
  })

  it('«Agregar proyecto…» abre el selector de carpeta y «Mostrar en Finder» revela la carpeta efectiva', () => {
    open()
    act(() => actions()[0]!.click())
    expect(pickAndOpen).toHaveBeenCalledTimes(1)
    open()
    act(() => actions()[1]!.click())
    expect(native.dialog.revealInFinder).toHaveBeenCalledWith('/Users/yo/app-uno')
  })

  it('teclado: ↓ abre el «+», → entra en el actual, Fin salta a la última acción, Esc vuelve y luego cierra', () => {
    act(() => {
      plus().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).toBe(row())
    press('ArrowRight')
    expect(document.activeElement).toBe(radios()[0])
    press('End')
    expect(document.activeElement).toBe(actions()[1])
    press('Escape')
    expect(document.activeElement).toBe(row())
    press('Escape')
    expect(document.querySelector('[data-testid="composer-menu"]')).toBeNull()
    expect(document.activeElement).toBe(plus())
  })
})

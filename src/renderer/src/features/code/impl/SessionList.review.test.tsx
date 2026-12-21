// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Session } from '@opencode-ai/sdk/v2/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SidebarTree } from '../../../components/SidebarTreeRoot'
import { resetSharedFullDiff } from './full-diff'
import { ChangesPanel } from './panels/ChangesPanel'
import { SessionList } from './SessionList'
import { useCode } from './store'

vi.mock('./panels/useProjectWatch', () => ({ useProjectWatch: () => null }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const directory = '/project'
const status = vi.fn()
const diff = vi.fn()
const patch = (text: string): string => `diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1 +1 @@\n-old\n+${text}\n`
const session = (updated: number, content?: string): Session => ({
  id: 's',
  slug: 's',
  projectID: 'p',
  directory,
  title: 'Prueba',
  version: '1',
  time: { created: 1, updated },
  summary: {
    files: 1,
    additions: 1,
    deletions: 1,
    diffs: content ? [{ file: 'f', patch: patch(content), additions: 1, deletions: 1 }] : undefined
  }
})

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
  Object.defineProperty(window, 'api', { value: { code: { git: { status, diff } } }, configurable: true })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  useCode.setState({
    directory,
    openDirectories: [directory],
    activeSessionID: 's',
    sessionProject: { s: directory },
    sessions: { s: session(100) },
    reviewed: {},
    reviewedSince: null,
    fsVersion: 0
  })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  resetSharedFullDiff()
  vi.resetAllMocks()
})

const mount = async (panel = false): Promise<void> => {
  await act(async () =>
    root.render(
      <>
        <SidebarTree>
          <SessionList />
        </SidebarTree>
        {panel && <ChangesPanel directory={directory} />}
      </>
    )
  )
}
const pending = (): boolean => !!host.querySelector('[data-state="review"]')

describe('revisión en la lista y en el panel Cambios', () => {
  it('el menú marca la actualización actual cuando sólo hay contadores', async () => {
    await mount()
    expect(pending()).toBe(true)
    act(() => host.querySelector<HTMLButtonElement>('[aria-current="page"] button[aria-haspopup="menu"]')!.click())
    const mark = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (item) => item.textContent === 'Marcar como revisada'
    )
    act(() => mark!.click())
    expect(pending()).toBe(false)
    act(() => useCode.setState({ sessions: { s: session(101) } }))
    expect(pending()).toBe(true)
    expect(status).not.toHaveBeenCalled()
  })

  it('aceptar todo guarda el archivo y la sesión, y otro parche de igual tamaño vuelve a quedar pendiente', async () => {
    status.mockResolvedValue({ isRepo: true, files: [{ path: 'f', kind: 'modified', unstaged: true }] })
    diff.mockResolvedValue(patch('azul'))
    useCode.setState({ sessions: { s: session(100, 'azul') } })
    await mount(true)
    const accept = (): HTMLButtonElement => host.querySelector('button[aria-label="Aceptar todo"]')!
    act(() => accept().click())
    expect(pending()).toBe(false)
    expect(useCode.getState().reviewed.s.files.f).toBeTruthy()
    expect(accept().disabled).toBe(true)
    diff.mockResolvedValue(patch('rojo'))
    await act(async () => useCode.setState({ sessions: { s: session(100, 'rojo') }, fsVersion: 1 }))
    expect(pending()).toBe(true)
    expect(accept().disabled).toBe(false)
  })

  it('un estado limpio anterior no da por revisado un cambio posterior de la misma sesión', async () => {
    status.mockResolvedValue({ isRepo: true, files: [] })
    await mount(true)
    expect(pending()).toBe(false)
    act(() => useCode.setState({ sessions: { s: session(101) } }))
    expect(pending()).toBe(true)
    expect(status).toHaveBeenCalledTimes(1)
    await act(async () => useCode.getState().touchFs())
    expect(pending()).toBe(false)
  })

  it('no se puede aceptar una edición nueva mientras sólo se conoce el parche anterior', async () => {
    status.mockResolvedValue({ isRepo: true, files: [{ path: 'f', kind: 'modified', unstaged: true }] })
    diff.mockResolvedValue(patch('azul'))
    await mount(true)
    const accept = (): HTMLButtonElement => host.querySelector('button[aria-label="Aceptar todo"]')!
    expect(accept().disabled).toBe(false)
    let finish!: (value: string) => void
    diff.mockReturnValue(
      new Promise<string>((resolve) => {
        finish = resolve
      })
    )
    await act(async () => useCode.setState({ sessions: { s: session(101) }, fsVersion: 1 }))
    expect(accept().disabled).toBe(true)
    await act(async () => finish(patch('rojo')))
    expect(accept().disabled).toBe(false)
    act(() => accept().click())
    expect(pending()).toBe(false)
  })
})

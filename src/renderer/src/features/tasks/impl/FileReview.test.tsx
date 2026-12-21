// @vitest-environment jsdom
import { vi } from 'vitest'

vi.hoisted(() => vi.unstubAllGlobals())
const cw = vi.hoisted(() => vi.fn())
vi.mock('../bridge', () => ({ cw }))
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setLang } from '@shared/i18n'
import { useLang } from '../../../lib/i18n'
import { FileReview } from './FileReview'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const OK = { status: 'ok', items: [{ ok: true, text: 'Tiene título' }] }
const BAD = {
  status: 'issues',
  items: [
    { ok: true, text: 'Tiene título' },
    { ok: false, text: 'Celdas vacías' },
    { ok: true, text: 'Nota', note: true }
  ]
}

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  setLang('es')
  useLang.setState({ lang: 'es' })
  cw.mockReset()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const f = (path: string, mtime = 1, size = 10) => ({ path, mtime, size })
const show = async (file: ReturnType<typeof f>): Promise<void> => {
  await act(async () => root.render(createElement(FileReview, { file })))
}
const badge = (): HTMLButtonElement => host.querySelector('[data-testid="file-review"]') as HTMLButtonElement
const tick = (): Promise<void> => act(async () => void (await new Promise((r) => setTimeout(r, 5))))

describe('FileReview', () => {
  it('no pinta nada para un archivo que no es Word/Excel/PowerPoint y no pide revisión', async () => {
    await show(f('/x/a.pdf'))
    expect(host.innerHTML).toBe('')
    expect(cw).not.toHaveBeenCalled()
  })

  it('distingue el análisis en curso de la estructura revisada y aclara el alcance visual', async () => {
    let release!: (v: unknown) => void
    cw.mockReturnValue(new Promise((r) => (release = r)))
    await show(f('/x/ok.docx'))
    expect(badge().dataset.status).toBe('none')
    expect(badge().textContent).toContain('Revisando estructura…')
    expect(badge().getAttribute('aria-busy')).toBe('true')
    act(() => badge().click())
    expect(host.textContent).not.toContain('No se pudo')
    release(OK)
    await tick()
    expect(badge().dataset.status).toBe('ok')
    expect(badge().getAttribute('aria-busy')).toBe('false')
    expect(badge().textContent).toContain('Estructura revisada')
    expect(badge().textContent).not.toContain('✔')
    expect(badge().getAttribute('aria-label')).toBe('Estructura revisada · ok.docx')
    expect(host.querySelector('ul')?.getAttribute('aria-label')).toBe('Revisión estructural de ok.docx')
    expect(host.textContent).toContain('La revisión visual del diseño se hace por separado')
    expect(host.textContent).toContain('Tiene título')
  })

  it('con ✘ cuenta los avisos (sin las notas) y la lista aparece al desplegar', async () => {
    cw.mockResolvedValue(BAD)
    await show(f('/x/mal.xlsx'))
    await tick()
    expect(badge().dataset.status).toBe('issues')
    expect(badge().textContent).toContain('1 aviso de estructura')
    expect(badge().title).toContain('revisión visual')
    expect(host.textContent).not.toContain('Celdas vacías')
    act(() => badge().click())
    expect(host.textContent).toContain('Celdas vacías')
    expect(badge().getAttribute('aria-expanded')).toBe('true')
  })

  it('en inglés también separa la revisión estructural de la visual', async () => {
    setLang('en')
    useLang.setState({ lang: 'en' })
    cw.mockResolvedValue({ ...BAD, items: [...BAD.items, { ok: false, text: 'Missing title' }] })
    await show(f('/x/report.xlsx'))
    expect(badge().textContent).toContain('2 structural issues')
    act(() => badge().click())
    expect(host.textContent).toContain('separate visual review')
  })

  it('si el archivo cambia (otra fecha) NO conserva el ✔ anterior mientras se revisa de nuevo', async () => {
    cw.mockResolvedValueOnce(OK)
    await show(f('/x/cambia.pptx', 1))
    await tick()
    expect(badge().dataset.status).toBe('ok')
    let release!: (v: unknown) => void
    cw.mockReturnValueOnce(new Promise((r) => (release = r)))
    await show(f('/x/cambia.pptx', 2))
    expect(badge().dataset.status).toBe('none')
    release(BAD)
    await tick()
    expect(badge().dataset.status).toBe('issues')
    expect(cw).toHaveBeenCalledTimes(2)
  })

  it('si la revisión falla, dice «Sin revisar» y vuelve a intentarlo al abrir la tarjeta de nuevo', async () => {
    cw.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(OK)
    await show(f('/x/roto.docx'))
    await tick()
    expect(badge().dataset.status).toBe('none')
    expect(badge().textContent).toContain('Sin revisar')
    act(() => badge().click())
    expect(host.textContent).toContain('No se pudo revisar la estructura')
    act(() => root.render(null))
    await show(f('/x/roto.docx'))
    expect(cw).toHaveBeenCalledTimes(2)
    expect(badge().dataset.status).toBe('ok')
  })
})

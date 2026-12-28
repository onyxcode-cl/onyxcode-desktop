// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectProfileView } from '@shared/project-profile'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let profile: ProjectProfileView
const calls: Array<[string, unknown]> = []
vi.mock('../../lib/api', () => ({
  call: async (channel: string, req: Record<string, unknown>) => {
    calls.push([channel, req])
    if (channel === 'project:setAccess') profile = { ...profile, access: req.access as ProjectProfileView['access'] }
    if (channel === 'project:vaultSet') {
      profile = { ...profile, vaultNames: [...profile.vaultNames, 'NUEVA'] }
      return { ok: true, saved: ['NUEVA'], problems: [], profile }
    }
    if (channel === 'project:vaultDelete') profile = { ...profile, vaultNames: profile.vaultNames.filter((n) => n !== req.name) }
    return profile
  }
}))

import { ProjectCard } from './ProjectCard'
import { useProjectProfile } from './store'

let host: HTMLDivElement
let root: Root
const FOLDER = '/Users/ben/Documents/prueba'

beforeEach(() => {
  vi.unstubAllGlobals()
  calls.length = 0
  profile = { name: '', access: 'comandos', vaultNames: ['API_KEY', 'CONFIG'], secure: true, linked: [] }
  useProjectProfile.setState({ byFolder: {} })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.querySelectorAll('[role="dialog"]').forEach((d) => d.parentElement?.remove())
})

const flush = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve()
  })
}
const render = async (props: Record<string, unknown> = {}): Promise<void> => {
  act(() =>
    root.render(
      createElement(ProjectCard, {
        folder: FOLDER,
        full: false,
        approvalMode: <button data-testid="permissions" />,
        onAccessSaved: vi.fn(),
        ...props
      })
    )
  )
  await flush()
}
const click = (el: Element | null): void => act(() => (el as HTMLElement).click())

describe('Ficha del proyecto', () => {
  it('la tarjeta muestra nombre de carpeta, nivel y cuántas variables hay, sin ningún valor', async () => {
    await render()
    const card = host.querySelector('[data-testid="project-card"]') as HTMLElement
    expect(card.textContent).toContain('Ficha del proyecto')
    expect(card.textContent).toContain('prueba')
    expect(card.textContent).toContain('Con comandos aprobados')
    expect(card.textContent).toContain('2 variables')
  })

  it('con Acceso completo activo el sello dice Acceso completo', async () => {
    await render({ full: true })
    expect(host.textContent).toContain('Acceso completo')
  })

  it('el ajuste por carpeta guarda solo el permiso de comandos y aplica los cambios', async () => {
    const saved = vi.fn()
    await render({ onAccessSaved: saved })
    expect(host.querySelector('[data-testid="permissions"]')).toBeNull()
    click(host.querySelector('button[aria-label="Editar la ficha del proyecto"]'))
    const dlg = document.querySelector('[role="dialog"]') as HTMLElement
    expect(dlg.querySelectorAll('[data-testid="permissions"]')).toHaveLength(1)
    expect(dlg.querySelector('[role="radiogroup"]')).toBeNull()
    const toggle = dlg.querySelector('[role="switch"]')!
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    click(toggle)
    await flush()
    expect(calls).toContainEqual(['project:setAccess', { folder: FOLDER, access: 'aislado' }])
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    click(toggle)
    await flush()
    expect(calls).toContainEqual(['project:setAccess', { folder: FOLDER, access: 'comandos' }])
    expect(saved).toHaveBeenCalledTimes(2)
  })

  it('en Acceso completo conserva el selector sin ofrecer comandos fuera del aislamiento', async () => {
    await render({ full: true })
    click(host.querySelector('button[aria-label="Editar la ficha del proyecto"]'))
    expect(document.querySelector('[data-testid="permissions"]')).not.toBeNull()
    expect(document.querySelector('[role="switch"]')).toBeNull()
  })

  it('Code no muestra niveles de Overdrive en la tarjeta ni en su diálogo', async () => {
    await render({ approvalMode: undefined, onAccessSaved: undefined })
    expect(host.textContent).not.toContain('Con comandos aprobados')
    click(host.querySelector('button[aria-label="Editar la ficha del proyecto"]'))
    const dlg = document.querySelector('[role="dialog"]')!
    expect(dlg.querySelector('[role="radiogroup"]')).toBeNull()
    expect(dlg.querySelector('[role="switch"]')).toBeNull()
    expect(dlg.querySelector('[data-testid="permissions"]')).toBeNull()
  })

  it('con carpetas (Overdrive) se puede añadir otra con su modo y quitarla', async () => {
    const link = vi.fn(async () => true)
    const unlink = vi.fn(async () => undefined)
    const pick = vi.fn(async () => ({ path: '/Users/ben/Documents/otra' }))
    await render({
      folders: { linked: [{ path: '/Users/ben/Documents/vieja', name: 'vieja', mode: 'ro' }], applied: true, pick, link, unlink }
    })
    click(host.querySelector('button[aria-label="Editar la ficha del proyecto"]'))
    const dlg = document.querySelector('[role="dialog"]') as HTMLElement
    expect(dlg.textContent).toContain('Principal')
    expect(dlg.textContent).toContain('vieja')
    expect(dlg.textContent).toContain('Solo lectura')
    click([...dlg.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Añadir') ?? null)
    await flush()
    expect(pick).toHaveBeenCalled()
    click([...document.querySelectorAll('[role="dialog"] [role="radio"]')].find((b) => b.textContent === 'Solo lectura') ?? null)
    click([...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent?.includes('Añadir carpeta')) ?? null)
    await flush()
    expect(link).toHaveBeenCalledWith('/Users/ben/Documents/otra', 'ro')
    click(document.querySelector('button[aria-label="Quitar vieja"]'))
    expect(unlink).toHaveBeenCalledWith('/Users/ben/Documents/vieja')
  })

  it('sin carpetas (Code) no hay botón Añadir', async () => {
    await render()
    click(host.querySelector('button[aria-label="Editar la ficha del proyecto"]'))
    const dlg = document.querySelector('[role="dialog"]') as HTMLElement
    expect([...dlg.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Añadir')).toBe(false)
  })

  it('la Bóveda lista solo nombres con puntos; agregar y quitar pasan por main', async () => {
    await render()
    click(host.querySelector('button[aria-label="Editar la ficha del proyecto"]'))
    click([...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent?.includes('Bóveda de variables')) ?? null)
    const dlg = document.querySelector('[role="dialog"]') as HTMLElement
    expect(dlg.textContent).toContain('API_KEY')
    expect(dlg.textContent).toContain('••••')
    expect((dlg.querySelector('textarea') as HTMLTextAreaElement).value).toBe('')
    await act(async () => {
      await useProjectProfile.getState().vaultSet(FOLDER, 'NUEVA=valor-123456')
    })
    expect(calls).toContainEqual(['project:vaultSet', { folder: FOLDER, text: 'NUEVA=valor-123456' }])
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('NUEVA')
    expect(document.querySelector('[role="dialog"]')!.textContent).not.toContain('valor-123456')
    click(document.querySelector('button[aria-label="Quitar API_KEY"]'))
    await flush()
    expect(calls).toContainEqual(['project:vaultDelete', { folder: FOLDER, name: 'API_KEY' }])
  })
})

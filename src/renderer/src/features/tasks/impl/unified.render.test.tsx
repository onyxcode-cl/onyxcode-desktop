/** Modo unificado en la pantalla de inicio y los chips: sin selector de dos opciones, carpeta opcional, un único selector de permisos. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))

// zustand en render de servidor devuelve el estado inicial: la bandera y el store se leen de un estado de prueba.
const o = vi.hoisted(() => ({ unified: false, patch: {} as Record<string, unknown> }))
vi.mock('./unified', async (orig) => {
  const mod = await orig<typeof import('./unified')>()
  return { ...mod, useUnifiedApps: () => o.unified }
})
vi.mock('./store', async (orig) => {
  const mod = await orig<typeof import('./store')>()
  const useTasks = Object.assign((sel: (s: unknown) => unknown) => sel({ ...mod.useTasks.getState(), ...o.patch }), mod.useTasks)
  return { ...mod, useTasks }
})

import { AutoModeChip } from './AutoModeChip'
import { Home } from './Home'
import { UnifiedScopeChip } from './ScopePicker'
import { useUnified } from './unified'

afterEach(() => {
  o.unified = false
  o.patch = {}
})
const noop = async (): Promise<void> => undefined
const home = (): string => renderToStaticMarkup(<Home onSend={noop} sendError={null} folderBusy={false} />)

describe('inicio con la bandera', () => {
  it('carpeta opcional y un único selector de permisos', () => {
    o.unified = true
    const html = home()
    expect(html).not.toContain('radiogroup')
    expect(html).not.toContain('data-testid="scope-folder"')
    expect(html).not.toContain('El computador completo')
    expect(html).toContain('Chat sin carpeta')
    expect(html).toContain('Solicitar aprobación')
    // «Avanzado: sin aislamiento» ya no está en la portada: vive en Ajustes › Overdrive.
    expect(html).not.toContain('unified-advanced')
    expect(html).not.toContain('Avanzado: sin aislamiento')
  })
  it('sin la bandera: mismo selector de permisos y carpeta obligatoria', () => {
    const html = home()
    expect(html).not.toContain('radiogroup')
    expect(html.match(/data-testid="auto-mode-chip"/g)).toHaveLength(1)
    expect(html).not.toContain('unified-advanced')
    expect(html).not.toContain('Chat sin carpeta')
  })
  it('con la carpeta del chat el inicio no dice «Trabajará dentro de …», el chip dice «Chat sin carpeta» y la portada no ofrece «Avanzado»', () => {
    o.unified = true
    useUnified.setState({ chatFolder: '/Users/x/Lazunox/Chats/20261027-d82fb4' })
    o.patch = { folder: '/Users/x/Lazunox/Chats/20261027-d82fb4', phase: 'ready' }
    const html = home()
    expect(html).not.toContain('Trabajará dentro de')
    expect(html).not.toContain('20261027-d82fb4</')
    expect(html).not.toContain('Limitado a tu carpeta')
    expect(html).toContain('Chat sin carpeta')
    expect(html).not.toContain('chat nuevo')
    expect(html).toContain('Escribe lo que necesitas')
    expect(html).not.toContain('unified-advanced')
    useUnified.setState({ chatFolder: null })
  })
  it('sin carpeta las sugerencias no dicen «esta carpeta»', () => {
    o.unified = true
    const html = home()
    expect(html).not.toContain('esta carpeta')
    expect(html).not.toContain('la carpeta que elijas')
    expect(html).toContain('la ubicación que te indique')
  })
  it('sin la bandera las sugerencias dicen «esta carpeta» como siempre', () => {
    expect(home()).toContain('esta carpeta')
  })
  it('en Control total no se ofrece de nuevo el enlace «Avanzado»', () => {
    o.unified = true
    o.patch = { fullAccess: true }
    expect(home()).not.toContain('unified-advanced')
    expect(home()).toContain('Acceso completo')
  })
})

describe('chips', () => {
  it('los permisos se ven siempre con la bandera, aunque el interruptor maestro esté apagado', () => {
    o.unified = true
    o.patch = { autoMode: { settings: { enabled: false, folders: [], tasks: [], viewApps: [] }, log: [], policyDisabled: false } }
    const html = renderToStaticMarkup(<AutoModeChip />)
    expect(html).toContain('Solicitar aprobación')
    expect(html).toContain('auto-mode-chip')
  })
  it('sin la bandera y con el maestro apagado se puede elegir cómo aprobar', () => {
    o.patch = { autoMode: { settings: { enabled: false, folders: [], tasks: [], viewApps: [] }, log: [], policyDisabled: false } }
    expect(renderToStaticMarkup(<AutoModeChip />)).toContain('Solicitar aprobación')
  })
  it('el chip de la barra superior dice «Carpeta: <nombre>» o «Chat sin carpeta», sin ofrecer cambiar de modo', () => {
    o.patch = { folder: '/Users/x/Proyecto' }
    let html = renderToStaticMarkup(<UnifiedScopeChip />)
    expect(html).toContain('Carpeta: Proyecto')
    expect(html).not.toContain('<button')
    useUnified.setState({ chatFolder: '/Users/x/Lazunox/Chats/abc' })
    o.patch = { folder: '/Users/x/Lazunox/Chats/abc' }
    html = renderToStaticMarkup(<UnifiedScopeChip />)
    expect(html).toContain('Chat sin carpeta')
    expect(html).not.toContain('Sin carpeta elegida')
    // Una carpeta con forma parecida pero que no es la de este chat (chat antiguo) se nombra «Chat sin carpeta», nunca con el id.
    o.patch = { folder: '/Users/x/Lazunox/Chats/20261027-d82fb4' }
    html = renderToStaticMarkup(<UnifiedScopeChip />)
    expect(html).toContain('Chat sin carpeta')
    expect(html).not.toContain('>Carpeta: 20261027-d82fb4')
    useUnified.setState({ chatFolder: null })
  })
  it.each([true, false])('en Acceso completo indica la carpeta sin duplicar el selector (plain=%s)', (plain) => {
    o.patch = { fullAccess: true, folder: '/Users/x/Proyecto', activeTaskId: 'ses_1' }
    const html = renderToStaticMarkup(<UnifiedScopeChip plain={plain} />)
    expect(html).toContain('Proyecto')
    expect(html).not.toContain('Sin aislamiento')
    expect(html).not.toContain('<button')
    expect(html).not.toContain('auto-mode-chip')
  })
})

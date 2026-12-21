import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { getLang, setLang } from '@shared/i18n'
import { PageHeader } from '../components/PageHeader'
import { SidebarTree } from '../components/SidebarTreeRoot'
import { ChatSessionList } from '../features/chat/ChatSessionList'
import { useLang } from '../lib/i18n'
import { useUi } from '../stores/ui'
import { CommandPalette } from './CommandPalette'
import { Sidebar } from './Sidebar'

/** `renderToStaticMarkup` lee `getInitialState()` de zustand: se siembra también ese objeto y se restaura al terminar. */
const base = { ...useUi.getInitialState() }
function seed(patch: Partial<ReturnType<typeof useUi.getState>>): void {
  useUi.setState(patch)
  Object.assign(useUi.getInitialState(), patch)
}
const reset = (): void => {
  useUi.setState(base)
  Object.assign(useUi.getInitialState(), base)
}

const render = (): string => renderToStaticMarkup(createElement(Sidebar))

describe('barra lateral de escritorio (riel + lista, propuesta D)', () => {
  afterEach(reset)

  /** El riel es el primer `<aside>`; la lista, lo que sigue a `data-list` (si se dibuja). */
  const railOf = (html: string): string => html.slice(html.indexOf('<aside'), html.indexOf('</aside>'))
  const listOf = (html: string): string => html.slice(html.indexOf('data-list'))

  it('el riel lleva cinco modos con icono y nombre visible, solo el activo lleva aria-current', () => {
    seed({ mode: 'code', settingsOpen: false })
    const rail = railOf(render())
    expect(rail).toMatch(/sb-rail-handle drag[^>]*><\/div><div class="sb-rail-body/)
    expect(rail.match(/<nav aria-label="Modo"[^>]*>/g)).toHaveLength(1)
    const nav = rail.slice(rail.indexOf('<nav aria-label="Modo"'), rail.indexOf('</nav>'))
    expect(nav.match(/<button/g)).toHaveLength(5)
    expect(nav.match(/<svg/g)).toHaveLength(5)
    for (const name of ['Chat', 'Code', 'Overdrive', 'Rutinas', 'Galería']) {
      expect(nav).toContain(`<span>${name}</span>`)
      expect(nav).toContain(`aria-label="${name}`)
    }
    expect(nav).toContain('aria-label="Galería · Lo que has creado"')
    expect(nav.match(/aria-current="page"/g)).toHaveLength(1)
    expect(nav).toMatch(/aria-label="Code" aria-current="page"/)
  })

  it('en inglés mantiene la etiqueta breve y el nombre completo de la galería', () => {
    const before = getLang()
    const initial = useLang.getInitialState()
    const previous = initial.lang
    try {
      setLang('en')
      initial.lang = 'en'
      seed({ mode: 'gallery', settingsOpen: false })
      const rail = railOf(render())
      expect(rail).toContain('<span>Routines</span>')
      expect(rail).toContain('<span>Gallery</span>')
      expect(rail).toContain('aria-label="Gallery · What you have created" aria-current="page"')
    } finally {
      initial.lang = previous
      setLang(before)
    }
  })

  it('en el chat vacío se identifica la sección donde se guardarán las conversaciones', () => {
    const html = renderToStaticMarkup(
      createElement(
        SidebarTree,
        null,
        createElement(ChatSessionList, {
          sessions: [],
          activeId: null,
          onSelect: () => undefined,
          onRename: () => undefined,
          onDelete: () => undefined
        })
      )
    )
    expect(html).toContain('>Conversaciones</h3>')
    expect(html).toContain('>Tu primera conversación aparecerá aquí.</p>')
  })

  it('con Ajustes abierto el modo pierde aria-current y Ajustes queda pulsado', () => {
    seed({ mode: 'code', settingsOpen: true })
    const html = render()
    expect(html).not.toContain('aria-current="page"')
    expect(html).toMatch(/aria-label="Ajustes" aria-pressed="true"/)
  })

  it('el pie del riel trae Ayuda, Tema y Ajustes con nombre accesible', () => {
    seed({ mode: 'chat', settingsOpen: false })
    const rail = railOf(render())
    for (const name of ['Ayuda', 'Cambiar tema', 'Ajustes']) expect(rail).toContain(`aria-label="${name}"`)
  })

  it('la lista muestra el nombre del modo, la acción para crear, el acceso a la paleta, el árbol y la conexión', () => {
    seed({ mode: 'chat', settingsOpen: false })
    const html = render()
    const list = listOf(html)
    // La maqueta no lleva marca: el nombre de la app no se dibuja en la barra.
    expect(html).not.toContain('>Lazunox</span>')
    // El nombre anterior no puede aparecer (se arma en dos trozos para que esta guardia no lo encuentre en el propio archivo).
    expect(html).not.toMatch(new RegExp(['on', 'yx'].join(''), 'i'))
    expect(list).toMatch(/<h2[^>]*class="drag [^>]*><span[^>]*>Chat<\/span><\/h2>/)
    expect(list).toContain('data-sidebar-toggle="" aria-expanded="true"')
    expect(list).not.toContain('data-floating')
    // «Nueva»: atajo en aria-keyshortcuts y en el título (la maqueta no lo dibuja).
    expect(list).toMatch(
      /<button[^>]*title="Nueva conversación \(⌘N\)"[^>]*aria-keyshortcuts="⌘N"[^>]*sb-new[^>]*>.*?Nueva conversación<\/span><\/button>/
    )
    expect(list).toMatch(
      /aria-label="Buscar o ir a…"[^>]*aria-keyshortcuts="⌘K"[^>]*sb-search[^>]*>.*?>Buscar…<\/span><span aria-hidden="true"[^>]*>⌘K<\/span>/
    )
    expect(list).not.toContain('Sin proyecto')
    expect(list).toContain('role="tree" aria-label="Proyectos y conversaciones"')
    expect(list).toContain('sb-status')
    expect(list).toContain('>Iniciando…</span>')
    // Ajustes, Ayuda y Tema viven en el riel, no en la lista.
    expect(list).not.toContain('aria-label="Ajustes"')
  })

  it('en Code el botón principal es «Nuevo proyecto» (pide la carpeta de una vez); en los demás modos sigue el de siempre', () => {
    seed({ mode: 'code', settingsOpen: false })
    const code = render()
    expect(code).toContain('>Nuevo proyecto<')
    expect(code).not.toContain('>Nueva sesión<')
    seed({ mode: 'tasks', settingsOpen: false })
    const tasks = render()
    expect(tasks).toContain('>Nueva tarea<')
    expect(listOf(tasks)).toMatch(/>Overdrive<\/span><\/h2>/)
    expect(listOf(tasks).match(/type="search"/g)).toHaveLength(1)
    expect(listOf(tasks)).toContain('aria-label="Buscar tareas"')
    expect(tasks).not.toContain('>Nuevo proyecto<')
  })

  it('en Code ya no hay pestañas «Todas / Activas / Cambios» (la lista es corrida, como la de Overdrive)', () => {
    seed({ mode: 'code', settingsOpen: false })
    const html = render()
    expect(html).not.toContain('aria-label="Filtrar sesiones"')
    expect(html).not.toContain('aria-label="Filtrar: con cambios"')
    // Un filtro que quedó guardado de antes tampoco debe esconder sesiones.
    seed({ mode: 'code', sessionFilter: 'review' })
    expect(render()).not.toContain('aria-label="Filtrar sesiones"')
  })

  it('en Code las acciones de proyecto (abrir carpeta, recientes) van discretas en la franja superior de la lista', () => {
    seed({ mode: 'code', settingsOpen: false })
    const head = listOf(render()).split('Nueva sesión')[0]
    expect(head).toContain('aria-label="Proyectos recientes"')
    expect(head).toMatch(/aria-label="Ocultar barra lateral/)
    expect(head).not.toContain('>Proyectos</span>')
  })

  it('plegada: solo el riel (sin lista), con «Mostrar», «Nueva» y «Buscar» en él', () => {
    seed({ mode: 'chat', settingsOpen: false, sidebarCollapsed: true })
    const html = render()
    expect(html).toContain('data-collapsed=""')
    expect(html).not.toContain('data-list')
    expect(html).not.toContain('>Lazunox<')
    expect(html).toContain('<nav aria-label="Modo"')
    for (const name of ['Mostrar barra lateral', 'Nueva conversación', 'Buscar o ir a…', 'Chat', 'Code', 'Ajustes']) {
      expect(html).toContain(`aria-label="${name}"`)
    }
    expect(html).toContain('data-sidebar-toggle="" aria-expanded="false"')
    expect(html).toContain('<span>Overdrive</span>')
    expect(html.match(/aria-current="page"/g)).toHaveLength(1)
  })

  it('Rutinas no tiene lista: solo el riel, sin botón «Mostrar» (no hay qué mostrar)', () => {
    seed({ mode: 'routines', settingsOpen: false })
    const html = render()
    expect(html).not.toContain('data-list')
    expect(html).not.toContain('aria-label="Mostrar barra lateral"')
    expect(html).toContain('aria-label="Buscar o ir a…"')
  })

  it('ventana angosta: la lista se pliega sola a riel y, abierta, va superpuesta', () => {
    seed({ mode: 'code', settingsOpen: false, narrow: true, narrowOpen: false })
    expect(render()).not.toContain('data-list')
    seed({ narrowOpen: true })
    const html = render()
    expect(html).toContain('data-list')
    expect(listOf(html)).toContain('absolute inset-y-0 left-full z-30')
    expect(listOf(html)).toContain('data-floating=""')
  })
})

describe('paleta de comandos de escritorio', () => {
  afterEach(reset)

  it('velo propio, atajos como tecla y «Actual» como insignia', () => {
    seed({ paletteOpen: true, mode: 'chat' })
    const html = renderToStaticMarkup(createElement(CommandPalette))
    expect(html).toContain('bg-(--scrim)')
    expect(html).not.toContain('bg-black/40')
    expect(html).toMatch(/<kbd class="kbd shrink-0 border-0 bg-active text-muted">⌘N<\/kbd>/)
    expect(html).toMatch(/<span class="shrink-0 rounded-full bg-active[^"]*">Actual<\/span>/)
    expect(html).toMatch(/<kbd class="kbd border-0 bg-active text-muted">Esc<\/kbd> cerrar/)
    expect(html).not.toContain('uppercase')
  })
})

describe('cabecera de vista', () => {
  it('suma --header-inset solo con desk: y conserva las clases base', () => {
    const page = renderToStaticMarkup(createElement(PageHeader, { title: 'x' }))
    expect(page).toContain('px-6')
    expect(page).toContain('desk:pl-[calc(var(--header-inset,0px)+24px)]')
    const ws = renderToStaticMarkup(createElement(PageHeader, { title: 'x', variant: 'workspace' }))
    expect(ws).toContain('desk:pl-[calc(var(--header-inset,0px)+16px)]')
  })
})

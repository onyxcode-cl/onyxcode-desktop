import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Window } from 'happy-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { seriousWarning } from './content-review'
import { warningCategory } from './refinement'

// Ejecuta las funciones exactas que el worker envía a Chromium (resources/video/auto-timeline.mjs).
// GSAP no es dependencia del repositorio: un doble mínimo reproduce lo que importa de from(),
// que fija su destino con el estilo calculado del elemento al crearse y lo vuelve a medir tras invalidate().
// La comprobación con GSAP 3.15.0 real está en Revision-Lazunox/continuacion-2026-12-18/video-ejecucion.
const read = (file: string): string => readFileSync(join(__dirname, '../../../resources/video', file), 'utf8').replace(/export /g, '')
type Fn = (...args: never[]) => unknown
const lib = new Function(
  read('auto-timeline.mjs') +
    ';return {adoptTimeline,scriptHint,repairHiddenFroms,hiddenTextContainers,explainHidden,stackedScenes,faintText,syncCssAnimations,disableCssTransitions,timelineFindings,unpaintedTargets}'
)() as Record<string, Fn>
const tools = new Function(read('offline-tools.mjs') + ';return {groupWarnings}')() as {
  groupWarnings: (items: { time?: number; message: string; selector?: string }[]) => string[]
}
const adoptTimeline = lib.adoptTimeline as () => { adoptada: string | null; pausada: boolean }
const scriptHint = lib.scriptHint as (message: string) => string | undefined
const repairHiddenFroms = lib.repairHiddenFroms as () => string[]
const hiddenTextContainers = lib.hiddenTextContainers as () => string[]
const explainHidden = lib.explainHidden as (
  s: string[]
) => { selector: string; label: string; conAnimacion: boolean; hijosAnimados: boolean }[]
const stackedScenes = lib.stackedScenes as (size: { width: number; height: number }) => string[]
const faintText = lib.faintText as () => { text: string; ratio: number }[]
const syncCssAnimations = lib.syncCssAnimations as (time: number) => number
const disableCssTransitions = lib.disableCssTransitions as () => number
const timelineFindings = lib.timelineFindings as (data: object) => { time?: number; message: string; selector?: string; code?: string }[]

let win: Window
beforeEach(() => {
  win = new Window({ width: 1080, height: 1920 })
  vi.stubGlobal('window', win)
  vi.stubGlobal('document', win.document)
  vi.stubGlobal('Element', win.Element)
  vi.stubGlobal('NodeFilter', win.NodeFilter)
  vi.stubGlobal('getComputedStyle', win.getComputedStyle.bind(win))
})
afterEach(() => vi.unstubAllGlobals())

interface FakeTween {
  vars: Record<string, unknown>
  targets: () => Element[]
  duration: () => number
  globalTime: (t: number) => number
  render: (time: number) => void
  invalidate: () => void
}
/** Doble de GSAP: from() mide su destino al crearse (immediateRender) y lo vuelve a medir tras invalidate(). */
function fakeGsap() {
  const children: FakeTween[] = []
  let paused = false
  const opacityOf = (el: Element): number => Number(getComputedStyle(el).opacity || '1')
  const tl = {
    paused: (value?: boolean) => (value === undefined ? paused : (paused = value)),
    pause: () => {
      paused = true
      return tl
    },
    seek: (time: number) => {
      for (const child of children) child.render(time)
      return tl
    },
    duration: () => Math.max(0, ...children.map((c) => c.globalTime(c.duration()))),
    globalTime: (t: number) => t,
    getChildren: () => children,
    invalidate: () => {
      for (const child of children) child.invalidate()
      return tl
    },
    from: (selector: string, vars: { opacity: number; duration: number }, start: number) => {
      const el = document.querySelector(selector)! as HTMLElement
      // immediateRender: mide el destino con el estilo calculado y aplica el valor inicial al crearse.
      let end: number | undefined = opacityOf(el)
      el.style.opacity = String(vars.opacity)
      const tween: FakeTween = {
        vars: { ...vars, runBackwards: 1, immediateRender: true },
        targets: () => [el],
        duration: () => vars.duration,
        globalTime: (t) => start + t,
        render: (time) => {
          // Tras invalidate() el destino se vuelve a medir con el estilo actual, en línea incluido.
          if (end === undefined) end = opacityOf(el)
          const p = Math.min(1, Math.max(0, (time - start) / vars.duration))
          el.style.opacity = String(vars.opacity + (end - vars.opacity) * p)
        },
        invalidate: () => (end = undefined)
      }
      children.push(tween)
      return tl
    }
  }
  return tl
}

// Reducción del HTML original de la vista previa 224040 (fuente-210006): escenas con opacity:0 en el CSS
// y entradas from({opacity:0}). La exportación 294644 salió vacía de 0 a 14.75 s.
function scenes(css = '.scene{position:absolute;width:1080px;height:1920px;opacity:0}') {
  document.write(`<style>${css}</style>
    <div id="main" data-composition-id="main" data-width="1080" data-height="1920" data-duration="15">
      <div class="scene" id="s1"><div class="title">Lazunox</div></div>
      <div class="scene" id="s2"><div class="title">Pide una tarea</div></div>
      <div class="scene" id="s3"><div class="title">Revisa el resultado</div></div>
    </div>`)
}

describe('timeline del autor', () => {
  it('adopta la timeline registrada con el id de la composición o sin registrar, y la pausa', () => {
    document.write('<div data-composition-id="intro"></div>')
    const tl = fakeGsap()
    tl.paused(false)
    ;(window as unknown as { __timelines: object }).__timelines = { intro: tl }
    expect(adoptTimeline()).toEqual({ adoptada: 'id', pausada: true })
    expect((window as unknown as { __timelines: { main: unknown } }).__timelines.main).toBe(tl)
    expect(tl.paused()).toBe(true)
  })
  it('usa la única timeline raíz con animaciones cuando el autor no la registró', () => {
    document.write('<div data-composition-id="main"><p id="a">Hola</p></div>')
    const tl = fakeGsap().from('#a', { opacity: 0, duration: 1 }, 0)
    const empty = { ...fakeGsap(), getChildren: () => [] }
    ;(window as unknown as { gsap: object }).gsap = { globalTimeline: { getChildren: () => [tl, empty] } }
    expect(adoptTimeline()).toEqual({ adoptada: 'sin-registrar', pausada: true })
  })
  it('no adopta una timeline a medias tras un error del script ni elige entre varias', () => {
    document.write('<div data-composition-id="main"><p id="a">Hola</p></div>')
    const one = fakeGsap().from('#a', { opacity: 0, duration: 1 }, 0)
    const two = fakeGsap().from('#a', { opacity: 0, duration: 1 }, 1)
    const w = window as unknown as { gsap: object; __lzxScriptError?: object; __timelines?: { main?: unknown } }
    w.gsap = { globalTimeline: { getChildren: () => [one] } }
    w.__lzxScriptError = { line: 1, column: 2079, message: 'Uncaught TypeError: tl.label is not a function' }
    expect(adoptTimeline().adoptada).toBeNull()
    expect(w.__timelines?.main).toBeUndefined()
    delete w.__lzxScriptError
    w.gsap = { globalTimeline: { getChildren: () => [one, two] } }
    expect(adoptTimeline().adoptada).toBeNull()
  })
})

describe('corrección concreta de errores del script', () => {
  beforeEach(() => {
    class Animation {
      seek() {}
      pause() {}
      play() {}
      totalDuration() {}
    }
    class Timeline extends Animation {
      to() {}
      from() {}
      fromTo() {}
      set() {}
      addLabel() {}
      removeLabel() {}
      nextLabel() {}
      getChildren() {}
    }
    ;(window as unknown as { gsap: object }).gsap = { core: { Timeline }, timeline: () => undefined, to: () => undefined }
  })
  it('tl.label() propone addLabel con su uso, sin alternativas que confundan (lightning374, vista previa 190747)', () => {
    const hint = scriptHint('index.html, línea 1, columna 2079. Uncaught TypeError: tl.label is not a function')!
    expect(hint).toContain('tl.label() no existe en GSAP 3')
    expect(hint).toContain('tl.addLabel("nombre", segundos)')
    expect(hint).not.toContain('nextLabel')
    expect(scriptHint('Uncaught TypeError: tl.wait is not a function')).toContain('no existe en GSAP 3')
  })
  it('una timeline declarada dentro de DOMContentLoaded explica el alcance (lightning374, vista previa 86606)', () => {
    document.write(
      '<script>document.addEventListener("DOMContentLoaded", function(){ const tl = gsap.timeline({paused:true}) }); tl.play()</script>'
    )
    const hint = scriptHint('index.html, línea 68, columna 5. Uncaught ReferenceError: tl is not defined')!
    expect(hint).toContain('"tl" se declara dentro de una función')
    expect(hint).toContain('DOMContentLoaded')
    expect(hint).toContain('window.__timelines={main:tl}')
    // Caso real, en dos ensayos: `color: #ffcc00` sin comillas dentro de un tween.
    const color = scriptHint("Uncaught SyntaxError: Private field '#ffcc00' must be declared in an enclosing class")!
    expect(color).toContain('escribe "#ffcc00" en vez de #ffcc00')
    expect(scriptHint('Uncaught ReferenceError: gsap is not defined')).toContain('assets/vendor/gsap.min.js')
    expect(scriptHint('Uncaught ReferenceError: escena is not defined')).toContain('no existe al ejecutar el script')
  })
  it('selector nulo y sintaxis tienen su corrección; un error desconocido no inventa una', () => {
    expect(scriptHint("Uncaught TypeError: Cannot read properties of null (reading 'style')")).toContain('selector')
    expect(scriptHint('Uncaught SyntaxError: Unexpected end of input')).toContain('sintaxis')
    expect(scriptHint('Uncaught RangeError: Maximum call stack size exceeded')).toBeUndefined()
  })
})

describe('entradas from() que no muestran nada', () => {
  it('completa hacia opacidad 1 una entrada de 0 a 0 y conserva sus tiempos (lightning374, exportación 294644)', () => {
    scenes()
    const tl = fakeGsap()
    tl.from('#s1', { opacity: 0, duration: 1 }, 0).from('#s2', { opacity: 0, duration: 1 }, 5).from('#s3', { opacity: 0, duration: 1 }, 10)
    ;(window as unknown as { __timelines: object }).__timelines = { main: tl }
    // Antes: al terminar cada entrada el elemento sigue invisible.
    tl.seek(1)
    expect(getComputedStyle(document.querySelector('#s1')!).opacity).toBe('0')
    expect(repairHiddenFroms()).toEqual(['#s1 (opacity)', '#s2 (opacity)', '#s3 (opacity)'])
    tl.seek(0)
    expect(Number(getComputedStyle(document.querySelector('#s1')!).opacity)).toBe(0)
    tl.seek(0.5)
    expect(Number(getComputedStyle(document.querySelector('#s1')!).opacity)).toBeCloseTo(0.5)
    tl.seek(11)
    expect(Number(getComputedStyle(document.querySelector('#s3')!).opacity)).toBe(1)
    expect(hiddenTextContainers()).toEqual([])
  })
  it('no toca una entrada que ya funciona ni una opacidad parcial', () => {
    scenes('.scene{position:absolute;width:1080px;height:1920px}')
    const tl = fakeGsap()
    tl.from('#s1', { opacity: 0, duration: 1 }, 0).from('#s2', { opacity: 0.5, duration: 1 }, 5)
    ;(window as unknown as { __timelines: object }).__timelines = { main: tl }
    expect(repairHiddenFroms()).toEqual([])
    tl.seek(0.5)
    expect(Number(getComputedStyle(document.querySelector('#s1')!).opacity)).toBeCloseTo(0.5)
  })
})

describe('causa de un plano vacío o mezclado', () => {
  it('nombra el contenedor más externo que oculta el texto y si alguna animación lo muestra', () => {
    scenes()
    expect(hiddenTextContainers()).toEqual(['#s1', '#s2', '#s3'])
    const tl = fakeGsap()
    // Solo se anima un hijo: la escena sigue invisible (fuente-85368: .scene{opacity:0} y from en «#scene1 .title»).
    tl.from('#s1 .title', { opacity: 0, duration: 1 }, 0)
    ;(window as unknown as { __timelines: object }).__timelines = { main: tl }
    expect(explainHidden(['#s1', '#s2'])).toEqual([
      { selector: '#s1', label: '#s1', conAnimacion: false, hijosAnimados: true },
      { selector: '#s2', label: '#s2', conAnimacion: false, hijosAnimados: false }
    ])
  })
  it('detecta escenas a pantalla completa visibles a la vez (lightning374, vista previa 331711)', () => {
    scenes('.scene{position:absolute;width:1080px;height:1920px;opacity:1}')
    vi.spyOn(win.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new win.DOMRect(0, 0, 1080, 1920))
    expect(stackedScenes({ width: 1080, height: 1920 })).toEqual(['#s1', '#s2', '#s3'])
    ;(document.querySelector('#s2') as HTMLElement).style.opacity = '0.3'
    ;(document.querySelector('#s3') as HTMLElement).style.opacity = '0'
    expect(stackedScenes({ width: 1080, height: 1920 })).toEqual([])
  })
  it('detecta texto del mismo color que su fondo liso (lightning36: título #1a73e6 sobre fondo #1a73e6)', () => {
    document.write(`<div id="root" data-composition-id="main" style="background:#1a73e6">
      <div id="t" style="color:#1a73e6">Lazunox</div><div id="u" style="color:#ffffff">Pide una tarea</div></div>`)
    vi.spyOn(win.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new win.DOMRect(0, 0, 300, 80))
    expect(faintText()).toEqual([{ text: 'Lazunox', ratio: 1 }])
  })
})

describe('avisos accionables', () => {
  const all = (findings: { message: string }[]): string[] => findings.map((f) => f.message)
  it('solo explica lo oculto en todos los instantes, ignora fundidos breves y nunca añade un aviso grave', () => {
    const findings = timelineFindings({
      hidden: [['#s2', '#s3'], ['#s3'], ['#s3']],
      explanations: [
        { selector: '#s2', label: '#s2', conAnimacion: false, hijosAnimados: false },
        { selector: '#s3', label: '#s3', conAnimacion: false, hijosAnimados: true }
      ],
      stacked: [
        // Fundido cruzado de medio segundo: no se avisa.
        { time: 5, names: ['#s1', '#s2'] },
        { time: 5.25, names: ['#s1', '#s2'] },
        // Tres escenas a la vez todo el clip (vista previa 331711): sí.
        ...[0, 0.25, 0.5, 0.75, 1, 1.25].map((time) => ({ time: 8 + time, names: ['#s1', '#s2', '#s3'] }))
      ],
      faint: [{ time: 2.5, text: 'Lazunox', ratio: 1 }],
      repaired: ['#s1 (opacity)'],
      adoption: { adoptada: 'sin-registrar', pausada: true },
      gsapWarnings: [
        'GSAP target #escena4 not found. https://gsap.com',
        'Invalid property blur set to 5 Missing plugin? gsap.registerPlugin()'
      ]
    })
    const messages = all(findings)
    expect(messages.some((m) => m.startsWith('#s2'))).toBe(false)
    expect(messages.find((m) => m.startsWith('#s3'))).toContain('solo se animan sus hijos')
    expect(messages.find((m) => m.startsWith('Entrada corregida'))).toContain('#s1 (opacity) usaba from() con opacidad 0')
    expect(findings.filter((f) => f.code === 'escenas-a-la-vez').map((f) => f.time)).toEqual([8, 8.25, 8.5, 8.75, 9, 9.25])
    expect(messages.some((m) => m.includes('GSAP no encontró #escena4'))).toBe(true)
    expect(messages.some((m) => m.includes('"Lazunox" casi no contrasta con su fondo liso'))).toBe(true)
    expect(messages.some((m) => m.includes('window.__timelines={main:tl}'))).toBe(true)
    // Explican la causa sin endurecer ni rebajar la puerta: los avisos graves siguen siendo los de vacío o tapado.
    for (const message of messages) {
      expect(seriousWarning(message)).toBe(false)
      expect(message.length).toBeLessThanOrEqual(320)
    }
  })
  it('la causa del vacío aparece antes que sus síntomas', () => {
    const [cause] = all(
      timelineFindings({
        hidden: [['#s1']],
        explanations: [{ selector: '#s1', label: '#s1', conAnimacion: false, hijosAnimados: false }]
      })
    )
    const grouped = tools.groupWarnings([
      ...[0, 0.25, 0.5, 0.75, 1, 1.25, 1.5].map((time) => ({
        time,
        message: 'cuadro casi vacío: no hay contenido visible dentro del lienzo',
        selector: '#main'
      })),
      { message: cause!, selector: '#s1' }
    ])
    expect(grouped[0]).toContain('#s1 no se ve en todo el clip')
    expect(grouped[1]).toContain('cuadro casi vacío')
  })
})

// lightning36 (fuente-278541): un spinner con @keyframes daba otro cuadro según el orden de los saltos,
// y las transiciones CSS de lightning374 (fuente-134776) suavizaban con el reloj del navegador.
describe('reloj único para CSS', () => {
  it('ata las @keyframes al segundo del video y deja las transiciones fuera', () => {
    class CSSAnimation {
      currentTime = 0
      paused = false
      pause(): void {
        this.paused = true
      }
    }
    class CSSTransition extends CSSAnimation {}
    const spin = new CSSAnimation()
    const fade = new CSSTransition()
    Object.setPrototypeOf(fade, Object.create(Object.prototype, { pause: { value: () => undefined } }))
    vi.stubGlobal('CSSAnimation', CSSAnimation)
    ;(document as unknown as { getAnimations: () => object[] }).getAnimations = () => [spin, fade]
    expect(syncCssAnimations(2.5)).toBe(1)
    expect(spin).toMatchObject({ paused: true, currentTime: 2500 })
    expect(syncCssAnimations(Number.NaN)).toBe(0)
  })
  it('desactiva las transiciones CSS de la composición una sola vez', () => {
    document.write(
      '<div data-composition-id="main"><div id="a" style="transition-property: opacity; transition-duration: 0.5s">Hola</div><div id="b">Sin</div></div>'
    )
    expect(disableCssTransitions()).toBe(1)
    disableCssTransitions()
    expect(document.querySelectorAll('#lzx-sin-transiciones')).toHaveLength(1)
  })
  it('explica la sincronía sin convertirla en aviso grave', () => {
    const messages = timelineFindings({ cssSynced: 2, transitions: 3 }).map((f) => f.message)
    expect(messages).toHaveLength(2)
    for (const message of messages) expect(seriousWarning(message)).toBe(false)
  })
})

describe('elementos animados que no pintan nada', () => {
  const unpaintedTargets = lib.unpaintedTargets as () => string[]
  const animate = (html: string, targets: Record<string, Record<string, unknown>>): string[] => {
    document.body.innerHTML = `<div data-composition-id="main">${html}</div>`
    const children = Object.entries(targets).map(([sel, vars]) => ({ vars, targets: () => [...document.querySelectorAll(sel)] }))
    ;(window as unknown as Record<string, unknown>).__timelines = { main: { getChildren: () => children } }
    return unpaintedTargets()
  }
  it('señala la forma vacía que la timeline mueve, no la que tiene fondo, borde, texto o dibujo', () => {
    // Caso real oferta-barrio (22-12): `.forma` de 300×300 sin fondo, animada diez segundos; el MP4 quedó en texto quieto sobre negro.
    const html = `<div class="forma" style="width:300px;height:300px"></div><div id="caja" style="background-color:rgb(200,30,30)"></div>
      <div id="marco" style="border:4px solid rgb(0,0,0)"></div><p id="t">Oferta</p><div id="dibujo"><svg><circle r="4"></circle></svg></div>
      <div id="grupo"><span><b style="background-color:rgb(1,2,3)"></b></span></div><div id="hueco" style="background-color:rgba(0,0,0,0)"><i></i></div>`
    const move = { x: 100 }
    expect(
      animate(html, { '.forma': move, '#caja': move, '#marco': move, '#t': move, '#dibujo': move, '#grupo': move, '#hueco': move })
    ).toEqual(['.forma', '#hueco'])
  })
  it('el espacio de un texto animado letra a letra no cuenta, ni una pieza hermana de otras que sí se ven', () => {
    expect(animate('<i class="letra">a</i><i class="letra"> </i><i class="letra">b</i>', { '.letra': { y: 10 } })).toEqual([])
    expect(animate('<b class="pieza" style="background-color:rgb(9,9,9)"></b><b class="pieza"></b>', { '.pieza': { y: 10 } })).toEqual([])
    expect(animate('<b class="pieza"></b><b class="pieza"></b>', { '.pieza': { y: 10 } })).toEqual(['.pieza'])
  })
  it('no afirma nada si la animación pone el color ni si no hay timeline', () => {
    expect(animate('<div id="luz"></div>', { '#luz': { backgroundColor: '#f00' } })).toEqual([])
    ;(window as unknown as Record<string, unknown>).__timelines = undefined
    expect(unpaintedTargets()).toEqual([])
  })
  it('el aviso dice qué falta, no bloquea y se atiende antes que la quietud', () => {
    const [finding] = timelineFindings({ unpainted: ['.forma', '.forma'] })
    expect(finding!.message).toContain('anima .forma, pero no pinta nada')
    expect(finding!.message).toContain('<svg>')
    expect(seriousWarning(finding!.message)).toBe(false)
    expect(warningCategory(finding!.message)).toBe('visibilidad')
  })
})

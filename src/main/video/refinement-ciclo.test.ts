import { describe, expect, it } from 'vitest'
import { contentWarnings } from './content-review'
import { missingRequestedWarning } from './requested-data'
import {
  MAX_ATTEMPTS,
  orderWarnings,
  priorityPlan,
  reviewAttempt,
  scoreWarnings,
  warningCategory,
  warningKey,
  type ReviewHistory
} from './refinement'

// Secuencia REAL del ensayo lazunox-lightning374 (RC/video/lazunox-lightning374: 148031, 224040 y 331711-cuadros.json).
const PEDIDO =
  'Crea un video vertical de 15 segundos para TikTok que explique cómo pedirle una tarea y revisar el resultado. Sin voz ni música.'
const css =
  'Revisión oficial (css_transition_used): CSS declaration `transition: opacity .5s ease,transform .5s ease` runs on the browser clock and cannot be seeked deterministically across render workers. [index.html]'
const A1 = [
  'Dato que la persona no dio: "Pide una tarea 2. Escribe tu petición" (0.07–12.75 s) [#s2]',
  'Dato que la persona no dio: "Revisa el resultado 3. Revisa la respuesta" (0.07–14.97 s) [#s3]',
  css,
  'La imagen está quieta el 93 % del tiempo (0.5–12.5 s y 13–15 s): agrega movimiento continuo (fondo, cámara, objetos) en esos tramos.',
  '13 s: el contenido ocupa solo el 16 % del alto útil; revisa el espacio vacío [#main]'
]
const A2 = [
  '0–14.97 s: cuadro casi vacío: no hay contenido visible dentro del lienzo [#main]',
  '0–14.97 s: cuadro casi vacío: poca variación de color en la imagen, aunque el DOM declare texto',
  '0–14.97 s: lienzo casi vacío en la mitad inferior; distribuye el contenido por el alto útil [lienzo]',
  'La imagen está quieta el 100 % del tiempo (0–15 s): agrega movimiento continuo (fondo, cámara, objetos) en esos tramos.'
]
const A3 = [
  '0–14.97 s: el texto "1. Abre Lazunox en tu escritorio" queda tapado por otro elemento (#s2 > div:nth-child(3)) [#s1 > div:nth-child(2)]',
  '0–14.97 s: el texto "Pide una tarea" queda tapado por otro elemento (#s3 > div:nth-child(1)) [#s2 > div:nth-child(1)]',
  '0–14.97 s: el texto "2. Escribe tu petición" queda tapado por otro elemento (#s3 > div:nth-child(1)) [#s2 > div:nth-child(2)]',
  '0–14.97 s: el texto "Enviar" queda tapado por otro elemento (#s3 > div:nth-child(3)) [#s2 > div:nth-child(3) > button:nth-child(2)]',
  '0–14.97 s: lienzo casi vacío en la mitad inferior; distribuye el contenido por el alto útil [lienzo]',
  'La imagen está quieta el 100 % del tiempo (0–15 s): agrega movimiento continuo (fondo, cámara, objetos) en esos tramos.',
  '0 s: el contenido ocupa solo el 25 % del alto útil; revisa el espacio vacío [#main]'
]
const attempt = (h: ReviewHistory | undefined, n: number, warnings: string[]) =>
  reviewAttempt(h, { composition: `.lazunox/trabajo/video/composicion-${n}/index.html`, digest: 'huella-' + n, warnings })

describe('clasificación y orden', () => {
  it('el consejo del plan corresponde al aviso que muestra, no a otro del mismo grupo', () => {
    // Secuencia real del ensayo del 18 de diciembre: el cuadro vacío recibía el consejo del área segura.
    const plan = priorityPlan([
      '0–14.97 s: cuadro casi vacío: poca variación de color en la imagen, aunque el DOM declare texto',
      '1.25–14.97 s: el texto "Abre la app" se sale del área segura del lienzo (exceso máximo de 258 px por arriba) [#a]'
    ])
    expect(plan[0]).toMatchObject({ categoria: 'visibilidad', avisos: 2 })
    expect(plan[0]!.aviso).toContain('cuadro casi vacío')
    expect(plan[0]!.correccion).toContain('no llega a verse')
    expect(plan[0]!.correccion).not.toContain('área segura')
  })
  it('clasifica los avisos reales por prioridad', () => {
    expect(warningCategory(css)).toBe('ejecucion')
    expect(warningCategory(A2[0]!)).toBe('visibilidad')
    expect(warningCategory(A3[0]!)).toBe('superposicion')
    expect(warningCategory(A1[0]!)).toBe('datos')
    expect(warningCategory(A1[3]!)).toBe('tiempos')
    expect(warningCategory(A1[4]!)).toBe('pulido')
    expect(warningCategory('Revisión oficial (container_overflow): x')).toBe('pulido')
    expect(warningCategory('Revisión oficial (timeline_track_too_dense)')).toBe('pulido')
    expect(warningCategory('Revisión oficial (panel_out_of_canvas): x')).toBe('visibilidad')
  })

  it('ordena sin perder ningún aviso: ejecución > visibilidad > superposición > datos > tiempos > pulido', () => {
    const mixed = [A1[4]!, A1[3]!, A1[0]!, A3[0]!, A2[0]!, css]
    const ordered = orderWarnings(mixed)
    // Lo que bloquea la entrega (visibilidad, tapado, datos) va primero; luego ejecución, tiempos y pulido.
    expect(ordered).toEqual([A2[0], A3[0], A1[0], css, A1[3], A1[4]])
    expect([...ordered].sort()).toEqual([...mixed].sort())
  })

  it('la clave ignora tiempos, porcentajes y selectores', () => {
    expect(warningKey('0–14.97 s: el texto "Enviar" queda tapado por otro elemento (#s3) [#s2 > button]')).toBe(
      warningKey('3–9 s: el texto "Enviar" queda tapado por otro elemento (#s9) [#otro]')
    )
    expect(warningKey(A1[3]!)).toBe(warningKey(A3[5]!.replace('100', '80')))
    expect(warningKey('0 s: el texto "Pide" queda tapado por otro elemento [#a]')).not.toBe(
      warningKey('0 s: el texto "Mira" queda tapado por otro elemento [#a]')
    )
  })

  it('el plan es corto (≤3), ordenado y con una corrección concreta cada grupo', () => {
    const plan = priorityPlan([...A3, css, ...A2])
    expect(plan.length).toBeLessThanOrEqual(3)
    expect(plan.map((p) => p.categoria)).toEqual(['ejecucion', 'visibilidad', 'superposicion'])
    expect(plan[0]!.correccion).toMatch(/transition/)
    expect(plan.every((p) => p.correccion.length > 20)).toBe(true)
  })
})

describe('lo que impide exportar manda sobre lo informativo', () => {
  // Secuencia real de ensayos guardados (calidad-2 y par36-cumpleanos): el punto 1 señalaba un adorno y el render se rechazaba por otra cosa.
  const panel = (n: number): string =>
    `0–${n} s: Revisión oficial (panel_out_of_canvas): Painted panel extends outside the composition canvas. [#p${n}]`
  const covered = '11.27–13.47 s: el texto "3" queda tapado por otro elemento (#row3hl) [#row3 > span:nth-child(1)]'
  it('el punto 1 del plan es el aviso que bloquea', () => {
    const plan = priorityPlan([panel(3), panel(4), covered])
    expect(plan[0]).toMatchObject({ prioridad: 1, categoria: 'superposicion', aviso: covered })
    expect(plan.map((p) => p.categoria)).toEqual(['superposicion', 'visibilidad'])
    // Dentro de la misma categoría también encabeza el que bloquea.
    const cut = '1–4 s: el texto "Hola" se sale del área segura del lienzo (exceso máximo de 40 px por arriba) [#a]'
    expect(priorityPlan([panel(3), cut])[0]!.aviso).toBe(cut)
    // Sin bloqueos se conserva el orden de atención.
    expect(priorityPlan([panel(3), A1[3]!])[0]!.categoria).toBe('visibilidad')
  })
  it('la mejor versión es la que tiene menos bloqueos, aunque acumule avisos informativos', () => {
    const decorated = Array.from({ length: 20 }, (_, i) => panel(i + 1))
    expect(scoreWarnings(decorated)).toBeLessThan(scoreWarnings([covered]))
    const r1 = attempt(undefined, 1, decorated)
    expect(attempt(r1.history, 2, [covered]).progress).toMatchObject({ estado: 'empeora', mejor: { intento: 1 } })
    // A igualdad de bloqueos, lo informativo desempata.
    expect(scoreWarnings([covered, panel(1)])).toBeGreaterThan(scoreWarnings([covered]))
  })
})

describe('ensayo lightning374: de dos falsos avisos a una composición que empeora', () => {
  it('con la corrección de secuencias, el primer intento ya no acusa datos inventados', () => {
    const raw = [
      '@video-text:"Lazunox 1. Abre Lazunox en tu escritorio" (0–0.07 s) [#s1]',
      '@video-text:"Pide una tarea 2. Escribe tu petición" (0.07–12.75 s) [#s2]',
      '@video-text:"Revisa el resultado 3. Revisa la respuesta" (0.07–14.97 s) [#s3]'
    ]
    expect(contentWarnings(raw, PEDIDO)).toEqual([])
  })

  it('compara intentos: mejora, regresión y vuelta a la mejor versión', () => {
    const real = A1.slice(2) // sin los dos falsos avisos de datos
    const r1 = attempt(undefined, 1, real)
    expect(r1.progress.estado).toBe('primero')
    expect(r1.progress.plan[0]!.categoria).toBe('ejecucion')

    const r2 = attempt(r1.history, 2, A2)
    expect(r2.progress.estado).toBe('empeora')
    expect(r2.progress.resueltos).toHaveLength(2) // css y 16 % del alto
    expect(r2.progress.nuevos.length).toBeGreaterThanOrEqual(2)
    expect(r2.progress.mejor).toMatchObject({ intento: 1 })
    expect(r2.progress.accion).toMatch(/Vuelve a la composición del intento 1/)
    expect(r2.progress.accion).toContain('composicion-1')
    // En Chat el modelo no puede leer la carpeta: la vuelta atrás se hace con composicion y cambios.
    const chat = reviewAttempt(r1.history, { composition: 'composicion-2/index.html', digest: 'd2', warnings: A2, patchable: true })
    expect(chat.progress.accion).toContain('y cambios [{antes, despues}]')
    expect(chat.progress.accion).not.toContain('Vuelve a la composición')

    const r3 = attempt(r2.history, 3, A3)
    expect(r3.progress.mejor?.intento).toBe(1)
    expect(r3.progress.sinProgreso).toBeGreaterThanOrEqual(2)
    // Los componentes gráficos se sugieren solo cuando el HTML libre lleva varios intentos sin avanzar y la herramienta los ofrece.
    expect(r3.progress.accion ?? '').not.toContain('grafica')
    const stuck = reviewAttempt(r2.history, {
      composition: 'composicion-3/index.html',
      digest: 'd3g',
      warnings: A3,
      graphicsAvailable: true
    })
    expect(stuck.progress.sinProgreso).toBeGreaterThanOrEqual(2)
    expect(stuck.progress.accion).toContain('grafica en video_cuadros')
    expect(r3.progress.accion).toMatch(/intento 1/)
    expect(r3.progress.detener).toBe(false)
    // La respuesta compacta cabe holgadamente en un mensaje de herramienta.
    expect(JSON.stringify(r3.progress).length).toBeLessThan(1800)
  })

  it('una mejora se reconoce y se pide conservar lo resuelto', () => {
    const r1 = attempt(undefined, 1, A3)
    const r2 = attempt(r1.history, 2, [A3[4]!, A3[5]!])
    expect(r2.progress.estado).toBe('mejora')
    expect(r2.progress.resueltos.length).toBeGreaterThanOrEqual(3)
    expect(r2.progress.persisten).toBe(2)
    expect(r2.progress.accion).toMatch(/Mejoró/)
    expect(scoreWarnings([A3[4]!, A3[5]!])).toBeLessThan(scoreWarnings(A3))
  })

  it('la misma huella se detecta como repetida y cambia la instrucción', () => {
    const r1 = attempt(undefined, 1, A2)
    const again = reviewAttempt(r1.history, { composition: 'otra/ruta.html', digest: 'huella-1', warnings: A2 })
    expect(again.progress.estado).toBe('repetido')
    expect(again.progress.accion).toMatch(/idéntica/)
  })

  it('tras MAX_ATTEMPTS sin cerrar avisos pide detenerse y entregar la mejor versión con honestidad', () => {
    let h: ReviewHistory | undefined
    let last
    for (let n = 1; n <= MAX_ATTEMPTS; n++) {
      last = attempt(h, n, n === 1 ? A3.slice(4) : A3)
      h = last.history
    }
    expect(last!.progress.detener).toBe(true)
    expect(last!.progress.accion).toMatch(/entrega la mejor versión \(intento 1/)
  })

  it('un intento limpio nunca se marca como detener', () => {
    let h: ReviewHistory | undefined
    for (let n = 1; n < MAX_ATTEMPTS; n++) h = attempt(h, n, A3).history
    expect(attempt(h, MAX_ATTEMPTS, []).progress.detener).toBe(false)
  })

  it('el historial se limita y no pierde la mejor versión reciente', () => {
    let h: ReviewHistory | undefined
    for (let n = 1; n <= 12; n++) h = attempt(h, n, A3).history
    expect(h!.attempts.length).toBeLessThanOrEqual(8)
  })
})

describe('el recordatorio automático y la orden de entregar la mejor versión', () => {
  it('lee la orden real de la app y pide exportar exactamente esa versión, sin corregirla', async () => {
    const { videoReminderDecision, videoWorkState } = await import('@shared/video-intent')
    let history: ReviewHistory | undefined
    let last: ReturnType<typeof reviewAttempt> | undefined
    for (let n = 1; n <= MAX_ATTEMPTS; n++) {
      last = reviewAttempt(history, {
        composition: `.lazunox/trabajo/video/composicion-${n}/index.html`,
        digest: 'huella-' + n,
        warnings: n === 2 ? A1.slice(0, 2) : A3
      })
      history = last.history
    }
    expect(last!.progress.detener).toBe(true)
    // Misma forma que devuelve video_cuadros: composicion revisada, progreso y accion.
    const output = JSON.stringify({
      accion: last!.progress.accion,
      composicion: `.lazunox/trabajo/video/composicion-${MAX_ATTEMPTS}/index.html`,
      progreso: last!.progress
    })
    const parts = [{ type: 'tool', tool: 'lazunox_video_cuadros', status: 'completed', output }]
    expect(videoWorkState(parts)).toEqual({ state: 'orden', composition: last!.order!.composition })
    expect(last!.order!.composition).toBe('.lazunox/trabajo/video/composicion-2/index.html')
    const d = videoReminderDecision([
      {
        info: { id: 'u1', role: 'user', agent: 'chat', model: { providerID: 'p', modelID: 'm' } },
        parts: [{ type: 'text', text: PEDIDO }]
      },
      {
        info: { id: 'a1', role: 'assistant', finish: 'stop', time: { completed: 1 } },
        parts: [
          { type: 'tool', tool: 'lazunox_video_cuadros', state: { status: 'completed', output } },
          { type: 'text', text: '¿Te parece bien que exporte la mejor versión?' }
        ]
      }
    ])
    expect(d.send && d.text).toContain('video_render (composicion ".lazunox/trabajo/video/composicion-2/index.html") sin modificarla')
  })
})

describe('la corrección del plan corresponde al problema', () => {
  const missing = missingRequestedWarning(['$1.990', 'Don Tito'])
  const invented = 'Dato que la persona no dio: "$99" (0–3 s) [#precio]'
  it('lo que falta se añade; lo inventado se comprueba; nunca al revés', () => {
    const [only] = priorityPlan([missing])
    expect(only).toMatchObject({ categoria: 'datos', avisos: 1, aviso: missing.slice(0, 160) })
    expect(only!.correccion).toMatch(/^Añade al video lo que falta/)
    const both = priorityPlan([missing, invented])
    expect(both.map((p) => [p.prioridad, p.categoria, p.avisos, p.aviso.slice(0, 4)])).toEqual([
      [1, 'datos', 1, 'Dato'],
      [2, 'datos', 1, 'El p']
    ])
    expect(both[0]!.correccion).toMatch(/^Comprueba cada dato con el pedido/)
    expect(both[1]!.correccion).toBe(only!.correccion)
  })
  it('un texto que no se lee por el color no manda ocultar escenas', () => {
    const [point] = priorityPlan(['el texto "a" queda casi ilegible: se confunde con lo que tiene detrás en el 80 % de sus letras [#a]'])
    expect(point!.correccion).toContain('Cambia el color del texto')
    expect(point!.correccion).not.toContain('opacity:0')
  })
  it('la orden de entregar sin cambios no trae plan', () => {
    let h: ReviewHistory | undefined
    let last
    for (let n = 1; n <= MAX_ATTEMPTS; n++) {
      last = attempt(h, n, [missing, invented])
      expect(last.progress.plan).toHaveLength(n < MAX_ATTEMPTS ? 2 : 0)
      h = last.history
    }
    expect(last!.progress.detener).toBe(true)
  })
})

describe('volver solo a una versión que sigue existiendo', () => {
  const same = 'misma/index.html'
  const bad = ['sin contenido visible']
  const step = (history: ReviewHistory | undefined, composition: string, digest: string, warnings: string[], patchable = true) =>
    reviewAttempt(history, { composition, digest, warnings, patchable })

  it('la misma ruta reescrita no se ofrece como copia anterior', () => {
    const one = step(undefined, same, '001', [])
    const two = step(one.history, same, '002', bad)
    expect(two.progress.volverA).toBeUndefined()
    expect(two.target).toBeUndefined()
    expect(two.progress.mejor).toEqual({ intento: 1, avisos: 0 })
    expect(two.progress.accion).toContain('Deshaz en misma/index.html lo que cambiaste después del intento 1')
  })
  it('tampoco si después se revisó otra ruta', () => {
    const one = step(undefined, same, '001', [])
    const two = step(one.history, same, '002', bad)
    const three = step(two.history, 'otra/index.html', '003', [...bad, 'el texto "a" queda tapado por otro elemento'])
    expect(three.progress.volverA).toBe(same)
    expect(three.target).toMatchObject({ n: 2, digest: '002' })
  })
  it('una versión que el servidor no encuentra en disco se descarta y la orden pasa a la siguiente que sí está', () => {
    let history: ReviewHistory | undefined
    for (let n = 1; n < MAX_ATTEMPTS; n++)
      history = step(history, `v${n}/index.html`, 'h' + n, n === 1 ? ['consejo'] : n === 2 ? bad : [...bad, 'consejo']).history
    const input = { composition: 'v6/index.html', digest: 'h6', warnings: [...bad, 'consejo'], patchable: true }
    expect(reviewAttempt(history, input).order).toEqual({ digest: 'h1', composition: 'v1/index.html' })
    const next = reviewAttempt(history, { ...input, gone: new Set([history!.attempts[0]!]) })
    expect(next.order).toEqual({ digest: 'h2', composition: 'v2/index.html' })
    expect(next.progress.accion).toContain('v2/index.html')
  })
  it('la versión de otra carpeta se sigue ofreciendo', () => {
    const one = step(undefined, 'a/index.html', '001', [])
    expect(step(one.history, 'b/index.html', '002', bad).progress.volverA).toBe('a/index.html')
  })
})

it('las palabras citadas no cambian la categoría ni la identidad del aviso', () => {
  expect(warningCategory('El pedido menciona "El Vacío" y no aparece escrito en ningún momento del video.')).toBe('datos')
  expect(warningCategory('Dato que la persona no dio: "Todo tapado" (0–3 s) [#a]')).toBe('datos')
  expect(warningKey('Dato que la persona no dio: "Todo tapado" (0–3 s) [#a]')).toBe('datos:dato:Todo tapado')
  expect(warningCategory('el texto "Dato" queda tapado por otro elemento (#b) [#a]')).toBe('superposicion')
})

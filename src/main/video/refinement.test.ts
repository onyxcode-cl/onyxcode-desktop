import { describe, expect, it } from 'vitest'
import { repairAdvice, videoRefinement } from './refinement'

describe('límites de la edición local', () => {
  it.each([
    'Exporta este video',
    'Por favor, exporta este video a MP4',
    '¿Me puedes convertir este video?',
    'Please just render this video',
    'Renderiza un MP4',
    'Crea el video tal cual',
    'Make a video as-is',
    '¿Cómo crear videos?',
    ''
  ])('no cambia la composición para %s', (request) => expect(videoRefinement(request, false)).toBeUndefined())
  it.each(['Crea un video con música', 'Haz un reel', 'Make a video with a soundtrack', 'Crea un video con audio'])(
    'reserva los tiempos desde los cuadros si se espera una pista al exportar %s',
    (request) => {
      const preview = videoRefinement(request, false)
      expect(preview?.rhythm).toBe(false)
      expect(preview).toEqual(videoRefinement(request, true))
    }
  )
  it('permite mejorar el ritmo de una pieza explícitamente muda', () => {
    expect(videoRefinement('Crea un reel sin voz ni música', false)?.rhythm).toBe(true)
    expect(videoRefinement('Make a video without music or audio', false)?.rhythm).toBe(true)
  })
  it('respeta el ritmo de una pausa, voz, audio o indicación de tiempo', () => {
    for (const request of [
      'Haz un video con una pausa',
      'Crea un reel hablado',
      'Make a static video',
      'Crea un video con tiempos exactos'
    ]) {
      expect(videoRefinement(request, false)?.rhythm).toBe(false)
    }
    expect(videoRefinement('Haz un TikTok', true)?.rhythm).toBe(false)
    expect(videoRefinement('Haz un TikTok sin voz', false)).toEqual({ rhythm: true, hidePicker: false })
  })
  it('solo intenta ocultar el selector si lo indica el encargo', () => {
    expect(videoRefinement('Crea un video de la app con un modelo de prueba', false)?.hidePicker).toBe(false)
    expect(videoRefinement('Crea un video de Chat, no muestres el nombre del modelo', false)?.hidePicker).toBe(true)
  })
  it('ofrece una acción por problema y no confunde la información estructural con un fallo', () => {
    expect(repairAdvice(['Revisión oficial (escenas)'])).toBeUndefined()
    // Un cuadro vacío pide hacer visible la escena; solo el lienzo medio vacío pide adelantar entradas.
    expect(repairAdvice(['0–14.75 s: cuadro casi vacío: no hay contenido visible dentro del lienzo [#main]'])?.[0]).toContain('tl.fromTo')
    expect(repairAdvice(['0–14.75 s: cuadro casi vacío', '0–14.75 s: lienzo casi vacío en la mitad inferior'])).toHaveLength(1)
    expect(repairAdvice(['0–3 s: lienzo casi vacío en la mitad inferior'])?.[0]).toContain('Adelanta la entrada')
    // Contenido visible pero pequeño: el consejo es de escala, no de opacidad.
    const scale = repairAdvice(['0–5 s: cuadro casi vacío (texto de 48 px). Es escala, no visibilidad: títulos de 96+ px'])
    expect(scale).toHaveLength(1)
    expect(scale?.[0]).toContain('No toques las opacidades')
    expect(scale?.[0]).not.toContain('tl.fromTo')
    // Franja vacía medida en la imagen: consejo de composición, no de tiempos.
    const band = repairAdvice(['0–8 s: lienzo vacío en la parte inferior, del 62 % al 97 % del alto'])
    expect(band?.[0]).toContain('No cambies tiempos')
    expect(band?.[0]).not.toContain('Adelanta la entrada')
    expect(repairAdvice(['Dato que la persona no dio', 'texto tapado', 'tapado', 'cuadro vacío', 'sin pista de audio'])).toHaveLength(4)
  })
  it('propone ajustar el recorrido para el margen y el contenedor para un recorte, sin repetir cada aviso', () => {
    const warning = '1–3 s: el texto "Hola" se sale del área segura del lienzo (exceso máximo de 30 px por abajo) [#titulo]'
    const steps = repairAdvice([
      warning,
      warning,
      'MP4 final: el texto queda recortado por su contenedor (exceso máximo de 22 px por arriba)'
    ])
    expect(steps).toEqual([expect.stringContaining('píxeles del lienzo'), expect.stringContaining('caja')])
    expect(steps?.[0]).toContain('reduce el recorrido')
  })
  it('prioriza la pausa más larga antes del cierre y reconoce un ajuste que no mejora el ritmo', () => {
    const motion = {
      porcentajeQuieto: 41.7,
      tramos: [
        { inicio: 1, fin: 2.75 },
        { inicio: 7, fin: 9.5 },
        { inicio: 12, fin: 15 }
      ],
      intervalo: 0.25,
      aviso: 'Revisa el ritmo'
    }
    expect(repairAdvice([], motion, 15)?.[0]).toContain('Entre 7 y 9.5 s')
    expect(repairAdvice([], motion, 15, 41.7)?.[0]).toContain('no redujo la quietud')
    expect(repairAdvice([], motion, 15, 50)?.[0]).not.toContain('no redujo')
    expect(repairAdvice([], { ...motion, aviso: null }, 15)).toBeUndefined()
    expect(repairAdvice([], { ...motion, tramos: [{ inicio: 13.5, fin: 15 }] }, 15)).toBeUndefined()
  })
})

describe('retoques por intención del pedido', () => {
  it('un turno de corrección conserva los retoques del encargo anterior', () => {
    const encargo = 'Crea un video vertical sin sonido sobre el ciclo del agua'
    const original = videoRefinement(encargo, false)
    expect(original).toEqual({ rhythm: true, hidePicker: false })
    expect(videoRefinement('cambia el color del título a rojo', false)).toBeUndefined()
    expect(videoRefinement('cambia el color del título a rojo', false, encargo)).toEqual(original)
    // Una orden explícita de no tocar sigue mandando, y sin encargo de video previo no se retoca nada.
    expect(videoRefinement('Expórtalo tal cual', false, encargo)).toBeUndefined()
    expect(videoRefinement('cambia el color del título a rojo', false, 'Escribe un poema')).toBeUndefined()
  })
  it('la voz solo sugerida o la música esperada conservan los tiempos del autor', () => {
    expect(videoRefinement('Crea un reel hablando sobre la historia de Roma', false)?.rhythm).toBe(false)
    expect(videoRefinement('ponle un fondo azul', false, 'Haz un video promocional de mi tienda')?.rhythm).toBe(false)
  })
})

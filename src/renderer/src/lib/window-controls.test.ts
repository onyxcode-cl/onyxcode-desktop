import { describe, expect, it } from 'vitest'
import { controlsScale, readControlsInset } from './window-controls'

describe('readControlsInset', () => {
  const api = (width: number, visible = true) => ({ visible, getTitlebarAreaRect: () => ({ x: 0, width }) })
  it('macOS/Linux: 0', () => {
    expect(readControlsInset('darwin', api(1142), 1280)).toBe(0)
    expect(readControlsInset('linux', null, 1280)).toBe(0)
  })
  it('Windows sin API: 138', () => expect(readControlsInset('win32', null, 1280)).toBe(138))
  it('Windows con API: lo que informa', () => expect(readControlsInset('win32', api(1150), 1280)).toBe(130))
  it('Windows con overlay oculto (pantalla completa): 0', () => expect(readControlsInset('win32', api(1280, false), 1280)).toBe(0))
  it('Windows con API que lanza: 138', () => {
    const bad = {
      visible: true,
      getTitlebarAreaRect: () => {
        throw new Error('x')
      }
    }
    expect(readControlsInset('win32', bad, 1280)).toBe(138)
  })
})

describe('tamaño de los controles nativos', () => {
  it('al alejar el zoom al 75% la reserva de los dos sistemas crece en píxeles CSS', () => {
    const scale = controlsScale(1600, 1200)
    expect(Math.ceil(84 * scale)).toBe(112)
    expect(readControlsInset('win32', null, 1600, scale)).toBe(184)
    expect(readControlsInset('win32', { visible: true, getTitlebarAreaRect: () => ({ x: 0, width: 1414 }) }, 1600, scale)).toBe(186)
  })
  it('mantiene el mínimo al acercarse o con una ventana oculta', () => {
    expect(controlsScale(800, 1200)).toBe(1)
    expect(controlsScale(800, 0)).toBe(1)
  })
})

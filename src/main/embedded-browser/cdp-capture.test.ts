import type { WebContents } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import type { AllowedCdpMethod } from './api'
import { cdpSessionFor } from './cdp'
import { computeEmulation, type ViewportEmulation } from './viewport'

function setup(emulation: ViewportEmulation | null, fails = '') {
  const calls: [string, unknown?][] = []
  const wc = {
    isDestroyed: () => false,
    once: () => undefined,
    debugger: {
      isAttached: () => true,
      on: () => undefined,
      sendCommand: async (method: string, params?: object) => {
        calls.push([method, params])
        if (method === fails) throw new Error('falló')
        return { data: 'x' }
      }
    }
  } as unknown as WebContents
  const restore = vi.fn(() => void calls.push(['repuesta']))
  return { calls, restore, cdp: cdpSessionFor(wc, { viewport: { current: () => emulation, restore } }) }
}
const names = (calls: [string, unknown?][]): string[] => calls.map((c) => c[0])

describe('captura con la vista de escritorio emulada', () => {
  it('la mantiene durante la foto y la repone después', async () => {
    const { calls, cdp } = setup(computeEmulation('desktop', 640, 400))
    expect(await cdp.send('Page.captureScreenshot', { format: 'jpeg' })).toEqual({ data: 'x' })
    expect(names(calls)).toEqual([
      'Emulation.setDeviceMetricsOverride',
      'Page.captureScreenshot',
      'Emulation.clearDeviceMetricsOverride',
      'repuesta'
    ])
    expect(calls[0][1]).toEqual({ width: 1280, height: 800, deviceScaleFactor: 0, mobile: false, scale: 0.5 })
    expect(calls[1][1]).toEqual({ format: 'jpeg' })
  })

  it.each(['Emulation.setDeviceMetricsOverride', 'Page.captureScreenshot', 'Emulation.clearDeviceMetricsOverride'])(
    'también la repone si falla %s',
    async (method) => {
      const { restore, cdp } = setup(computeEmulation('desktop', 640, 400), method)
      await cdp.send('Page.captureScreenshot').catch(() => undefined)
      expect(restore).toHaveBeenCalledTimes(1)
    }
  )

  it('sin emulación no cambia nada, y las órdenes de emulación siguen vedadas para el agente', async () => {
    const { calls, restore, cdp } = setup(null)
    await cdp.send('Page.captureScreenshot')
    expect(names(calls)).toEqual(['Page.captureScreenshot'])
    expect(restore).not.toHaveBeenCalled()
    await expect(cdp.send('Emulation.setDeviceMetricsOverride' as AllowedCdpMethod)).rejects.toThrow(/no permitido/)
  })
})

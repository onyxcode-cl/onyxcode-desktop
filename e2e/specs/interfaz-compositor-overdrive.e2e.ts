// Interfaz (19-12-2026, tarea 2): en el compositor de Overdrive el botón de enviar no puede montarse sobre el selector de esfuerzo
// («Estándar») ni sobre ningún otro control de la fila. Se mide con cajas reales en la app (Electron real + motor falso), a 1024, 1280 y
// 1440 px de ancho de ventana, con el panel derecho abierto y cerrado. Solo modo dev (motor falso y ganchos del renderer).
import { afterAll, describe, expect, it } from 'vitest'
import type { Page } from 'playwright-core'
import { useApp } from '../lib/harness'
import { MODE } from '../lib/launch'
import { connectTasks, makeHomeFolder, newTaskVia, prepareFakeBin } from '../lib/lru'
import { storeSet } from '../lib/stores'
import { expectVisible } from '../lib/wait'

const DEV = MODE === 'dev'

interface Box {
  name: string
  left: number
  right: number
  top: number
  bottom: number
}

/** Cajas de TODOS los controles visibles de la fila inferior del compositor (botones y botón del medidor de uso), el de enviar incluido. */
async function rowBoxes(page: Page): Promise<{ controls: Box[]; send: Box | null; row: Box | null }> {
  return page.evaluate(() => {
    const ta = document.querySelector('textarea[data-kb-composer]')
    const row = ta?.nextElementSibling as HTMLElement | null
    const rect = (el: Element, name: string) => {
      const r = el.getBoundingClientRect()
      return { name, left: r.left, right: r.right, top: r.top, bottom: r.bottom }
    }
    if (!row) return { controls: [], send: null, row: null }
    const label = (el: Element) => (el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 28)
    const visible = (el: Element) => (el as HTMLElement).offsetParent !== null && el.getBoundingClientRect().width > 0
    const controls = [...row.querySelectorAll('button')].filter(visible).map((el) => rect(el, label(el)))
    const send = [...row.querySelectorAll(':scope > button')].find((b) => /Enviar|Detener/.test(b.getAttribute('aria-label') ?? ''))
    return { controls, send: send ? rect(send, 'enviar') : null, row: rect(row, 'fila') }
  })
}

const overlap = (a: Box, b: Box): number =>
  Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))

describe.skipIf(!DEV)('Overdrive: el botón de enviar no se monta sobre otros controles', () => {
  const bin = prepareFakeBin()
  const folder = makeHomeFolder()
  afterAll(() => {
    bin.cleanup()
    folder.cleanup()
  })
  const app = useApp({ env: bin.env })

  it('1024, 1280 y 1440 px, con el panel derecho abierto y cerrado', async () => {
    const a = app()
    const { page, electronApp } = a
    await connectTasks(a, folder.path)
    // Un pedido largo: el motor falso cuenta tokens por caracteres y así aparece el medidor de uso junto al botón de enviar (como en uso real).
    await newTaskVia(page, `Revisa mis apuntes ${'x'.repeat(10_000)}`, 'Respuesta simulada')
    // Un modelo con niveles de esfuerzo: es el que hace aparecer el selector «Estándar» (el modelo falso básico no lo tiene).
    await storeSet(page, 'useTasks', { taskModel: { providerID: 'fake', modelID: 'fake-reasoner' }, taskVariant: null })
    await expectVisible(page.getByRole('button', { name: /Esfuerzo.*Estándar/ }).first(), 15_000)
    // Nombre de modelo largo, como el de un modelo real (el falso es corto): es el caso que apretaba la fila a 1280 px.
    await page.evaluate(() => {
      type Provider = { id: string; models: Record<string, Record<string, unknown>> }
      const st = (
        window as unknown as {
          __lazunoxE2E: { useProviders: { getState(): { providers: Provider[] }; setState(p: { providers: Provider[] }): void } }
        }
      ).__lazunoxE2E.useProviders
      const providers = st
        .getState()
        .providers.map((p) =>
          p.id === 'fake'
            ? { ...p, models: { ...p.models, 'fake-reasoner': { ...p.models['fake-reasoner'], name: 'Muse Ember 1.1 Free (gratis)' } } }
            : p
        )
      st.setState({ providers })
    })
    await expectVisible(page.locator('[data-usage-meter]').first(), 15_000)
    const results: string[] = []
    const problems: string[] = []
    for (const width of [1024, 1280, 1440]) {
      await electronApp.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 800), width)
      await page.setViewportSize({ width, height: 800 })
      for (const panel of ['abierto', 'cerrado'] as const) {
        await storeSet(page, 'useTasks', { panelOpen: panel === 'abierto' })
        await page.waitForTimeout(500)
        const { controls, send, row } = await rowBoxes(page)
        expect(send, `botón de enviar a ${width} px con el panel ${panel}`).not.toBeNull()
        results.push(
          `${width}px panel ${panel}: fila ${Math.round(row!.right - row!.left)}px; ${controls.map((c) => `${c.name}[${Math.round(c.left)}-${Math.round(c.right)}]`).join(' ')}`
        )
        // Ningún par de controles se solapa (ni el de enviar con otro) y todos caben dentro de la fila.
        for (let i = 0; i < controls.length; i++) {
          if (controls[i]!.left < row!.left - 0.5 || controls[i]!.right > row!.right + 0.5)
            problems.push(`${width}/${panel}: «${controls[i]!.name}» se sale de la fila`)
          for (let j = i + 1; j < controls.length; j++)
            if (overlap(controls[i]!, controls[j]!) > 0)
              problems.push(`${width}/${panel}: «${controls[i]!.name}» se solapa con «${controls[j]!.name}»`)
        }
      }
    }
    console.log(results.join('\n'))
    expect(problems).toEqual([])
    await expectVisible(page.locator('textarea[data-kb-composer]'))
  }, 120_000)
})

import { describe, expect, it } from 'vitest'
import { MODE } from '../lib/launch'
import { useApp } from '../lib/harness'
import { MODE_LABELS, UI_LABELS } from '../../src/shared/labels'
import { expectAttr, expectCount, expectVisible } from '../lib/wait'
import type { Page } from 'playwright-core'
import { capsFor } from '../../src/shared/platform-caps'

const app = useApp()

// Las capacidades vienen del preload. En Windows dependen de WSL y de los auxiliares de la instalación.
async function expectedUi(page: Page) {
  const { platform, flags } = await page.evaluate(() => ({ platform: window.api.platform, flags: window.api.capsFlags }))
  const caps = capsFor(platform, flags)
  return {
    modes: [
      MODE_LABELS.chat,
      MODE_LABELS.code,
      ...(caps.tasks ? [MODE_LABELS.tasks] : []),
      MODE_LABELS.routines,
      `Galería · ${MODE_LABELS.gallery}`
    ],
    settings: [
      'General',
      'Instrucciones',
      'Memoria',
      'Modelos',
      'Uso',
      'Atajos',
      ...(caps.tasks ? [UI_LABELS.tasksMode, UI_LABELS.network, UI_LABELS.autoMode] : []),
      'Experimentales',
      'Ayudantes',
      ...(caps.computer ? [UI_LABELS.computer] : []),
      'Navegador',
      'Conectores',
      'Importar',
      ...(caps.remote ? ['Celular (beta)'] : []),
      'Telegram',
      'Diagnóstico',
      'Acerca de'
    ]
  }
}

async function checkMode(page: Page, label: string): Promise<void> {
  const nav = page.locator('nav[aria-label="Modo"]')
  await expectAttr(nav.getByRole('button', { name: label, exact: true }), 'aria-current', 'page')
  await expectVisible(page.locator('main'))
  await expectCount(page.locator('[data-panel-loading]'), 0)
  await expectCount(page.locator('[role="alert"]:not(:empty)'), 0)
}

describe(`arranque (${MODE})`, () => {
  it('conecta con el OpenCode falso', async () => {
    const { page, fake } = app()
    await expectVisible(page.getByText('Conectado', { exact: true }), 60_000)
    const status = await fake.status()
    expect(status).toBeTruthy()
    expect(await fake.unknownRoutes()).toEqual([])
  })

  it('recorre los modos disponibles con ⌃Tab sin caer en el ErrorBoundary', async () => {
    const { page } = app()
    const { modes } = await expectedUi(page)
    const nav = page.locator('nav[aria-label="Modo"]')
    await page
      .locator('main')
      .click({ position: { x: 300, y: 300 } })
      .catch(() => undefined)
    await nav.getByRole('button', { name: 'Chat' }).click()
    await expectCount(nav.getByRole('button'), modes.length)
    for (const label of modes) {
      await checkMode(page, label)
      await page.keyboard.press('Control+Tab')
    }
    // Vuelta completa: de nuevo en Chat.
    await expectAttr(nav.getByRole('button', { name: 'Chat' }), 'aria-current', 'page')
  })

  it('recorre los modos por clic', async () => {
    const { page } = app()
    const { modes } = await expectedUi(page)
    const nav = page.locator('nav[aria-label="Modo"]')
    for (const label of modes.reverse()) {
      await nav.getByRole('button', { name: label, exact: true }).click({ timeout: 15_000 })
      await checkMode(page, label)
    }
  })

  it('Ajustes muestra todas sus secciones y cada una renderiza', async () => {
    const { page } = app()
    await page.keyboard.press('ControlOrMeta+,')
    const nav = page.locator('nav[aria-label="Secciones de ajustes"]')
    await expectVisible(nav)
    const { settings } = await expectedUi(page)
    await expectCount(nav.locator('[role="group"] button'), settings.length)
    for (const label of settings) {
      await nav.getByRole('button', { name: label, exact: true }).click({ timeout: 15_000 })
      await expectAttr(nav.getByRole('button', { name: label, exact: true }), 'aria-current', 'page')
      await page.waitForTimeout(250)
      await expectCount(page.locator('[role="alert"]:not(:empty)'), 0)
    }
    await page.keyboard.press('Escape')
  })
})

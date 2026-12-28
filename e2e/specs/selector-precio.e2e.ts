// F8-B527: con la app abierta, el selector de Chat, Code y Overdrive muestra el precio que declara el motor en cada momento.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterEach, describe, expect, it } from 'vitest'
import { MODE, startApp, type E2EApp } from '../lib/launch'
import { setMode, storeCall } from '../lib/stores'
import { expectVisible } from '../lib/wait'

const SHOTS = process.env.MOD_SHOTS_DIR
let app: E2EApp | null = null
let project = ''
afterEach(async (ctx) => {
  await app?.assertClean(ctx.task.name)
  await app?.stop()
  app = null
  if (project) rmSync(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 })
  project = ''
})

const row = (page: Page): ReturnType<Page['locator']> => page.getByRole('option', { name: /Fake Reasoner/ })
const price = async (page: Page, expected: string): Promise<void> => {
  await expect.poll(() => row(page).locator('[data-price]').getAttribute('data-price'), { timeout: 10_000 }).toBe(expected)
}

describe.skipIf(MODE === 'prod')('el selector sigue el precio del motor', () => {
  it.each(['chat', 'code', 'tasks'] as const)('%s: gratis, de pago y gratis otra vez, sin cerrar la lista', async (mode) => {
    app = await startApp({ settings: { onboarded: true } })
    const { page, fake } = app
    await setMode(page, mode)
    if (mode === 'code') {
      // Code no tiene compositor hasta abrir una carpeta.
      project = realpathSync(mkdtempSync(join(tmpdir(), 'lazunox-e2e-precio-')))
      await storeCall(page, 'useCode', 'trustFolder', project)
      await storeCall(page, 'useCode', 'openProject', project)
      await storeCall(page, 'useCode', 'newSessionAt', project)
    }
    const picker = page.locator('button[data-model-picker]:visible').first()
    await expectVisible(picker)
    await picker.click()
    await price(page, 'free')
    for (const [paidModels, expected] of [
      [['fake/fake-reasoner'], 'paid'],
      [[], 'free'],
      [['fake/fake-reasoner'], 'paid']
    ] as const) {
      await fake.set({ paidModels })
      await fake.emit({ type: 'models-dev.refreshed', properties: {} })
      await price(page, expected)
    }
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true })
      await page.screenshot({ path: join(SHOTS, `selector-${mode}.png`) })
    }
  })
})

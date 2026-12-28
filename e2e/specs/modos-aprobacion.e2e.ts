import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { Page } from 'playwright-core'
import { makeGitRepo, openCodeProject } from '../lib/fase6'
import { useApp } from '../lib/harness'
import { MODE } from '../lib/launch'
import { expectVisible } from '../lib/wait'

async function checkMenu(page: Page, id: string): Promise<void> {
  const button = page.getByTestId(id)
  await expectVisible(button)
  await button.click()
  const menu = page.getByRole('menu', { name: 'Modo de permisos' })
  await expectVisible(menu)
  const items = menu.getByRole('menuitemradio')
  expect(await items.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-option')))).toEqual(['manual', 'auto', 'bypass'])
  expect(await menu.locator('[aria-checked="true"]').count()).toBe(1)
  for (const label of ['Solicitar aprobación', 'Aprobar por mí', 'Acceso completo']) {
    await expectVisible(menu.getByText(label, { exact: true }))
  }
  if (process.env.APPROVAL_SHOTS) await menu.screenshot({ path: join(process.env.APPROVAL_SHOTS, id + '.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
  await expect.poll(() => button.getAttribute('aria-expanded')).toBe('false')
}

describe.skipIf(MODE !== 'dev')('Selector de aprobación en el escritorio', () => {
  const app = useApp({ settings: { theme: 'dark' } })
  let repo: string | undefined
  afterAll(() => {
    if (repo) rmSync(repo, { recursive: true, force: true, maxRetries: 5 })
  })
  it('en Code el selector de permisos es independiente de Planear', async () => {
    const a = app()
    repo = makeGitRepo()
    await openCodeProject(a, repo)
    await checkMenu(a.page, 'permission-chip')
  })
  it('en Overdrive y Rutinas se ofrecen las mismas tres opciones', async () => {
    const { page } = app()
    const nav = page.locator('nav[aria-label="Modo"]')
    await nav.getByRole('button', { name: 'Overdrive' }).click()
    await checkMenu(page, 'auto-mode-chip')
    await nav.getByRole('button', { name: 'Rutinas' }).click()
    await page.getByRole('button', { name: 'Nueva rutina' }).first().click()
    await checkMenu(page, 'routine-approval-mode')
  })
})

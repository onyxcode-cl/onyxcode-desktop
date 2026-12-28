import { describe, expect, it } from 'vitest'
import { useApp } from '../lib/harness'
import { MODE } from '../lib/launch'
import { expectVisible } from '../lib/wait'

const app = useApp({ settings: { theme: 'dark' } })

describe(`chat (${MODE})`, () => {
  it('crea una conversación y muestra la respuesta simulada', async () => {
    const { page, fake } = app()
    await page.locator('nav[aria-label="Modo"]').getByRole('button', { name: 'Chat' }).click()
    await page.getByRole('button', { name: 'Nueva conversación' }).first().click()
    const chip = page.getByTestId('chat-permission-chip')
    await chip.click()
    const menu = page.getByRole('menu', { name: 'Modo de permisos' })
    await expectVisible(menu)
    expect(await menu.getByRole('menuitemradio').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-option')))).toEqual([
      'manual',
      'auto',
      'bypass'
    ])
    expect(await menu.locator('[aria-checked="true"]').count()).toBe(1)
    if (process.env.APPROVAL_SCREENSHOT) await menu.screenshot({ path: process.env.APPROVAL_SCREENSHOT, animations: 'disabled' })
    await menu.locator('[data-option="manual"]').click()
    await expectVisible(page.getByRole('button', { name: /Modo de permisos: Solicitar aprobación/ }))
    const box = page.getByPlaceholder('Escribe un mensaje…')
    await box.fill('hola')
    await page.getByRole('button', { name: 'Enviar' }).click()

    const req = await fake.waitForRequest((r) => r.method === 'POST' && /\/session\/[^/]+\/prompt_async$/.test(r.path))
    const created = await fake.waitForRequest((r) => r.method === 'POST' && r.path.endsWith('/session'))
    expect(created.body).toMatchObject({
      permissionMode: 'replace',
      permission: expect.arrayContaining([{ permission: 'websearch', pattern: '*', action: 'ask' }])
    })
    expect(JSON.stringify(req.body)).toContain('hola')
    await expectVisible(page.getByText('Respuesta simulada: hola'), 30_000)
    const web = async (query: string): Promise<void> => {
      await fake.script({
        match: query,
        steps: [
          { type: 'permission', permission: 'websearch', patterns: [query], metadata: { query }, input: { query } },
          { type: 'text', text: 'Listo para ' + query }
        ]
      })
      await page.locator('textarea[data-kb-composer]').fill(query)
      await page.getByRole('button', { name: 'Enviar', exact: true }).click()
    }
    await web('receta pan amasado')
    const card = page.getByRole('group', { name: '¿Permitir esta consulta de internet?' })
    await expectVisible(card)
    await card.getByRole('button', { name: 'Permitir una vez' }).click()
    await expectVisible(page.getByText('Listo para receta pan amasado', { exact: true }))
    await chip.click()
    await menu.locator('[data-option="auto"]').click()
    await expectVisible(page.getByRole('button', { name: /Modo de permisos: Aprobar por mí/ }))
    await web('receta pan integral')
    await expectVisible(page.getByText('Listo para receta pan integral', { exact: true }), 15000)
    expect(await card.count()).toBe(0)
    await web('token=secreto')
    await expectVisible(card)
    await card.getByRole('button', { name: 'Rechazar' }).click()
  })
})

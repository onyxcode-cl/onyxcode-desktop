// F8-B510: el modelo escribe bien la fórmula del total y mal su resultado. Quien abre la planilla en el visor del Chat ve la suma de verdad.
import { describe, expect, it } from 'vitest'
import { useApp } from '../lib/harness'
import { gotoMode, scriptFor } from '../lib/lru'
import { expectVisible } from '../lib/wait'
import { MODE } from '../lib/launch'

// Sin ArtCraft en el perfil de prueba (`lib/launch.ts`): el libro sale del generador de respaldo.
const app = useApp()
const libro = {
  sheets: [
    {
      name: 'Gastos',
      rows: [
        ['Categoría', 'Monto'],
        ['Arriendo', 420000],
        ['Comida', 185500],
        ['Luz', 38700],
        ['Transporte', 45000],
        ['Internet', 21990],
        ['Total', { formula: 'SUM(B2:B6)', value: 713190 }]
      ],
      columnFormats: [null, 'currency']
    }
  ]
}

describe(`total de una planilla en el Chat (${MODE})`, () => {
  it('el visor muestra la suma del rango, no la cuenta del modelo', async () => {
    const { page, electronApp, fake } = app()
    await scriptFor(fake, 'planilla de gastos', '```xlsx\n' + JSON.stringify(libro) + '\n```')
    await gotoMode(page, 'Chat')
    await page.getByRole('button', { name: 'Nueva conversación' }).first().click()
    await page.getByPlaceholder('Escribe un mensaje…').fill('planilla de gastos')
    await page.getByRole('button', { name: 'Enviar', exact: true }).click()
    const viewerText = async (): Promise<string> =>
      electronApp.evaluate(async ({ webContents }) => {
        const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith('lazunox-viewer:'))
        return wc ? ((await wc.executeJavaScript('document.body.innerText')) as string) : ''
      })
    const abrir = page.getByRole('button', { name: 'Abrir', exact: true }).first()
    await expectVisible(abrir, 30_000)
    if (!(await viewerText())) await abrir.click()
    await expect.poll(viewerText, { timeout: 30_000 }).toContain('Total')
    const text = await viewerText()
    expect(text).toContain('$711,190')
    expect(text).not.toContain('713')
  }, 120_000)
})

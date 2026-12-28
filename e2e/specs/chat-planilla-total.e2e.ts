// F8-B510 y F8-B513: el modelo escribe bien las fórmulas y mal su resultado. Quien abre la planilla en el visor del Chat ve el de verdad, y
// donde no hay resultado (división por cero, ciclo) no ve una cifra.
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
        ['Categoría', 'Monto', 'Parte'],
        ['Arriendo', 420000, { formula: 'B2/$B$7', value: 0.5861 }],
        ['Comida', 185500, { formula: 'B3/$B$7', value: 0.2589 }],
        ['Luz', 38700, { formula: 'B4/$B$7', value: 0.054 }],
        ['Transporte', 45000, { formula: 'B5/$B$7', value: 0.0628 }],
        ['Internet', 21990, { formula: 'B6/$B$7', value: 0.0307 }],
        ['Total', { formula: 'SUM(B2:B6)', value: 713190 }, { formula: 'SUM(C2:C6)', value: 0.9925 }],
        ['Sin base', { formula: 'B2/B20', value: 4321 }],
        ['Circular', { formula: 'SUM(B9:B9)', value: 8765 }]
      ],
      columnFormats: [null, 'currency', 'percent']
    }
  ]
}

describe(`total de una planilla en el Chat (${MODE})`, () => {
  it('el visor muestra la suma y las proporciones de verdad, no la cuenta del modelo', async () => {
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
    for (const real of ['59.06%', '26.08%', '5.44%', '6.33%', '3.09%', '100.00%', '#DIV/0!']) expect(text).toContain(real)
    for (const declared of ['58.61', '6.28', '99.25', '4,321', '8,765']) expect(text).not.toContain(declared)
  }, 120_000)
})

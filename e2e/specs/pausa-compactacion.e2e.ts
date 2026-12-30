import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { useApp } from '../lib/harness'
import type { E2EApp } from '../lib/launch'
import { expectVisible } from '../lib/wait'

// La revisión empaquetada no expone stores. La petición recibida identifica sesión y carpeta en los dos modos.
async function abrirChat(a: E2EApp, texto: string) {
  const { page, fake } = a
  await page.locator('nav[aria-label="Modo"]').getByRole('button', { name: 'Chat' }).click()
  await page.getByRole('button', { name: 'Nueva conversación' }).first().click()
  await page.getByPlaceholder('Escribe un mensaje…').fill(texto)
  await page.getByRole('button', { name: 'Enviar', exact: true }).click()
  const req = await fake.waitForRequest(
    (r) => r.method === 'POST' && /\/session\/[^/]+\/prompt_async$/.test(r.path) && JSON.stringify(r.body).includes(texto)
  )
  const sessionID = req.path.split('/').at(-2)
  if (!sessionID || !req.directory) throw new Error('El envío de prueba no indicó sesión o carpeta')
  return { sessionID, directory: req.directory }
}

describe('Compactación en el editor de Chat', () => {
  const app = useApp()
  it('preserva el borrador, permite pausar y espera la confirmación antes de enviar exactamente una vez', async () => {
    const a = app()
    const { page, fake } = a
    const { sessionID, directory } = await abrirChat(a, 'Revisa el informe de ventas')
    await expectVisible(page.getByText('Respuesta simulada: Revisa el informe de ventas'), 30_000)
    const messageID = 'msg_pausa'
    const confirmacion = Promise.withResolvers<void>()
    const acciones: string[] = []
    const ruta = '**/experimental/session/' + sessionID + '/compactacion*'
    await page.route(ruta, async (route) => {
      const { accion } = route.request().postDataJSON()
      acciones.push(accion)
      if (accion === 'enviar') await confirmacion.promise
      const estado = accion === 'estado' ? 'activa' : accion === 'pausar' ? 'pausada' : 'finalizada'
      await route.fulfill({ json: { estado, messageID } })
    })
    const texto = 'Conserva las columnas y agrega el total'
    const envios = async () =>
      (await fake.requests({ method: 'POST' })).filter((r) => r.path.endsWith('/prompt_async') && JSON.stringify(r.body).includes(texto))
    const captura = async (estado: string) => {
      const dir = process.env.CALIDAD_SHOTS_DIR
      if (dir) await page.screenshot({ path: join(dir, 'compactacion-' + estado + '.png') })
    }
    const box = page.getByPlaceholder('Escribe un mensaje…')
    await box.fill('Conserva las columnas')
    try {
      await fake.emit({
        events: [
          { type: 'session.status', directory, properties: { sessionID, status: { type: 'busy' } } },
          {
            type: 'message.part.updated',
            directory,
            properties: {
              sessionID,
              time: Date.now(),
              part: { id: 'prt_pausa', sessionID, messageID, type: 'compaction', auto: true }
            }
          }
        ]
      })
      const bloqueado = page.locator('[data-compaction="activa"]')
      await expectVisible(bloqueado, 15_000)
      expect(await bloqueado.locator('textarea').isDisabled()).toBe(true)
      expect(await bloqueado.locator('textarea').inputValue()).toBe('Conserva las columnas')
      const pausa = bloqueado.getByRole('button', { name: 'Pausar' })
      await expectVisible(pausa, 10_000)
      await captura('activa')
      await pausa.click()
      await expectVisible(page.locator('[data-compaction="pausada"]'), 10_000)
      expect(await box.inputValue()).toBe('Conserva las columnas')
      // Escribe sin volver a enfocar el editor. fill() ocultaría una pérdida de foco al pausar.
      expect(await box.evaluate((el) => el.ownerDocument.activeElement === el)).toBe(true)
      await page.keyboard.insertText(' y agrega el total')
      expect(await box.inputValue()).toBe(texto)
      await captura('pausada')
      await box.press('Enter')
      await expectVisible(page.locator('[data-compaction="reanudando"]'), 10_000)
      expect(await page.locator('[data-compaction="reanudando"] textarea').inputValue()).toBe(texto)
      await expectVisible(page.getByText('Tu mensaje se enviará al terminar.'), 5_000)
      await captura('reanudando')
      await page.keyboard.press('Enter')
      await fake.emit({
        events: [
          { type: 'session.compacted', directory, properties: { sessionID } },
          { type: 'session.idle', directory, properties: { sessionID } }
        ]
      })
      expect(await envios()).toHaveLength(0)
      confirmacion.resolve()
      await expectVisible(page.getByText('Respuesta simulada: ' + texto), 20_000)
      expect(await envios()).toHaveLength(1)
      expect(acciones).toEqual(['estado', 'pausar', 'enviar'])
      expect(await page.locator('[data-compaction]').count()).toBe(0)
    } finally {
      confirmacion.resolve()
      await page.unroute(ruta)
    }
  })

  it('si el resumen falla, conserva el mensaje y no hace ninguna petición de envío', async () => {
    const a = app()
    const { page, fake } = a
    const { sessionID, directory } = await abrirChat(a, 'Prepara otra tabla')
    await expectVisible(page.getByText('Respuesta simulada: Prepara otra tabla'), 30_000)
    const messageID = 'msg_fallo'
    const ruta = '**/experimental/session/' + sessionID + '/compactacion*'
    await page.route(ruta, async (route) => {
      const { accion } = route.request().postDataJSON()
      const estado = accion === 'estado' ? 'activa' : accion === 'pausar' ? 'pausada' : 'error'
      await route.fulfill({ json: { estado, messageID } })
    })
    try {
      await fake.emit({
        type: 'message.part.updated',
        directory,
        properties: { sessionID, part: { id: 'prt_fallo', sessionID, messageID, type: 'compaction', auto: true } }
      })
      await page.locator('[data-compaction="activa"]').getByRole('button', { name: 'Pausar' }).click()
      const box = page.getByPlaceholder('Escribe un mensaje…')
      const texto = 'Mantén el nombre original de la tabla'
      await box.fill(texto)
      await box.press('Enter')
      // El servidor de esta prueba sigue confirmando «activa» al consultar tras el error.
      // El aviso y el borrador deben persistir durante el bloqueo y al terminar el resumen.
      const activa = page.locator('[data-compaction="activa"]')
      await expectVisible(activa.getByRole('alert'), 10_000)
      expect(await activa.locator('textarea').isDisabled()).toBe(true)
      expect(await activa.locator('textarea').inputValue()).toBe(texto)
      await fake.emit({ type: 'session.idle', directory, properties: { sessionID } })
      await expectVisible(page.locator('[data-compaction="error"] [role="alert"]'), 10_000)
      expect(await box.isEditable()).toBe(true)
      expect(await box.inputValue()).toBe(texto)
      const requests = await fake.requests({ method: 'POST' })
      expect(requests.some((r) => r.path.endsWith('/prompt_async') && JSON.stringify(r.body).includes(texto))).toBe(false)
    } finally {
      await page.unroute(ruta)
    }
  })
})

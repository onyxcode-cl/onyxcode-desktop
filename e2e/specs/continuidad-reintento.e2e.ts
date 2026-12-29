// Ensayo local de Electron. Los mensajes de continuidad se inyectan por el canal de eventos del servidor de prueba.
import { describe, expect, it } from 'vitest'
import { assistantInfo } from '../lib/fase6'
import { useApp } from '../lib/harness'
import { MODE } from '../lib/launch'
import { storeState } from '../lib/stores'
import { expectVisible } from '../lib/wait'
import { SHELL_BG_WAKE_KEY } from '../../src/shared/shell-bg-wake-marker'

describe('Continuidad de Chat en Electron', () => {
  const app = useApp()
  async function scenario(texto: string, activo: boolean) {
    const a = app()
    const { page, fake } = a
    // La compilación de producción no expone los stores. Identificar el turno por la petición de la interfaz.
    await page.locator('nav[aria-label="Modo"]').getByRole('button', { name: 'Chat' }).click()
    await page.getByRole('button', { name: 'Nueva conversación' }).first().click()
    await page.getByPlaceholder('Escribe un mensaje…').fill(texto)
    await page.getByRole('button', { name: 'Enviar', exact: true }).click()
    const request = await fake.waitForRequest(
      (r) => r.method === 'POST' && /\/session\/[^/]+\/prompt_async$/.test(r.path) && JSON.stringify(r.body).includes(texto)
    )
    const sessionID = request.path.split('/').at(-2)
    const directory = request.directory
    if (!sessionID || !directory) throw new Error('Petición de prueba sin sesión o carpeta')
    await expectVisible(page.getByText('Respuesta simulada: ' + texto), 30000)
    const messageID = 'msg_zzLocal1'
    const after = 'msg_zzLocal2'
    const user = {
      id: messageID,
      role: 'user',
      sessionID,
      agent: 'chat',
      model: { providerID: 'p', modelID: 'm' },
      time: { created: Date.now() }
    }
    const data = activo
      ? { text: 'Terminó el proceso de prueba', metadata: { lazunox: SHELL_BG_WAKE_KEY, event: 'exit', jobs: 1 } }
      : { text: 'Continúa el turno anterior', metadata: { lazunox_respuesta_vacia: 'aviso' }, synthetic: true }
    const part = { id: 'prt_zzLocal1', type: 'text', sessionID, messageID, ...data }
    const assistant = {
      ...assistantInfo(after, sessionID, directory, true),
      parentID: messageID,
      error: { name: 'APIError', data: { statusCode: 429, message: 'Fallo de prueba local', isRetryable: true } }
    }
    const send = async () =>
      (await fake.requests({ method: 'POST' })).filter((r) => r.path.endsWith('/session/' + sessionID + '/prompt_async'))
    const rows = () => storeState<{ info: { id: string }; parts: unknown[] }[]>(page, 'useSessions', 'messages.' + sessionID)
    expect(await send()).toHaveLength(1)
    await fake.emit({
      events: [
        { type: 'message.updated', directory, properties: { sessionID, info: user } },
        { type: 'message.part.updated', directory, properties: { sessionID, time: Date.now(), part } },
        { type: 'message.updated', directory, properties: { sessionID, info: assistant } }
      ]
    })
    if (MODE === 'dev') {
      await expect.poll(async () => (await rows()).at(-1)?.info.id, { timeout: 12000 }).toBe(after)
      await expect.poll(async () => (await rows()).find((x) => x.info.id === messageID)?.parts.length, { timeout: 12000 }).toBe(1)
    }
    const alert = page.getByRole('alert').filter({ hasText: 'Límite de uso alcanzado' })
    await expectVisible(alert, 10000)
    const retry = alert.getByRole('button', { name: 'Reintentar', exact: true })
    if (activo) {
      await expect.poll(() => page.getByRole('button', { name: 'Reintentar', exact: true }).count()).toBe(0)
      expect(await send()).toHaveLength(1)
    } else {
      await expectVisible(retry.first(), 10000)
      await retry.first().click()
      await expect.poll(async () => (await send()).length, { timeout: 20000 }).toBe(2)
      await expectVisible(page.getByText('Respuesta simulada: ' + texto), 20000)
      const requests = await send()
      expect(requests).toHaveLength(2)
      expect(JSON.stringify(requests[1].body)).toContain(texto)
      expect(JSON.stringify(requests[1].body)).not.toContain(data.text)
      expect(await page.getByText(texto, { exact: true }).count()).toBe(1)
    }
  }
  it('un aviso con turno propio no ofrece repetir el trabajo terminado', () => scenario('Resume la carpeta de prueba', true))
  it('un clic tras una continuación interna reenvía una sola vez el pedido humano', () => scenario('Revisa los totales de prueba', false))
})

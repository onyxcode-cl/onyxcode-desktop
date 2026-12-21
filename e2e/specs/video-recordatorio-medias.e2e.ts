import { describe, expect, it } from 'vitest'
import type { Page } from 'playwright-core'
import { useApp } from '../lib/harness'
import type { FakeClient } from '../lib/fake'
import { MODE } from '../lib/launch'
import { expectVisible } from '../lib/wait'

/**
 * Recordatorio automático cuando el video quedó a medias (categoría D de los ensayos reales): el modelo revisa con
 * video_cuadros (o su exportación queda bloqueada por avisos) y cierra el turno pidiendo permiso para seguir. La app
 * insiste UNA vez diciendo qué falta y, tras el recordatorio, el modelo exporta el MP4. Caso negativo: una aclaración real.
 */
const app = useApp()

const PROMPT = /\/session\/([^/]+)\/prompt_async$/
const HEAD = '\\[Recordatorio automático de Lazunox'
/** Más que la espera del detector (1,5 s) más sus comprobaciones: si fuera a enviar, ya lo habría hecho. */
const QUIET_MS = 7_000
const PREVIEW = JSON.stringify({
  accion: 'Corrige estos avisos o explícalos a la persona antes de entregar.',
  composicion: '.lazunox/trabajo/video/composicion-1a2b3c/index.html',
  avisos: ['0–4 s: lienzo vacío en la parte inferior, del 70 % al 97 % del alto [lienzo]']
})
const BLOCKED = JSON.stringify({
  avisos: ['0–4 s: lienzo vacío en la parte inferior, del 70 % al 97 % del alto [lienzo]'],
  composicion: '.lazunox/trabajo/video/composicion-1a2b3c/index.html',
  intento: 1,
  accion: 'Corrige y vuelve a llamar a video_render'
})

async function prompts(fake: FakeClient, sessionID?: string) {
  const list = await fake.requests({ limit: 5000, method: 'POST' })
  return list.filter((r) => {
    const m = PROMPT.exec(r.path)
    return !!m && (!sessionID || m[1] === sessionID)
  })
}

async function send(page: Page, fake: FakeClient, text: string): Promise<string> {
  const before = (await prompts(fake)).length
  await page.locator('nav[aria-label="Modo"]').getByRole('button', { name: 'Chat' }).click()
  await page.getByRole('button', { name: 'Nueva conversación' }).first().click()
  await page.getByPlaceholder('Escribe un mensaje…').fill(text)
  await page.getByRole('button', { name: 'Enviar' }).click()
  const t0 = Date.now()
  for (;;) {
    const list = await prompts(fake)
    if (list.length > before) return PROMPT.exec(list[list.length - 1]!.path)![1]!
    if (Date.now() - t0 > 15_000) throw new Error('no llegó el pedido')
    await new Promise((r) => setTimeout(r, 100))
  }
}

const reminderOf = (body: unknown): string => ((body as { parts?: Array<{ text?: string }> }).parts ?? [])[0]?.text ?? ''

describe(`recordatorio de video a medias (${MODE})`, () => {
  it('vista previa sin exportar y «¿Te parece bien que continúe?» → un recordatorio → MP4', async () => {
    const { page, fake } = app()
    await fake.script({
      match: '^haz un video vertical de 15 segundos de la feria',
      steps: [
        { type: 'tool', tool: 'video_cuadros', input: { formato: 'vertical', segundos: [1, 5] }, output: PREVIEW },
        {
          type: 'text',
          text: 'Revisé la composición y quedan avisos de espacio. ¿Te parece bien si continúo con esa corrección y luego te entrego el MP4?'
        }
      ]
    })
    await fake.script({
      match: HEAD,
      steps: [
        { type: 'tool', tool: 'video_cuadros', input: { formato: 'vertical', segundos: [1, 5] }, output: '{"avisos":[]}' },
        { type: 'tool', tool: 'video_render', input: { duracion: 15 }, output: '{"ruta":"/tmp/feria.mp4","bytes":1234}' },
        { type: 'text', text: 'Listo, exporté el video de la feria.' }
      ]
    })
    const sid = await send(page, fake, 'haz un video vertical de 15 segundos de la feria del barrio, sin musica')
    await expectVisible(page.getByText('Listo, exporté el video de la feria.'), 30_000)
    await new Promise((r) => setTimeout(r, QUIET_MS))
    const sent = await prompts(fake, sid)
    expect(sent).toHaveLength(2)
    const text = reminderOf(sent[1]!.body)
    expect(text).toMatch(new RegExp('^' + HEAD))
    expect(text).toContain(
      'revisaste la composición con video_cuadros (composicion ".lazunox/trabajo/video/composicion-1a2b3c/index.html")'
    )
    expect((sent[1]!.body as { parts: Array<{ metadata?: Record<string, unknown> }> }).parts[0]!.metadata?.lazunox).toBe(
      'video-turn-reminder'
    )
    await expect(page.getByText('Todavía no existe ningún MP4', { exact: false }).isVisible()).resolves.toBe(false)
  })

  it('exportación bloqueada por avisos y «¿Cómo quieres continuar?» → el recordatorio pide corregir y exportar, solo una vez', async () => {
    const { page, fake } = app()
    await fake.script({
      match: '^crea un video cuadrado de la oferta',
      steps: [
        { type: 'tool', tool: 'video_cuadros', input: { formato: 'cuadrado', segundos: [1] }, output: PREVIEW },
        { type: 'tool', tool: 'video_render', input: { duracion: 10 }, error: BLOCKED },
        { type: 'text', text: 'El render quedó bloqueado por un aviso de espacio. **¿Cómo quieres continuar?**' }
      ]
    })
    // Tras el recordatorio el modelo vuelve a cerrar sin MP4: la app no insiste por segunda vez.
    await fake.script({
      match: HEAD,
      steps: [{ type: 'text', text: 'Sigo sin poder cerrar el aviso. ¿Quieres que lo intente de otra forma?' }]
    })
    const sid = await send(page, fake, 'crea un video cuadrado de la oferta de tomates de 10 segundos, sin voz')
    await expectVisible(page.getByText('¿Quieres que lo intente de otra forma?', { exact: false }), 30_000)
    await new Promise((r) => setTimeout(r, QUIET_MS))
    const sent = await prompts(fake, sid)
    expect(sent).toHaveLength(2)
    expect(reminderOf(sent[1]!.body)).toContain('video_render rechazó la exportación')
  })

  it('no insiste si tras la vista previa el asistente pide un dato que la persona no dio', async () => {
    const { page, fake } = app()
    await fake.script({
      match: '^haz un video de la inauguracion',
      steps: [
        { type: 'tool', tool: 'video_cuadros', input: { formato: 'vertical', segundos: [1] }, output: PREVIEW },
        { type: 'text', text: 'Tengo la composición lista. ¿Qué fecha y hora tiene la inauguración?' }
      ]
    })
    const sid = await send(page, fake, 'haz un video de la inauguracion de mi local de 10 segundos')
    await expectVisible(page.getByText('¿Qué fecha y hora tiene la inauguración?'), 30_000)
    await new Promise((r) => setTimeout(r, QUIET_MS))
    expect(await prompts(fake, sid)).toHaveLength(1)
  })
})

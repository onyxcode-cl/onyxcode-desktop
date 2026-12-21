import { describe, expect, it } from 'vitest'
import type { Page } from 'playwright-core'
import { useApp } from '../lib/harness'
import type { FakeClient } from '../lib/fake'
import { MODE } from '../lib/launch'
import { expectVisible } from '../lib/wait'

/**
 * Recordatorio automático de video (video-calidad, ronda 3): el modelo contesta solo texto a un pedido de video; la app
 * manda UNA vez un recordatorio marcado como automático y, tras él, el modelo usa las herramientas. Casos negativos: la
 * persona detuvo el turno y el modelo hizo una pregunta de aclaración (ningún recordatorio).
 */
const app = useApp()

const PROMPT = /\/session\/([^/]+)\/prompt_async$/
const HEAD = '\\[Recordatorio automático de Lazunox'
/** Más que la espera del detector (1,5 s) más sus comprobaciones: si fuera a enviar, ya lo habría hecho. */
const QUIET_MS = 7_000
/** Todos los modelos del motor falso, para que el catálogo los declare de pago. */
const PAID = [
  'fake/fake-model',
  'fake/fake-reasoner',
  'opencode-go/fake-go-model',
  'opencode/fake-free-model',
  'anthropic/fake-claude',
  'openai/fake-gpt'
]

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

describe(`recordatorio automático de video (${MODE})`, () => {
  it('un turno de solo texto recibe exactamente un recordatorio y después se usan las herramientas', async () => {
    const { page, fake } = app()
    const pedido = 'hazme un video vertical de 15 segundos de una semilla que se convierte en girasol, sin musica'
    await fake.script({ match: '^hazme un video vertical', steps: [{ type: 'text', text: 'Aquí tienes el HTML de la animación.' }] })
    await fake.script({
      match: HEAD,
      steps: [
        { type: 'tool', tool: 'video_cuadros', input: { formato: 'vertical' }, output: '{"ok":true}' },
        { type: 'tool', tool: 'video_render', input: { duracion: 15 }, output: '{"mp4":"/tmp/girasol.mp4"}' },
        { type: 'text', text: 'Listo, exporté el video.' }
      ]
    })
    const sid = await send(page, fake, pedido)
    await expectVisible(page.getByText('Listo, exporté el video.'), 30_000)
    await expectVisible(page.getByText('La app le recordó a la IA que creara el video'), 10_000)
    await new Promise((r) => setTimeout(r, QUIET_MS))
    const sent = await prompts(fake, sid)
    expect(sent).toHaveLength(2)
    const [first, second] = sent.map((r) => r.body as Record<string, unknown>)
    // Mismo agente, modelo y system que el pedido de la persona; la parte lleva la marca de mensaje automático.
    expect(second!.agent).toBe(first!.agent)
    expect(second!.model).toEqual(first!.model)
    expect(second!.system).toBe(first!.system)
    const part = (second!.parts as Array<{ text: string; metadata?: Record<string, unknown> }>)[0]!
    expect(part.text).toMatch(new RegExp('^' + HEAD))
    expect(part.metadata?.lazunox).toBe('video-turn-reminder')
    // El recordatorio no se pinta como burbuja de la persona.
    await expect(page.getByText('Todavía no existe ningún MP4', { exact: false }).isVisible()).resolves.toBe(false)
  })

  it('no gasta dinero: si el catálogo declara el modelo de pago (o no se puede verificar), no hay recordatorio y la conversación no queda ocupada', async () => {
    const { page, fake } = app()
    await fake.script({
      match: '^hazme un video del mercado',
      steps: [
        { type: 'text', text: 'Preparo la animación del mercado.', delayMs: 2_500 },
        { type: 'text', text: ' Aquí va el HTML del mercado.' }
      ]
    })
    const sid = await send(page, fake, 'hazme un video del mercado de 10 segundos')
    // Mientras dura el turno, el catálogo del motor pasa a declarar tarifa de pago para todos los modelos.
    await fake.set({ paidModels: PAID })
    try {
      await expectVisible(page.getByText('Aquí va el HTML del mercado.', { exact: false }), 30_000)
      await new Promise((r) => setTimeout(r, QUIET_MS))
      expect(await prompts(fake, sid)).toHaveLength(1)
      await expect(page.getByText('La app le recordó a la IA que creara el video').isVisible()).resolves.toBe(false)
      // La conversación no queda «ocupada»: el botón Detener ya no está.
      await expect(page.getByRole('button', { name: 'Detener' }).count()).resolves.toBe(0)
    } finally {
      await fake.set({ paidModels: [] })
    }
  })

  it('no recuerda si el asistente pidió una aclaración', async () => {
    const { page, fake } = app()
    await fake.script({
      match: '^haz un video de la feria',
      steps: [{ type: 'text', text: '¿Lo prefieres vertical para el celular u horizontal para la pantalla?' }]
    })
    const sid = await send(page, fake, 'haz un video de la feria del barrio de 10 segundos')
    await expectVisible(page.getByText('¿Lo prefieres vertical para el celular'), 30_000)
    await new Promise((r) => setTimeout(r, QUIET_MS))
    expect(await prompts(fake, sid)).toHaveLength(1)
  })

  it('no recuerda si la persona detuvo el turno', async () => {
    const { page, fake } = app()
    await fake.script({
      match: '^crea un video de la receta',
      steps: [
        { type: 'text', text: 'Empiezo a pensar la receta' },
        { type: 'delay', ms: 30_000 }
      ]
    })
    const sid = await send(page, fake, 'crea un video de la receta de panqueques de 20 segundos')
    await expectVisible(page.getByText('Empiezo a pensar la receta'), 30_000)
    await page.getByRole('button', { name: 'Detener' }).click()
    await new Promise((r) => setTimeout(r, QUIET_MS))
    expect(await prompts(fake, sid)).toHaveLength(1)
  })
})

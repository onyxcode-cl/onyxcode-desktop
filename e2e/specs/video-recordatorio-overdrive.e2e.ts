// Recordatorio automático de video en Overdrive (ronda 4 de video-calidad), con el sidecar aislado real y el motor falso:
// - el modelo contesta solo texto a un pedido de video: la app manda UNA vez un recordatorio marcado como automático, por
//   el camino normal de envío (mismo agente, modelo y system), y se pinta como nota de la app;
// - la persona detuvo la tarea: ningún recordatorio;
// - un control de seguridad del envío lo bloquea (el motor aislado ya no ofrece el proveedor del pedido): ningún
//   recordatorio, la tarea queda en reposo, sin error y sin punto de restauración nuevo.
// Solo modo dev (motor falso y ganchos del renderer).
import { afterAll, describe, expect, it } from 'vitest'
import type { Page } from 'playwright-core'
import { useApp } from '../lib/harness'
import type { FakeClient } from '../lib/fake'
import { MODE } from '../lib/launch'
import { connectTasks, makeHomeFolder, prepareFakeBin, waitIdle } from '../lib/lru'
import { storeState } from '../lib/stores'
import { expectVisible } from '../lib/wait'

const DEV = MODE === 'dev'

/** Lo que el spec lee de la ventana (puente de Overdrive y ganchos del harness). */
type W = {
  api: { tasks: { invoke(channel: string, req: unknown): Promise<unknown> } }
  __lazunoxE2E: { useSessions: { getState(): { status: Record<string, string>; errors: Record<string, unknown> } } }
}
const PROMPT = /\/session\/([^/]+)\/prompt_async$/
const HEAD = '\\[Recordatorio automático de Lazunox'
/** Más que la espera del detector (1,5 s) y sus comprobaciones: si fuera a enviar, ya lo habría hecho. */
const QUIET_MS = 8_000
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

async function restorePoints(page: Page, folder: string, sessionId: string): Promise<number> {
  const points = (await page.evaluate(
    ([f, id]) => (window as unknown as W).api.tasks.invoke('tasks:restore:list', { folder: f, sessionId: id }),
    [folder, sessionId]
  )) as {
    ok: boolean
    data?: unknown[]
  }
  return points.ok && Array.isArray(points.data) ? points.data.length : -1
}

type Decision = { sessionID: string; mode?: string; sent: boolean; reason: string }

/** Decisiones del detector de Overdrive en esta ventana (solo con los ganchos del harness). */
async function decisionsOf(page: Page, sessionID: string): Promise<Decision[]> {
  const all = await page.evaluate(() => (window as unknown as { __lazunoxVideoReminder?: Decision[] }).__lazunoxVideoReminder ?? [])
  return all.filter((d) => d.sessionID === sessionID)
}

async function newTask(page: Page, fake: FakeClient, text: string): Promise<string> {
  const before = (await prompts(fake)).length
  await page
    .getByRole('button', { name: /^Nueva tarea/ })
    .first()
    .click()
  await page.getByPlaceholder('Describe la tarea que quieres delegar…').fill(text)
  await page.getByRole('button', { name: 'Enviar' }).click()
  await expect.poll(async () => (await prompts(fake)).length, { timeout: 20_000, message: 'llega el pedido' }).toBeGreaterThan(before)
  const id = await storeState<string | null>(page, 'useTasks', 'activeTaskId')
  if (!id) throw new Error('sin tarea activa')
  return id
}

describe.skipIf(!DEV)('Overdrive: recordatorio automático de video', () => {
  const bin = prepareFakeBin()
  const folder = makeHomeFolder()
  afterAll(() => {
    bin.cleanup()
    folder.cleanup()
  })
  const app = useApp({ env: bin.env })
  let fake: FakeClient | null = null

  async function ready(): Promise<{ page: Page; fake: FakeClient }> {
    const a = app()
    if (!fake) {
      fake = (await connectTasks(a, folder.path)).fake
    }
    return { page: a.page, fake }
  }

  it('un turno de solo texto recibe exactamente un recordatorio por el camino normal y después se usan las herramientas', async () => {
    const { page, fake } = await ready()
    await fake.script({ match: '^hazme un video vertical', steps: [{ type: 'text', text: 'Aquí tienes el HTML de la animación.' }] })
    await fake.script({
      match: HEAD,
      steps: [
        { type: 'tool', tool: 'video_cuadros', input: { formato: 'vertical' }, output: '{"ok":true}' },
        { type: 'tool', tool: 'video_render', input: { duracion: 15 }, output: '{"mp4":"/tmp/girasol.mp4"}' },
        { type: 'text', text: 'Listo, exporté el video del girasol.' }
      ]
    })
    const sid = await newTask(page, fake, 'hazme un video vertical de 15 segundos de una semilla que se convierte en girasol, sin musica')
    await expectVisible(page.getByText('Listo, exporté el video del girasol.').first(), 40_000)
    await expectVisible(page.getByText('La app le recordó a la IA que creara el video').first(), 10_000)
    await waitIdle(page, sid)
    await new Promise((r) => setTimeout(r, QUIET_MS))
    const sent = await prompts(fake, sid)
    expect(sent).toHaveLength(2)
    const [first, second] = sent.map((r) => r.body as Record<string, unknown>)
    // Mismo agente (el aislado de Overdrive), modelo y system armado con el pedido de la persona.
    expect(first!.agent).toBe('tasks')
    expect(second!.agent).toBe(first!.agent)
    expect(second!.model).toEqual(first!.model)
    expect(second!.system).toBe(first!.system)
    expect(String(second!.system)).toContain('video_cuadros')
    const part = (second!.parts as Array<{ text: string; metadata?: Record<string, unknown> }>)[0]!
    expect(part.text).toMatch(new RegExp('^' + HEAD))
    expect(part.metadata?.lazunox).toBe('video-turn-reminder')
    // Nota de la app, no burbuja de la persona; el compositor sigue libre.
    await expect(page.getByText('Todavía no existe ningún MP4', { exact: false }).isVisible()).resolves.toBe(false)
    expect(await storeState<boolean>(page, 'useTasks', 'sending')).toBe(false)
    expect((await decisionsOf(page, sid)).filter((d) => d.sent)).toEqual([expect.objectContaining({ mode: 'tasks', reason: 'enviado' })])
    // Recargar la ventana no repite el recordatorio de este pedido.
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => Boolean((window as unknown as Partial<W>).__lazunoxE2E), undefined, { timeout: 60_000 })
    await new Promise((r) => setTimeout(r, QUIET_MS))
    expect(await prompts(fake, sid)).toHaveLength(2)
    // Las decisiones de antes de recargar se fueron con la ventana: tras recargar, ninguna envió nada.
    expect((await decisionsOf(page, sid)).filter((d) => d.sent)).toEqual([])
  }, 180_000)

  it('no recuerda si la persona detuvo la tarea', async () => {
    const { page, fake } = await ready()
    await fake.script({
      match: '^crea un video de la receta',
      steps: [
        { type: 'text', text: 'Empiezo a pensar la receta' },
        { type: 'delay', ms: 30_000 }
      ]
    })
    const sid = await newTask(page, fake, 'crea un video de la receta de panqueques de 20 segundos')
    await expectVisible(page.getByText('Empiezo a pensar la receta').first(), 30_000)
    await page.getByRole('button', { name: 'Detener' }).first().click()
    await waitIdle(page, sid)
    await new Promise((r) => setTimeout(r, QUIET_MS))
    expect(await prompts(fake, sid)).toHaveLength(1)
    const mine = await decisionsOf(page, sid)
    expect(mine.filter((d) => d.sent)).toEqual([])
    // No es que el detector no mirase o el turno no cerrara: lo vio y lo descartó por haberlo detenido la persona.
    expect(mine).toContainEqual(expect.objectContaining({ sent: false, reason: 'detenido' }))
  }, 120_000)

  it('no recuerda si un control de seguridad del envío lo bloquea, y no deja nada a medias', async () => {
    const { page, fake } = await ready()
    await fake.script({
      match: '^haz un video de la feria',
      steps: [
        { type: 'text', text: 'Preparo la animación de la feria.', delayMs: 2_500 },
        { type: 'text', text: ' Aquí va el HTML.' }
      ]
    })
    const sid = await newTask(page, fake, 'haz un video de la feria del barrio de 10 segundos')
    // Mientras dura el turno, el motor aislado deja de ofrecer el proveedor del pedido (el de la app sigue igual).
    const model = (await prompts(fake, sid))[0]!.body as { model: { providerID: string } }
    await fake.set({ connectedProviders: ['opencode-go', 'anthropic'].filter((p) => p !== model.model.providerID) })
    try {
      await expectVisible(page.getByText('Aquí va el HTML.', { exact: false }).first(), 30_000)
      await waitIdle(page, sid)
      const points = await restorePoints(page, folder.path, sid)
      await new Promise((r) => setTimeout(r, QUIET_MS))
      expect(await prompts(fake, sid)).toHaveLength(1)
      // El catálogo del motor aislado ya no trae el modelo del pedido: su precio no se puede verificar y no se envía nada
      // (el bloqueo del proveedor dentro del camino de envío lo cubre la prueba unitaria `video-reminder-tasks.test.ts`).
      const mine = await decisionsOf(page, sid)
      expect(mine).toEqual([expect.objectContaining({ sent: false, reason: 'sin-precio' })])
      expect(await page.evaluate((id) => (window as unknown as W).__lazunoxE2E.useSessions.getState().status[id] ?? 'idle', sid)).toBe(
        'idle'
      )
      expect(await page.evaluate((id) => (window as unknown as W).__lazunoxE2E.useSessions.getState().errors[id] ?? null, sid)).toBeNull()
      expect(await storeState<boolean>(page, 'useTasks', 'sending')).toBe(false)
      expect(points).toBeGreaterThanOrEqual(0)
      expect(await restorePoints(page, folder.path, sid)).toBe(points)
    } finally {
      await fake.set({ connectedProviders: [model.model.providerID, 'opencode-go'] })
    }
  }, 120_000)

  it('no gasta dinero: con el modelo declarado de pago en el catálogo del motor aislado no hay recordatorio, ni punto de restauración, y la tarea queda en reposo', async () => {
    const { page, fake } = await ready()
    await fake.script({
      match: '^haz un video del taller',
      steps: [
        { type: 'text', text: 'Preparo la animación del taller.', delayMs: 2_500 },
        { type: 'text', text: ' Aquí va el HTML del taller.' }
      ]
    })
    const sid = await newTask(page, fake, 'haz un video del taller de cerámica de 10 segundos')
    await fake.set({ paidModels: PAID })
    try {
      await expectVisible(page.getByText('Aquí va el HTML del taller.', { exact: false }).first(), 30_000)
      await waitIdle(page, sid)
      const points = await restorePoints(page, folder.path, sid)
      await new Promise((r) => setTimeout(r, QUIET_MS))
      expect(await prompts(fake, sid)).toHaveLength(1)
      expect(await decisionsOf(page, sid)).toContainEqual(expect.objectContaining({ sent: false, reason: 'de-pago' }))
      expect(await page.evaluate((id) => (window as unknown as W).__lazunoxE2E.useSessions.getState().status[id] ?? 'idle', sid)).toBe(
        'idle'
      )
      expect(await storeState<boolean>(page, 'useTasks', 'sending')).toBe(false)
      expect(await restorePoints(page, folder.path, sid)).toBe(points)
    } finally {
      await fake.set({ paidModels: [] })
    }
  }, 120_000)
})

import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import type { TasksEventContract, TasksRequest } from '../../src/shared/ipc-tasks'
import { MODE_LABELS } from '../../src/shared/labels'
import { useApp } from '../lib/harness'
import { MODE, type E2EApp } from '../lib/launch'
import { fakeOutsideUserData, tasksFake } from '../lib/lotes'
import { gotoMode, makeHomeFolder, waitIdle } from '../lib/lru'
import { IS_WIN } from '../lib/proc'
import { storeState } from '../lib/stores'
import { expectCount, expectVisible } from '../lib/wait'

type ChatStatus = TasksEventContract['computer:chatStatus']

async function busyTask({ page }: E2EApp) {
  await gotoMode(page, MODE_LABELS.tasks)
  await page.getByPlaceholder('Describe la tarea que quieres delegar…').fill('Organiza mis apuntes')
  await page.getByRole('button', { name: 'Enviar' }).click()
  await expectVisible(page.getByText('Respuesta simulada: Organiza mis apuntes'), 30_000)
  const sessionId = await storeState<string | null>(page, 'useTasks', 'activeTaskId')
  if (!sessionId) throw new Error('Falta el hilo activo de Overdrive')
  await waitIdle(page, sessionId)

  // El servidor del chat aislado admite otro prompt mientras está ejecutando este turno.
  const fake = await tasksFake(page)
  const text = 'Estoy preparando la lista de pendientes.'
  await fake.script({
    sessionID: sessionId,
    steps: [
      { type: 'text', text },
      { type: 'delay', ms: 90_000 }
    ]
  })
  const composer = page.getByPlaceholder('Responde o pide un cambio…')
  await composer.fill('Prepara la lista de pendientes')
  await composer.press('Enter')
  await expectVisible(page.getByText(text), 30_000)
  return { sessionId, fake, text }
}

// El servidor simulado del modo aislado se lanza con Seatbelt. En Windows el motor corre en la imagen de WSL.
describe.skipIf(MODE !== 'dev' || IS_WIN)('Nota durante el control de pantalla', () => {
  const env: Record<string, string> = {}
  beforeAll(() => {
    const bin = fakeOutsideUserData()
    const home = makeHomeFolder()
    mkdirSync(join(home.path, 'Documents'))
    Object.assign(env, { OPENCODE_BIN: bin.bin, HOME: home.path, LAZUNOX_UNIFIED_APPS: '1' })
    return () => {
      bin.dispose()
      home.cleanup()
    }
  })
  const app = useApp({ env })

  it('conserva el borrador, vuelve al chat al esperar respuesta y envía al mismo hilo mientras sigue ocupado', async () => {
    const a = app()
    const { page, electronApp } = a
    const { sessionId, fake, text } = await busyTask(a)
    const win = await electronApp.browserWindow(page)
    // Solo se simula la respuesta de la ventana en esta instancia. No se actúa sobre el equipo.
    const layout = await electronApp.evaluateHandle(({ ipcMain }, id) => {
      const ctx = { active: false, fits: true, calls: [] as string[] }
      ipcMain.removeHandler('computer:chatLayout')
      ipcMain.handle('computer:chatLayout', (_event, req: TasksRequest<'computer:chatLayout'>) => {
        if (!ctx.active || req.sessionId !== id) return { ok: true, data: false }
        ctx.calls.push(req.layout)
        return { ok: true, data: req.layout !== 'note' || ctx.fits }
      })
      return ctx
    }, sessionId)
    const status = async (state: ChatStatus['state']) => {
      await layout.evaluate((ctx, active) => {
        ctx.active = active
      }, state === 'active')
      const payload: ChatStatus = state === 'idle' ? { state } : { state, sessionId }
      await win.evaluate((w, event) => w.webContents.send('computer:chatStatus', event), payload)
      await expect.poll(() => storeState(page, 'useTasks', 'chatStatus')).toEqual(payload)
    }
    const note = page.locator('[data-control-note]')
    const open = page.getByTestId('control-open-chat')
    const collapse = page.getByTestId('control-collapse-chat')
    const box = page.locator('textarea:visible')
    const draft = 'Añade las fechas de entrega'
    const checkDraft = async () => {
      await expectCount(box, 1)
      expect(await box.inputValue()).toBe(draft)
    }
    const panel = { width: 420, height: 800 }
    const compact = { width: 352, height: 300 }
    const shot = async (name: string) => {
      const dir = process.env.CTL_CHAT_SHOTS_DIR
      if (dir) await page.screenshot({ path: join(dir, name + '.png') })
    }
    const viewport = page.viewportSize() ?? { width: 1280, height: 800 }
    try {
      await page.setViewportSize(panel)
      await status('active')
      await expectVisible(note)
      await page.setViewportSize(compact)
      await expectCount(box, 1)
      await win.evaluate((w) => w.webContents.send('computer:action', { tool: 'screenshot', at: Date.now(), phase: 'start' }))
      await box.click()
      await page.keyboard.insertText(draft)
      await checkDraft()
      await expectVisible(note.getByRole('button', { name: 'Detener' }))
      expect(await note.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      await shot('nota-escritura')
      await open.click()
      await expectCount(note, 0)
      await page.setViewportSize(panel)
      await expectVisible(page.getByText(text))
      await checkDraft()
      await collapse.click()
      await expectVisible(note)
      await page.setViewportSize(compact)
      await checkDraft()
      await expectVisible(note.getByRole('button', { name: 'Enviar' }))
      await shot('nota-borrador')
      expect(await layout.evaluate((ctx) => ctx.calls)).toEqual(expect.arrayContaining(['note', 'chat']))

      await status('waiting')
      await page.setViewportSize(panel)
      await expectVisible(page.getByTestId('control-banner-waiting'))
      await expectVisible(page.getByText(text))
      await expectCount(note, 0)
      await checkDraft()
      await status('idle')
      await expectCount(page.locator('[data-control-chat]'), 0)
      await expectCount(open.or(collapse), 0)
      await expectVisible(page.locator('[data-sidebar]'))
      await checkDraft()

      // Si main no puede reservar espacio para la nota, el chat sigue disponible.
      await layout.evaluate((ctx) => {
        ctx.fits = false
        ctx.calls = []
      })
      await status('active')
      await expect.poll(() => layout.evaluate((ctx) => ctx.calls)).toContain('note')
      await expectCount(note, 0)
      await expectVisible(page.getByText(text))
      await checkDraft()
      await status('idle')
      await expectCount(page.locator('[data-control-chat]'), 0)

      await layout.evaluate((ctx) => {
        ctx.fits = true
      })
      await status('active')
      await expectVisible(note)
      await page.setViewportSize(compact)
      await checkDraft()
      expect(await storeState(page, 'useSessions', 'status.' + sessionId)).toBe('busy')
      const path = '/session/' + sessionId + '/prompt_async'
      const before = (await fake.requests({ method: 'POST', path })).at(-1)
      if (!before) throw new Error('Falta el mensaje que inició el turno')
      const { model } = before.body as { model: unknown }
      expect(model).toMatchObject({ providerID: expect.any(String), modelID: expect.any(String) })
      await box.press('Enter')
      await expect.poll(() => box.inputValue(), { timeout: 15_000 }).toBe('')
      expect(await layout.evaluate((ctx) => ctx.calls)).toContain('check')
      const posts = await fake.requests({ method: 'POST', since: before.seq })
      expect(posts.filter((r) => r.path.endsWith('/prompt_async'))).toMatchObject([
        { path, body: { model, parts: [{ type: 'text', text: draft }] } }
      ])
      expect(posts.some((r) => r.path.endsWith('/abort'))).toBe(false)
      await expectVisible(note.locator('.control-note-receipt').getByText(draft))
      await shot('nota-envio')
      await box.click()
      await page.keyboard.type('Gracias')
      await page.keyboard.press('Shift+Enter')
      expect(await box.inputValue()).toBe('Gracias\n')
      // Terminar solo el turno simulado de 90 s tras comprobar el envío. Dejarlo activo puede abrir el diálogo de salida.
      const url = new URL('/session/' + encodeURIComponent(sessionId) + '/abort', fake.conn.baseUrl)
      expect(url.hostname).toBe('127.0.0.1')
      const stop = await fetch(url, { method: 'POST', headers: { authorization: fake.conn.authorization } })
      expect(stop.ok).toBe(true)
      await waitIdle(page, sessionId)
      await expect
        .poll(
          async () => {
            const snapshot = await storeState<{ tasks: unknown[] } | null>(page, 'useTasks', 'activity')
            return snapshot?.tasks.length
          },
          { timeout: 18_000 }
        )
        .toBe(0)
    } finally {
      await page.setViewportSize(viewport)
      await win.dispose()
      await layout.dispose()
    }
  })
})

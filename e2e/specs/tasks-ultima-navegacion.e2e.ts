// F8-B563: pulsar una tarea y luego otra mientras conecta su carpeta deja abierta la última, conteste antes la que conteste.
// F8-B565: lo mismo al elegir dos carpetas mientras macOS contesta si se pueden leer.
// F8-B567, F8-B571 y F8-B572: un archivo o un dictado que llega tarde espera en la tarea donde se pidió, y no la acompaña a otra.
// F8-B579: tampoco a la tarea nueva de otra carpeta. F8-B583: lo dictado en una tarea nueva espera en ella.
// App real con OpenCode falso, perfil y carpetas temporales y vacías.
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { stubDialog } from '../lib/dialogs'
import { FakeClient } from '../lib/fake'
import { useApp } from '../lib/harness'
import { MODE } from '../lib/launch'
import { connectTasks, makeHomeFolder, newTaskVia, prepareFakeBin, type TasksConn } from '../lib/lru'
import { storeState } from '../lib/stores'
import { expectVisible } from '../lib/wait'
import { UI_LABELS } from '../../src/shared/labels'

describe.skipIf(MODE !== 'dev')('Overdrive: vale la última tarea que se pulsa', () => {
  const bin = prepareFakeBin()
  const folder = makeHomeFolder()
  const elsewhere = makeHomeFolder()
  beforeAll(() =>
    // `debug` es la comprobación de acceso a la carpeta: el falso no la implementa y se quedaría sirviendo.
    writeFileSync(
      bin.env.OPENCODE_BIN,
      `#!/bin/sh\n[ "$1" = debug ] && exit 0\nexec "${process.execPath}" "${join(dirname(bin.env.OPENCODE_BIN), 'server.mjs')}" "$@"\n`
    )
  )
  afterAll(() => {
    bin.cleanup()
    for (const f of [folder, elsewhere]) f.cleanup()
  })
  const app = useApp({ env: bin.env })
  let conn: TasksConn
  let one = ''
  let two = ''

  const page = () => app().page
  const state = <T>(key: string) => storeState<T>(page(), 'useTasks', key)
  const box = () => page().locator('textarea[data-kb-composer]')
  /** La fila de «Fijadas», no la del grupo de su carpeta. */
  const pinned = (title: string) => page().locator('section').filter({ hasText: 'Fijadas' }).getByText(title, { exact: true })
  const counts = () => app().electronApp.evaluate(() => (globalThis as unknown as { __held: unknown[] }).__held.length)
  const release = (i: number) =>
    app().electronApp.evaluate((_e, i) => (globalThis as unknown as { __held: Array<() => void> }).__held[i](), i)

  it('prepara dos tareas en una carpeta y pasa a otra', async () => {
    const a = app()
    conn = (await connectTasks(a, folder.path)).conn
    const fake = new FakeClient(conn)
    await fake.script({ match: 'PRIMERA', title: 'Informe uno', steps: [{ type: 'text', text: 'respuesta uno' }] })
    one = await newTaskVia(a.page, 'PRIMERA', 'respuesta uno')
    await fake.script({ match: 'SEGUNDA', title: 'Informe dos', steps: [{ type: 'text', text: 'respuesta dos' }] })
    two = await newTaskVia(a.page, 'SEGUNDA', 'respuesta dos')
    // main retiene cada respuesta después de arrancar o reutilizar el motor.
    await a.electronApp.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
      const original = handlers.get('tasks:start')!
      const g = globalThis as unknown as { __held: Array<() => void>; __hold: boolean }
      g.__held = []
      g.__hold = false
      ipcMain.removeHandler('tasks:start')
      ipcMain.handle('tasks:start', async (...args) => {
        const answer = original(...args)
        if (g.__hold) await new Promise<void>((resolve) => g.__held.push(resolve))
        return answer
      })
    })
  }, 100_000)

  it.each([
    ['primero la primera', [0, 1]],
    ['primero la última', [1, 0]]
  ])(
    'contesta %s',
    async (_name, order) => {
      const p = page()
      const hold = (on: boolean) =>
        app().electronApp.evaluate((_e, on) => Object.assign(globalThis as unknown as object, { __hold: on, __held: [] }), on)
      await hold(false)
      // Desde otra carpeta, con las dos fijadas en la barra lateral.
      await p.evaluate(
        ([one, two, folder]) => {
          const meta = (sessionId: string, title: string) => ({
            sessionId,
            title,
            folder,
            fullAccess: false,
            pinned: true,
            updatedAt: Date.now()
          })
          ;(window as unknown as { __lazunoxE2E: { useTasks: { setState: (s: object) => void } } }).__lazunoxE2E.useTasks.setState({
            taskMeta: { [one]: meta(one, 'Informe uno'), [two]: meta(two, 'Informe dos') }
          })
        },
        [one, two, folder.path]
      )
      await p
        .getByRole('button', { name: /^Nueva tarea/ })
        .first()
        .click()
      await stubDialog(app().electronApp, { openPaths: [elsewhere.path] })
      await p.getByRole('button', { name: /^Carpeta: / }).click()
      await p.getByRole('button', { name: 'Elegir otra carpeta…' }).click()
      const allow = p.getByRole('button', { name: 'Permitir', exact: true })
      if (order[0] === 0) await allow.click()
      await expect.poll(async () => [await state('folder'), await state('phase')], { timeout: 30_000 }).toEqual([elsewhere.path, 'ready'])
      await box().fill('mi borrador')
      await hold(true)
      await pinned('Informe uno').click()
      await expect.poll(counts).toBe(1)
      await pinned('Informe dos').click()
      await expect.poll(counts).toBe(2)
      for (const i of order) {
        await release(i)
        await p.waitForTimeout(1_000)
      }
      expect([await state('folder'), await state('phase'), await state('activeTaskId')]).toEqual([folder.path, 'ready', two])
      await expectVisible(p.getByText('respuesta dos').first(), 5_000)
      expect(await box().inputValue()).toBe('mi borrador')
    },
    60_000
  )

  it.each([
    ['primero la primera', [0, 1]],
    ['primero la última', [1, 0]]
  ])(
    'dos carpetas de la lista: macOS contesta %s',
    async (_name, order) => {
      const p = page()
      // main retiene la comprobación de cada carpeta después de leerla.
      await app().electronApp.evaluate(({ ipcMain }) => {
        const g = globalThis as unknown as { __hold: boolean; __held: unknown[]; __checks: Array<() => void>; __wrapped?: boolean }
        g.__hold = false
        g.__held = []
        g.__checks = []
        if (g.__wrapped) return
        g.__wrapped = true
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
        const original = handlers.get('dialog:checkFolderAccess')!
        ipcMain.removeHandler('dialog:checkFolderAccess')
        ipcMain.handle('dialog:checkFolderAccess', async (...args) => {
          const answer = await original(...args)
          await new Promise<void>((resolve) => g.__checks.push(resolve))
          return answer
        })
      })
      const waiting = () => app().electronApp.evaluate(() => (globalThis as unknown as { __checks: unknown[] }).__checks.length)
      const pick = async (path: string) => {
        await p.getByRole('button', { name: /^Carpeta: / }).click()
        await p.getByTitle(path, { exact: true }).last().click()
      }
      expect(await state('folder')).toBe(folder.path)
      await p
        .getByRole('button', { name: /^Nueva tarea/ })
        .first()
        .click()
      await box().fill('mi borrador')
      await pick(elsewhere.path)
      await expect.poll(waiting).toBe(1)
      await pick(folder.path)
      await expect.poll(waiting).toBe(2)
      for (const i of order) {
        await app().electronApp.evaluate((_e, i) => (globalThis as unknown as { __checks: Array<() => void> }).__checks[i](), i)
        await p.waitForTimeout(1_000)
      }
      expect([await state('folder'), await state('phase'), await state('activeTaskId')]).toEqual([folder.path, 'ready', null])
      expect(await box().inputValue()).toBe('mi borrador')
    },
    60_000
  )

  it('adjuntar en una tarea y pasar a otra: el archivo espera en la suya', async () => {
    const p = page()
    // Respuesta ficticia de main: ni diálogo ni archivos.
    await app().electronApp.evaluate(
      ({ ipcMain }, path) => {
        const g = globalThis as unknown as { __import?: () => void }
        ipcMain.removeHandler('tasks:importFiles')
        ipcMain.handle('tasks:importFiles', async () => {
          await new Promise<void>((resolve) => (g.__import = resolve))
          return { ok: true, data: [{ path, relPath: 'tarde.txt', size: 1, mtime: 1 }] }
        })
      },
      join(folder.path, 'tarde.txt')
    )
    const chip = p.getByText('tarde.txt', { exact: true })
    await pinned('Informe uno').click()
    await expect.poll(() => state('activeTaskId')).toBe(one)
    await p.locator('[data-composer-box] button[aria-haspopup="menu"]').first().click()
    await p.getByRole('menuitem', { name: 'Adjuntar archivo o imagen' }).click()
    await expect.poll(() => app().electronApp.evaluate(() => !!(globalThis as unknown as { __import?: unknown }).__import)).toBe(true)
    await pinned('Informe dos').click()
    await expect.poll(() => state('activeTaskId')).toBe(two)
    await app().electronApp.evaluate(() => (globalThis as unknown as { __import: () => void }).__import())
    await p.waitForTimeout(1_000)
    expect(await chip.count()).toBe(0)
    await pinned('Informe uno').click()
    await expectVisible(chip, 5_000)
    await pinned('Informe dos').click()
    await expect.poll(() => state('activeTaskId')).toBe(two)
    expect(await chip.count()).toBe(0)
  }, 60_000)

  it('dictar en una tarea, pasar a otra, volver e ir otra vez: cada una conserva y envía solo lo suyo', async () => {
    const p = page()
    // Micrófono, grabadora y transcripción ficticios: no se pide permiso ni se graba.
    await p.evaluate(() => {
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => undefined }] }) }
      })
      const w = window as unknown as Record<string, unknown>
      w.MediaRecorder = class {
        state = 'inactive'
        mimeType = 'audio/webm'
        ondataavailable?: (e: unknown) => void
        onstop?: () => void
        start(): void {
          this.state = 'recording'
        }
        stop(): void {
          this.state = 'inactive'
          this.ondataavailable?.({ data: new Blob(['ficticio']) })
          this.onstop?.()
        }
      }
      w.AudioContext = class {
        decodeAudioData = async () => ({ sampleRate: 16_000, getChannelData: () => new Float32Array(1) })
        close = async () => undefined
      }
    })
    await app().electronApp.evaluate(({ ipcMain }) => {
      const g = globalThis as unknown as { __heard?: () => void }
      ipcMain.removeHandler('extras:transcribeAudio')
      ipcMain.handle('extras:transcribeAudio', async () => {
        await new Promise<void>((resolve) => (g.__heard = resolve))
        return { ok: true, data: 'lo dictado' }
      })
    })
    const input = p.locator('textarea[data-kb-composer]').first()
    await pinned('Informe uno').click()
    await expect.poll(() => state('activeTaskId')).toBe(one)
    await input.fill('de uno')
    await p.getByRole('button', { name: UI_LABELS.voiceStart }).click()
    await p.getByRole('button', { name: UI_LABELS.voiceStop }).click()
    await expect.poll(() => app().electronApp.evaluate(() => !!(globalThis as unknown as { __heard?: unknown }).__heard)).toBe(true)
    await pinned('Informe dos').click()
    await expect.poll(() => state('activeTaskId')).toBe(two)
    await input.fill('de dos')
    await app().electronApp.evaluate(() => (globalThis as unknown as { __heard: () => void }).__heard())
    await p.waitForTimeout(1_000)
    expect(await input.inputValue()).toBe('de dos')
    await pinned('Informe uno').click()
    await expect.poll(() => input.inputValue()).toBe('de uno lo dictado')
    await pinned('Informe dos').click()
    await expect.poll(() => input.inputValue()).toBe('de dos')
    const fake = new FakeClient(conn)
    await fake.script({ match: 'de dos', steps: [{ type: 'text', text: 'respuesta a dos' }] })
    await p.getByRole('button', { name: 'Enviar', exact: true }).click()
    await expectVisible(p.getByText('respuesta a dos', { exact: true }), 15_000)
    await expect.poll(() => input.inputValue()).toBe('')
    await pinned('Informe uno').click()
    await expect.poll(() => input.inputValue()).toBe('de uno lo dictado')
  }, 60_000)

  it('dictar en una tarea nueva, abrir otra y volver con «Nueva tarea»: lo dictado espera en la nueva', async () => {
    const p = page()
    const input = p.locator('textarea[data-kb-composer]').first()
    const fresh = () =>
      p
        .getByRole('button', { name: /^Nueva tarea/ })
        .first()
        .click()
    const heard = () => app().electronApp.evaluate(() => !!(globalThis as unknown as { __heard?: unknown }).__heard)
    await app().electronApp.evaluate(() => delete (globalThis as unknown as { __heard?: unknown }).__heard)
    await fresh()
    await expect.poll(() => state('activeTaskId')).toBe(null)
    expect(await input.inputValue()).toBe('')
    await input.fill('de la nueva')
    await p.getByRole('button', { name: UI_LABELS.voiceStart }).click()
    await p.getByRole('button', { name: UI_LABELS.voiceStop }).click()
    await expect.poll(heard).toBe(true)
    await pinned('Informe dos').click()
    await expect.poll(() => state('activeTaskId')).toBe(two)
    await app().electronApp.evaluate(() => (globalThis as unknown as { __heard: () => void }).__heard())
    await p.waitForTimeout(1_000)
    expect(await input.inputValue()).toBe('')
    await fresh()
    await expect.poll(() => input.inputValue()).toBe('de la nueva lo dictado')
    await input.fill('')
    await pinned('Informe uno').click()
    await expect.poll(() => input.inputValue()).toBe('de uno lo dictado')
  }, 60_000)

  it('elegir otra carpeta y empezar allí una tarea nueva: envía solo lo suyo y la primera lo conserva', async () => {
    const p = page()
    const input = p.locator('textarea[data-kb-composer]').first()
    const chip = p.getByText('tarde.txt', { exact: true })
    expect([await state('activeTaskId'), await input.inputValue(), await chip.count()]).toEqual([one, 'de uno lo dictado', 1])
    // Las comprobaciones de carpeta siguen retenidas desde el caso anterior.
    const checks = () => app().electronApp.evaluate(() => (globalThis as unknown as { __checks: unknown[] }).__checks.length)
    const n = await checks()
    await stubDialog(app().electronApp, { openPaths: [elsewhere.path] })
    await p.getByRole('button', { name: 'Agregar carpeta', exact: true }).click()
    await expect.poll(checks).toBe(n + 1)
    await app().electronApp.evaluate((_e, i) => (globalThis as unknown as { __checks: Array<() => void> }).__checks[i](), n)
    await expect.poll(async () => [await state('folder'), await state('phase')], { timeout: 30_000 }).toEqual([elsewhere.path, 'ready'])
    const there = await state<TasksConn>('conn')
    const fake = new FakeClient(there)
    // El motor falso de cada carpeta numera sus tareas desde cero. Los ids reales no se repiten: se gastan los dos que ya tiene la otra.
    for (let i = 0; i < 2; i++) {
      const made = await fetch(`${there.baseUrl}/session`, {
        method: 'POST',
        headers: { authorization: there.authorization, 'content-type': 'application/json' },
        body: '{}'
      })
      expect(made.ok).toBe(true)
    }
    await fake.script({ match: 'TERCERA', title: 'Informe tres', steps: [{ type: 'text', text: 'respuesta tres' }] })
    await input.fill((await input.inputValue()) + 'TERCERA')
    await p.getByRole('button', { name: 'Enviar', exact: true }).click()
    await expectVisible(p.getByText('respuesta tres', { exact: true }), 15_000)
    expect([one, two]).not.toContain(await state('activeTaskId'))
    const sent = (await fake.requests({ limit: 1000, method: 'POST' })).filter((r) => r.path.endsWith('/prompt_async'))
    expect(sent).toHaveLength(1)
    const body = JSON.stringify(sent[0].body)
    expect(body).toContain('TERCERA')
    expect(body).not.toContain('de uno')
    expect(body).not.toContain('tarde.txt')
    // La fila de su carpeta: las fijadas de este recorrido son ficticias y se pierden al conectar con otro motor.
    await p.getByText('Informe uno', { exact: true }).last().click()
    await expect.poll(() => state('activeTaskId'), { timeout: 30_000 }).toBe(one)
    await expect.poll(() => input.inputValue()).toBe('de uno lo dictado')
    expect(await chip.count()).toBe(1)
  }, 90_000)

  it('solo se envió eso, a su tarea y sin nada de la otra', async () => {
    const sent = (await new FakeClient(conn).requests({ limit: 1000, method: 'POST' })).filter((r) => r.path.endsWith('/prompt_async'))
    expect(sent).toHaveLength(3)
    expect(sent[2].path).toContain(two)
    const body = JSON.stringify(sent[2].body)
    expect(body).toContain('de dos')
    expect(body).not.toContain('lo dictado')
    expect(body).not.toContain('tarde.txt')
  })
})

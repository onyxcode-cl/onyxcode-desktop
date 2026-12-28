// F8-B547: al permitir otra carpeta el motor aislado se reinicia y la tarea continúa sola. «Detener» debe seguir a la vista y pulsable todo
// ese tiempo, también en el inicio que se pinta sin tarea activa, y pulsarlo evita la continuación. App real, reinicio real del sandbox y
// OpenCode falso. Con borrador, la caja queda igual y nada de ella sale; la parada global llega mientras main comprueba la carpeta.
// `tasks:start` se retiene para mirar el inicio con calma. Capturas con C6_SHOTS_DIR.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { FakeClient } from '../lib/fake'
import { useApp } from '../lib/harness'
import { MODE } from '../lib/launch'
import { connectTasks, makeHomeFolder, prepareFakeBin, type TasksConn } from '../lib/lru'
import { storeState } from '../lib/stores'
import { expectVisible } from '../lib/wait'
import type { useTasks } from '../../src/renderer/src/features/tasks/impl/store'

/** Lo que este recorrido usa de la ventana: el store real, por el gancho de desarrollo, y lo que anota mientras el motor se reinicia. */
type TestWindow = Window & {
  __lazunoxE2E: { useTasks: Pick<typeof useTasks, 'getState' | 'setState'> }
  __fases: string[]
  __sinDetener: string[]
  __mirar: number
}

const SHOTS = process.env.C6_SHOTS_DIR
const DRAFT = 'mi borrador'
const CASES: Array<{ name: string; stop: null | 'botón' | 'global'; draft: boolean }> = [
  { name: 'sin pulsarlo, la tarea continúa una vez', stop: null, draft: false },
  { name: 'al pulsarlo en el inicio, no se reenvía', stop: 'botón', draft: false },
  { name: 'con un borrador y sin pulsarlo, la tarea continúa una vez y el borrador se queda', stop: null, draft: true },
  { name: 'con un borrador y la parada global durante la comprobación, no se reenvía nada', stop: 'global', draft: true }
]

describe.skipIf(MODE !== 'dev')('Overdrive: Detener durante la reconexión', () => {
  const bin = prepareFakeBin()
  const folder = makeHomeFolder()
  const others = CASES.map(() => makeHomeFolder())
  const saved = join(dirname(bin.env.OPENCODE_BIN), 'sessions.json')
  beforeAll(() => {
    // `debug` es la comprobación de acceso a la carpeta: el falso no la implementa y se quedaría sirviendo.
    writeFileSync(
      bin.env.OPENCODE_BIN,
      `#!/bin/sh\n[ "$1" = debug ] && exit 0\nexport FAKE_OPENCODE_SESSIONS_FILE="${saved}"\nexec "${process.execPath}" "${join(dirname(saved), 'server.mjs')}" "$@"\n`
    )
  })
  afterAll(() => {
    bin.cleanup()
    for (const f of [folder, ...others]) f.cleanup()
  })
  const app = useApp({ env: bin.env })

  it.each(CASES.map((c) => [c.name, c] as const))(
    '%s',
    async (_name, row) => {
      const { stop, draft } = row
      const turn = CASES.indexOf(row)
      const a = app()
      const { page, electronApp } = a
      const other = others[turn].path
      const ready = (await storeState<string>(page, 'useTasks', 'phase')) === 'ready'
      const conn = ready ? await storeState<TasksConn>(page, 'useTasks', 'conn') : (await connectTasks(a, folder.path)).conn
      await new FakeClient(conn).script({
        match: 'LEE FUERA',
        title: 'Lectura fuera',
        steps: [
          { type: 'permission', permission: 'external_directory', patterns: [`${other}/*`], input: { path: other } },
          { type: 'delay', ms: 60_000 }
        ]
      })
      await page
        .getByRole('button', { name: /^Nueva tarea/ })
        .first()
        .click()
      await page.getByPlaceholder('Describe la tarea que quieres delegar…').fill('LEE FUERA')
      await page.getByRole('button', { name: 'Enviar' }).click()
      const allow = page.getByRole('button', { name: 'Permitir', exact: true })
      await expectVisible(allow, 20_000)
      const id = await storeState<string>(page, 'useTasks', 'activeTaskId')

      // El motor real conserva la conversación al reiniciarse.
      const read = async (path: string): Promise<unknown> =>
        (await fetch(`${conn.baseUrl}/session/${id}${path}`, { headers: { authorization: conn.authorization } })).json()
      writeFileSync(
        saved,
        JSON.stringify({ seq: 1000 * (turn + 1), sessions: [{ info: await read(''), messages: await read('/message') }] })
      )
      await electronApp.evaluate(({ ipcMain }) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
        const g = globalThis as unknown as { __startHeld?: () => void }
        const original = handlers.get('tasks:start')!
        ipcMain.removeHandler('tasks:start')
        ipcMain.handle('tasks:start', async (...args) => {
          ipcMain.removeHandler('tasks:start')
          ipcMain.handle('tasks:start', original)
          await new Promise<void>((resolve) => (g.__startHeld = resolve))
          return original(...args)
        })
      })
      // Un registro por fotograma: con la continuación pendiente, ninguno puede quedarse sin «Detener».
      await page.evaluate(() => {
        const w = window as unknown as TestWindow
        w.__sinDetener = []
        w.__fases = []
        const look = (): void => {
          const s = w.__lazunoxE2E.useTasks.getState()
          if (s.folderResume) {
            const fase = `${s.phase}${s.activeTaskId ? '' : ' inicio'}${s.sending ? ' enviando' : ''}`
            if (w.__fases.at(-1) !== fase) w.__fases.push(fase)
            const b = document.querySelector<HTMLButtonElement>('button[aria-label="Detener"]')
            if (!b || b.disabled || !b.getClientRects().length) w.__sinDetener.push(fase)
          }
          w.__mirar = requestAnimationFrame(look)
        }
        look()
      })
      if (draft) {
        await page.evaluate((text) => (window as unknown as TestWindow).__lazunoxE2E.useTasks.setState({ draft: text }), DRAFT)
        await expect.poll(() => page.locator('textarea').first().inputValue(), { timeout: 5_000 }).toBe(DRAFT)
      }
      if (stop === 'global')
        // La parada llega por el canal real de main mientras main comprueba la carpeta.
        await electronApp.evaluate(({ ipcMain, BrowserWindow }) => {
          const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
          const original = handlers.get('tasks:folders:check')!
          ipcMain.removeHandler('tasks:folders:check')
          ipcMain.handle('tasks:folders:check', async (...args) => {
            ipcMain.removeHandler('tasks:folders:check')
            ipcMain.handle('tasks:folders:check', original)
            for (const w of BrowserWindow.getAllWindows())
              w.webContents.send('computer:killState', { stopped: true, stoppedAt: Date.now(), shortcutRegistered: true, shortcut: '' })
            await new Promise((resolve) => setTimeout(resolve, 300))
            return original(...args)
          })
        })
      await allow.click()

      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const s = (window as unknown as TestWindow).__lazunoxE2E.useTasks.getState()
              return [s.phase, s.activeTaskId]
            }),
          { timeout: 20_000 }
        )
        .toEqual(['starting', stop === 'global' ? id : null])
      const detener = page.getByRole('button', { name: 'Detener', exact: true })
      // F8-B557: con la parada global no queda nada pendiente y la tarea que se veía sigue abierta mientras el motor se reinicia.
      if (stop === 'global') expect(await detener.count()).toBe(0)
      else {
        await expectVisible(detener, 5_000)
        expect(await detener.isEnabled()).toBe(true)
      }
      if (SHOTS) {
        mkdirSync(SHOTS, { recursive: true })
        await page.screenshot({ path: join(SHOTS, `reconectando-${turn + 1}.png`) })
      }
      if (stop === 'botón') {
        await detener.click()
        await expect.poll(() => detener.count(), { timeout: 5_000 }).toBe(0)
      }
      await electronApp.evaluate(() => (globalThis as unknown as { __startHeld: () => void }).__startHeld())

      await expect.poll(() => storeState(page, 'useTasks', 'phase'), { timeout: 20_000 }).toBe('ready')
      const next = await storeState<TasksConn>(page, 'useTasks', 'conn')
      expect(next.baseUrl).not.toBe(conn.baseUrl)
      const sent = async (): Promise<string[]> =>
        (await new FakeClient(next).requests({ limit: 1000, method: 'POST' })).map((r) => r.path).filter((p) => p.endsWith('/prompt_async'))
      if (!stop) await expect.poll(sent, { timeout: 20_000 }).toHaveLength(1)
      // Margen para un reenvío tardío o repetido.
      await page.waitForTimeout(3_000)
      expect(await sent()).toEqual(stop ? [] : [`/session/${id}/prompt_async`])
      expect(await storeState(page, 'useTasks', 'activeTaskId')).toBe(stop === 'botón' ? null : id)
      const seen = await page.evaluate(() => {
        const w = window as unknown as TestWindow
        cancelAnimationFrame(w.__mirar)
        return { fases: w.__fases, sin: w.__sinDetener }
      })
      console.info(`[fases] ${seen.fases.join(' > ')}`)
      if (stop === 'global') expect(seen.fases).toEqual([])
      else expect(seen.fases).toContain('starting inicio')
      expect(seen.sin).toEqual([])
      if (draft) {
        // Sigue en la caja y ninguna petición lo llevó al motor.
        expect(await storeState(page, 'useTasks', 'draft')).toBe(DRAFT)
        expect(await page.locator('textarea').first().inputValue()).toBe(DRAFT)
        expect(JSON.stringify(await new FakeClient(next).requests({ limit: 1000, method: 'POST' }))).not.toContain(DRAFT)
      }
      if (SHOTS) await page.screenshot({ path: join(SHOTS, stop ? 'detenida.png' : 'continuada.png') })
      // El motor anterior se apagó de verdad: sus conexiones cortadas son lo esperado.
      const old = new URL(conn.baseUrl).host
      a.errors.splice(0, a.errors.length, ...a.errors.filter((e) => !(e.text.includes('net::ERR_') && e.text.includes(old))))
    },
    100_000
  )
})

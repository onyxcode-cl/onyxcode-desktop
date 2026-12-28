// F8-B559: agregar o quitar una carpeta desde el menú reinicia el motor aislado. Si la persona cambia de tarea o de carpeta mientras main
// contesta, se queda donde está y con su borrador. App real con OpenCode falso, perfil y carpetas temporales y vacías.
import { writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { FakeClient } from '../lib/fake'
import { useApp } from '../lib/harness'
import { MODE } from '../lib/launch'
import { connectTasks, makeHomeFolder, newTaskVia, prepareFakeBin, type TasksConn } from '../lib/lru'
import { storeState } from '../lib/stores'
import { stubDialog } from '../lib/dialogs'
import { expectVisible } from '../lib/wait'

describe.skipIf(MODE !== 'dev')('Overdrive: agregar y quitar carpetas sin perder el sitio', () => {
  const bin = prepareFakeBin()
  const folder = makeHomeFolder()
  const extra = makeHomeFolder()
  const third = makeHomeFolder()
  const saved = join(dirname(bin.env.OPENCODE_BIN), 'sessions.json')
  beforeAll(() =>
    // `debug` es la comprobación de acceso a la carpeta: el falso no la implementa y se quedaría sirviendo.
    writeFileSync(
      bin.env.OPENCODE_BIN,
      `#!/bin/sh\n[ "$1" = debug ] && exit 0\nexport FAKE_OPENCODE_SESSIONS_FILE="${saved}"\nexec "${process.execPath}" "${join(dirname(saved), 'server.mjs')}" "$@"\n`
    )
  )
  afterAll(() => {
    bin.cleanup()
    for (const f of [folder, extra, third]) f.cleanup()
  })
  const app = useApp({ env: bin.env })
  let conn: TasksConn
  let other = ''

  const page = () => app().page
  const state = <T>(key: string) => storeState<T>(page(), 'useTasks', key)
  const box = () => page().locator('textarea[data-kb-composer]')
  /** Retiene la respuesta de main. El reinicio es el suyo. */
  const hold = (name: string): Promise<void> =>
    app().electronApp.evaluate(({ ipcMain }, name) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
      const original = handlers.get(name)!
      const g = globalThis as unknown as { __done?: boolean; __go?: () => void }
      g.__done = false
      const go = new Promise<void>((resolve) => (g.__go = resolve))
      ipcMain.removeHandler(name)
      ipcMain.handle(name, async (...args) => {
        const answer = await original(...args)
        g.__done = true
        await go
        return answer
      })
    }, name)
  const restarted = () =>
    expect
      .poll(() => app().electronApp.evaluate(() => (globalThis as unknown as { __done: boolean }).__done), { timeout: 20_000 })
      .toBe(true)
  const release = (): Promise<void> => app().electronApp.evaluate(() => (globalThis as unknown as { __go: () => void }).__go())
  /** Las conexiones cortadas con un motor que main cerró son lo esperado. */
  const forgive = (closed: TasksConn): void => {
    const { errors } = app()
    const host = new URL(closed.baseUrl).host
    errors.splice(0, errors.length, ...errors.filter((e) => !(e.text.includes('net::ERR_') && e.text.includes(host))))
  }

  it('prepara la conexión y una tarea', async () => {
    conn = (await connectTasks(app(), folder.path)).conn
    await new FakeClient(conn).script({
      match: 'OTRA',
      title: 'Otra conversación',
      steps: [{ type: 'text', text: 'respuesta de la otra' }]
    })
    other = await newTaskVia(page(), 'OTRA', 'respuesta de la otra')
    // El motor real conserva las conversaciones al reiniciarse.
    const read = async (path: string): Promise<unknown> =>
      (await fetch(`${conn.baseUrl}/session/${path}`, { headers: { authorization: conn.authorization } })).json()
    writeFileSync(saved, JSON.stringify({ seq: 1000, sessions: [{ info: await read(other), messages: await read(`${other}/message`) }] }))
  }, 100_000)

  it('agregar una carpeta y abrir una tarea mientras tanto: la tarea sigue abierta', async () => {
    const p = page()
    await p
      .getByRole('button', { name: /^Nueva tarea/ })
      .first()
      .click()
    await box().fill('mi borrador')
    await stubDialog(app().electronApp, { openPaths: [extra.path] })
    await p.getByRole('button', { name: /^Carpeta: / }).click()
    await p.getByRole('button', { name: 'Añadir carpeta adicional…' }).click()
    await hold('tasks:folders:link')
    await p.getByRole('button', { name: 'Añadir', exact: true }).click()
    await restarted()
    await p.getByText('Otra conversación', { exact: true }).first().click()
    await expect.poll(() => state('activeTaskId')).toBe(other)
    await release()
    await expect
      .poll(async () => (await state<TasksConn | null>('conn'))?.baseUrl ?? conn.baseUrl, { timeout: 30_000 })
      .not.toBe(conn.baseUrl)
    await p.waitForTimeout(1_500)
    expect(await state('activeTaskId')).toBe(other)
    await expectVisible(p.getByText('respuesta de la otra').first(), 5_000)
    expect(await box().inputValue()).toBe('mi borrador')
    forgive(conn)
    conn = await state<TasksConn>('conn')
  }, 60_000)

  it('quitar la carpeta y pasar a otra mientras tanto: no se vuelve a la anterior', async () => {
    const p = page()
    await p
      .getByRole('button', { name: /^Nueva tarea/ })
      .first()
      .click()
    await hold('tasks:folders:unlink')
    await p
      .getByRole('button', { name: `Quitar la carpeta adicional ${basename(extra.path)}` })
      .first()
      .click()
    await restarted()
    await stubDialog(app().electronApp, { openPaths: [third.path] })
    await p.getByRole('button', { name: /^Carpeta: / }).click()
    await p.getByRole('button', { name: 'Elegir otra carpeta…' }).click()
    await p.getByRole('button', { name: 'Permitir', exact: true }).click()
    await expect.poll(async () => [await state('folder'), await state('phase')], { timeout: 30_000 }).toEqual([third.path, 'ready'])
    const there = await state<TasksConn>('conn')
    await box().fill('para la tercera')
    await release()
    await p.waitForTimeout(3_000)
    expect([await state('folder'), await state('phase')]).toEqual([third.path, 'ready'])
    expect((await state<TasksConn>('conn')).baseUrl).toBe(there.baseUrl)
    expect(await box().inputValue()).toBe('para la tercera')
    // Nada salió hacia el motor sin que la persona lo enviara.
    expect((await new FakeClient(there).requests({ limit: 500, method: 'POST' })).filter((r) => r.path.endsWith('/prompt_async'))).toEqual(
      []
    )
    forgive(conn)
  }, 60_000)
})

// F8-B555 y F8-B557: cancelar «Activar permiso y reintentar» o «Permitir otra carpeta» no reenvía nada y deja a la persona en la tarea que
// está viendo. App real con OpenCode falso, perfil y carpetas temporales. El permiso de borrar NO se concede: un doble en main anota la
// llamada y la retiene, y al final se comprueba que no hay nada guardado y que el archivo sigue en su sitio.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { FakeClient } from '../lib/fake'
import { useApp } from '../lib/harness'
import { MODE } from '../lib/launch'
import { connectTasks, makeHomeFolder, newTaskVia, prepareFakeBin, waitIdle, type TasksConn } from '../lib/lru'
import { storeState } from '../lib/stores'
import { expectVisible } from '../lib/wait'

const ENABLE = 'Activar permiso y reintentar'

describe.skipIf(MODE !== 'dev')('Overdrive: cancelar un permiso que reinicia el motor', () => {
  const bin = prepareFakeBin()
  const folder = makeHomeFolder()
  const linked = makeHomeFolder()
  const note = join(folder.path, 'notas.txt')
  const saved = join(dirname(bin.env.OPENCODE_BIN), 'sessions.json')
  beforeAll(() => {
    writeFileSync(note, 'ficticio')
    // `debug` es la comprobación de acceso a la carpeta: el falso no la implementa y se quedaría sirviendo.
    writeFileSync(
      bin.env.OPENCODE_BIN,
      `#!/bin/sh\n[ "$1" = debug ] && exit 0\nexport FAKE_OPENCODE_SESSIONS_FILE="${saved}"\nexec "${process.execPath}" "${join(dirname(saved), 'server.mjs')}" "$@"\n`
    )
  })
  afterAll(() => {
    bin.cleanup()
    for (const f of [folder, linked]) f.cleanup()
  })
  const app = useApp({ env: bin.env })
  let conn: TasksConn
  let other = ''

  const page = () => app().page
  const active = () => storeState<string | null>(page(), 'useTasks', 'activeTaskId')
  const sent = async (id: string, to = conn): Promise<number> =>
    (await new FakeClient(to).requests({ limit: 2000, method: 'POST' })).filter((r) => r.path === `/session/${id}/prompt_async`).length

  /** Sustituye un canal de main. El doble del permiso de borrar no llama nunca al original. */
  const holdChannel = (name: string, passThrough: boolean): Promise<void> =>
    app().electronApp.evaluate(
      ({ ipcMain }, { name, passThrough }) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
        const g = globalThis as unknown as {
          __calls: number
          __go?: () => void
          __original?: Record<string, (...args: unknown[]) => unknown>
        }
        const original = ((g.__original ??= {})[name] ??= handlers.get(name)!)
        g.__calls = 0
        g.__go = undefined
        ipcMain.removeHandler(name)
        ipcMain.handle(name, async (...args) => {
          g.__calls++
          await new Promise<void>((resolve) => (g.__go = resolve))
          return passThrough ? original(...args) : { ok: true, data: true }
        })
      },
      { name, passThrough }
    )
  const calls = (): Promise<number> => app().electronApp.evaluate(() => (globalThis as unknown as { __calls: number }).__calls)
  const release = (): Promise<void> => app().electronApp.evaluate(() => (globalThis as unknown as { __go: () => void }).__go())

  /** Una tarea nueva cuyo agente pide `step` y espera. Devuelve su id con la tarjeta a la vista y un borrador escrito. */
  const ask = async (prompt: string, step: Record<string, unknown>, button: string): Promise<string> => {
    const p = page()
    await new FakeClient(conn).script({
      match: prompt,
      title: prompt,
      steps: [
        { type: 'permission', ...step },
        { type: 'delay', ms: 60_000 }
      ]
    })
    await p
      .getByRole('button', { name: /^Nueva tarea/ })
      .first()
      .click()
    await p.getByPlaceholder('Describe la tarea que quieres delegar…').fill(prompt)
    await p.getByRole('button', { name: 'Enviar' }).click()
    await expectVisible(p.getByRole('button', { name: button, exact: true }), 20_000)
    await p.locator('textarea[data-kb-composer]').fill('mi borrador')
    return (await active())!
  }
  const askDelete = (prompt: string): Promise<string> =>
    ask(prompt, { permission: 'bash', patterns: ['rm notas.txt'], input: { command: 'rm notas.txt' } }, ENABLE)
  const enable = () => page().getByRole('button', { name: ENABLE, exact: true })
  const stop = () => page().getByRole('button', { name: 'Detener', exact: true })
  const draft = () => page().locator('textarea[data-kb-composer]').inputValue()
  /** Abre `otra` desde la lista, como la persona. */
  const openOther = async (): Promise<void> => {
    await page().getByText('Otra conversación', { exact: true }).first().click()
    await expect.poll(active, { timeout: 5_000 }).toBe(other)
  }
  const ready = () =>
    expect
      .poll(() => storeState(page(), 'useTasks', 'deleteGrantBusy').then(async (b) => [b, await storeState(page(), 'useTasks', 'phase')]), {
        timeout: 20_000
      })
      .toEqual([false, 'ready'])

  it('prepara la conexión y otra tarea', async () => {
    const a = app()
    conn = (await connectTasks(a, folder.path)).conn
    await new FakeClient(conn).script({
      match: 'OTRA',
      title: 'Otra conversación',
      steps: [{ type: 'text', text: 'respuesta de la otra' }]
    })
    other = await newTaskVia(a.page, 'OTRA', 'respuesta de la otra')
    // Lo que la app lee después del doble: sin conceder.
    await a.electronApp.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('tasks:deleteGrant:get')
      ipcMain.handle('tasks:deleteGrant:get', () => ({ ok: true, data: false }))
    })
  }, 100_000)

  it('sin cancelar, el reintento sale una vez y el borrador se queda', async () => {
    const id = await askDelete('BORRA UNO')
    await holdChannel('tasks:deleteGrant:set', false)
    await enable().click()
    await expect.poll(calls, { timeout: 10_000 }).toBe(1)
    await expectVisible(stop(), 5_000)
    expect(await stop().isEnabled()).toBe(true)
    await release()
    await expect.poll(() => sent(id), { timeout: 20_000 }).toBe(2)
    await page().waitForTimeout(2_000)
    expect(await sent(id)).toBe(2)
    expect(await active()).toBe(id)
    expect(await draft()).toBe('mi borrador')
  }, 60_000)

  it('si el motor contesta 404 al cerrar la solicitud, no se pide el permiso ni se reintenta', async () => {
    const id = await askDelete('BORRA DOS')
    await holdChannel('tasks:deleteGrant:set', false)
    await page().route(/\/permission\/[^/]+\/reply/, (route) =>
      route.request().method() === 'OPTIONS'
        ? route.continue()
        : route.fulfill({
            status: 404,
            headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
            body: JSON.stringify({ name: 'NotFoundError', data: { message: 'Permission not found' } })
          })
    )
    await enable().click()
    await expectVisible(page().getByText('Este permiso ya no está pendiente.').first(), 10_000)
    await page().unroute(/\/permission\/[^/]+\/reply/)
    await page().waitForTimeout(1_500)
    expect(await calls()).toBe(0)
    expect(await sent(id)).toBe(1)
    expect(await draft()).toBe('mi borrador')
    // Sigue trabajando: se detiene para que el caso siguiente no pregunte si interrumpirla.
    await stop().click()
    await waitIdle(page(), id)
    // El 404 es el que puso la prueba.
    const { errors } = app()
    errors.splice(0, errors.length, ...errors.filter((e) => !e.text.includes('404')))
  }, 60_000)

  it.each([
    ['Detener', async () => stop().click(), true],
    ['abrir otra tarea', openOther, false]
  ])(
    '%s mientras se guarda el permiso no reintenta y deja a la persona donde está',
    async (name, cancel, stays) => {
      const id = await askDelete(stays ? 'BORRA TRES' : 'BORRA CUATRO')
      await holdChannel('tasks:deleteGrant:set', false)
      await enable().click()
      await expect.poll(calls, { timeout: 10_000 }).toBe(1)
      await cancel()
      await release()
      await ready()
      await page().waitForTimeout(2_000)
      expect(await sent(id), name).toBe(1)
      expect(await active()).toBe(stays ? id : other)
      expect(await draft()).toBe('mi borrador')
    },
    60_000
  )

  it('abrir otra tarea mientras se vincula una carpeta: el motor se reinicia y la otra sigue abierta', async () => {
    const a = app()
    const id = await ask(
      'LEE FUERA',
      { permission: 'external_directory', patterns: [`${linked.path}/*`], input: { path: linked.path } },
      'Permitir'
    )
    // El motor real conserva las conversaciones al reiniciarse.
    const read = async (path: string): Promise<unknown> =>
      (await fetch(`${conn.baseUrl}/session/${path}`, { headers: { authorization: conn.authorization } })).json()
    const sessions = await Promise.all([id, other].map(async (s) => ({ info: await read(s), messages: await read(`${s}/message`) })))
    writeFileSync(saved, JSON.stringify({ seq: 1000, sessions }))
    await holdChannel('tasks:folders:link', true)
    await page().getByRole('button', { name: 'Permitir', exact: true }).click()
    await expect.poll(calls, { timeout: 10_000 }).toBe(1)
    await openOther()
    // Un registro por fotograma: tras cancelar, el inicio no llega a verse.
    await page().evaluate(() => {
      const w = window as any
      w.__vistas = []
      const look = (): void => {
        const v = w.__lazunoxE2E.useTasks.getState().activeTaskId
        if (w.__vistas.at(-1) !== v) w.__vistas.push(v)
        w.__mirar = requestAnimationFrame(look)
      }
      look()
    })
    await release()
    await expect
      .poll(async () => (await storeState<TasksConn | null>(page(), 'useTasks', 'conn'))?.baseUrl ?? conn.baseUrl, { timeout: 30_000 })
      .not.toBe(conn.baseUrl)
    const next = await storeState<TasksConn>(page(), 'useTasks', 'conn')
    await expectVisible(page().getByText('respuesta de la otra').first(), 10_000)
    await page().waitForTimeout(2_000)
    const views = await page().evaluate(() => {
      cancelAnimationFrame((window as any).__mirar)
      return (window as any).__vistas as Array<string | null>
    })
    expect(views).toEqual([other])
    expect(await sent(id, next)).toBe(0)
    expect(await draft()).toBe('mi borrador')
    // Y lo que la persona envíe va a la tarea que tiene delante.
    await page().getByRole('button', { name: 'Enviar' }).click()
    await expect.poll(() => sent(other, next), { timeout: 10_000 }).toBe(1)
    // El motor anterior se apagó de verdad: sus conexiones cortadas son lo esperado.
    const old = new URL(conn.baseUrl).host
    a.errors.splice(0, a.errors.length, ...a.errors.filter((e) => !(e.text.includes('net::ERR_') && e.text.includes(old))))
  }, 90_000)

  it('no se concedió ni se borró nada', () => {
    const stored = JSON.parse(readFileSync(join(app().userData, 'tasks-folders.json'), 'utf8')) as { deleteGrants?: string[] }
    expect(stored.deleteGrants ?? []).toEqual([])
    expect(existsSync(note)).toBe(true)
  })
})

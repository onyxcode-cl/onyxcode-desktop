// El visor abre solo el entregable principal al terminar el turno aunque el documento no saliera de `write`/`edit`
// (F8-B242: `documentos_crear` o scripts por `bash`). El falso no escribe archivos: el spec deja un .docx real en la carpeta
// de la tarea mientras el turno sigue en curso (como haría `documentos_crear`) y comprueba que, al terminar, el visor lo muestra.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { useApp } from '../lib/harness'
import { MODE, type E2EApp } from '../lib/launch'
import { IS_WIN } from '../lib/proc'
import { mountFor } from '../../src/shared/wsl-paths'
import type { TasksConnection } from '../../src/shared/ipc-tasks'
import { connectTasks, makeHomeFolder, prepareFakeBin, waitIdle } from '../lib/lru'
import { shot } from '../lib/shots'
import { storeState } from '../lib/stores'

const DEV = MODE === 'dev'
const SHOTS = process.env.C6_SHOTS_DIR
// Un .docx real del repo (el de las pruebas de la revisión de documentos): el spec corre siempre, sin variables de entorno.
const SAMPLE = join(process.cwd(), 'src', 'main', 'documents', 'fixtures-review', 'bueno.docx')

// En Windows el motor de WSL viene en la imagen y no usa el OPENCODE_BIN de prueba de macOS.
// Solo para este recorrido del visor, el motor simulado de la app recibe la ruta Linux. El permiso de la
// carpeta, la detección del archivo y la apertura pasan por la app real. WSL se prueba en wsl-session.win.
async function mockViewerEngine(app: E2EApp, folder: string): Promise<void> {
  const result = mountFor(folder)
  if (!result.ok) throw new Error(result.reason)
  const conn: TasksConnection = {
    ...app.fake.conn,
    folder,
    directory: result.mount.linux,
    pathMap: { kind: 'wsl', mounts: [result.mount] },
    sandboxed: true,
    fullAccess: false,
    computerUse: { available: false, accessibility: false, screenRecording: false }
  }
  await app.electronApp.evaluate(({ ipcMain }, data) => {
    // El servidor de prueba corre en Node. La compilación de desarrollo no lleva la imagen de WSL del instalador.
    for (const channel of ['tasks:sandbox:setup', 'tasks:sandbox:status']) {
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, () => ({ ok: true, data: { backend: 'wsl', state: 'ready', setup: null } }))
    }
    ipcMain.removeHandler('tasks:start')
    ipcMain.handle('tasks:start', (_event, req) => {
      if (req.folder !== data.folder || req.fullAccess) throw new Error('Carpeta ajena a la prueba del visor')
      return { ok: true, data }
    })
  }, conn)
}

describe.skipIf(!DEV)('Tareas: el visor abre solo el entregable al terminar', () => {
  const bin = prepareFakeBin()
  const folder = makeHomeFolder()
  afterAll(() => {
    bin.cleanup()
    folder.cleanup()
  })
  const app = useApp({
    env: bin.env,
    // El catálogo simulado incluye este modelo admitido en el modo de una carpeta.
    settings: IS_WIN ? { defaultModel: { providerID: 'opencode-go', modelID: 'fake-go-model' } } : undefined
  })

  it('un .docx que no vino de write/edit se abre en el visor al terminar el turno', async () => {
    const a = app()
    const { page } = a
    if (IS_WIN) await mockViewerEngine(a, folder.path)
    const { fake } = await connectTasks(a, folder.path)
    await fake.script({
      match: 'DOCUMENTO',
      title: 'Documento listo',
      steps: [
        { type: 'text', text: 'Creo el informe.' },
        { type: 'delay', ms: 6_000 },
        { type: 'text', text: ' Listo.' }
      ]
    })
    await page
      .getByRole('button', { name: /^Nueva tarea/ })
      .first()
      .click()
    await page.getByPlaceholder('Describe la tarea que quieres delegar…').fill('DOCUMENTO haz un informe')
    await page.getByRole('button', { name: 'Enviar' }).click()
    await page.getByText('Creo el informe.', { exact: false }).first().waitFor({ timeout: 30_000 })
    const id = (await storeState<string | null>(page, 'useTasks', 'activeTaskId')) as string
    // Como `documentos_crear`: el archivo aparece en la carpeta durante el turno, sin un evento write/edit con ruta.
    // Escribir bytes nuevos. En Windows copyFileSync puede conservar la fecha del documento de ejemplo.
    writeFileSync(join(folder.path, 'informe.docx'), readFileSync(SAMPLE))
    expect(await storeState(page, 'useTasks', 'viewerRequest')).toBeNull()

    await waitIdle(page, id, 60_000)
    await expect
      .poll(async () => ((await storeState(page, 'useTasks', 'viewerRequest')) as { path?: string; auto?: boolean } | null)?.path ?? '', {
        timeout: 15_000,
        message: 'el visor se pide solo'
      })
      .toMatch(/informe\.docx$/)
    expect(((await storeState(page, 'useTasks', 'viewerRequest')) as { auto?: boolean }).auto).toBe(true)
    await page
      .getByRole('button', { name: /Documento|Document/ })
      .first()
      .waitFor({ timeout: 10_000 })
    await shot(a, SHOTS, 'visor-auto-abre')
  }, 120_000)
})

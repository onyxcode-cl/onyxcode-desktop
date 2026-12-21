// Asistente de primer uso: OpenCode ausente → elegir binario → clave de OpenCode Go → terminar y no volver a verlo.
// Un solo userData compartido (y reutilizado al reiniciar): cada test continúa donde acabó el anterior.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { MODE_LABELS } from '../../src/shared/labels'
import { connectTasksNotice, connectTermsNotice } from '../../src/renderer/src/features/onboarding/steps'
import { openedUrls, stubDialog, stubOpenExternal } from '../lib/dialogs'
import { startApp, type E2EApp } from '../lib/launch'
import { fakeOutsideUserData } from '../lib/lotes'
import { passWelcome } from '../lib/welcome'
import { expectCount, expectVisible } from '../lib/wait'
import { IS_WIN, isolatedHomeEnv } from '../lib/proc'

const settingsOf = (userData: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')) as Record<string, unknown>

describe('asistente de primer uso', () => {
  let app: E2EApp | null = null
  let userData = ''
  let home = ''
  let env: Record<string, string> = {}
  const fakeBin = fakeOutsideUserData()

  beforeAll(() => {
    userData = realpathSync(mkdtempSync(join(tmpdir(), 'lazunox-e2e-onb-')))
    // HOME propio y PATH mínimo (con `node` para el falso): así `findOpencodeBinary` no encuentra un OpenCode real
    // en ~/.opencode/bin ni en el PATH de la máquina que corre el test.
    home = realpathSync(mkdtempSync(join(tmpdir(), 'lazunox-e2e-onb-home-')))
    mkdirSync(join(home, '.opencode', 'bin'), { recursive: true })
    env = { OPENCODE_BIN: join(home, 'no-existe', 'opencode'), ...isolatedHomeEnv(home) }
  })

  afterEach(async (ctx) => {
    if (app) await app.assertClean(ctx.task.name)
  })

  afterAll(async () => {
    await app?.stop()
    app = null
    fakeBin.dispose()
    for (const d of [userData, home]) if (d) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 })
  })

  const dialog = (): ReturnType<E2EApp['page']['getByRole']> => app!.page.getByRole('dialog')

  it('(a) sin OpenCode y sin onboarded: paso 1 con el error y «Reintentar»', async () => {
    app = await startApp({ userData, keepUserData: true, noServer: true, env, settings: { onboarded: false } })
    await passWelcome(app.page)
    const d = dialog()
    await expectVisible(d.getByRole('heading', { name: 'Falta el programa de la IA' }))
    // En E2E se omite la revisión del equipo. Tras la bienvenida, todo el asistente es el segundo paso.
    await expectVisible(d.getByText('Conectar tu IA · Paso 2 de 2', { exact: true }))
    await expectVisible(d.getByRole('alert').filter({ hasText: 'No se encontró el motor de la IA' }))
    const help = d.getByText('Cómo instalar una herramienta externa compatible', { exact: true })
    await expectVisible(help)
    await help.click()
    for (const name of ['Copiar comando de instalación', 'Abrir instrucciones', 'Elegir el programa…', 'Reintentar']) {
      await expectVisible(d.getByRole('button', { name }))
    }
    // «Continuar» exige que OpenCode funcione.
    expect(await d.getByRole('button', { name: 'Continuar' }).isDisabled()).toBe(true)

    // «Reintentar» vuelve a intentarlo y, con el mismo binario inexistente, el error sigue ahí.
    await d.getByRole('button', { name: 'Reintentar' }).click()
    await expectVisible(d.getByRole('alert').filter({ hasText: 'No se encontró el motor de la IA' }))
    expect(settingsOf(userData).onboarded).toBe(false)
  })

  it('(b) «Elegir el programa…» con el falso copiado a tmp: valida, guarda y avanza', async () => {
    const a = app!
    await stubDialog(a.electronApp, { openPaths: [fakeBin.bin] })
    await dialog().getByRole('button', { name: 'Elegir el programa…' }).click()
    await expectVisible(dialog().getByText('Motor externo encontrado'))
    await expectVisible(dialog().getByText('El motor externo está en marcha.'))
    await expect.poll(() => dialog().getByRole('button', { name: 'Continuar' }).isEnabled()).toBe(true)
    // El binario elegido se persistió (solo main lo escribe).
    expect(settingsOf(userData).opencodeBin).toBe(fakeBin.bin)
    await a.connectFake()
  })

  it('(c) una clave en el paso 2 llega al servidor como PUT /auth/opencode-go', async () => {
    const a = app!
    await dialog().getByRole('button', { name: 'Continuar' }).click()
    await expectVisible(dialog().getByRole('heading', { name: 'Conecta tu IA' }))
    await dialog().getByText('Otras formas de conectar').click()
    const go = dialog().getByRole('region', { name: 'Go', exact: true })
    await go.getByLabel('Clave de acceso').fill('sk-e2e-onboarding')
    await go.getByRole('button', { name: 'Guardar' }).click()
    const put = await a.fake.waitForRequest((r) => r.method === 'PUT' && r.path === '/auth/opencode-go')
    expect(put.body).toEqual({ type: 'api', key: 'sk-e2e-onboarding' })
    await expectVisible(dialog().getByText('Go conectado', { exact: true }))
  })

  it('(c2) otro proveedor del catálogo: la clave llega como PUT /auth/openai y se ven los avisos', async () => {
    const a = app!
    const other = dialog().getByRole('region', { name: 'Otro servicio de IA' })
    await other.getByLabel('Servicio de IA').selectOption('openai')
    await other.getByLabel('Clave de acceso').fill('sk-e2e-otro')
    await other.getByRole('button', { name: 'Guardar' }).click()
    const put = await a.fake.waitForRequest((r) => r.method === 'PUT' && r.path === '/auth/openai')
    expect(put.body).toEqual({ type: 'api', key: 'sk-e2e-otro' })
    await expectVisible(dialog().getByText('OpenAI conectado'))
    await expectVisible(dialog().getByText(IS_WIN ? 'Cualquiera de estos servicios sirve en todos los modos.' : connectTasksNotice()))
    await expectVisible(dialog().getByText(connectTermsNotice()))
  })

  it('(d) terminar guarda onboarded y el asistente no vuelve tras reiniciar', async () => {
    const a = app!
    await dialog().getByRole('button', { name: 'Continuar' }).click()
    await expectVisible(dialog().getByRole('heading', { name: 'Elige tu modelo' }))
    await dialog().getByRole('button', { name: 'Continuar' }).click()
    await expectVisible(dialog().getByRole('heading', { name: 'Cómo puedes usarlo' }))
    for (const label of [MODE_LABELS.chat, MODE_LABELS.code, MODE_LABELS.tasks, MODE_LABELS.routines]) {
      await expectVisible(dialog().getByText(label, { exact: true }))
    }
    // Último paso, igual en macOS y Windows: «Todo listo».
    await dialog().getByRole('button', { name: 'Continuar' }).click()
    await expectVisible(dialog().getByRole('heading', { name: 'Todo listo' }))
    await dialog().getByRole('button', { name: 'Empezar' }).click()
    await expectCount(a.page.getByRole('dialog'), 0)
    await expect.poll(() => settingsOf(userData).onboarded).toBe(true)

    // Reinicio con el MISMO userData: el binario guardado en ajustes basta (OPENCODE_BIN sigue inválido).
    await a.stop()
    app = await startApp({ userData, keepUserData: true, env })
    const settings = await app.page.evaluate(async () => {
      const w = window as unknown as { api: { invoke: (c: string) => Promise<{ data: { onboarded: boolean } }> } }
      return (await w.api.invoke('settings:get')).data
    })
    expect(settings.onboarded).toBe(true)
    await app.page.waitForTimeout(1500)
    await expectCount(app.page.getByRole('dialog'), 0)
  })
})

describe('asistente con el motor incluido (source bundled simulado)', () => {
  let app: E2EApp | null = null
  let userData = ''
  let home = ''
  const fakeBin = fakeOutsideUserData()

  beforeAll(() => {
    userData = realpathSync(mkdtempSync(join(tmpdir(), 'lazunox-e2e-onb-bundled-')))
    home = realpathSync(mkdtempSync(join(tmpdir(), 'lazunox-e2e-onb-bundled-home-')))
  })

  afterEach(async (ctx) => {
    if (app) await app.assertClean(ctx.task.name)
  })

  afterAll(async () => {
    await app?.stop()
    app = null
    fakeBin.dispose()
    for (const d of [userData, home]) if (d) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 })
  })

  it('(e) sin CLI ni proveedor: abre directo en «Conecta tu IA», sin paso del motor ni nada que instalar', async () => {
    // El falso arranca sin proveedores conectados (lee `connected.json` de su carpeta).
    writeFileSync(join(dirname(fakeBin.bin), 'connected.json'), '[]')
    // OPENCODE_BIN vacío (no gana), HOME/PATH sin CLI y el «Resources/opencode» simulado con el falso en un tmp fuera del userData.
    app = await startApp({
      userData,
      keepUserData: true,
      settings: { onboarded: false },
      env: {
        OPENCODE_BIN: '',
        ...isolatedHomeEnv(home),
        LAZUNOX_TEST_BUNDLED_DIR: dirname(fakeBin.bin)
      }
    })
    await passWelcome(app.page)
    const d = app.page.getByRole('dialog')
    // Con el motor incluido, la primera pantalla de este paso es la conexión. No hay «Atrás».
    await expectVisible(d.getByRole('heading', { name: 'Conecta tu IA' }))
    await expectVisible(d.getByText('Conectar tu IA · Paso 2 de 2', { exact: true }))
    await expectCount(d.getByRole('button', { name: 'Atrás' }), 0)
    // Nada que instalar: ni paso del motor, ni comando, ni instrucciones, ni programa a elegir, ni error.
    await expectCount(d.getByRole('heading', { name: /Todo listo para empezar|Falta el programa de la IA/ }), 0)
    for (const name of ['Copiar comando de instalación', 'Abrir instrucciones', 'Elegir el programa…', 'Usar un programa que ya tengo…']) {
      await expectCount(d.getByRole('button', { name }), 0)
    }
    await expectCount(d.getByRole('alert'), 0)
    // El motor incluido no persiste ninguna ruta en ajustes.
    expect(settingsOf(userData).opencodeBin ?? null).toBeNull()
    expect(settingsOf(userData).onboarded).toBe(false)

    // OAuth con un proveedor del catálogo (falso): abre la URL en el navegador, pide el código y lo confirma.
    await stubOpenExternal(app.electronApp)
    await d.getByText('Otras formas de conectar').click()
    const other = d.getByRole('region', { name: 'Otro servicio de IA' })
    await other.getByLabel('Servicio de IA').selectOption('openai')
    await other.getByRole('button', { name: 'Iniciar sesión · Cuenta (E2E)' }).click()
    await expect.poll(async () => (await openedUrls(app!.electronApp)).some((u) => u.endsWith('/fake-oauth/provider/openai'))).toBe(true)
    await other.getByLabel('Código de autorización').fill('codigo-e2e')
    await other.getByRole('button', { name: 'Confirmar' }).click()
    const cb = await app.fake.waitForRequest((r) => r.method === 'POST' && r.path === '/provider/openai/oauth/callback')
    expect(cb.body).toMatchObject({ code: 'codigo-e2e' })
    await expectVisible(d.getByText('OpenAI conectado'))
  })
})

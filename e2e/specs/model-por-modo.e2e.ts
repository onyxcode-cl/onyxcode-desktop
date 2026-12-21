// F8-B43: cada modo (Chat, Code, Tareas) recuerda su propio modelo en `modelsByMode` (extras.json); el predeterminado global
// (`settings.json`) solo vale para los modos sin elección propia y elegir en un modo NO lo modifica.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { startApp, type E2EApp } from '../lib/launch'
import { codeProjectOpen, consumeErrors, makeGitRepo, openCodeProject } from '../lib/fase6'
import { MODE_LABELS } from '../../src/shared/labels'
import type { ModelRef, ModelFallback } from '../../src/shared/types'
import { expectAttr, expectVisible } from '../lib/wait'

const DEF = { providerID: 'opencode-go', modelID: 'fake-go-model' }
const DEFAULT_LABEL = 'Predeterminado: Fake Go Model · OpenCode Go'
const REASONER = { providerID: 'fake', modelID: 'fake-reasoner' }
const FAKE = { providerID: 'fake', modelID: 'fake-model' }
const GONE = { providerID: 'opencode-go', modelID: 'gpt-5.6-luna' }
const SHOTS = process.env.MPM_SHOTS_DIR

const apps: E2EApp[] = []
const dirs: string[] = []

const newUserData = (): string => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'lazunox-e2e-mpm-')))
  dirs.push(d)
  return d
}

async function setMode(page: Page, mode: 'chat' | 'code' | 'routines'): Promise<void> {
  const button = page.locator('nav[aria-label="Modo"]').getByRole('button', { name: MODE_LABELS[mode], exact: true })
  await button.click()
  await expectAttr(button, 'aria-current', 'page')
}

async function launch(userData: string, defaultModel: object = DEF): Promise<E2EApp> {
  const app = await startApp({ userData, keepUserData: true, settings: { onboarded: true, defaultModel } })
  apps.push(app)
  await setMode(app.page, 'chat')
  return app
}

async function restart(app: E2EApp, userData: string): Promise<E2EApp> {
  await app.stop()
  apps.splice(apps.indexOf(app), 1)
  return launch(userData)
}

interface StoredChoices {
  defaultModel?: ModelRef
  modelsByMode?: Record<string, ModelRef>
  modelFallback?: ModelFallback
}

const readJson = (userData: string, file: string): StoredChoices => {
  try {
    return JSON.parse(readFileSync(join(userData, file), 'utf8'))
  } catch {
    return {}
  }
}
const diskDefault = (u: string): unknown => readJson(u, 'settings.json').defaultModel
const diskMode = (u: string, mode: string): unknown => readJson(u, 'extras.json').modelsByMode?.[mode]
const setChatChoice = (page: Page, choice: ModelRef) =>
  page.evaluate((chat) => window.api.extras.invoke('extras:setPrefs', { modelsByMode: { chat } }), choice)

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: join(SHOTS, `${name}.png`) })
}

const picker = (page: Page): ReturnType<Page['locator']> => page.locator('button[aria-haspopup="listbox"][title*="/"]').first()

async function choose(page: Page, name: string): Promise<void> {
  await picker(page).click()
  await page.getByRole('option', { name: new RegExp(name) }).click()
}

async function openModels(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+,')
  const nav = page.locator('nav[aria-label="Secciones de ajustes"]')
  await expectVisible(nav)
  await nav.getByRole('button', { name: 'Modelos', exact: true }).click()
  await expectVisible(page.getByRole('heading', { name: 'Modelos' }))
}
const closeSettings = (page: Page): Promise<void> => page.getByRole('button', { name: /Cerrar ajustes/ }).click()
const modeRow = (page: Page, mode: string): ReturnType<Page['locator']> => page.getByRole('button', { name: `Modelo para ${mode}` })

afterEach(async (ctx) => {
  for (const a of apps) await a.assertClean(ctx.task.name)
})
afterAll(async () => {
  for (const a of apps.splice(0)) await a.stop()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 })
})

describe('cada modo recuerda su modelo sin tocar el predeterminado', () => {
  it('(a) Chat: elegir uno no predeterminado, recorrer otros modos y Ajustes y volver; el predeterminado global no cambia', async () => {
    const userData = newUserData()
    const { page } = await launch(userData)
    await expectVisible(picker(page))
    await expectAttr(picker(page), 'title', 'opencode-go/fake-go-model')
    await choose(page, 'Fake Reasoner')
    await expectAttr(picker(page), 'title', 'fake/fake-reasoner')
    await expect.poll(() => diskMode(userData, 'chat')).toEqual(REASONER)

    for (const mode of ['code', 'routines', 'chat'] as const) {
      await setMode(page, mode)
      await page.waitForTimeout(300)
    }
    await openModels(page)
    await page.waitForTimeout(400)
    await shot(page, 'a-ajustes-tras-elegir-en-chat')
    await closeSettings(page)
    await setMode(page, 'chat')

    await expectAttr(picker(page), 'title', 'fake/fake-reasoner')
    expect(diskDefault(userData)).toEqual(DEF)
    expect(diskMode(userData, 'chat')).toEqual(REASONER)
    expect(diskMode(userData, 'code')).toBeUndefined()
    // Code no hereda la elección de Chat: sigue el predeterminado.
    const repo = makeGitRepo()
    dirs.push(repo)
    await openCodeProject(apps[0]!, repo)
    await expectAttr(picker(page), 'title', 'opencode-go/fake-go-model')
  })

  it('(b) Code: elegir uno, reiniciar con el mismo userData; Code y Chat recuerdan el suyo, independientes', async () => {
    const userData = newUserData()
    const repo = makeGitRepo()
    dirs.push(repo)
    let app = await launch(userData)
    await openCodeProject(app, repo)
    await expectVisible(picker(app.page))
    await choose(app.page, 'Fake Reasoner')
    await expectAttr(picker(app.page), 'title', 'fake/fake-reasoner')
    await expect.poll(() => diskMode(userData, 'code')).toEqual(REASONER)
    expect(diskDefault(userData)).toEqual(DEF)
    // Chat sigue con el predeterminado y elige uno distinto.
    await setMode(app.page, 'chat')
    await expectAttr(picker(app.page), 'title', 'opencode-go/fake-go-model')
    await choose(app.page, 'Fake Model')
    await expectAttr(picker(app.page), 'title', 'fake/fake-model')
    await expect.poll(() => diskMode(userData, 'chat')).toEqual(FAKE)

    app = await restart(app, userData)
    await expectAttr(picker(app.page), 'title', 'fake/fake-model') // Chat
    // La carpeta ya se aprobó. Al reiniciar, Code la restaura tras verificar su huella sin pedir confianza otra vez.
    await app.page.locator('nav[aria-label="Modo"]').getByRole('button', { name: 'Code' }).click()
    await expect.poll(() => codeProjectOpen(app, repo), { timeout: 15_000 }).toBe(true)
    await expectAttr(picker(app.page), 'title', 'fake/fake-reasoner') // Code
    await shot(app.page, 'b-code-tras-reiniciar')
    await setMode(app.page, 'chat')
    await expectAttr(picker(app.page), 'title', 'fake/fake-model')
    expect(diskDefault(userData)).toEqual(DEF)
  })

  it('(c) Ajustes › Modelos refleja y edita lo mismo que los selectores; elegir el predeterminado borra el override', async () => {
    const userData = newUserData()
    const first = await launch(userData)
    const page = first.page
    await choose(page, 'Fake Reasoner')
    await expect.poll(() => diskMode(userData, 'chat')).toEqual(REASONER)

    await openModels(page)
    await expect.poll(async () => (await modeRow(page, 'Chat').innerText()).includes('Fake Reasoner')).toBe(true)
    expect(await modeRow(page, 'Code').innerText()).toBe(DEFAULT_LABEL)
    await shot(page, 'c1-ajustes-reflejan-chat')

    // Editar desde Ajustes cambia el selector de Chat.
    await modeRow(page, 'Chat').click()
    await page.getByRole('option', { name: /Fake Model/ }).click()
    await expect.poll(() => diskMode(userData, 'chat')).toEqual(FAKE)
    await closeSettings(page)
    await setMode(page, 'chat')
    await expectAttr(picker(page), 'title', 'fake/fake-model')

    // Elegir el predeterminado borra el override y Chat vuelve al modelo global.
    await openModels(page)
    await modeRow(page, 'Chat').click()
    await page.getByRole('option', { name: DEFAULT_LABEL, exact: true }).click()
    await expect.poll(() => diskMode(userData, 'chat')).toBeUndefined()
    await shot(page, 'c2-usar-predeterminado')
    await closeSettings(page)
    await setMode(page, 'chat')
    await expectAttr(picker(page), 'title', 'opencode-go/fake-go-model')

    // Cambiar el predeterminado global mueve a los modos sin elección propia, no a los que la tienen.
    await openModels(page)
    await page.getByRole('button', { name: 'Modelo predeterminado' }).click()
    await page.getByRole('option', { name: /Fake Reasoner/ }).click()
    await expect.poll(() => diskDefault(userData)).toEqual(REASONER)
    await closeSettings(page)
    await setMode(page, 'chat')
    await expectAttr(picker(page), 'title', 'fake/fake-reasoner')
  })

  it('F8-B369 muestra el respaldo gratuito automático para la elección de Chat, sin pago, y apagarlo se guarda y reinicia el motor', async () => {
    const userData = newUserData()
    const app = await launch(userData)
    const { page } = app
    await expectVisible(picker(page))
    const chosen = { providerID: 'opencode', modelID: 'principal' }
    await setChatChoice(page, chosen)
    await expect.poll(() => diskMode(userData, 'chat')).toEqual(chosen)
    await openModels(page)
    const model = (id: string, name: string, image: boolean, output = 0) => ({
      id,
      name,
      status: 'active',
      cost: { input: 0, output, cache: { read: 0, write: 0 } },
      capabilities: { toolcall: true, input: { image } }
    })
    const models = {
      principal: model('principal', 'Principal', true),
      texto: model('texto', 'Asistente de texto', false),
      pago: model('pago', 'Con cargo', true, 0.01),
      visual: model('visual', 'Asistente visual', true)
    }
    await page.route('**/config/providers*', (route) =>
      route.fulfill({
        json: { providers: [{ id: 'opencode', name: 'OpenCode', source: 'custom', models }], default: { opencode: 'principal' } }
      })
    )
    await page.getByRole('button', { name: 'Actualizar lista' }).click()
    const block = page.getByTestId('model-fallback')
    // Desde motor-respaldo el respaldo está encendido por defecto: ya no hay que «activarlo»; se muestra qué haría con el modelo de Chat.
    const enabled = block.getByRole('switch', { name: 'Cambiar solo a otro modelo gratuito' })
    await expectVisible(enabled)
    await expectAttr(enabled, 'aria-checked', 'true')
    const group = block.getByTestId('model-fallback-auto-group')
    await expectVisible(group)
    expect(await block.getByRole('button', { name: 'Activar respaldo gratuito' }).count()).toBe(0)
    const onlyFree = page.getByRole('checkbox', { name: 'Modelo para Chat · Usar solo si sigue gratis' })
    await expectVisible(onlyFree)
    expect(await onlyFree.isChecked()).toBe(false)
    await onlyFree.check()
    await expect.poll(() => diskMode(userData, 'chat')).toEqual({ ...chosen, freeOnly: true })
    await shot(page, 'solo-gratis')
    await onlyFree.uncheck()
    await expect.poll(() => diskMode(userData, 'chat')).toEqual(chosen)
    expect(await group.textContent()).toContain('Si falla Principal · OpenCode:')
    // Orden del motor: preferencia de la app y luego catálogo; «Con cargo» (de pago) nunca aparece.
    expect(await block.locator('li').allTextContents()).toEqual(['Asistente de texto · OpenCode', 'Asistente visual · OpenCode'])
    expect(await block.textContent()).not.toContain('Con cargo')
    // Mostrarlo no guarda nada: sin lista propia, el motor arma la suya con su catálogo.
    expect(readJson(userData, 'settings.json').modelFallback?.models ?? []).toEqual([])
    expect(readJson(userData, 'settings.json').modelFallback?.enabled).not.toBe(false)
    await block.scrollIntoViewIfNeeded()
    if (SHOTS) await block.screenshot({ path: join(SHOTS, 'respaldo-gratis.png') })
    const port = (): Promise<string | null> =>
      page.evaluate(async () => {
        const connection = await window.api.invoke('opencode:connection')
        return connection.ok && connection.data ? new URL(connection.data.baseUrl).port : null
      })
    const previous = await port()
    expect(previous).toBeTruthy()
    await enabled.click()
    await expect.poll(() => readJson(userData, 'settings.json').modelFallback).toEqual({ enabled: false, models: [], otherProvider: false })
    await expectAttr(enabled, 'aria-checked', 'false')
    expect(await block.getByTestId('model-fallback-auto').count()).toBe(0)
    // La configuración del respaldo reinicia el motor. Comprueba el nuevo canal antes de descontar el cierre del anterior.
    await expect.poll(async () => (await port()) ?? previous, { timeout: 30_000 }).not.toBe(previous)
    await app.connectFake()
    await expect.poll(async () => Number((await app.fake.status()).sseClients)).toBeGreaterThan(0)
    consumeErrors(app, new RegExp(`ERR_INCOMPLETE_CHUNKED_ENCODING \\(http://127\\.0\\.0\\.1:${previous}/global/event:`))
    expect(diskDefault(userData)).toEqual(DEF)
    expect(diskMode(userData, 'chat')).toEqual(chosen)
  })

  it('F8-B370 comprueba el precio al enviar, conserva el borrador y marca el turno al volver a cero', async () => {
    const userData = newUserData()
    const { page, fake } = await launch(userData)
    await expectVisible(picker(page))
    const chosen = { ...FAKE, freeOnly: true as const }
    await setChatChoice(page, chosen)
    await expectAttr(picker(page), 'title', 'fake/fake-model')
    const box = page.getByPlaceholder('Escribe un mensaje…')
    await box.fill('Conservar este mensaje')
    let prompts = 0
    page.on('request', (req) => {
      if (req.method() === 'POST' && new URL(req.url()).pathname.endsWith('/prompt_async')) prompts++
    })
    const endpoint = '**/config/providers*'
    await page.route(endpoint, (route) =>
      route.fulfill({
        json: {
          providers: [{ id: FAKE.providerID, source: 'config', models: { [FAKE.modelID]: { cost: { input: 0, output: 1 } } } }],
          default: { fake: FAKE.modelID }
        }
      })
    )
    const send = page.getByRole('button', { name: 'Enviar', exact: true })
    await send.click()
    await expectVisible(page.getByText(/No pudimos confirmar que este modelo/).first())
    expect(prompts).toBe(0)
    expect(await box.inputValue()).toBe('Conservar este mensaje')
    expect(diskMode(userData, 'chat')).toEqual(chosen)
    await page.unroute(endpoint)
    await send.click()
    const req = await fake.waitForRequest((r) => r.method === 'POST' && r.path.endsWith('/prompt_async'))
    expect(req.body).toMatchObject({
      model: FAKE,
      parts: [{ type: 'text', text: 'Conservar este mensaje', metadata: { lazunox_free_only: true } }]
    })
    expect(prompts).toBe(1)
    await expectVisible(page.getByText('Respuesta simulada: Conservar este mensaje'), 30_000)
  })

  it('(d) el modelo del modo ausente de la lista: «no disponible», envío bloqueado y sin persistir sustituto', async () => {
    const userData = newUserData()
    const { page } = await launch(userData)
    await expectVisible(picker(page))
    // Se siembra la elección propia de Chat con un modelo que el servidor no ofrece.
    await setChatChoice(page, GONE)
    await expect.poll(() => diskMode(userData, 'chat')).toEqual(GONE)
    await expectAttr(picker(page), 'title', 'opencode-go/gpt-5.6-luna')
    await expect.poll(async () => (await picker(page).innerText()).includes('no disponible')).toBe(true)
    await expectVisible(page.getByTestId('model-unavailable-notice'))
    await shot(page, 'd-no-disponible')
    const box = page.getByPlaceholder('Elige un modelo disponible para continuar')
    await expectVisible(box)
    expect(await box.isDisabled()).toBe(true)
    // El predeterminado y la elección siguen intactos (nada de sustituto persistido).
    expect(diskDefault(userData)).toEqual(DEF)
    expect(diskMode(userData, 'chat')).toEqual(GONE)
  })
})

// Idioma T4c: lo que construye main y las ventanas con preload propio, con la interfaz en inglés.
//  (1) error del asistente «no se encontró el motor de la IA» en inglés;
//  (2) motivo de una carpeta de confianza (check.reason) en inglés y con es el texto de siempre;
//  (3) Quick Entry, píldora (plan, toma de control) y globo de guía leen `?lang=` sin tocar sus preloads;
//      cambiar el idioma recrea Quick Entry en el otro idioma.
// Capturas con I18N_T4C_SHOTS_DIR (claro/oscuro en las páginas del renderer principal).
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, describe, expect, it } from 'vitest'
import { useApp } from '../lib/harness'
import { isQuickUrl, listWindows } from '../lib/instance'
import { passWelcome } from '../lib/welcome'
import { MODE, startApp } from '../lib/launch'
import { expectCount, expectVisible } from '../lib/wait'
import { IS_WIN, isolatedHomeEnv } from '../lib/proc'

const DEV = MODE === 'dev'
const SHOTS = process.env.I18N_T4C_SHOTS_DIR

async function shotPage(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(SHOTS, `${name}-${scheme}.png`) })
  }
  await page.emulateMedia({ colorScheme: null })
}

describe.skipIf(!DEV)('T4c: error del asistente en inglés', () => {
  const dirs: string[] = []
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 })
  })

  it('«No se encontró el motor de la IA» sale en inglés (y en español con es)', async () => {
    for (const [lang, expected, other] of [
      ['en', 'The AI engine wasn’t found', 'No se encontró el motor'],
      ['es', 'No se encontró el motor de la IA', 'The AI engine wasn’t found']
    ] as const) {
      const userData = realpathSync(mkdtempSync(join(tmpdir(), 'lazunox-e2e-t4c-')))
      const home = realpathSync(mkdtempSync(join(tmpdir(), 'lazunox-e2e-t4c-home-')))
      dirs.push(userData, home)
      mkdirSync(join(home, '.opencode', 'bin'), { recursive: true })
      const env = { OPENCODE_BIN: join(home, 'no-existe', 'opencode'), ...isolatedHomeEnv(home) }
      const app = await startApp({ userData, keepUserData: true, noServer: true, env, settings: { onboarded: false, language: lang } })
      try {
        await passWelcome(app.page)
        const alert = app.page.getByRole('dialog').getByRole('alert').filter({ hasText: expected })
        await expectVisible(alert)
        await expectCount(app.page.getByRole('dialog').getByRole('alert').filter({ hasText: other }), 0)
        await shotPage(app.page, `asistente-error-${lang}`)
      } finally {
        await app.stop()
      }
    }
  })
})

describe.skipIf(!DEV)('T4c: motivo de carpeta y ventanas propias en inglés', () => {
  const app = useApp({ settings: { language: 'en' } })

  const invokeMain = (page: Page, channel: string, req: unknown): Promise<unknown> =>
    page.evaluate(
      ([c, r]) => (window as unknown as { api: { invoke: (c: string, r?: unknown) => Promise<unknown> } }).api.invoke(c as string, r),
      [channel, req]
    )

  // Windows v1: el canal tasks:folders:check es del modo Tareas (sin handler en Windows).

  it.skipIf(IS_WIN)('(1) check.reason de una carpeta de confianza sale en inglés y vuelve a español al cambiar', async () => {
    const { page } = app()
    const check = async (): Promise<string> => {
      const r = (await page.evaluate(() =>
        (
          window as unknown as {
            api: { tasks: { invoke: (c: string, r: unknown) => Promise<{ ok: boolean; data?: { ok: boolean; reason?: string } }> } }
          }
        ).api.tasks.invoke('tasks:folders:check', { path: '/' })
      )) as { ok: boolean; data?: { ok: boolean; reason?: string } }
      expect(r.ok).toBe(true)
      expect(r.data?.ok).toBe(false)
      return r.data?.reason ?? ''
    }
    expect(await check()).toMatch(/^You can’t use the disk root or your entire home folder\./)
    await invokeMain(page, 'settings:set', { language: 'es' })
    await expect.poll(check).toMatch(/^No se puede usar la raíz del disco/)
    await invokeMain(page, 'settings:set', { language: 'en' })
    await expect.poll(check).toMatch(/^You can’t use the disk root/)
  })

  let opened = 0
  const openPage = async (url: string, framelessSize?: { width: number; height: number }): Promise<Page> => {
    const { electronApp } = app()
    // `n` distingue esta ventana de las ya destruidas que Playwright aún tiene en su lista.
    const nonce = `n=${++opened}`
    const [path, hash = ''] = url.split('#')
    const full = `${path}${path.includes('?') ? '&' : '?'}${nonce}${hash ? `#${hash}` : ''}`
    await electronApp.evaluate(
      ({ BrowserWindow }, { full, framelessSize }) => {
        const bounds = framelessSize
          ? { ...framelessSize, frame: false, webPreferences: { backgroundThrottling: false } }
          : { width: 460, height: 560 }
        const w = new BrowserWindow({ show: false, ...bounds, backgroundColor: '#1d1d1f' })
        void w.loadURL(`${process.env.ELECTRON_RENDERER_URL}/${full}`)
      },
      { full, framelessSize }
    )
    await expect.poll(() => electronApp.windows().some((p) => p.url().includes(nonce)), { timeout: 15_000 }).toBe(true)
    const page = electronApp.windows().find((p) => p.url().includes(nonce))!
    await page.waitForLoadState('domcontentloaded')
    return page
  }
  const closePages = async (needle: string): Promise<void> => {
    await app().electronApp.evaluate(({ BrowserWindow }, n) => {
      for (const w of BrowserWindow.getAllWindows()) if (w.webContents.getURL().includes(n)) w.destroy()
    }, needle)
  }

  it('(2) píldora: tarjeta de plan en inglés y en español (sin tocar el preload)', async () => {
    for (const [lang, title, approve, asks, tier] of [
      ['en', 'Plan and permissions', 'Approve and start', 'Asks for: Full control', 'Deny'],
      ['es', 'Plan y permisos', 'Aprobar y empezar', 'Pide: Control total', 'Denegar']
    ] as const) {
      const p = await openPage(`overlay/pill.html?lang=${lang}#demo-request`)
      try {
        expect(await p.evaluate(() => document.documentElement.lang)).toBe(lang)
        await expectVisible(p.locator('.request-title'))
        expect(await p.locator('.request-title').innerText()).toBe(title)
        expect(await p.locator('.req-approve').innerText()).toBe(approve)
        expect(await p.locator('.req-app-meta').first().innerText()).toContain(asks)
        expect(await p.locator('.req-tier-deny').first().innerText()).toBe(tier)
        await shotPage(p, `pildora-plan-${lang}`)
      } finally {
        await closePages('overlay/pill.html')
      }
    }
  })

  it('(3) píldora: toma de control y plan sin apps en inglés', async () => {
    let p = await openPage('overlay/pill.html?lang=en#demo-takeover')
    try {
      expect(await p.locator('.request-title').innerText()).toBe('Take control of the screen?')
      expect(await p.locator('.request-reason').innerText()).toBe(
        'The agent was working in Discord in the background and needs the mouse and keyboard.'
      )
      expect(await p.locator('.req-deny').innerText()).toBe('Keep working in the background')
      expect(await p.locator('.req-approve').innerText()).toBe('Allow')
      await shotPage(p, 'pildora-toma-de-control-en')
    } finally {
      await closePages('overlay/pill.html')
    }
    p = await openPage('overlay/pill.html?lang=en#demo-plan-only')
    try {
      expect(await p.locator('.request-title').innerText()).toBe('Task plan')
      expect(await p.locator('.request-noapps').innerText()).toContain('This plan doesn’t control any app')
      expect(await p.locator('.req-deny').innerText()).toBe('Cancel')
    } finally {
      await closePages('overlay/pill.html')
    }
  })

  it.each([
    ['en', IS_WIN ? 'AI is controlling your PC' : 'AI is controlling your Mac', 'View chat', 'Stop'],
    ['es', IS_WIN ? 'La IA controla tu PC' : 'La IA controla tu Mac', 'Ver chat', 'Detener']
  ])('(3b) píldora en %s: Ver chat y Detener caben y se pueden pulsar', async (lang, title, chatLabel, stopLabel) => {
    const p = await openPage(`overlay/pill.html?lang=${lang}#demo`, { width: 500, height: 84 })
    try {
      // Esta ventana de demostración no lleva preload. El doble solo registra el canal, sin enviar IPC a la app.
      await p.addInitScript(() => {
        const calls: string[] = []
        const tasks = { on: () => undefined, invoke: async (channel: string) => calls.push(channel) }
        Object.assign(window, { api: { tasks }, demoCalls: calls })
      })
      await p.reload({ waitUntil: 'domcontentloaded' })
      expect(await p.locator('.title').innerText()).toBe(title)
      expect(await p.title()).toBe(title)
      const chat = p.locator('.pill .chat')
      const stop = p.locator('.pill .stop')
      await expectVisible(chat)
      await expectVisible(stop)
      expect(await chat.innerText()).toBe(chatLabel)
      expect(await stop.innerText()).toBe(stopLabel)
      await stop.click({ trial: true, timeout: 5000 })
      const layout = await p.locator('.pill').evaluate((pill) => {
        const box = pill.getBoundingClientRect()
        const title = pill.querySelector('.title')!
        const buttons = [pill.querySelector('.chat')!, pill.querySelector('.stop')!]
        const [chat, stop] = buttons.map((button) => button.getBoundingClientRect())
        return {
          titleFits: title.scrollWidth <= title.clientWidth,
          inWindow: box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight,
          aligned: chat.right <= stop.left && chat.top === stop.top,
          fits: buttons.every((button) => {
            const b = button.getBoundingClientRect()
            const style = getComputedStyle(button)
            return (
              b.left >= box.left &&
              b.right <= box.right &&
              b.top >= box.top &&
              b.bottom <= box.bottom &&
              button.scrollWidth <= button.clientWidth &&
              button.scrollHeight <= button.clientHeight &&
              (style.getPropertyValue('app-region') || style.getPropertyValue('-webkit-app-region')) === 'no-drag'
            )
          })
        }
      })
      expect(layout).toEqual({ titleFits: true, inWindow: true, aligned: true, fits: true })
      await shotPage(p, `pildora-${lang}`)
      await chat.click({ timeout: 5000 })
      expect(await p.evaluate(() => (window as unknown as { demoCalls: string[] }).demoCalls)).toEqual(['computer:showMainWindow'])
    } finally {
      await closePages('overlay/pill.html')
    }
  })

  it('(4) globo de guía, píldora de grabación y overlay de control en inglés; sin parámetro, español', async () => {
    let p = await openPage('overlay/assist.html?lang=en#teach')
    try {
      expect(await p.locator('.teach-exit').innerText()).toBe('Exit the guide')
      expect(await p.locator('.teach-next').innerText()).toBe('Next')
      expect(await p.title()).toBe('Guide and recording')
    } finally {
      await closePages('overlay/assist.html')
    }
    p = await openPage('overlay/assist.html?lang=en#record')
    try {
      expect(await p.locator('.record-finish').innerText()).toBe('Finish')
      expect(await p.locator('.record-discard').innerText()).toBe('Discard')
    } finally {
      await closePages('overlay/assist.html')
    }
    p = await openPage('overlay/assist.html#teach')
    try {
      expect(await p.locator('.teach-exit').innerText()).toBe('Salir de la guía')
      expect(await p.evaluate(() => document.documentElement.lang)).toBe('es')
    } finally {
      await closePages('overlay/assist.html')
    }
  })

  it('(5) Quick Entry: en inglés; al cambiar el idioma se recrea en español', async () => {
    const { electronApp, page } = app()
    const extras = (channel: string): Promise<unknown> =>
      page.evaluate(
        (c) => (window as unknown as { api: { extras: { invoke: (c: string) => Promise<unknown> } } }).api.extras.invoke(c),
        channel
      )
    const toggle = (): Promise<unknown> => extras('extras:quickToggle')
    const hide = (): Promise<unknown> => extras('extras:quickHide')
    const quickPage = (lang: string): Page | undefined =>
      electronApp.windows().find((w) => !w.isClosed() && isQuickUrl(w.url()) && w.url().includes(`lang=${lang}`))
    const quickVisible = async (): Promise<boolean> => (await listWindows(electronApp)).some((w) => isQuickUrl(w.url) && w.visible)
    await toggle()
    await expect.poll(() => !!quickPage('en'), { timeout: 15_000 }).toBe(true)
    let quick = quickPage('en')!
    const input = quick.getByLabel('Type a message for the chat')
    await input.waitFor({ timeout: 15_000 })
    expect(await input.getAttribute('placeholder')).toBe('How can I help?')
    expect(await quick.evaluate(() => document.documentElement.lang)).toBe('en')
    await shotPage(quick, 'quick-entry-en')
    // Se oculta y se cambia el idioma: la próxima vez nace en español.
    await hide()
    await expect.poll(quickVisible, { timeout: 5_000 }).toBe(false)
    await invokeMain(page, 'settings:set', { language: 'es' })
    await toggle()
    await expect.poll(() => !!quickPage('es'), { timeout: 15_000 }).toBe(true)
    quick = quickPage('es')!
    const input2 = quick.getByLabel('Escribe un mensaje para el chat')
    await input2.waitFor({ timeout: 15_000 })
    expect(await input2.getAttribute('placeholder')).toBe('¿En qué te ayudo?')
    await shotPage(quick, 'quick-entry-es')
    await hide()
    await invokeMain(page, 'settings:set', { language: 'en' })
  })
})

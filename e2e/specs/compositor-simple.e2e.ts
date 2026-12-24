// Compositor simple de escritorio (F8-B515): medidas reales (rectángulos en Electron) de la caja de Chat, Code y Overdrive, caja angosta
// con todo a la vez (Planear, trabajando, borrador en cola y poco espacio), foco y Esc del «+», y un solo globo abierto a la vez.
// `LAZUNOX_UI_SHOTS=<carpeta>` guarda además las capturas. Motor falso y perfil temporal.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { Page } from 'playwright-core'
import { makeGitRepo, openCodeProject } from '../lib/fase6'
import { useApp } from '../lib/harness'
import { MODE } from '../lib/launch'
import { connectTasks, gotoMode, makeHomeFolder, prepareFakeBin } from '../lib/lru'
import { setMode, storeSet, storeState } from '../lib/stores'
import { expectVisible } from '../lib/wait'

const shots = process.env.LAZUNOX_UI_SHOTS
const LONG_NAME = 'Muse Ember 1.1 Free edición ampliada'
const SLOW = 'trabaja un buen rato'
/** Ancho de la columna que deja una caja de 304 px (panel lateral abierto en una ventana chica). */
const NARROW = 352

interface Rect {
  name: string
  left: number
  right: number
  top: number
  bottom: number
}
interface Measure {
  box: Rect
  radius: string
  background: string
  controls: Rect[]
  problems: string[]
}

const composer = (page: Page) => page.locator('main textarea[data-kb-composer]:visible').last()

/** Caja, controles y todo lo que se pise, se salga o quede tapado (el centro de cada control tiene que recibir el clic). */
async function measure(page: Page): Promise<Measure> {
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
  })
  return composer(page).evaluate((ta) => {
    const rect = (el: Element, name: string) => {
      const r = el.getBoundingClientRect()
      return { name, left: r.left, right: r.right, top: r.top, bottom: r.bottom }
    }
    const el = ta.closest('[data-composer-box]')!
    const box = rect(el, 'caja')
    const buttons = [...ta.nextElementSibling!.querySelectorAll('button')].filter((b) => b.getBoundingClientRect().width > 0)
    const controls = buttons.map((b) => rect(b, (b.getAttribute('aria-label') || b.textContent || '').trim().slice(0, 40)))
    const problems: string[] = []
    controls.forEach((a, i) => {
      if (a.left < box.left || a.right > box.right || a.bottom > box.bottom) problems.push(`«${a.name}» se sale`)
      const at = document.elementFromPoint((a.left + a.right) / 2, (a.top + a.bottom) / 2)
      if (!buttons[i]!.contains(at)) problems.push(`«${a.name}» queda tapado`)
      if (Math.abs((a.top + a.bottom) / 2 - (controls[0]!.top + controls[0]!.bottom) / 2) > 1.5) problems.push(`«${a.name}» no está en la fila`)
      for (const b of controls.slice(i + 1)) {
        const over = Math.min(a.right, b.right) - Math.max(a.left, b.left)
        if (over > 0.5) problems.push(`«${a.name}» y «${b.name}» se pisan ${over.toFixed(1)} px`)
      }
    })
    const css = getComputedStyle(el)
    return { box, radius: css.borderRadius, background: css.backgroundColor, controls, problems }
  })
}

const record: Record<string, unknown> = {}
async function keep(page: Page, name: string, m?: Measure): Promise<void> {
  if (m)
    record[name] = {
      ancho: m.box.right - m.box.left,
      alto: m.box.bottom - m.box.top,
      radio: m.radius,
      fondo: m.background,
      controles: m.controls.map((c) => `${c.name} ${(c.left - m.box.left).toFixed(1)}–${(c.right - m.box.left).toFixed(1)}`),
      problemas: m.problems
    }
  if (!shots) return
  mkdirSync(shots, { recursive: true })
  await page.waitForTimeout(250)
  await page.screenshot({ path: join(shots, `${name}.png`), animations: 'disabled' })
}

async function theme(page: Page, name: 'dark' | 'light'): Promise<void> {
  if ((await page.locator('html').getAttribute('data-theme')) !== name) await page.getByRole('button', { name: 'Cambiar tema' }).click()
  await expectVisible(page.locator(`html[data-theme="${name}"]`))
}

/** Elige el modelo falso con niveles de esfuerzo desde el selector de la propia caja. */
async function pickReasoner(page: Page): Promise<void> {
  await page.locator('main [data-model-picker]:visible').last().click()
  await page.getByRole('option', { name: /Fake Reasoner|Muse Ember/ }).first().click()
  await expectVisible(page.locator('main [data-testid="effort-picker"]:visible').last(), 15_000)
}

/** Nombre largo y, si se pide, ventana de contexto pequeña: la última respuesta pasa a ocupar ese % (aviso de poco espacio). */
async function tuneModels(page: Page, sessionID?: string, pct = 80): Promise<void> {
  await page.evaluate(
    ([name, sid, share]) => {
      const w = (window as any).__lazunoxE2E
      const last = sid ? [...(w.useSessions.getState().messages[sid] ?? w.useCode.getState().messages[sid] ?? [])].reverse() : []
      const info = last.map((m: any) => m.info).find((i: any) => i.role === 'assistant' && i.tokens?.input + i.tokens?.output > 0)
      const used = info ? info.tokens.input + info.tokens.output + info.tokens.reasoning + info.tokens.cache.read + info.tokens.cache.write : 0
      const providers = w.useProviders.getState().providers.map((p: any) => ({
        ...p,
        models: Object.fromEntries(
          Object.entries(p.models).map(([id, m]: [string, any]) => [
            id,
            {
              ...m,
              name: id === 'fake-reasoner' ? name : m.name,
              limit: used ? { ...m.limit, context: Math.round(used / ((share as number) / 100)) } : m.limit
            }
          ])
        )
      }))
      w.useProviders.setState({ providers })
    },
    [LONG_NAME, sessionID ?? '', pct] as const
  )
}

async function narrow(page: Page, on: boolean): Promise<void> {
  await composer(page).evaluate(
    (ta, width) => {
      const scope = ta.closest<HTMLElement>('[data-effort-scope]')!
      scope.style.width = width ? `${width}px` : ''
      scope.style.maxWidth = width ? `${width}px` : ''
    },
    on ? NARROW : 0
  )
}

const focused = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement
    if (el.dataset.back !== undefined) return 'volver'
    if (el.dataset.composerPlus !== undefined) return '+'
    return el.dataset.action ?? el.tagName
  })

async function checkPanel(page: Page): Promise<void> {
  const plus = page.locator('main [data-composer-plus]:visible').last()
  await plus.focus()
  await page.keyboard.press('Enter')
  const menu = page.getByTestId('composer-menu')
  await expectVisible(menu)
  await menu.locator('[data-action="usage"]').focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => focused(page)).toBe('volver')
  expect(await menu.getAttribute('role')).toBe('dialog')
  await page.keyboard.press('Escape')
  await expect.poll(() => focused(page)).toBe('usage')
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'detached' })
  expect(await focused(page)).toBe('+')
}

/** Los colores salen del tema y del acento en uso: se comparan con los tokens resueltos por la propia página, no con valores fijos. */
async function expectPalette(page: Page): Promise<void> {
  await composer(page).fill('Hola')
  await composer(page).focus()
  const read = () =>
    composer(page).evaluate((ta) => {
      const box = ta.closest<HTMLElement>('[data-composer-box]')!
      const probe = box.appendChild(document.createElement('i'))
      const token = (value: string): string => {
        probe.style.color = value
        return getComputedStyle(probe).color
      }
      const send = getComputedStyle(box.querySelector('[data-composer-send]')!)
      const now = {
        caja: getComputedStyle(box).backgroundColor,
        borde: getComputedStyle(box).borderTopColor,
        enviar: send.backgroundColor,
        flecha: send.color,
        esfuerzo: getComputedStyle(box.querySelector('[data-testid="effort-picker"]')!).color
      }
      const theme = {
        caja: token('var(--bg-elevated)'),
        borde: token('color-mix(in srgb, var(--accent) 54%, transparent)'),
        enviar: token('var(--accent)'),
        flecha: token('var(--accent-fg)'),
        esfuerzo: token('var(--fg-muted)')
      }
      probe.remove()
      return { now, theme }
    })
  await expect
    .poll(async () => {
      const { now, theme } = await read()
      return Object.entries(theme).filter(([k, v]) => now[k as keyof typeof now] !== v)
    })
    .toEqual([])
  await composer(page).fill('')
}

function expectReference(m: Measure): void {
  expect(m.problems).toEqual([])
  expect(m.box.right - m.box.left).toBeCloseTo(736, 0)
  expect(m.box.bottom - m.box.top).toBeCloseTo(98, 0)
  expect(m.radius).toBe('20px')
}

describe.skipIf(MODE !== 'dev')('compositor simple de escritorio', () => {
  const bin = prepareFakeBin()
  const folder = makeHomeFolder()
  let repo: string | undefined
  afterAll(() => {
    if (shots && Object.keys(record).length) writeFileSync(join(shots, 'medidas.json'), JSON.stringify(record, null, 2))
    bin.cleanup()
    folder.cleanup()
    if (repo) rmSync(repo, { recursive: true, force: true, maxRetries: 5 })
  })
  const app = useApp({ settings: { theme: 'dark' }, env: bin.env, localStorage: { 'firstSteps.collapsed': '1' } })

  async function size(width: number, height: number): Promise<void> {
    const { page, electronApp } = app()
    const win = await electronApp.browserWindow(page)
    await win.evaluate((w, s) => w.setContentSize(s.width, s.height), { width, height })
    await win.dispose()
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
    await page.waitForTimeout(300)
  }

  /** Las mismas comprobaciones en los tres modos: 736 × 98, crecer con el texto y volver, y caber en 304 px. */
  async function checkBox(name: string): Promise<void> {
    const { page } = app()
    for (const tone of ['dark', 'light'] as const) {
      await theme(page, tone)
      await composer(page).fill('')
      const m = await measure(page)
      await keep(page, `${name}-${tone === 'dark' ? 'oscuro' : 'claro'}`, m)
      expectReference(m)
      await expectPalette(page)
    }
    await theme(page, 'dark')
    await composer(page).fill('una línea más\n'.repeat(4) + 'fin')
    const taller = await measure(page)
    expect(taller.box.bottom - taller.box.top).toBeCloseTo(98 + 4 * 24, 0)
    await composer(page).fill('una línea más\n'.repeat(60))
    const cap = await composer(page).evaluate((ta) => ({ client: ta.clientHeight, scroll: ta.scrollHeight }))
    expect(cap.client).toBeLessThanOrEqual(320)
    expect(cap.scroll).toBeGreaterThan(cap.client)
    expect((await measure(page)).problems).toEqual([])
    await composer(page).fill('Resume los cambios de hoy')
    await narrow(page, true)
    const tight = await measure(page)
    await keep(page, `${name}-304px`, tight)
    expect(tight.problems).toEqual([])
    expect(tight.box.right - tight.box.left).toBeCloseTo(304, 0)
    await narrow(page, false)
    await composer(page).fill('')
  }

  it('Chat: medidas en inicio y conversación, aire con las sugerencias y foco del panel', async () => {
    const { page, fake } = app()
    await size(1280, 800)
    await gotoMode(page, 'Chat')
    await expectVisible(page.locator('.chat-home-idea').first(), 30_000)
    await tuneModels(page)
    await pickReasoner(page)
    await checkBox('chat-inicio')
    const gap = await page.evaluate(() => {
      const box = document.querySelector('.chat-home-scroll [data-composer-box]')!.getBoundingClientRect()
      const next = [...document.querySelectorAll('.chat-home-block')].map((b) => b.getBoundingClientRect()).filter((r) => r.height > 0 && r.top >= box.bottom - 1)
      return Math.min(...next.map((r) => r.top)) - box.bottom
    })
    record['chat-inicio-aire'] = gap
    expect(gap).toBeGreaterThanOrEqual(12)
    expect(gap).toBeLessThanOrEqual(16)

    await fake.script({ match: 'Hola', steps: [{ type: 'text', text: 'Hola, ¿en qué te ayudo?' }] })
    await composer(page).fill(`Hola ${'x'.repeat(4000)}`)
    await page.getByRole('button', { name: 'Enviar' }).click()
    await expectVisible(page.getByText('¿en qué te ayudo?'), 30_000)
    await expectVisible(page.locator('[data-composer-send]').last())
    await checkBox('chat-conversacion')
    const sid = await storeState<string>(page, 'useChat', 'activeSessionId')
    await tuneModels(page, sid, 40)
    await checkPanel(page)
    await tuneModels(page, sid, 80)
    await expectVisible(page.locator('[data-composer-row] [data-usage-meter]'))
    await narrow(page, true)
    const tight = await measure(page)
    await keep(page, 'chat-304px-poco-espacio', tight)
    expect(tight.problems).toEqual([])
    await narrow(page, false)

    await fake.script({ match: SLOW, steps: [{ type: 'delay', ms: 60_000 }] })
    await composer(page).fill(SLOW)
    await page.getByRole('button', { name: 'Enviar' }).click()
    await expectVisible(page.locator('[data-composer-stop]'), 15_000)
    const busy = await measure(page)
    await keep(page, 'chat-respondiendo', busy)
    expectReference(busy)
    await page.locator('[data-composer-stop]').click()
    await expectVisible(page.locator('[data-composer-send]').last(), 30_000)
  }, 180_000)

  it('Chat: «Comparar modelos» y volver a pulsar «+» nunca deja dos globos abiertos', async () => {
    const { page } = app()
    const plus = page.locator('main [data-composer-plus]:visible').last()
    const launcher = page.getByTestId('compare-launcher')
    await plus.click()
    await keep(page, 'chat-menu-mas')
    await page.getByRole('menuitem', { name: 'Comparar modelos…' }).click()
    await expectVisible(launcher)
    await plus.click()
    await expectVisible(page.getByTestId('composer-menu'))
    await launcher.waitFor({ state: 'detached' })
    await page.keyboard.press('Escape')
    await page.getByTestId('composer-menu').waitFor({ state: 'detached' })
  })

  it('Code: medidas, y con Planear + trabajando + borrador en cola + poco espacio nada se pisa en 304 px', async () => {
    const a = app()
    const { page, fake } = a
    repo = makeGitRepo('lazunox-e2e-compositor-')
    await openCodeProject(a, repo)
    await expectVisible(composer(page), 30_000)
    await tuneModels(page)
    await pickReasoner(page)
    await checkBox('code-inicio')

    await fake.script({ match: 'Lee el proyecto', steps: [{ type: 'text', text: 'Proyecto leído.' }] })
    await composer(page).fill(`Lee el proyecto ${'x'.repeat(4000)}`)
    await page.locator('main [data-composer-send]:visible').last().click()
    await expectVisible(page.getByText('Proyecto leído.'), 30_000)
    await page.locator('main [data-composer-stop]').waitFor({ state: 'detached', timeout: 30_000 })
    await checkBox('code-conversacion')
    const sid = await storeState<string>(page, 'useCode', 'activeSessionID')

    await fake.script({ match: SLOW, steps: [{ type: 'delay', ms: 90_000 }] })
    await composer(page).fill(SLOW)
    await page.locator('main [data-composer-send]:visible').last().click()
    await expectVisible(page.locator('main [data-composer-stop]'), 15_000)
    await keep(page, 'code-trabajando', await measure(page))
    await tuneModels(page, sid, 40)
    // Esc sale del panel y del menú sin detener la tarea.
    await checkPanel(page)
    await page.waitForTimeout(600)
    expect(await page.locator('main [data-composer-stop]').count()).toBe(1)

    await storeSet(page, 'useCode', { agent: 'plan' })
    await tuneModels(page, sid, 80)
    await composer(page).fill('y luego revisa las pruebas')
    await expectVisible(page.getByTestId('agent-chip'))
    await expectVisible(page.locator('main [data-composer-row] [data-usage-meter]'))
    const wide = await measure(page)
    await keep(page, 'code-planear-cola-poco-espacio', wide)
    expect(wide.problems).toEqual([])
    await narrow(page, true)
    const tight = await measure(page)
    await keep(page, 'code-304px-planear-cola-poco-espacio', tight)
    expect(tight.problems).toEqual([])
    // Todo sigue ahí: +, permiso, Planear, aro, modelo, esfuerzo, voz, detener y poner en cola.
    expect(tight.controls).toHaveLength(9)
    expect(await page.locator('main [data-model-picker]:visible').last().getAttribute('title')).toContain(LONG_NAME)
    await narrow(page, false)

    // Sin panel abierto, Esc detiene como siempre.
    await composer(page).fill('')
    await composer(page).press('Escape')
    await page.locator('main [data-composer-stop]').waitFor({ state: 'detached', timeout: 30_000 })
    await storeSet(page, 'useCode', { agent: 'build' })
  }, 180_000)

  it('Overdrive: sin carpeta el «+» recibe el foco; medidas en inicio y conversación', async () => {
    const a = app()
    const { page } = a
    await setMode(page, 'tasks')
    await expectVisible(composer(page), 30_000)
    const plus = page.locator('main [data-composer-plus]:visible').last()
    await plus.focus()
    await page.keyboard.press('Enter')
    expect(await focused(page)).toBe('attach')
    await page.keyboard.press('Escape')
    await page.getByTestId('composer-menu').waitFor({ state: 'detached' })
    expect(await focused(page)).toBe('+')

    const { fake } = await connectTasks(a, folder.path)
    await tuneModels(page)
    await pickReasoner(page)
    await checkBox('overdrive-inicio')
    await fake.script({ match: 'Ordena', steps: [{ type: 'text', text: 'Carpeta ordenada.' }] })
    await composer(page).fill(`Ordena la carpeta ${'x'.repeat(4000)}`)
    await page.locator('main [data-composer-send]:visible').last().click()
    await expectVisible(page.getByText('Carpeta ordenada.').first(), 30_000)
    await page.locator('main [data-composer-stop]').waitFor({ state: 'detached', timeout: 30_000 })
    await storeSet(page, 'useTasks', { panelOpen: false })
    await checkBox('overdrive-conversacion')
    const sid = await storeState<string>(page, 'useTasks', 'activeTaskId')
    await tuneModels(page, sid, 40)
    await checkPanel(page)
    await tuneModels(page, sid, 80)
    await narrow(page, true)
    const tight = await measure(page)
    await keep(page, 'overdrive-304px-poco-espacio', tight)
    expect(tight.problems).toEqual([])
    await narrow(page, false)
    await fake.script({ match: SLOW, steps: [{ type: 'delay', ms: 60_000 }] })
    await composer(page).fill(SLOW)
    await page.locator('main [data-composer-send]:visible').last().click()
    await expectVisible(page.locator('main [data-composer-stop]'), 15_000)
    const busy = await measure(page)
    await keep(page, 'overdrive-trabajando', busy)
    expect(busy.problems).toEqual([])
    await page.locator('main [data-composer-stop]').click()
    await page.locator('main [data-composer-stop]').waitFor({ state: 'detached', timeout: 30_000 })
  }, 180_000)

  it('la ventana mínima (820 × 560) no corta ni pisa nada en ningún modo', async () => {
    const { page } = app()
    await size(820, 560)
    for (const [mode, name] of [
      ['chat', 'chat'],
      ['code', 'code'],
      ['tasks', 'overdrive']
    ] as const) {
      await setMode(page, mode)
      await expectVisible(composer(page), 15_000)
      const m = await measure(page)
      await keep(page, `${name}-ventana-minima`, m)
      expect(m.problems).toEqual([])
    }
  })
})

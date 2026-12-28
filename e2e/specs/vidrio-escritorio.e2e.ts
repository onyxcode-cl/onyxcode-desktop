import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { useApp } from '../lib/harness'
import { expectVisible } from '../lib/wait'

const app = useApp({ settings: { sidebarGlass: 'glass', theme: 'dark' }, localStorage: { 'firstSteps.collapsed': '1' } })
const shots = process.env.LAZUNOX_UI_SHOTS

async function layout(width: number, height: number, zoom = 1): Promise<void> {
  const { page, electronApp } = app()
  const handle = await electronApp.browserWindow(page)
  try {
    await handle.evaluate(
      (win, size) => {
        win.setContentSize(size.width, size.height)
        win.webContents.setZoomFactor(size.zoom)
      },
      { width, height, zoom }
    )
  } finally {
    await handle.dispose()
  }
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  })
}

// El fondo de vidrio y los botones del sistema se componen fuera del renderer.
async function capture(name: string): Promise<void> {
  if (!shots) return
  const { page } = app()
  await page.mouse.move(1, 120)
  await page.evaluate(async () => {
    await document.fonts.ready
    const finite = document
      .getAnimations()
      .filter((a) => a.timeline === document.timeline && a.playState === 'running' && a.effect?.getComputedTiming().iterations === 1)
    await Promise.allSettled(finite.map((a) => a.finished))
  })
  await page.screenshot({ path: join(shots, name + '.png'), scale: 'css', omitBackground: true, animations: 'disabled' })
}

async function checkChrome(zoom = 1): Promise<void> {
  const { page } = app()
  const measure = () =>
    page.evaluate(async (factor) => {
      const platform = document.documentElement.dataset.platform
      const main = document.querySelector<HTMLElement>('[data-app-main]')!
      const rail = document.querySelector<HTMLElement>('[data-rail]')!.getBoundingClientRect()
      const right = parseFloat(getComputedStyle(main).getPropertyValue('--controls-inset'))
      const mac = platform === 'darwin'
      const win = platform === 'win32'
      const overlay = (
        navigator as Navigator & { windowControlsOverlay?: { getTitlebarAreaRect(): DOMRect } }
      ).windowControlsOverlay?.getTitlebarAreaRect()
      // Medida de Electron, independiente de la reserva de CSS que se está comprobando.
      const controlsStart = overlay?.width ? overlay.x + overlay.width : innerWidth - 138 / factor
      const controlsHeight = overlay?.height || 48 / factor
      // La caja de un botón puede cruzar la barra cuando se desplaza el chat aunque su
      // contenedor lo haya recortado. Solo se mide la parte visible en la ventana.
      const buttons = document.querySelectorAll<HTMLElement>('button, a, input, textarea, [role="button"]')
      const overlaps = await new Promise<string[]>((resolve) => {
        const observer = new IntersectionObserver((entries) => {
          observer.disconnect()
          resolve(
            entries
              .filter(({ target, intersectionRect: box }) => {
                if (!box.width || !box.height || !target.checkVisibility({ checkOpacity: true })) return false
                if (mac) return box.left < 78 / factor && box.top < 32 / factor
                return win && box.right > controlsStart && box.top < controlsHeight - 0.5
              })
              .map(({ target }) => target.getAttribute('aria-label') || target.textContent?.slice(0, 30) || target.tagName)
          )
        })
        buttons.forEach((el) => observer.observe(el))
      })
      const send = document.querySelector('[data-composer-send]')?.getBoundingClientRect()
      return {
        side: mac ? rail.width >= 78 / factor && right === 0 : win ? right > 0 && innerWidth - right <= controlsStart + 0.5 : right === 0,
        overlaps,
        fits:
          !!send &&
          send.right <= innerWidth &&
          send.left >= rail.right &&
          send.bottom <= innerHeight + 1 &&
          document.documentElement.scrollWidth <= innerWidth
      }
    }, zoom)
  await expect.poll(measure, { timeout: 5000 }).toEqual({ side: true, overlaps: [], fits: true })
}

async function theme(name: 'dark' | 'light'): Promise<void> {
  const { page } = app()
  if ((await page.locator('html').getAttribute('data-theme')) !== name) await page.getByRole('button', { name: 'Cambiar tema' }).click()
  await expectVisible(page.locator('html[data-theme="' + name + '"]'))
}

describe('vidrio de escritorio', () => {
  it('protege los controles nativos al cambiar el zoom, plegar la barra y abrir la lista flotante', async () => {
    const { page } = app()
    await expectVisible(page.locator('.chat-home-idea').first())
    await layout(1280, 800)
    await theme('dark')
    await checkChrome()
    await capture('inicio-oscuro')
    await theme('light')
    await capture('inicio-claro')
    await theme('dark')
    await layout(1050, 720, 0.75)
    await checkChrome(0.75)
    await layout(820, 560)
    await expectVisible(page.locator('[data-rail][data-collapsed]'))
    await checkChrome()
    await capture('compacto')
    await page.locator('[data-rail] [data-sidebar-toggle]').click()
    const list = page.locator('[data-list][data-floating]')
    await expectVisible(list)
    const rail = await page.locator('[data-rail]').boundingBox()
    expect((await list.boundingBox())!.x).toBeCloseTo(rail!.x + rail!.width, 0)
    await checkChrome()
    await list.locator('[data-sidebar-toggle]').click()
    await layout(820, 600, 1.25)
    await checkChrome(1.25)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    expect(
      await page
        .locator('.chat-home-gem,.chat-home-idea')
        .evaluateAll((els) => els.every((el) => getComputedStyle(el).animationName === 'none'))
    ).toBe(true)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  })

  it('permite leer una respuesta, localizar la copia de tabla y ajustar código sin ensanchar la ventana', async () => {
    const { page, fake } = app()
    await layout(1280, 800)
    await theme('dark')
    const prompt = 'Compara los tiempos de inicio y calcula cuánto mejoramos.'
    const text = [
      '## El inicio es un 35 % más rápido',
      'La app tarda **700 ms menos** en abrirse. La mayor diferencia se nota al cargar el historial.',
      '| Etapa | Antes | Ahora | Ahorro |\n| :--- | ---: | ---: | ---: |\n| Ventana | 800 ms | 600 ms | 200 ms |\n| Historial | 1.200 ms | 700 ms | 500 ms |',
      '### Cómo se calcula',
      '```ts\nconst mejora = (antes: number, ahora: number) => (1 - ahora / antes) * 100\n```'
    ].join('\n\n')
    await fake.script({ match: 'Compara los tiempos', title: 'Tiempos de inicio', steps: [{ type: 'text', text }] })
    await page.getByPlaceholder('Escribe un mensaje…').fill(prompt)
    await page.locator('[data-composer-send]').click()
    await expectVisible(page.getByRole('button', { name: 'Copiar tabla' }), 30000)
    const wrap = page.locator('.code-wrap-toggle')
    await expectVisible(wrap)
    await expectVisible(page.locator('[data-composer-send]'))
    await checkChrome()
    await capture('chat-oscuro')
    await theme('light')
    await capture('chat-claro')
    await layout(1000, 650, 0.75)
    await checkChrome(0.75)
    await layout(820, 600, 1.25)
    await checkChrome(1.25)
    await wrap.click()
    expect(await wrap.getAttribute('aria-pressed')).toBe('true')
    await expect.poll(() => page.locator('pre.code-wrapped').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  })

  it('conserva la zona nativa con texto grande y la barra sólida', async () => {
    const { page, electronApp } = app()
    await layout(1280, 800)
    const win = await electronApp.browserWindow(page)
    try {
      expect(await win.evaluate((w) => [w.isClosable(), w.isMinimizable(), w.isMaximizable()])).toEqual([true, true, true])
    } finally {
      await win.dispose()
    }
    await page.keyboard.press('ControlOrMeta+,')
    await expectVisible(page.locator('[data-settings-root]'))
    await page.getByRole('radio', { name: 'Grande', exact: true }).click()
    await expect.poll(() => page.evaluate(() => document.documentElement.style.fontSize)).toBe('110%')
    if (await page.locator('html[data-glass]').count()) {
      await page.getByRole('radio', { name: 'Sólida', exact: true }).click()
      await page.locator('html[data-glass]').waitFor({ state: 'detached' })
    }
    await page.locator('nav[aria-label="Modo"]').getByRole('button', { name: 'Chat', exact: true }).click()
    await expectVisible(page.locator('[data-composer-send]'))
    await layout(860, 600)
    await checkChrome()
    await layout(820, 560)
    await checkChrome()
    await layout(820, 560, 0.75)
    await checkChrome(0.75)
  })
})

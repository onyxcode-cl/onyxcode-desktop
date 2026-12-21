// Interfaz (19-12-2026, tarea 3): el panel derecho de Overdrive muestra «Video listo. Pulsa reproducir para verlo.» con el reproductor
// aparentemente vacío en las capturas del arnés. El video NO es parte del DOM de la ventana principal: lo pinta una vista nativa
// (`WebContentsView` con el esquema del visor) colocada sobre el hueco del panel, y una captura de la página no incluye las vistas
// nativas. Este spec lo mide donde está la verdad: en la vista del visor (elemento `<video>`: readyState, videoWidth, src, caja),
// en la geometría de la vista nativa (adjunta, visible, dentro de la ventana y sobre el hueco del panel) y en los PÍXELES que la vista
// pinta de verdad (`capturePage` de esa vista: no es un color liso). Se repite en Chat («Ver aquí») para comparar.
// Solo modo dev (motor falso y ganchos del renderer). MP4 real opcional: LAZUNOX_MP4_REAL=/ruta/al.mp4 (si no, el de e2e/fixtures).
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { ElectronApplication } from 'playwright-core'
import { useApp } from '../lib/harness'
import { MODE } from '../lib/launch'
import { connectTasks, gotoMode, makeHomeFolder, prepareFakeBin, scriptFor, waitIdle } from '../lib/lru'
import { storeState } from '../lib/stores'
import { expectVisible } from '../lib/wait'

const DEV = MODE === 'dev'
// Necesita un MP4 con imagen: `video-1s.mp4` es gris oscuro liso (RGB 33,33,33 en todos sus cuadros), así que su vista nunca
// pasa de ~0,6 % de píxeles claros por mucho que se pinte bien. `video-contenido-1s.mp4` (ffmpeg testsrc2, 320×480, 1 s) tiene
// barras de color desde el cuadro 0: la comprobación de píxeles mide de verdad si la vista pinta.
const FIXTURE = join(process.cwd(), 'e2e/fixtures/video-contenido-1s.mp4')
const REAL = process.env.LAZUNOX_MP4_REAL && existsSync(process.env.LAZUNOX_MP4_REAL) ? process.env.LAZUNOX_MP4_REAL : null
const SOURCE = REAL ?? FIXTURE
const SHOTS = process.env.CALIDAD_SHOTS_DIR

interface Report {
  video: null | {
    readyState: number
    videoWidth: number
    videoHeight: number
    duration: number
    paused: boolean
    muted: boolean
    controls: boolean
    error: string | null
    scheme: string
    rect: { x: number; y: number; width: number; height: number }
    poster: string
    preload: string
  }
  native: null | {
    bounds: { x: number; y: number; width: number; height: number }
    visible: boolean
    attached: boolean
    window: { width: number; height: number }
  }
  pixels: null | { width: number; height: number; distinctColors: number; nonDarkShare: number; colorShare: number }
}

/** Lo que el visor muestra de verdad: DOM de su vista, geometría nativa y píxeles pintados por esa vista. */
async function viewerReport(app: ElectronApplication): Promise<Report> {
  return app.evaluate(async ({ BrowserWindow, webContents }) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith('lazunox-viewer:'))
    const empty = { video: null, native: null, pixels: null }
    if (!wc) return empty
    const video = await wc.executeJavaScript(
      `(async () => {
        const v = document.querySelector('video')
        if (!v) return null
        const r = v.getBoundingClientRect()
        return {
          readyState: v.readyState, videoWidth: v.videoWidth, videoHeight: v.videoHeight, duration: v.duration, paused: v.paused,
          muted: v.muted, controls: v.controls, error: v.error ? String(v.error.code) : null,
          scheme: (v.currentSrc || v.src).split(':')[0], rect: { x: r.x, y: r.y, width: r.width, height: r.height },
          poster: v.poster, preload: v.preload
        }
      })()`,
      true
    )
    let native = null
    for (const win of BrowserWindow.getAllWindows()) {
      const view = win.contentView.children.find((c) => (c as unknown as { webContents?: unknown }).webContents === wc) as
        (Electron.View & { getVisible(): boolean }) | undefined
      if (!view) continue
      const [width, height] = win.getContentSize()
      native = { bounds: view.getBounds(), visible: view.getVisible(), attached: true, window: { width, height } }
    }
    let pixels = null
    try {
      const img = await wc.capturePage()
      const size = img.getSize()
      const bmp = img.toBitmap()
      const seen = new Set<number>()
      let bright = 0
      let colored = 0
      let total = 0
      for (let i = 0; i + 3 < bmp.length; i += 4 * 7) {
        const b = bmp[i]!
        const g = bmp[i + 1]!
        const r = bmp[i + 2]!
        seen.add(((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3))
        total++
        if (r + g + b > 120) bright++
        // Con color propio (no gris): el hueco vacío del <video> antes de componer su primer fotograma es gris liso (45,45,45),
        // que supera el umbral de brillo sin mostrar nada del video.
        if (Math.max(r, g, b) - Math.min(r, g, b) > 40) colored++
      }
      pixels = {
        width: size.width,
        height: size.height,
        distinctColors: seen.size,
        nonDarkShare: total ? bright / total : 0,
        colorShare: total ? colored / total : 0
      }
    } catch {
      pixels = null
    }
    return { video, native, pixels }
  })
}

async function waitVideo(app: ElectronApplication): Promise<Report> {
  let last: Report | null = null
  await expect
    .poll(
      async () => {
        last = await viewerReport(app)
        return !!last.video && last.video.readyState >= 2 && last.video.videoWidth > 0
      },
      { timeout: 30_000, message: 'el <video> del visor carga su primer fotograma' }
    )
    .toBe(true)
  return last as unknown as Report
}

/** Espera a que la vista PINTE el fotograma (no solo a que el medio cargue) y devuelve cuánto tardó desde que llamó. */
async function waitPainted(app: ElectronApplication): Promise<{ report: Report; ms: number }> {
  const t0 = Date.now()
  let last: Report = await viewerReport(app)
  while (Date.now() - t0 < 15_000 && !(last.pixels && last.pixels.nonDarkShare > 0.05 && last.pixels.colorShare > 0.05)) {
    await new Promise((r) => setTimeout(r, 250))
    last = await viewerReport(app)
  }
  return { report: last, ms: Date.now() - t0 }
}

/** Con CALIDAD_SHOTS_DIR guarda lo que la vista del visor pinta en el instante de la medida. */
async function saveView(app: ElectronApplication, name: string): Promise<void> {
  if (!SHOTS) return
  const png = await app.evaluate(async ({ webContents }) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith('lazunox-viewer:'))
    const img = await wc?.capturePage()
    return img ? img.toPNG().toString('base64') : ''
  })
  mkdirSync(SHOTS, { recursive: true })
  if (png) writeFileSync(join(SHOTS, name), Buffer.from(png, 'base64'))
}

function checkShown(r: Report, label: string): void {
  const v = r.video!
  expect(v.error, `${label}: sin error de medio`).toBeNull()
  expect(v.scheme, `${label}: src con esquema del visor`).toBe('lazunox-viewer')
  // El src (token de un solo uso) se resolvió: el motor del medio llegó a HAVE_ENOUGH_DATA con dimensiones reales.
  expect(v.readyState, `${label}: readyState`).toBeGreaterThanOrEqual(2)
  expect(v.videoWidth, `${label}: ancho del video`).toBeGreaterThan(0)
  expect(v.videoHeight, `${label}: alto del video`).toBeGreaterThan(0)
  expect(v.duration, `${label}: duración`).toBeGreaterThan(0.5)
  expect(v.controls, `${label}: controles`).toBe(true)
  expect(v.rect.width, `${label}: caja del <video> con ancho`).toBeGreaterThan(150)
  expect(v.rect.height, `${label}: caja del <video> con alto`).toBeGreaterThan(100)
  expect(r.native, `${label}: vista nativa adjunta a una ventana`).not.toBeNull()
  expect(r.native!.visible, `${label}: vista nativa visible`).toBe(true)
  const b = r.native!.bounds
  expect(b.width).toBeGreaterThan(150)
  expect(b.height).toBeGreaterThan(100)
  expect(b.x + b.width, `${label}: dentro de la ventana (ancho)`).toBeLessThanOrEqual(r.native!.window.width + 1)
  expect(b.y + b.height, `${label}: dentro de la ventana (alto)`).toBeLessThanOrEqual(r.native!.window.height + 1)
  expect(r.pixels, `${label}: captura de la vista`).not.toBeNull()
  // El primer fotograma del video no es un color liso: hay contenido pintado (no un reproductor vacío).
  expect(r.pixels!.nonDarkShare, `${label}: la vista pinta el fotograma (no queda un fondo oscuro vacío)`).toBeGreaterThan(0.05)
  expect(r.pixels!.colorShare, `${label}: la vista muestra el color del video (no el hueco gris del reproductor)`).toBeGreaterThan(0.05)
  expect(r.pixels!.distinctColors, `${label}: colores distintos en los píxeles de la vista`).toBeGreaterThan(8)
}

describe.skipIf(!DEV)('Visor de video: Overdrive y Chat', () => {
  const bin = prepareFakeBin()
  const folder = makeHomeFolder()
  afterAll(() => {
    bin.cleanup()
    folder.cleanup()
  })
  const app = useApp({ env: bin.env })
  const lines: string[] = []
  afterAll(() => console.log(lines.join('\n')))

  it('Overdrive: un MP4 entregado se abre solo en el panel derecho, carga, se ve y se reproduce', async () => {
    const a = app()
    const { page, electronApp } = a
    const { fake } = await connectTasks(a, folder.path)
    await fake.script({
      match: 'VIDEO',
      title: 'Video listo',
      steps: [
        { type: 'text', text: 'Preparo el video.' },
        { type: 'delay', ms: 5_000 },
        { type: 'text', text: ' Listo, ahí está el MP4.' }
      ]
    })
    await page
      .getByRole('button', { name: /^Nueva tarea/ })
      .first()
      .click()
    await page.getByPlaceholder('Describe la tarea que quieres delegar…').fill('VIDEO anima una frase')
    await page.getByRole('button', { name: 'Enviar' }).click()
    await page.getByText('Preparo el video.', { exact: false }).first().waitFor({ timeout: 30_000 })
    const id = (await storeState<string | null>(page, 'useTasks', 'activeTaskId')) as string
    // El archivo aparece en la carpeta durante el turno (como lo deja `video_render`).
    copyFileSync(SOURCE, join(folder.path, 'frase.mp4'))
    await waitIdle(page, id, 60_000)
    await expect
      .poll(async () => ((await storeState(page, 'useTasks', 'viewerRequest')) as { path?: string } | null)?.path ?? '', {
        timeout: 20_000
      })
      .toMatch(/frase\.mp4$/)
    await expectVisible(page.getByText('Video listo. Pulsa reproducir para verlo.'), 15_000)
    await waitVideo(electronApp)
    const { report, ms } = await waitPainted(electronApp)
    lines.push(`Overdrive pinta el fotograma ${ms} ms después de cargar el medio.`)
    await saveView(electronApp, 'overdrive-medida.png')
    lines.push(`Overdrive (${REAL ? 'MP4 real' : 'MP4 de prueba'}): ${JSON.stringify(report)}`)
    checkShown(report, 'Overdrive')
    // La vista nativa cubre el hueco del panel (el <div> anfitrión del renderer): misma caja ±2 px.
    const host = await page.evaluate(() => {
      const el = [...document.querySelectorAll('div')].find(
        (d) => /relative min-h-0 flex-1/.test(d.className) && d.previousElementSibling?.getAttribute('role') === 'status'
      )
      const r = el?.getBoundingClientRect()
      return r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null
    })
    expect(host, 'hueco del panel en el renderer').not.toBeNull()
    for (const k of ['x', 'y', 'width', 'height'] as const)
      expect(Math.abs(report.native!.bounds[k] - host![k]), `vista nativa vs hueco (${k})`).toBeLessThanOrEqual(2)
    // Reproduce de verdad: el tiempo avanza.
    await electronApp.evaluate(async ({ webContents }) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith('lazunox-viewer:'))
      await wc?.executeJavaScript("document.querySelector('video').play().then(() => true)", true)
    })
    await expect
      .poll(
        () =>
          electronApp.evaluate(({ webContents }) =>
            webContents
              .getAllWebContents()
              .find((w) => w.getURL().startsWith('lazunox-viewer:'))
              ?.executeJavaScript("document.querySelector('video').currentTime", true)
          ),
        { timeout: 15_000 }
      )
      .toBeGreaterThan(0.15)
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true })
      await page.screenshot({ path: join(SHOTS, 'overdrive-pagina.png') })
      const png = await electronApp.evaluate(async ({ webContents }) => {
        const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith('lazunox-viewer:'))
        const img = await wc?.capturePage()
        return img ? img.toPNG().toString('base64') : ''
      })
      if (png) writeFileSync(join(SHOTS, 'overdrive-vista-del-visor.png'), Buffer.from(png, 'base64'))
    }
  }, 150_000)

  it('Chat («Ver aquí»): mismas mediciones', async () => {
    const { page, electronApp, fake } = app()
    const userData = await electronApp.evaluate(({ app: a }) => a.getPath('userData'))
    const dir = join(userData, 'chat-workspace', 'videos', 'conversacion-medida')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'promo.mp4')
    copyFileSync(SOURCE, file)
    await scriptFor(fake, 'dame el video medido', `Listo: ${file}`)
    await gotoMode(page, 'Chat')
    await page.getByRole('button', { name: 'Nueva conversación' }).first().click()
    await page.getByPlaceholder('Escribe un mensaje…').fill('dame el video medido')
    await page.getByRole('button', { name: 'Enviar', exact: true }).click()
    await expectVisible(page.getByRole('button', { name: 'Ver aquí' }), 30_000)
    await page.getByRole('button', { name: 'Ver aquí' }).click()
    await waitVideo(electronApp)
    const { report, ms } = await waitPainted(electronApp)
    lines.push(`Chat pinta el fotograma ${ms} ms después de cargar el medio.`)
    await saveView(electronApp, 'chat-medida.png')
    lines.push(`Chat (${REAL ? 'MP4 real' : 'MP4 de prueba'}): ${JSON.stringify(report)}`)
    checkShown(report, 'Chat')
    if (SHOTS) {
      await page.screenshot({ path: join(SHOTS, 'chat-pagina.png') })
      const png = await electronApp.evaluate(async ({ webContents }) => {
        const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith('lazunox-viewer:'))
        const img = await wc?.capturePage()
        return img ? img.toPNG().toString('base64') : ''
      })
      if (png) writeFileSync(join(SHOTS, 'chat-vista-del-visor.png'), Buffer.from(png, 'base64'))
    }
  }, 90_000)
})

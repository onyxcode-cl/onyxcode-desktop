// Navegador integrado: una captura no cambia la página ni adónde caen los clics, y la de un elemento muestra ese elemento aunque
// esté fuera de la vista (F8-B591). Páginas locales; se mira el efecto (píxeles, ancho y quién recibe el clic), no el mensaje.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { useApp } from '../lib/harness'
import { MODE } from '../lib/launch'
import {
  fakeOutsideUserData,
  makeTasksDir,
  prepareCodeBrowser,
  servePages,
  waitUserIdle,
  type BrowserMcp,
  type PageServer
} from '../lib/lotes'

const PAGE = `<!doctype html><meta charset="utf-8"><title>inicio</title>
<style>body{margin:0;height:6000px;background:rgb(0,0,255)}button{position:absolute;width:160px;height:60px}#izq{left:40px;top:120px}#der{left:1060px;top:120px}
#lejos{left:100px;top:3000px;width:200px;height:80px;border:0;background:linear-gradient(90deg,rgb(255,0,0) 50%,rgb(0,255,0) 50%)}
@media(max-width:900px){#lejos{background:rgb(255,255,0)}}</style>
<button id="izq">Izquierdo</button><button id="der">Derecho</button><button id="lejos" aria-label="Lejos"></button>
<script>addEventListener('click',e=>document.title='clic:'+(e.target.id||e.target.localName))</script>`

const fakeBin = fakeOutsideUserData()
afterAll(() => fakeBin.dispose())

describe.skipIf(MODE !== 'dev')('Navegador integrado: capturas', () => {
  const app = useApp({ env: { OPENCODE_BIN: fakeBin.bin } })
  let site: PageServer
  let mcp: BrowserMcp
  let sessionId: string
  let project: ReturnType<typeof makeTasksDir>
  beforeAll(async () => {
    project = makeTasksDir()
    site = await servePages({ '/': PAGE })
  })
  afterAll(async () => {
    await site?.close()
    project?.dispose()
  })

  const inPage = <T>(code: string): Promise<T> =>
    app().electronApp.evaluate(
      ({ webContents }, [origin, c]) =>
        webContents
          .getAllWebContents()
          .find((x) => x.getURL().startsWith(origin))!
          .executeJavaScript(c),
      [site.origin, code] as const
    ) as Promise<T>
  const look = (): Promise<{ w: number; y: number }> => inPage('({ w: innerWidth, y: scrollY })')
  const uid = async (name: string): Promise<string> => {
    const { text } = await mcp.call(sessionId, 'take_snapshot')
    const found = /uid=(s\d+_\d+)/.exec(text.split('\n').find((l) => l.includes(`"${name}"`)) ?? '')
    expect(found, text).toBeTruthy()
    return found![1]
  }
  /** Tamaño y color (rojo, verde, azul) en puntos de la imagen, dados como fracción de su ancho y alto. */
  const shot = async (args: { uid?: string }, points: [number, number][]): Promise<{ size: number[]; colors: string[] }> => {
    const r = await mcp.call(sessionId, 'take_screenshot', args)
    expect(r.isError, r.text).toBe(false)
    const data = (r.raw as { content: { type: string; data?: string }[] }).content.find((c) => c.type === 'image')!.data!
    return app().electronApp.evaluate(
      ({ nativeImage }, [d, at]) => {
        const image = nativeImage.createFromBuffer(Buffer.from(d, 'base64'))
        const { width, height } = image.getSize()
        const px = image.toBitmap() // BGRA
        const color = ([fx, fy]: [number, number]): string => {
          const o = (Math.floor(fy * height) * width + Math.floor(fx * width)) * 4
          const [b, g, r2] = [px[o], px[o + 1], px[o + 2]]
          return r2 > 180 && g < 90 && b < 90
            ? 'rojo'
            : g > 180 && r2 < 90 && b < 110
              ? 'verde'
              : b > 180 && r2 < 90 && g < 90
                ? 'azul'
                : `${r2},${g},${b}`
        }
        return { size: [width, height], colors: at.map(color) }
      },
      [data, points] as [string, [number, number][]]
    )
  }

  it('preparación', async () => {
    const a = app()
    ;({ mcp, sessionId } = await prepareCodeBrowser(a, project.dir))
    await mcp.initialize()
    await waitUserIdle(a.page, project.dir)
    const opening = mcp.call(sessionId, 'new_page', { url: `${site.origin}/` })
    const allow = a.page.getByRole('group', { name: 'Aprobación del navegador' }).getByRole('button', { name: 'Permitir en esta tarea' })
    await allow.waitFor({ timeout: 30_000 })
    await expect.poll(() => allow.isEnabled(), { timeout: 5_000 }).toBe(true)
    await allow.click()
    expect((await opening).isError).toBe(false)
    await expect.poll(async () => (await look()).w).toBe(1280)
  })

  it.each([['entera'], ['de un elemento']])('tras la captura %s la página sigue en 1280 px y cada botón recibe su clic', async (kind) => {
    await inPage('scrollTo(0, 0)')
    await shot(kind === 'entera' ? {} : { uid: await uid('Izquierdo') }, [])
    await waitUserIdle(app().page, project.dir)
    const got: unknown[] = [(await look()).w]
    for (const name of ['Derecho', 'Izquierdo']) {
      await inPage(`document.title = 'nada'`)
      const r = await mcp.call(sessionId, 'click', { uid: await uid(name) })
      got.push([name, r.isError, await inPage('document.title')])
    }
    expect(got).toEqual([1280, ['Derecho', false, 'clic:der'], ['Izquierdo', false, 'clic:izq']])
  })

  it.each([
    ['dentro de la vista', 2700],
    ['por debajo', 0],
    ['cortado por arriba', 3040],
    ['por encima', 5000]
  ])('la captura de un elemento %s lo muestra entero y no mueve la página', async (_n, y) => {
    await inPage(`scrollTo(0, ${y})`)
    const before = await look()
    const got = await shot({ uid: await uid('Lejos') }, [
      [0.2, 0.15],
      [0.2, 0.85],
      [0.8, 0.15],
      [0.8, 0.85]
    ])
    expect(got.colors).toEqual(['rojo', 'rojo', 'verde', 'verde'])
    expect(await look()).toEqual(before)
  })
})

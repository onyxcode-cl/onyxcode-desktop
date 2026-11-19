import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

/** GSAP real, eventos suprimidos y búsquedas desordenadas. Compara estado, no cachés de rasterización SVG de Chrome. */
export async function piecesState(paths, profile, library, fixtures) {
  const require = createRequire(join(paths.hyperframes, 'package.json'))
  const puppeteer = require('puppeteer-core')
  const gsap = await readFile(require.resolve('gsap/dist/gsap.min.js'), 'utf8')
  const pieces = await readFile(library, 'utf8')
  const browser = await puppeteer.launch({ executablePath: paths.chrome, headless: true, pipe: true, userDataDir: profile,
    args: ['--disable-background-networking', ...(process.platform === 'darwin' ? ['--single-process', '--no-sandbox', '--disable-gpu-compositing'] : [])],
    defaultViewport: { width: 1080, height: 1920 }, timeout: 30000 })
  const result = {}
  try {
    const page = await browser.newPage()
    await page.setRequestInterception(true)
    page.on('request', (request) => void request.abort())
    for (const [name, original] of fixtures) {
      const html = original.replace('<script src="assets/vendor/gsap.min.js"></script>', () => '<script>' + gsap + '</script>')
        .replace('<script src="assets/vendor/lazunox-piezas.js"></script>', () => '<script>' + pieces + '</script>')
      await page.goto('about:blank')
      await page.setContent(html, { waitUntil: 'load' })
      const snapshots = []
      for (const t of [0, 2, 4, 2, 0, 2]) snapshots.push(await page.evaluate((t) => {
        window.gsap.ticker.sleep()
        window.__timelines.main.seek(t, true)
        return [...document.querySelectorAll('#main, #main *')].map((el) => {
          const style = getComputedStyle(el), r = el.getBoundingClientRect()
          return [el.tagName, el.children.length ? '' : el.textContent, r.x, r.y, r.width, r.height,
            ...['transform', 'opacity', 'filter', 'clipPath', 'backgroundColor', 'borderRadius', 'fill'].map((key) => style[key])]
        })
      }, t))
      for (const [a, b] of [[0, 4], [1, 3], [1, 5]]) if (JSON.stringify(snapshots[a]) !== JSON.stringify(snapshots[b])) {
        const index = snapshots[a].findIndex((v, i) => JSON.stringify(v) !== JSON.stringify(snapshots[b][i]));
        throw Error('Estado GSAP no determinista: ' + name + ' ' + JSON.stringify({a, b, index, antes:snapshots[a][index], despues:snapshots[b][index]}))
      }
      result[name] = { estadoIdentico: true, eventosSuprimidos: true, tiempos: [0, 2, 4, 2, 0, 2] }
    }
    await page.close()
    return result
  } finally { await browser.close() }
}

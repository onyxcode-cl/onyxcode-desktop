/** Trusted adapter for the pinned HyperFrames timeline engine. No CLI, project config, plugins or network downloads. */
import childProcess from 'node:child_process'
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { readFile, writeFile, lstat, rename, readdir } from 'node:fs/promises'
import { join, resolve, sep, extname } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { vendorAsset } from './vendor-assets.mjs'
import { randomBytes } from 'node:crypto'
import { FONT_NAMES, embeddedFonts, reviewWarnings, seriousWarning, audioFilter, boundedResponse } from './offline-tools.mjs'
import { once } from 'node:events'
import { refineLayout } from './auto-layout.mjs'
import { refineRhythm } from './auto-rhythm.mjs'
import { refineFields } from './auto-fields.mjs'
import { focusQuietPanels } from './auto-focus.mjs'
import { adoptTimeline, scriptHint, repairHiddenFroms, hiddenTextContainers, explainHidden, stackedScenes, faintText, syncCssAnimations, disableCssTransitions, timelineFindings, timelineOverrun, unpaintedTargets } from './auto-timeline.mjs'
import { previewAtEnd, applyFrameClock, conflictingIds, inspectFrame, colorVariation, needsSmallerFrames, measureMotion, layoutHint, transitionSamples, encodedEmptyFrames, sparseDesignNote, averageColor, emptyBands, textSamples, textSample, smallTextFindings, crossingTextFindings, crossedByLineFindings, contrastTimes, toggleTextInk, paleTextFindings, textOnlyNote, designSample, readableText } from './inspect-frame.mjs'

const job = JSON.parse(process.argv[2])
const { work, paths, width, height } = job
const children = new Set()
const ownedPids = []
const originalSpawn = childProcess.spawn.bind(childProcess)
// Puppeteer otherwise detaches Chrome into a separate process group. All descendants belong to MAIN's render group.
childProcess.spawn = (file, args, options = {}) => {
  if (![paths.chrome, paths.ffmpeg, paths.ffprobe].includes(file)) throw Error('Unexpected render executable')
  const child = originalSpawn(file, args, { ...options, detached: false, windowsHide: true })
  children.add(child)
  if (child.pid) ownedPids.push(child.pid)
  child.once('close', () => children.delete(child))
  return child
}
let browser, server
const cleanup = async () => {
  await browser?.close().catch(() => {})
  for (const child of children) { try { child.kill('SIGKILL') } catch {} }
  server?.closeAllConnections()
  await new Promise((done) => server ? server.close(done) : done())
}
let closing = false
const stop = () => {
  if (closing) return
  closing = true
  // Main disappearing must also end the render. On POSIX kill this worker's OWN group.
  if (process.platform !== 'win32') { try { process.kill(-process.pid, 'SIGKILL') } catch {} }
  if (process.platform === 'win32') {
    originalSpawn(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(process.pid), '/T', '/F'], { windowsHide: true })
  }
  void cleanup().finally(() => process.exit(1))
}
process.stdin.resume()
process.stdin.on('end', stop)
process.on('SIGTERM', stop)
process.on('SIGINT', stop)

class RenderFailure extends Error {
  constructor(code, data = {}) { super(code); this.code = code; this.data = data }
}
async function run(file, args, raw = false, limit = 65536) {
  const child = childProcess.spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  const chunks = []; let size = 0, error = ''
  child.stdout.on('data', (b) => { size += b.length; if (size > limit) child.kill('SIGKILL'); else chunks.push(b) })
  child.stderr.on('data', (b) => { error = (error + b).slice(-4096) })
  const code = await new Promise((done, reject) => { child.once('error', reject); child.once('close', done) })
  if (code !== 0) throw Error(error || 'Video process failed')
  const bytes = Buffer.concat(chunks)
  return raw ? bytes : bytes.toString('utf8')
}
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.gif': 'image/gif', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.mp4': 'video/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.webm': 'video/webm' }
async function main() {
  const modules = join(paths.hyperframes, 'node_modules')
  const require = createRequire(join(paths.hyperframes, 'package.json'))
  const puppeteer = (await import(pathToFileURL(require.resolve('puppeteer-core')).href)).default
  // These exports belong to HyperFrames 0.9.64 (the installer verifies the pinned package/lock).
  const { seekCompositionTimeline } = await import(pathToFileURL(join(modules, 'hyperframes/dist/chunk-ASML5H5V.js')).href)
  const dist = join(modules, 'hyperframes/dist')
  const { EMBEDDED_FONT_DATA } = await import(pathToFileURL(join(dist, 'chunk-FI4I7CME.js')).href)
  const secret = randomBytes(24).toString('hex')
  const prefix = `/${secret}/`
  const inputRoot = resolve(work, 'input')
  let origin, fonts, insertedStyle
  server = createServer(async (req, res) => {
    try {
      if (req.headers.host !== new URL(origin).host || !['GET', 'HEAD'].includes(req.method) || !req.url.startsWith(prefix)) { res.writeHead(404).end(); return }
      const url = new URL(req.url, origin)
      const rel = decodeURIComponent(url.pathname.slice(prefix.length))
      if (rel.includes('\\') || rel.includes('\0')) throw Error('path')
      let file = resolve(inputRoot, rel)
      if (!file.startsWith(inputRoot + sep)) throw Error('path')
      // Only the two bundled libraries; no arbitrary node_modules or resource paths.
      file = vendorAsset(rel, modules, fileURLToPath(new URL('.', import.meta.url))) ?? file
      const font = rel.startsWith('_lzx/fonts/') ? fonts.files.get(rel.slice('_lzx/fonts/'.length)) : undefined
      const st = font ? { isFile: () => true, isSymbolicLink: () => false, size: font.length } : await lstat(file)
      if (!st.isFile() || st.isSymbolicLink() || st.size > (/\.(mp3|m4a|wav|aac|ogg)$/i.test(file) ? 50 : 32) * 1024 * 1024) throw Error('file')
      let data = font ?? await readFile(file)
      // Solo añade las fuentes fijadas al documento raíz; el runtime monta escenas en el mismo DOM.
      if (rel === 'composition/index.html') {
        const html = data.toString('utf8'), style = `<style>${fonts.css.replace(/[\r\n]+/g, ' ')}</style>`
        const head = /<head(?:\s[^>]*)?>/i.exec(html)
        const offset = head ? head.index + head[0].length : 0
        const before = html.slice(0, offset)
        const lines = before.split(/\r\n?|\n/)
        insertedStyle = { line: lines.length, column: lines.at(-1).length + 1, size: style.length }
        data = Buffer.from(before + style + html.slice(offset))
      }
      res.setHeader('Content-Type', (font ? 'font/woff2' : mime[extname(file)]) ?? 'application/octet-stream')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('Content-Security-Policy', `default-src 'none'; script-src ${origin} 'unsafe-inline'; style-src ${origin} 'unsafe-inline'; img-src ${origin} data:; font-src ${origin} data:; media-src ${origin} data:; connect-src ${origin}; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox allow-scripts allow-same-origin`)
      res.end(req.method === 'HEAD' ? undefined : data)
    } catch { if (!res.headersSent) res.writeHead(404); res.end() }
  })
  await new Promise((done, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', done) })
  origin = `http://127.0.0.1:${server.address().port}`
  fonts = embeddedFonts(EMBEDDED_FONT_DATA, `${origin}${prefix}_lzx/fonts/`)
  const args = [
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run',
    '--disable-quic', '--disable-extensions', '--disable-breakpad', '--disable-crash-reporter',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--proxy-server=http://127.0.0.1:9', `--proxy-bypass-list=<-loopback>;127.0.0.1:${server.address().port}`,
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    // Sin ventana no hay pantalla que esperar: cada captura aguardaba el refresco de 60 Hz. Los cuadros salen de `seek`, no del reloj.
    '--disable-frame-rate-limit'
  ]
  // Seatbelt supplies the OS boundary on macOS. One process avoids LaunchServices/mach services outside that boundary.
  if (process.platform === 'darwin') args.push('--single-process', '--no-sandbox', '--disable-gpu-compositing')
  browser = await puppeteer.launch({ executablePath: paths.chrome, headless: true, pipe: true, userDataDir: join(work, 'profile'), args, defaultViewport: { width, height }, protocolTimeout: 30000, timeout: 30000 })
  const page = await browser.newPage()
  let firstConsoleError = ''
  const recordError = (text) => { if (!firstConsoleError) firstConsoleError = String(text).replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 240) }
  // Corrección concreta para el primer error (método inexistente, alcance, selector nulo, sintaxis).
  const hint = async (text) => {
    if (!text) return {}
    const pista = await page.evaluate(scriptHint, String(text).slice(0, 300)).catch(() => undefined)
    return typeof pista === 'string' && pista ? { pista: pista.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 400) } : {}
  }
  page.on('pageerror', (error) => recordError(error.message))
  page.on('console', (message) => { if (message.type() === 'error') recordError(message.text()) })
  // GSAP avisa con console.warn de selectores sin elemento y propiedades inválidas: causas frecuentes de un plano vacío.
  const gsapWarnings = []
  page.on('console', (message) => {
    const text = String(message.text()).replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 160)
    if (message.type() === 'warn' && /^(?:GSAP|Invalid property)/.test(text) && gsapWarnings.length < 3 && !gsapWarnings.includes(text)) gsapWarnings.push(text)
  })
  await page.setBypassServiceWorker(true)
  await page.setRequestInterception(true)
  page.on('request', (req) => {
    const u = new URL(req.url())
    const allowed = (u.protocol === 'data:' && ['image', 'font', 'media'].includes(req.resourceType())) || (u.origin === origin && u.pathname.startsWith(prefix) && ['GET', 'HEAD'].includes(req.method()))
    void (allowed ? req.continue() : req.abort('blockedbyclient')).catch(() => {})
  })
  browser.on('targetcreated', (target) => { if (target.type() === 'page') void target.page().then((p) => p?.close()).catch(() => {}) })
  page.on('dialog', (dialog) => void dialog.dismiss())
  await page.evaluateOnNewDocument('self.__name = self.__name || ((fn) => fn); window.__timelines = {};')
  // Los errores de sintaxis de un script inline pueden llegar sin stack a Puppeteer.
  // Conserva la ubicación en el HTML, sin devolver URLs del servidor ni fragmentos de la fuente.
  await page.evaluateOnNewDocument(() => {
    window.addEventListener('error', (event) => {
      if (!event.isTrusted || event.filename !== location.href || !(event.lineno > 0)) return
      const error = { line: event.lineno, column: event.colno, message: event.message.slice(0, 240) }
      if (!window.__lzxScriptError) window.__lzxScriptError = error
      // Un segundo error distinto (por ejemplo dentro de DOMContentLoaded) se corrige en la misma ronda.
      else if (!window.__lzxNextError && error.message !== window.__lzxScriptError.message) window.__lzxNextError = error
    })
  })
  await page.evaluateOnNewDocument(await readFile(join(modules, 'hyperframes/dist/hyperframe.runtime.iife.js'), 'utf8'))
  // A nesting level preserves the common ../node_modules/gsap URL while all project files remain at the same relative location.
  await page.goto(`${origin}${prefix}composition/index.html`, { waitUntil: 'load', timeout: 15000 })
  await page.addStyleTag({ content: fonts.css })
  // Una timeline sin registrar como main, registrada con el id de la composición o sin pausar
  // produce los mismos cuadros: el render salta a cada instante. Se adopta antes del contrato.
  const adoption = await page.evaluate(adoptTimeline).catch(() => null)
  // Check the author's contract before waiting on runtime readiness: missing markup is not a sandbox failure.
  const metadata = await page.evaluate(() => {
    const el = document.querySelector('[data-composition-id]')
    const tl = window.__timelines?.main
    return { composition: !!el, width: Number(el?.getAttribute('data-width')), height: Number(el?.getAttribute('data-height')), duration: Number(el?.getAttribute('data-duration')), timeline: !!tl && typeof tl.seek === 'function' && typeof tl.paused === 'function' && tl.paused() }
  })
  if (!metadata.composition) throw new RenderFailure('falta_composicion')
  if (metadata.width !== width || metadata.height !== height) throw new RenderFailure('formato_no_coincide', { width: metadata.width, height: metadata.height })
  if (!Number.isFinite(metadata.duration) || metadata.duration <= 0 || metadata.duration > 120) throw new RenderFailure('duracion_invalida')
  if (job.seconds !== undefined && Math.abs(metadata.duration - job.seconds) > 1 / 30) throw new RenderFailure('duracion_no_coincide', { duration: metadata.duration })
  if (job.seconds === undefined) job.times = previewAtEnd(job.times, metadata.duration)
  if (job.times.some((t) => t >= metadata.duration)) throw new RenderFailure('tiempo_fuera', { time: job.times.find((t) => t >= metadata.duration), duration: metadata.duration })
  if (job.planEnd > metadata.duration) throw new RenderFailure('tiempo_fuera', { time: job.planEnd, duration: metadata.duration })
  const repeated = await page.evaluate(conflictingIds)
  const idWarning = repeated.length ? `ID repetido (${repeated.join(', ')}). Usa identificadores únicos y actualiza los selectores y referencias SVG.` : ''
  // El revisor oficial busca la raíz dentro de <body>: en <html> o <body> la anima igual, pero informa root_missing_* sin decir por qué.
  const rootOnDocument = await page.evaluate(() => { const el = document.querySelector('[data-composition-id]'); return el === document.documentElement || el === document.body }).catch(() => false)
  if (!metadata.timeline) {
    const location = await page.evaluate((style) => {
      const error = window.__lzxScriptError
      if (!Number.isSafeInteger(error?.line) || error.line <= 0 || !Number.isSafeInteger(error.column) || error.column < 0 || typeof error.message !== 'string') return
      const column = style?.line === error.line && error.column >= style.column + style.size ? error.column - style.size : error.column
      return `index.html, línea ${error.line}, columna ${column}. ${error.message}`.slice(0, 240)
    }, insertedStyle)
    const detail = (typeof location === 'string' && location) || firstConsoleError
    const first = await hint(detail)
    const next = await page.evaluate(() => {
      const e = window.__lzxNextError
      return Number.isSafeInteger(e?.line) && typeof e.message === 'string' ? { line: e.line, message: e.message.slice(0, 160) } : undefined
    }).catch(() => undefined)
    const second = next ? await hint(next.message) : {}
    const pista = [first.pista, next && `Después falla la línea ${next.line}: ${next.message}${second.pista ? ` → ${second.pista}` : ''}`].filter(Boolean).join(' ')
    throw new RenderFailure(detail ? 'no_inicializa' : 'falta_timeline', { console: [idWarning, detail].filter(Boolean).join(' '), ...(pista && { pista }) })
  }
  try {
    await page.waitForFunction(() => window.__renderReady === true || typeof window.__hfStartupError === 'string', { timeout: 15000 })
  } catch {
    // Si el runtime no aceptó la timeline adoptada, la corrección es registrarla con su nombre.
    const adopted = adoption?.adoptada ? { pista: 'Usa data-composition-id="main" y registra la timeline al final del script con window.__timelines={main:tl}.' } : {}
    throw new RenderFailure('no_inicializa', { console: firstConsoleError, ...adopted, ...await hint(firstConsoleError) })
  }
  const startupError = await page.evaluate(() => window.__hfStartupError)
  if (startupError) throw new RenderFailure('no_inicializa', { console: firstConsoleError || String(startupError).slice(0, 240), ...await hint(firstConsoleError || String(startupError)) })
  await page.evaluate(async () => { await document.fonts.ready; await Promise.all(Array.from(document.images, (img) => img.decode().catch(() => {}))) })
  const fontProof = await page.evaluate(async (families) => Promise.all(families.map(async (name) => {
    const faces = await document.fonts.load(`400 32px "${name}"`, 'Aa ñ')
    return faces.length > 0 && faces.every((face) => face.status === 'loaded')
  })), FONT_NAMES)
  if (!fontProof.every(Boolean)) throw Error('No se cargaron las fuentes incluidas sin conexión.')
  const clock = await page.evaluate(() => ({
    js: typeof window.lazunoxFrame !== 'undefined',
    css: document.querySelector('[data-composition-id]')?.getAttribute('data-lazunox-clock') === 'css'
  }))
  const animated = clock.js || clock.css
  // Sin data-lazunox-clock, las @keyframes siguen al reloj del navegador: se atan al tiempo del video.
  let cssSynced = clock.css ? 0 : await page.evaluate(syncCssAnimations, 0).catch(() => 0)
  if (!Number.isSafeInteger(cssSynced) || cssSynced < 0) cssSynced = 0
  let transitions = await page.evaluate(disableCssTransitions).catch(() => 0)
  if (!Number.isSafeInteger(transitions) || transitions < 0) transitions = 0
  const seek = async (time) => {
    await seekCompositionTimeline(page, time, { fallbackToBridgeAndTimelines: true, exactTime: true, animationFrameSettle: 'none', waitForFontsMs: 0 })
    if (cssSynced) await page.evaluate(syncCssAnimations, time)
    if (animated) {
      try {
        await page.evaluate(applyFrameClock, { time, ...clock })
      } catch (error) {
        throw new RenderFailure('no_inicializa', { time, console: `Animación a ${time.toFixed(3)} s: ${error.message}`.slice(0, 240) })
      }
    }
  }
  const images = []
  await page.setViewport({ width, height, deviceScaleFactor: 0.5 })
  // La misma preparación precede a las mediciones, la hoja y el MP4. No escribe en el proyecto.
  let repaired = []
  const prepare = async () => {
    const enabled = await page.evaluate(() => document.querySelector('[data-composition-id]')?.dataset.lazunoxRefine !== 'off')
    if (!enabled) return
    // Corrección, no estilo: una entrada from() de 0 a 0 nunca muestra nada. Antes de los refinamientos.
    const names = await page.evaluate(repairHiddenFroms).catch(() => [])
    repaired = Array.isArray(names) ? names.filter((n) => typeof n === 'string').slice(0, 8) : []
    if (animated || !job.refinement) return repaired.length ? { entradas: 0, listas: 0, campos: 0, selectores: 0, encuadres: 0, entradasNulas: repaired.length } : undefined
    const fields = await page.evaluate(refineFields, job.refinement.hidePicker)
    const layout = await page.evaluate(refineLayout)
    // main decide el ritmo por la intención del pedido y reutiliza en el MP4 el de la vista previa: no depende del audio de esta llamada.
    const rhythm = job.refinement.rhythm ? await page.evaluate(refineRhythm) : undefined
    // La página es contenido no confiable. Solo pasan contadores acotados al informe.
    const count = (n) => Number.isSafeInteger(n) && n > 0 && n <= 2000 ? n : 0
    return { encuadres: count(layout), entradas: count(rhythm?.entradas), listas: count(rhythm?.listas), campos: count(fields?.campos), selectores: count(fields?.selectores), ...(repaired.length && { entradasNulas: repaired.length }) }
  }
  const ajustes = await prepare()
  // Final de cada fase; solo sale del worker si main está midiendo.
  const fases = { navegador: Date.now() }
  const findings = [], cobertura = []
  if (idWarning) findings.push({ message: idWarning })
  if (rootOnDocument === true) findings.push({ code: 'raiz-en-documento', message: 'Causa de root_missing_composition_id y root_missing_dimensions: data-composition-id está en <html> o <body>. Muévelo, con data-start, data-duration, data-fps, data-width y data-height, a un <div id="root"> dentro de <body> que envuelva todas las escenas.' })
  let oficial = false, hojaOficial = false
  let audit
  try {
    const { createPageDriver } = await import(pathToFileURL(join(dist, 'chunk-2PIQTMWA.js')).href)
    audit = createPageDriver(page)
    await audit.initialize(false)
    oficial = true
  } catch {
    findings.push({ message: 'No se pudo cargar el auditor oficial; se conserva la revisión propia.' })
  }
  // Lint puro por HTML: el lintProject completo sigue src del autor en Node (no seguro en Windows).
  try {
    const { lintHyperframeHtml } = await import(pathToFileURL(join(dist, 'chunk-NDXUDTLF.js')).href)
    const walkHtml = async (dir) => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const file = join(dir, entry.name)
        if (entry.isDirectory()) await walkHtml(file)
        else if (entry.name.endsWith('.html')) {
          const rel = file.slice(join(inputRoot, 'composition').length + 1)
          const lint = await lintHyperframeHtml(await readFile(file, 'utf8'), { isSubComposition: rel !== 'index.html' })
          for (const issue of (lint.findings ?? []).slice(0, 40)) findings.push({ code: issue.rule ?? issue.code, selector: rel, message: `Revisión oficial (${issue.rule ?? issue.code}): ${issue.message}` })
        }
      }
    }
    await walkHtml(join(inputRoot, 'composition'))
  } catch { findings.push({ message: 'No se pudo completar el lint oficial sin conexión.' }) }
  const sheetFrames = []
  const sceneTimes = await page.evaluate(transitionSamples)
  const checkTimes = [...new Set([...job.times, ...Array.from({ length: Math.ceil(metadata.duration * 4) }, (_, i) => i / 4), ...sceneTimes.filter((t) => t < metadata.duration), ...Array.from({ length: 8 }, (_, i) => metadata.duration * (i + 1) / 9)])].sort((a, b) => a - b)
  const coverageTimes = new Set([...job.times, ...checkTimes.filter((_, i) => i % Math.max(1, Math.ceil(checkTimes.length / 256)) === 0)])
  const sheetTimes = new Set(checkTimes.length <= 24 ? checkTimes : [...job.times, ...Array.from({ length: 24 - job.times.length }, (_, i) => checkTimes[Math.round(i * (checkTimes.length - 1) / (23 - job.times.length))])])
  // Una segunda medición sólo si se aplicó un acercamiento. El informe y el control
  // de cuadros corresponden siempre a la composición que finalmente se codifica.
  const sampleMotion = async () => {
    for (let i = 0; i <= Math.ceil(metadata.duration * 4); i++) {
      await seek(Math.min(i / 4, metadata.duration - 0.0001))
      await page.screenshot({ path: join(work, `motion-${String(i).padStart(4, '0')}.png`), type: 'png',
        clip: { x: 0, y: 0, width, height, scale: 256 / Math.min(width, height) } })
    }
    return run(paths.ffmpeg, ['-v', 'error', '-framerate', '4', '-i', join(work, 'motion-%04d.png'), '-vf', 'scale=64:64', '-pix_fmt', 'gray', '-f', 'rawvideo', '-threads', '1', 'pipe:1'], true, 4 * 1024 * 1024)
  }
  let motionBytes = await sampleMotion()
  let movimiento = measureMotion(motionBytes, metadata.duration)
  const quiet = movimiento.tramos
  if (movimiento.aviso && ajustes?.campos && job.refinement.rhythm) {
    await seek(0)
    const n = await page.evaluate(focusQuietPanels, quiet)
    if (Number.isInteger(n) && n > 0 && n <= 6) {
      ajustes.acercamientos = n
      motionBytes = await sampleMotion()
      movimiento = measureMotion(motionBytes, metadata.duration)
    }
  }
  if (movimiento.aviso) findings.push({ message: movimiento.aviso })
  const huecos = emptyBands(motionBytes, metadata.duration, 0.25, { width, height })
  if (huecos) findings.push({ code: 'lienzo-franja-vacia', message: huecos.aviso })
  else {
    const hint = layoutHint(motionBytes, metadata.duration)
    if (hint) findings.push({ message: hint })
  }
  const hiddenSamples = [], unpaintedSamples = [], stacked = [], faint = [], scenes = [], textos = []
  let unreadData = 0
  for (const time of checkTimes) {
    await seek(time)
    const review = await page.evaluate(inspectFrame, { width, height })
    // Tamaño y opacidad visible de cada texto: texto diminuto y textos que se cruzan (avisos leves).
    textos.push(textSample(time, await page.evaluate(textSamples, { width, height }).catch(() => null)))
    scenes.push(designSample(review.design))
    unreadData = Math.max(unreadData, review.unreadData)
    for (const issue of review.details) findings.push({ time, ...issue })
    const hiddenNow = await page.evaluate(hiddenTextContainers)
    hiddenSamples.push(Array.isArray(hiddenNow) ? hiddenNow.filter((s) => typeof s === 'string').slice(0, 12) : [])
    const bare = await page.evaluate(unpaintedTargets).catch(() => [])
    unpaintedSamples.push(Array.isArray(bare) ? bare.filter((s) => typeof s === 'string') : [])
    const together = await page.evaluate(stackedScenes, { width, height })
    if (Array.isArray(together) && together.length >= 2) stacked.push({ time, names: together.filter((s) => typeof s === 'string').slice(0, 6) })
    const pale = await page.evaluate(faintText)
    if (Array.isArray(pale)) for (const item of pale.slice(0, 3)) if (typeof item?.text === 'string' && Number.isFinite(item.ratio)) faint.push({ time, text: item.text, ratio: item.ratio })
    if (audit) {
      for (const issue of [...await audit.collectLayout(time, 2), ...await audit.collectOverlap(time)].slice(0, 40)) {
        findings.push({ time, code: issue.code, selector: issue.selector, message: `Revisión oficial (${issue.code}): ${issue.message}` })
      }
    }
    if (job.seconds === undefined && sheetTimes.has(time)) {
      const file = join(work, `at-${Number(time.toFixed(2))}s.png`)
      await page.screenshot({ path: file, type: 'png' })
      sheetFrames.push(file)
    }
    // La geometría se revisa en todos los instantes; el informe resume hasta 256 coberturas.
    if (coverageTimes.has(time)) cobertura.push({
      segundo: time, proporcion: review.coverage,
      inferior: width < height ? review.lowerCoverage : undefined,
      textoInferior: width < height ? Math.round(review.lowerText * 1000) / 1000 : undefined
    })
    // Los textos DOM pueden estar detrás de una cortina o un clip-path: no son prueba de píxeles visibles.
    await page.screenshot({ path: join(work, `audit-${String(checkTimes.indexOf(time)).padStart(4, '0')}.png`), type: 'png', clip: { x: 0, y: 0, width, height, scale: 16 / width } })
  }
  // La causa de un plano vacío o mezclado, junto a los avisos que la detectan.
  const never = hiddenSamples.length ? hiddenSamples.reduce((acc, list) => acc.filter((s) => list.includes(s))) : []
  // Vacío en TODOS los instantes: un contador o un texto que se escribe solo sí acaba pintando.
  const unpainted = unpaintedSamples.length ? unpaintedSamples.reduce((acc, list) => acc.filter((s) => list.includes(s))) : []
  const explanations = never.length ? await page.evaluate(explainHidden, never.slice(0, 6)) : []
  const rawOverrun = await page.evaluate(timelineOverrun, metadata.duration).catch(() => null)
  const overrun = rawOverrun && Number.isFinite(rawOverrun.total) && Array.isArray(rawOverrun.late)
    ? { total: rawOverrun.total, relative: rawOverrun.relative === true, late: rawOverrun.late.filter((l) => typeof l?.sel === 'string').slice(0, 4).map((l) => ({ sel: l.sel.slice(0, 80), start: Number(l.start), end: Number(l.end) })) }
    : null
  const onlyText = textOnlyNote(scenes)
  // El diagnóstico de escala solo aplica a los instantes que declaran texto.
  const designs = scenes.map((s) => s?.texts > 0 ? s : null)
  if (onlyText) findings.push({ code: 'solo-texto', message: onlyText })
  // Contraste medido en píxeles: un dibujo, un degradado o una foto detrás del texto no se ven desde el DOM.
  const shots = []
  const inkScale = Math.min(1, 1080 / Math.min(width, height))
  const density = await page.evaluate(() => devicePixelRatio) // los cuadros de revisión se capturan a menor densidad que el MP4
  for (const { time, items } of contrastTimes(textos)) {
    await seek(time)
    const frames = []
    try {
      for (const mode of [false, true, 'molde']) {
        const file = join(work, `tinta-${frames.length}.png`)
        await page.evaluate(toggleTextInk, mode)
        await page.screenshot({ path: file, type: 'png', clip: { x: 0, y: 0, width, height, scale: inkScale / density } })
        frames.push(await run(paths.ffmpeg, ['-v', 'error', '-i', file, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-threads', '1', 'pipe:1'], true, 32 * 1024 * 1024))
      }
    } finally {
      await page.evaluate(toggleTextInk, false) // las letras vuelven siempre: la misma página se exporta después
    }
    const w = Math.round(width * inkScale), h = Math.round(height * inkScale)
    if (frames.every((f) => f.length === w * h * 3)) shots.push(...paleTextFindings([{ time, items, ink: frames[0], back: frames[1], mold: frames[2], width: w, height: h, scale: inkScale }]))
  }
  // Cada instante trae los suyos: el casi ilegible va antes que los leves de un instante anterior.
  findings.push(...shots.sort((a, b) => Number(seriousWarning(b.message)) - Number(seriousWarning(a.message))).slice(0, 3))
  findings.push(...smallTextFindings(textos, { width, height }), ...crossingTextFindings(textos), ...crossedByLineFindings(textos))
  findings.push(...timelineFindings({ hidden: hiddenSamples, explanations: Array.isArray(explanations) ? explanations : [], stacked, faint, repaired, adoption, gsapWarnings, cssSynced, transitions, overrun, duration: metadata.duration, unpainted }))
  const auditPixels = await run(paths.ffmpeg, ['-v', 'error', '-i', join(work, 'audit-%04d.png'), '-vf', 'scale=16:16', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-threads', '1', 'pipe:1'], true, 8 * 1024 * 1024)
  if (auditPixels.length !== checkTimes.length * 768) throw Error('Revisión visual incompleta')
  const flat = []
  for (let i = 0; i < checkTimes.length; i++) {
    const thumb = auditPixels.subarray(i * 768, (i + 1) * 768)
    if (colorVariation(thumb) < 8) flat.push({ i, ...(designs[i] ? { ...designs[i], background: averageColor(thumb) } : {}) })
  }
  // Con texto declarado la causa es la escala: el mismo texto medido para todo el tramo, con su corrección.
  const note = sparseDesignNote(flat.filter((f) => designs[f.i]), { width, height })
  for (const { i } of flat)
    findings.push({ time: checkTimes[i], message: 'cuadro casi vacío: poca variación de color en la imagen, aunque el DOM declare texto' + (note && designs[i] ? ' ' + note : '') })

  let contactSheet
  if (sheetFrames.length) {
    contactSheet = join(work, 'contactos.png')
    try {
      const { createContactSheet } = await import(pathToFileURL(join(dist, 'contactSheet-JFEV75W2.js')).href)
      const sheet = await createContactSheet(sheetFrames, join(work, 'sheet.jpg'), { cols: 4, maxImages: 24, cellWidth: 200, labelMode: 'custom', labels: sheetFrames.map((p) => p.match(/at-([\d.]+)s/)[1] + ' s') })
      if (!sheet) throw Error('No contact sheet')
      await run(paths.ffmpeg, ['-v', 'error', '-y', '-i', sheet, '-frames:v', '1', '-threads', '1', contactSheet])
      hojaOficial = true
    } catch {
      // Sharp es opcional en el paquete: jamás se instala desde un render.
      findings.push({ message: 'Hoja oficial no disponible sin su dependencia opcional; hoja propia con los mismos tiempos.' })
      await page.setViewport({ width: 816, height: Math.ceil(sheetFrames.length / 4) * (Math.round(200 * height / width) + 28), deviceScaleFactor: 1 })
      const cells = []
      for (const file of sheetFrames) cells.push({ src: (await readFile(file)).toString('base64'), label: file.match(/at-([\d.]+)s/)[1] })
      // Nueva página con la misma CSP/intercepción: solo imágenes data creadas por el worker.
      await page.evaluate(({ cells, h }) => {
        document.body.replaceChildren()
        document.documentElement.style.cssText = 'margin:0;background:#181818;overflow:hidden'
        document.body.style.cssText = 'margin:0;padding:4px;display:grid;grid-template-columns:repeat(4,200px);gap:4px;color:white;font:14px sans-serif'
        for (const cell of cells) {
          const box = document.createElement('div'), label = document.createElement('div'), img = document.createElement('img')
          label.textContent = cell.label + ' s'; label.style.height = '24px'
          img.src = 'data:image/png;base64,' + cell.src; img.style.cssText = `width:200px;height:${h}px;display:block`
          box.append(label, img); document.body.append(box)
        }
      }, { cells, h: Math.round(200 * height / width) })
      await page.evaluate(async () => { await Promise.all([...document.images].map((img) => img.decode())) })
      await page.screenshot({ path: contactSheet, type: 'png' })
      // Recupera la composición sin perder su contrato ni los recursos locales.
      await page.setViewport({ width, height, deviceScaleFactor: 0.5 })
      await page.goto(`${origin}${prefix}composition/index.html`, { waitUntil: 'load', timeout: 15000 })
      await page.evaluate(adoptTimeline).catch(() => null)
      await page.waitForFunction(() => window.__renderReady === true, { timeout: 15000 })
      if (transitions) await page.evaluate(disableCssTransitions)
      await page.addStyleTag({ content: fonts.css })
      await page.evaluate(async () => { await document.fonts.ready; await Promise.all([...document.images].map((img) => img.decode().catch(() => {}))) })
      await prepare()
      if (ajustes?.acercamientos) await page.evaluate(focusQuietPanels, quiet)
    }
    while ((await lstat(contactSheet)).size > 1024 * 1024) {
      const small = join(work, 'sheet-small.png')
      await run(paths.ffmpeg, ['-v', 'error', '-y', '-i', contactSheet, '-vf', 'scale=iw/2:ih/2', '-threads', '1', small])
      await rename(small, contactSheet)
    }
  }
  for (let i = 0; i < job.times.length; i++) {
    await seek(job.times[i])
    const file = join(work, `control-${i + 1}.png`)
    await page.screenshot({ path: file, type: 'png' })
    images.push(file)
  }
  fases.revision = Date.now()
  // Las vistas previas necesitan la duración para evaluar el ritmo antes de exportar.
  // Al codificar, ffprobe la reemplaza por la duración verificada del MP4.
  let duration = metadata.duration, mp4, audioInfo
  if (job.seconds !== undefined) {
    await page.setViewport({ width, height, deviceScaleFactor: 1 })
    mp4 = join(work, 'video.mp4')
    // Preserve fine strokes, gradients and type until H.264. No intermediate PNGs on disk.
    const capture = animated ? { type: 'png' } : { type: 'jpeg', quality: 95 }
    const encoder = childProcess.spawn(paths.ffmpeg, ['-v', 'error', '-y', '-f', 'image2pipe', '-vcodec', animated ? 'png' : 'mjpeg', '-r', '30', '-i', 'pipe:0', '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-threads', '4', '-fs', '268435456', mp4], { stdio: ['pipe', 'ignore', 'pipe'] })
    let encoderError = ''
    encoder.stderr.on('data', (b) => { encoderError = (encoderError + b).slice(-4096) })
    encoder.stdin.on('error', () => {})
    const finished = new Promise((done, reject) => { encoder.once('error', reject); encoder.once('close', (code) => code === 0 ? done() : reject(Error(encoderError || 'Encoder failed'))) })
    // Observe rejection immediately, including while screenshots are being captured.
    void finished.catch(() => {})
    const transitionFrames = new Set(sceneTimes.map((t) => Math.round(t * 30)))
    for (let frame = 0; frame < Math.round(job.seconds * 30); frame++) {
      await seek(frame / 30)
      if (transitionFrames.has(frame)) {
        const review = await page.evaluate(inspectFrame, { width, height })
        for (const issue of review.details) if (/tapado|recortado|se sale|sin contenido visible/.test(issue.message))
          findings.push({ time: frame / 30, ...issue, message: 'MP4 final: ' + issue.message })
      }
      const bytes = await page.screenshot({ ...capture, optimizeForSpeed: true })
      if (encoder.exitCode !== null || encoder.signalCode !== null) throw Error('Encoder stopped')
      if (!encoder.stdin.write(bytes)) await Promise.race([once(encoder.stdin, 'drain'), finished.then(() => { throw Error('Encoder stopped') })])
    }
    encoder.stdin.end()
    await finished
    // Audio declarativo: ningún src remoto ni playlist llega a ffmpeg.
    const declaredAudio = await page.evaluate(() => [...document.querySelectorAll('audio')].slice(0, 17).map((el) => {
      let offset = 0, end = Infinity
      const parents = []
      for (let p = el.parentElement; p; p = p.parentElement) if (p.hasAttribute('data-composition-src') || p.hasAttribute('data-composition-file')) parents.unshift(p)
      for (const p of parents) {
        const start = Number(p.getAttribute('data-start') || 0), d = Number(p.getAttribute('data-duration'))
        offset += start
        if (d > 0) end = Math.min(end, offset + d)
      }
      return { src: el.currentSrc || el.src || el.querySelector('source')?.src, inicio: offset + Number(el.getAttribute('data-start') || 0), desde: Number(el.getAttribute('data-media-start') || 0), slot: Number(el.getAttribute('data-duration')) || null, end: Number.isFinite(end) ? end : null, rate: Number(el.getAttribute('data-playback-rate') || 1), volumen: el.muted || el.hasAttribute('data-hidden') ? 0 : Number(el.getAttribute('data-volume') ?? 1), fundidoEntrada: Number(el.getAttribute('data-fade-in') || 0), fundidoSalida: Number(el.getAttribute('data-fade-out') || 0), automation: el.hasAttribute('data-automation') }
    }))
    if (declaredAudio.length > 16) throw new RenderFailure('audio_invalido', { console: 'Hasta 16 elementos audio por composición.' })
    const tracks = [...(job.audio ?? [])]
    for (const track of declaredAudio) {
      const url = new URL(track.src)
      if (url.origin !== origin || !url.pathname.startsWith(prefix + 'composition/')) throw new RenderFailure('audio_invalido', { console: 'El audio de la composición debe ser un archivo local.' })
      const file = resolve(inputRoot, decodeURIComponent(url.pathname.slice(prefix.length)))
      if (!file.startsWith(resolve(inputRoot, 'composition') + sep) || !/\.(mp3|m4a|wav|aac|ogg)$/i.test(file)) throw new RenderFailure('audio_invalido', { console: 'Audio local no admitido.' })
      if (track.automation) findings.push({ message: 'El audio usa data-automation: solo se aplican volumen y fundidos lineales.' })
      tracks.push({ ...track, file })
    }
    const mixed = []
    for (const t of tracks) {
      const rate = t.rate ?? 1
      if ([t.inicio, t.desde, t.volumen, t.fundidoEntrada, t.fundidoSalida, rate].some((v) => typeof v !== 'number' || !Number.isFinite(v) || v < 0) || rate < 0.1 || rate > 10 || t.volumen > 3.98 || t.desde > 86400 || t.fundidoEntrada > 120 || t.fundidoSalida > 120 || (t.slot !== undefined && t.slot !== null && (!Number.isFinite(t.slot) || t.slot < 0))) throw new RenderFailure('audio_invalido', { console: 'Tiempos o volumen de audio inválidos.' })
      const st = await lstat(t.file)
      if (!st.isFile() || st.isSymbolicLink() || st.size > 50 * 1024 * 1024) throw new RenderFailure('audio_invalido', { console: 'Archivo de audio inválido.' })
      const meta = JSON.parse(await run(paths.ffprobe, ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-format_whitelist', 'mp3,wav,mov,aac,ogg', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', t.file]))
      const sourceDuration = Number(meta.format?.duration)
      if (!Number.isFinite(sourceDuration) || !meta.streams?.some((s) => s.codec_type === 'audio')) throw new RenderFailure('audio_invalido', { console: 'El archivo no contiene audio válido.' })
      if (t.desde >= sourceDuration) throw new RenderFailure('audio_invalido', { console: 'El recorte comienza después del audio.' })
      const sourceEnd = t.hasta ?? sourceDuration
      if (!Number.isFinite(sourceEnd) || sourceEnd <= t.desde || sourceEnd > sourceDuration + 0.1) throw new RenderFailure('audio_invalido', { console: 'El recorte termina fuera del audio.' })
      const clipDuration = Math.min(sourceEnd - t.desde, (job.seconds - t.inicio) * rate, (t.slot ?? 120) * rate, ((t.end ?? job.seconds) - t.inicio) * rate)
      if (clipDuration > 0 && t.volumen > 0) mixed.push({ ...t, rate, duration: clipDuration })
    }
    if (mixed.length) {
      const out = join(work, 'mixed.mp4')
      const inputs = mixed.flatMap((t) => ['-protocol_whitelist', 'file,pipe', '-format_whitelist', 'mp3,wav,mov,aac,ogg', '-i', t.file])
      await run(paths.ffmpeg, ['-v', 'error', '-y', '-i', mp4, ...inputs, '-filter_complex', audioFilter(mixed, job.seconds), '-map', '0:v:0', '-map', '[mix]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-t', String(job.seconds), '-movflags', '+faststart', '-threads', '4', '-fs', '268435456', out])
      await rename(out, mp4)
    }
    fases.codificacion = Date.now()
    const info = JSON.parse(await run(paths.ffprobe, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height,r_frame_rate,duration', '-of', 'json', mp4]))
    const audioStream = info.streams.find((s) => s.codec_type === 'audio')
    if (mixed.length && (!audioStream || audioStream.codec_name !== 'aac' || Math.abs(Number(audioStream.duration) - job.seconds) > 0.05)) throw new RenderFailure('audio_invalido', { console: 'AAC verification failed' })
    if (audioStream) audioInfo = { codec: audioStream.codec_name, duration: Number(audioStream.duration) }
    duration = Number(info.format.duration)
    const stream = info.streams[0]
    // Control images come from the encoded MP4, including its final colors and compression.
    for (let i = 0; i < job.times.length; i++) await run(paths.ffmpeg, ['-v', 'error', '-y', '-ss', String(job.times[i]), '-i', mp4, '-frames:v', '1', '-vf', 'scale=iw/2:ih/2', '-threads', '1', images[i]])
    if (!Number.isFinite(duration) || Math.abs(duration - job.seconds) > 1 / 30 || stream.codec_name !== 'h264' || stream.width !== width || stream.height !== height || stream.r_frame_rate !== '30/1') throw Error('MP4 verification failed')
  }
  if (mp4) {
    const decoded = await run(paths.ffmpeg, ['-v', 'error', '-i', mp4, '-an', '-vf', 'scale=16:16', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-threads', '1', 'pipe:1'], true, 4 * 1024 * 1024)
    findings.push(...encodedEmptyFrames(decoded))
  }
  // Cada adjunto debe entrar en el tope del motor (256 KiB), también la hoja.
  const imagenesOriginalesBytes = []
  for (const file of [...images, ...(contactSheet ? [contactSheet] : [])]) {
    imagenesOriginalesBytes.push((await lstat(file)).size)
    while (needsSmallerFrames([(await lstat(file)).size])) {
      const resized = join(work, 'resized.png')
      await run(paths.ffmpeg, ['-v', 'error', '-y', '-i', file, '-vf', 'scale=max(1\\,floor(iw*0.75)):max(1\\,floor(ih*0.75))', '-threads', '1', resized])
      await rename(resized, file)
    }
  }
  fases.verificacion = Date.now()
  // Filenames are fixed. Advisory page text is capped by inspectFrame; main never authorizes from these diagnostics.
  return boundedResponse({ ...(job.medir === true && { fases }), duration, mp4, images, reviewedTimes: job.times, imagenesOriginalesBytes, contactSheet, ownedPids, ...reviewWarnings(findings, unreadData), cobertura, movimiento, ajustes, audio: audioInfo, revision: { oficial, hojaOficial, fuentesLocales: fontProof.filter(Boolean).length, alcance: 'Lint y muestreo oficial de geometría y superposiciones, más revisión propia de movimiento y todos los cuadros del MP4 final para vacíos; geometría/texto en los cambios de escena por DOM, no OCR del MP4. No ejecuta el pipeline completo de check (contraste y craft).' } }, (limit) => readableText(textos, limit))
}
try {
  const output = await main()
  await cleanup()
  process.stdin.pause()
  process.stdout.write(JSON.stringify(output))
} catch (error) {
  console.error(error.stack ?? error)
  process.stdout.write(JSON.stringify({ error: { code: error instanceof RenderFailure ? error.code : ['ENOSPC', 'EDQUOT'].includes(error.code) ? 'sin_espacio' : error.name === 'TimeoutError' ? 'tiempo_agotado' : 'fallo_render', data: error instanceof RenderFailure ? error.data : {} } }))
  await cleanup()
  process.exitCode = 1
  process.stdin.pause()
}

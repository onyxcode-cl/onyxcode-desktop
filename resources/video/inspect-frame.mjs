/** Runs in the composition page. Geometry warnings are advisory and bounded, never authorization. */
export function inspectFrame({ width, height }) {
  const stage = document.querySelector('[data-composition-id]')
  // Las subcomposiciones de las referencias se montan en shadow roots.
  const parent = (el) => el.parentElement ?? el.getRootNode()?.host ?? null
  const elements = [stage]
  const visit = (root) => {
    for (const child of root.children) {
      if (elements.length >= 2000) return
      elements.push(child)
      visit(child.shadowRoot ?? child)
    }
  }
  visit(stage)
  const visible = (el) => {
    let opacity = 1
    for (let p = el; p; p = parent(p)) {
      const s = getComputedStyle(p)
      if (s.display === 'none' || ['hidden', 'collapse'].includes(s.visibility)) return false
      opacity *= Number(s.opacity || '1')
      const inset = s.clipPath?.match(/^inset\(([^)]+)\)/)
      if (inset) {
        const values = inset[1].split(/\s+round\s+/)[0].trim().split(/\s+/)
        const four = [values[0], values[1] ?? values[0], values[2] ?? values[0], values[3] ?? values[1] ?? values[0]]
        const box = p.getBoundingClientRect()
        const n = (value, length) => parseFloat(value) * (value.endsWith('%') ? length / 100 : 1)
        if (n(four[0], box.height) + n(four[2], box.height) >= box.height - 0.5 || n(four[1], box.width) + n(four[3], box.width) >= box.width - 0.5) return false
      }
      if (/^circle\(0(?:px|%)(?:\s|\))/.test(s.clipPath ?? '')) return false
    }
    const r = el.getBoundingClientRect()
    return opacity > 0.06 && r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < width && r.top < height
  }
  const shown = elements.filter(visible)
  const painted = (el) => {
    const s = getComputedStyle(el)
    return /^(IMG|SVG|CANVAS|VIDEO|PATH|RECT|CIRCLE|LINE|POLYGON|ELLIPSE)$/.test(el.tagName.toUpperCase()) ||
      (s.backgroundImage && s.backgroundImage !== 'none') || (!['transparent', 'rgba(0, 0, 0, 0)'].includes(s.backgroundColor) && s.backgroundColor !== '') ||
      ['Top', 'Right', 'Bottom', 'Left'].some((side) => parseFloat(s[`border${side}Width`]) > 0 && s[`border${side}Style`] !== 'none')
  }
  const texts = []
  for (const el of shown) {
    if (/^(SCRIPT|STYLE)$/.test(el.tagName)) continue
    for (const node of el.childNodes) {
      if (node.nodeType !== 3 || !node.textContent.trim()) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0)
      if (rects.length) texts.push({ el, rects, text: node.textContent.replace(/\s+/g, ' ').trim().slice(0, 80) })
      if (texts.length >= 100) break
    }
    if (texts.length >= 100) break
  }
  const issues = [], details = []
  let currentElement = stage
  const selector = (el) => {
    const parts = []
    for (let p = el; p && parts.length < 6; p = parent(p)) {
      if (p.id) { parts.unshift('#' + p.id.slice(0, 80)); break }
      parts.unshift(p.tagName.toLowerCase() + ':nth-child(' + (Array.from(p.parentElement?.children ?? []).indexOf(p) + 1) + ')')
    }
    return parts.join(' > ')
  }
  const add = (text) => {
    const where = selector(currentElement)
    if (details.length < 20 && !details.some((d) => d.message === text && d.selector === where)) {
      details.push({ message: text, selector: where })
      if (!issues.includes(text)) issues.push(text)
    }
  }
  const outside = (a, b, tolerance = 2) => a.left < b.left - tolerance || a.right > b.right + tolerance || a.top < b.top - tolerance || a.bottom > b.bottom + tolerance
  const safe = width < height ? { left: 90, right: width - 90, top: 200, bottom: height - 200 } : { left: 54, right: width - 54, top: 54, bottom: height - 54 }
  const shapes = shown.filter(painted)
  for (const { el, rects, text } of texts) {
    currentElement = el
    const voseo = text.match(/(?:^|[^a-záéíóúñ])(vení|pasá|probalo|tenés|querés|podés|hacé|vos)(?=$|[^a-záéíóúñ])/i)
    if (voseo) add(`posible voseo en el texto "${text}": si la persona no lo usó, corrige a español neutro con tú`)
    const box = el.getBoundingClientRect()
    const style = getComputedStyle(el)
    const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize)
    const lines = new Set(rects.map((r) => Math.round(r.top / Math.max(1, lineHeight / 2)))).size
    const overflow = (el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 3) ||
      (el.clientHeight > 0 && lineHeight * lines > el.clientHeight + 3)
    // Range mide la caja de la fuente, que sobresale de line-height ajustados sin recortar ningún glifo.
    if (overflow || rects.some((r) => r.left < box.left - 3 || r.right > box.right + 3)) add(`el texto "${text}" se sale de su caja`)
    // Un zoom de cámara recorta el mundo por diseño; no es un error de maquetación del texto.
    let cameraZoom = false
    for (let p = parent(el); p && p !== stage; p = parent(p)) {
      const matrix = getComputedStyle(p).transform.match(/^matrix\(([^)]+)\)/)
      if (matrix) {
        const [a, b, c, d] = matrix[1].split(',').map(Number)
        if (Math.max(Math.hypot(a, b), Math.hypot(c, d)) > 1.2) cameraZoom = true
      }
    }
    if (!cameraZoom && rects.some((r) => outside(r, safe, Math.max(3, Math.min(width, height) * 0.01)))) add(`el texto "${text}" se sale del área segura del lienzo`)
    for (let p = parent(el); p && p !== stage; p = parent(p)) {
      const s = getComputedStyle(p)
      if (!cameraZoom && (['hidden', 'clip', 'scroll', 'auto'].includes(s.overflowX) || ['hidden', 'clip', 'scroll', 'auto'].includes(s.overflowY))) {
        if (rects.some((r) => outside(r, p.getBoundingClientRect()))) { add(`el texto "${text}" queda recortado por su contenedor`); break }
      }
    }
    const others = [...texts.map((t) => t.el), ...shapes]
    for (const other of new Set(others)) {
      if (other === el || other.contains(el)) continue
      const b = other.getBoundingClientRect()
      if (el.contains(other) && !['absolute', 'fixed'].includes(getComputedStyle(other).position)) continue
      if (other.tagName.toUpperCase() === 'SVG') continue
      {
        // Un velo de degradado translúcido (sombra para leer el titular) oscurece, pero no tapa el texto de abajo.
        const st = getComputedStyle(other)
        const colors = /gradient/.test(st.backgroundImage) ? st.backgroundImage.match(/rgba?\([^)]*\)|transparent/g) ?? [] : []
        // Chrome puede escribir rgba(0, 0, 0, 0.5) o rgb(0 0 0 / 0.5); sin alfa, el color es opaco.
        const translucent = (c) => { if (c === 'transparent') return true; const a = /(?:,\s*|\/\s*)([\d.]+%?)\s*\)$/.exec(c); if (!a) return false; const v = a[1].endsWith('%') ? parseFloat(a[1]) / 100 : Number(a[1]); return (c.split(',').length === 4 || c.includes('/')) && v < 0.9 }
        if (colors.length && colors.every(translucent) && ['transparent', 'rgba(0, 0, 0, 0)', ''].includes(st.backgroundColor) && !other.textContent.trim()) continue
      }
      let covered = false
      const paintedAt = (x, y) => {
        const style = getComputedStyle(other)
        if (['transparent', 'rgba(0, 0, 0, 0)', ''].includes(style.backgroundColor) &&
          (!style.backgroundImage || style.backgroundImage === 'none') && !/^(IMG|IMAGE|CANVAS|VIDEO|PATH|RECT|CIRCLE|LINE|POLYGON|ELLIPSE)$/.test(other.tagName.toUpperCase()) &&
          !texts.some((t) => t.el === other)) {
          return x - b.left <= parseFloat(style.borderLeftWidth) || b.right - x <= parseFloat(style.borderRightWidth) ||
            y - b.top <= parseFloat(style.borderTopWidth) || b.bottom - y <= parseFloat(style.borderBottomWidth)
        }
        return true
      }
      for (const a of rects) {
        if (Math.min(a.right, b.right) - Math.max(a.left, b.left) < 2 || Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) < 2) continue
        const saved = [el, other].map((e) => [e, e.style.getPropertyValue('pointer-events'), e.style.getPropertyPriority('pointer-events')])
        for (const [e] of saved) e.style.setProperty('pointer-events', 'auto', 'important')
        let blocked = 0, inside = 0
        for (const fx of [0.2, 0.5, 0.8]) for (const fy of [0.2, 0.5, 0.8]) {
          const x = a.left + a.width * fx, y = a.top + a.height * fy
          if (x < 0 || y < 0 || x >= width || y >= height) continue
          inside++
          if (x < b.left || x > b.right || y < b.top || y > b.bottom || !paintedAt(x, y)) continue
          const stack = document.elementsFromPoint(x, y)
          const above = stack.indexOf(other), below = stack.indexOf(el)
          if (above >= 0 && below >= 0 && above < below) blocked++
        }
        for (const [e, value, priority] of saved) {
          if (value) e.style.setProperty('pointer-events', value, priority)
          else e.style.removeProperty('pointer-events')
        }
        if (inside && blocked / inside > 0.5) { covered = true; break }
      }
      if (covered) { add(`el texto "${text}" queda tapado por otro elemento (${selector(other)})`); break }
    }
  }
  // Reúne palabras o letras animadas por separado; solo nodos visibles, sin scripts ni texto oculto.
  const blocks = new Map()
  for (const item of texts) {
    const block = item.el.closest('p,h1,h2,h3,h4,h5,h6,address,li,button') ?? item.el.parentElement ?? item.el
    const group = blocks.get(block) ?? []
    group.push(item.text)
    blocks.set(block, group)
  }
  const dataTexts = new Set()
  for (const [el, values] of blocks) {
    const text = values.join(/^(P|H[1-6]|ADDRESS|LI|BUTTON)$/.test(el.tagName) && values.every((v) => v.length === 1) ? '' : ' ').slice(0, 200)
    if (dataTexts.has(text) || dataTexts.size >= 40) continue
    if (/\d|todos? los dias|cada dia|diariamente|a diario|lunes|martes|miercoles|jueves|viernes|sabados?|domingos?|@/i.test(text.normalize('NFD').replace(/[\u0300-\u036f]/g, ''))) {
      dataTexts.add(text)
      details.push({ code: 'visible-text', selector: selector(el), message: '@video-text:' + JSON.stringify(text) })
    }
  }
  const meaningfulShape = (el) => {
    const r = el.getBoundingClientRect(), style = getComputedStyle(el)
    const tag = el.tagName.toUpperCase()
    if (/^(IMG|CANVAS|VIDEO)$/.test(tag) || /^url\(/.test(style.backgroundImage ?? '')) return true
    // Barras de progreso y marcos no convierten un lienzo vacío en una escena llena.
    if ((r.width / Math.max(1, r.height) > 10 && r.height < height * 0.02) || (r.height / Math.max(1, r.width) > 10 && r.width < width * 0.02)) return false
    if (/^(PATH|RECT|CIRCLE|LINE|POLYGON|ELLIPSE)$/.test(tag) && (style.fill === 'none' || Number(style.fillOpacity || 1) < 0.15 || r.width * r.height < width * height * 0.001)) return false
    // El viewport de un SVG transparente no es superficie pintada: cuentan sus
    // figuras, con sus cajas reales. Un círculo arriba no llena el cierre entero.
    if (tag === 'SVG') return false
    // Un path de líneas abiertas puede heredar fill negro y aun así no pintar
    // ninguna superficie: su caja rotada no cuenta como un rectángulo lleno.
    if (tag === 'PATH' && typeof el.isPointInFill === 'function') {
      const b = el.getBBox()
      if (![0.19, 0.43, 0.77].some((x) => [0.19, 0.43, 0.77].some((y) => el.isPointInFill(new DOMPoint(b.x + b.width * x, b.y + b.height * y))))) return false
    }
    if (/^(PATH|RECT|CIRCLE|LINE|POLYGON|ELLIPSE)$/.test(tag)) return r.width * r.height < width * height * 0.95
    const background = style.backgroundImage && style.backgroundImage !== 'none' || !['transparent', 'rgba(0, 0, 0, 0)', ''].includes(style.backgroundColor)
    return background && r.width * r.height < width * height * 0.95
  }
  const content = [...texts.flatMap((t) => t.rects), ...shapes.filter(meaningfulShape).map((e) => e.getBoundingClientRect())]
    .filter((r) => r.right > 0 && r.bottom > 0 && r.left < width && r.top < height)
  // Un sujeto en la mitad inferior equilibra una escena de título y producto.
  // No cuentan las tarjetas de texto, los fondos tenues ni sus viewports vacíos.
  const lower = shapes.filter(meaningfulShape)
    .filter((el) => !texts.some((t) => el === t.el || el.contains(t.el)))
    .map((el) => el.getBoundingClientRect())
    .filter((r) => r.width >= width * 0.2 && r.bottom > height / 2)
    .map((r) => [Math.max(height / 2, r.top), Math.min(height, r.bottom)])
    .sort((a, b) => a[0] - b[0])
  let lowerHeight = 0, lowerEnd = height / 2
  for (const [top, bottom] of lower) {
    lowerHeight += Math.max(0, bottom - Math.max(top, lowerEnd))
    lowerEnd = Math.max(lowerEnd, bottom)
  }
  const lowerCoverage = lowerHeight / height
  let coverage = 0
  if (content.length) {
    const t = Math.max(0, Math.min(...content.map((r) => r.top))), b = Math.min(height, Math.max(...content.map((r) => r.bottom)))
    coverage = Math.max(0, (Math.min(safe.bottom, b) - Math.max(safe.top, t)) / (safe.bottom - safe.top))
  }
  currentElement = stage
  if (!content.length) add('cuadro casi vacío: no hay contenido visible dentro del lienzo')
  // Una tarjeta con fondo puede tener mucha variación de color y aun así no mostrar su contenido.
  for (const el of shapes) {
    if (el === stage || /^(IMG|SVG|CANVAS|VIDEO|PATH|RECT|CIRCLE|LINE|POLYGON|ELLIPSE)$/.test(el.tagName.toUpperCase())) continue
    const r = el.getBoundingClientRect()
    const area = Math.max(0, Math.min(width, r.right) - Math.max(0, r.left)) * Math.max(0, Math.min(height, r.bottom) - Math.max(0, r.top))
    if (area < width * height * 0.08 || area > width * height * 0.9) continue
    const hasText = texts.some((t) => el === t.el || el.contains(t.el))
    const hasMedia = shown.some((child) => child !== el && el.contains(child) && /^(IMG|SVG|CANVAS|VIDEO)$/.test(child.tagName.toUpperCase()))
    const expectedContent = el.textContent.trim() || el.querySelector('img,svg,canvas,video')
    if (expectedContent && !hasText && !hasMedia) { currentElement = el; add('tarjeta sin contenido visible durante el cambio de escena') }
  }
  if (content.length && coverage < 0.6) add(`el contenido ocupa solo el ${Math.round(coverage * 100)} % del alto útil; revisa el espacio vacío`)
  return { issues, details, visibleText: texts.length, coverage, lowerCoverage }
}

/** RGB thumbnail variation: a solid or nearly solid frame has very little color variation. */
export function colorVariation(rgb) {
  const n = Math.floor(rgb.length / 3)
  if (!n) return 0
  let variance = 0
  for (let c = 0; c < 3; c++) {
    let sum = 0, squares = 0
    for (let i = c; i < n * 3; i += 3) { sum += rgb[i]; squares += rgb[i] ** 2 }
    variance += Math.max(0, squares / n - (sum / n) ** 2)
  }
  return Math.sqrt(variance / 3)
}

/** Tope individual del motor antes de base64: todos los cuadros y la hoja deben entrar. */
export function needsSmallerFrames(sizes) {
  return sizes.some((n) => n > 256 * 1024)
}

/** Uniform 64×64 gray thumbnails, every 250 ms. Ignore pauses shorter than one second. */
export function measureMotion(bytes, duration, step = 0.25) {
  const size = 64 * 64, count = Math.floor(bytes.length / size)
  if (count < 2 || duration <= 0 || bytes.length % size) throw Error('Muestreo de movimiento incompleto')
  const spans = []
  let start = null
  for (let i = 1; i < count; i++) {
    let delta = 0
    for (let p = 0; p < size; p++) delta += Math.abs(bytes[(i - 1) * size + p] - bytes[i * size + p])
    const still = delta / (size * 255) < 0.001
    if (still && start === null) start = (i - 1) * step
    if (!still && start !== null) {
      const end = Math.min(duration, (i - 1) * step)
      if (end - start >= 1) spans.push({ inicio: start, fin: end })
      start = null
    }
  }
  if (start !== null && duration - start >= 1) spans.push({ inicio: start, fin: duration })
  const percentage = spans.reduce((n, s) => n + s.fin - s.inicio, 0) / duration * 100
  const warning = percentage > 35.00001 || spans.some((s) => Math.min(s.fin, duration - 1.5) - s.inicio >= 2)
  return { porcentajeQuieto: Math.round(percentage * 10) / 10, tramos: spans, intervalo: step, aviso: warning ? `La imagen está quieta el ${Math.round(percentage)} % del tiempo (${spans.map((s) => `${s.inicio}–${s.fin} s`).join(' y ')}): agrega movimiento continuo (fondo, cámara, objetos) en esos tramos.` : null }
}

/** Scene overlap midpoint and actual short tween midpoints cover transitions between sparse review times. */
export function transitionSamples() {
  const elements = [...document.querySelectorAll('[data-composition-src], [data-beat], .clip')]
  const starts = elements.map((el) => {
    let start = Number(el.getAttribute('data-start') || 0)
    for (let p = el.parentElement; p; p = p.parentElement) if (p.hasAttribute('data-composition-src')) start += Number(p.getAttribute('data-start') || 0)
    return { start, duration: Number(el.getAttribute('data-duration') || 0) }
  })
  const times = starts.flatMap(({ start, duration }) => {
    const previousEnd = starts.filter((s) => s.start < start && s.start + s.duration > start).map((s) => s.start + s.duration)
    const around = (boundary) => Array.from({ length: 31 }, (_, i) => Math.round((boundary - 0.5 + i / 30) * 3000) / 3000)
    return [...around(start), ...around(start + duration), start + duration / 2, previousEnd.length ? (start + Math.min(...previousEnd)) / 2 : start + 0.3]
  })
  const tl = window.__timelines?.main
  for (const tween of tl?.getChildren?.(true, true, false) ?? []) {
    const d = tween.duration()
    if (d >= 0 && d <= 1.2) {
      const start = tween.globalTime(0) - tl.globalTime(0)
      const end = tween.globalTime(d) - tl.globalTime(0)
      // Incluye los set() y todos los cuadros del cambio, no solo su punto medio.
      if (Number.isFinite(start) && Number.isFinite(end))
        for (let f = Math.max(0, Math.floor((start - 0.1) * 30)); f <= Math.min(3599, Math.ceil((end + 0.1) * 30)); f++) times.push(f / 30)
    }
  }
  return [...new Set(times)].filter((t) => Number.isFinite(t) && t >= 0 && t < 120).sort((a, b) => a - b)
}

/** Revisa TODOS los cuadros decodificados del MP4, incluidos huecos entre muestras DOM. */
export function encodedEmptyFrames(bytes, fps = 30) {
  const size = 16 * 16 * 3
  if (!bytes.length || bytes.length % size) throw Error('Revisión del MP4 incompleta')
  const findings = []
  let start = null
  const count = bytes.length / size
  for (let i = 0; i <= count; i++) {
    const empty = i < count && colorVariation(bytes.subarray(i * size, (i + 1) * size)) < 8
    if (empty && start === null) start = i
    if (!empty && start !== null) {
      findings.push({ time: start / fps, message: `MP4 final: cuadro casi vacío entre ${(start / fps).toFixed(2)} y ${(i / fps).toFixed(2)} s (poca variación de color)` })
      start = null
    }
  }
  return findings
}

// At 30 fps the exact end of a preview denotes the last visible frame.
// Leave later timestamps unchanged so the worker can still reject them.
export function previewAtEnd(times, duration) {
  const frame = Math.max(0, Math.ceil(duration * 30 - 1e-9) - 1)
  // Only an omitted selection reaches the worker as an empty list. Use actual frame indices.
  if (!times.length) return [...new Set([0, 1, 2, 3].map((i) => Math.round(i * frame / 3) / 30))]
  const last = frame / 30
  return times.map((time) => time === duration ? last : time)
}

// Serialized by Puppeteer. Seek order differs between review, contact sheets and the encoder.
// A GSAP seek may suppress events, so canvas/SVG must not rely on onUpdate firing.
export function applyFrameClock({ time, js, css }) {
  if (js) {
    if (typeof window.lazunoxFrame !== 'function') throw Error('Define window.lazunoxFrame(t) como función.')
    const result = window.lazunoxFrame(time)
    if (typeof result?.then === 'function') throw Error('lazunoxFrame(t) debe ser síncrona. Carga los recursos antes de dibujar.')
  }
  if (css) {
    for (const animation of document.getAnimations()) {
      animation.pause()
      animation.currentTime = time * 1000
    }
  }
}

// getElementById elige el primer elemento incluso si está en <defs>. Un degradado
// y un trazo con el mismo ID pueden dejar el trazo inmóvil o romper el script.
export function conflictingIds() {
  const root = document.querySelector('[data-composition-id]')
  if (!root) return []
  const seen = new Set(), collisions = []
  const walker = document.createTreeWalker(root, 1)
  let count = 0
  for (let element = root; element && count++ < 2000 && collisions.length < 3; element = walker.nextNode()) {
    if (!/^[a-zA-Z_][\w:.-]{0,63}$/.test(element.id)) continue
    if (seen.has(element.id) && !collisions.includes(element.id)) collisions.push(element.id)
    seen.add(element.id)
  }
  return collisions
}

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
  // Lo que se ve de una capa es su opacidad por la de cada función opacity() de su filtro.
  const ownOpacity = (s) => [...(s.filter ?? '').matchAll(/(?:^|\s)opacity\(\s*([\d.]+)(%?)\s*\)/g)]
    .reduce((total, [, value, unit]) => total * Math.min(1, Number(value) / (unit ? 100 : 1)), Number(s.opacity || '1'))
  const visible = (el) => {
    // La visibilidad se hereda y un hijo puede recuperarla: solo cuenta la ya calculada del propio elemento.
    if (['hidden', 'collapse'].includes(getComputedStyle(el).visibility)) return false
    let opacity = 1
    for (let p = el; p; p = parent(p)) {
      const s = getComputedStyle(p)
      if (s.display === 'none') return false
      opacity *= ownOpacity(s)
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
  // Chrome conserva los canales RGB incluso con alfa cero. En rgb(11, 18, 0) el cero es azul,
  // solo un cuarto componente o una barra introducen el alfa.
  const colorAlpha = (color) => {
    if (color === 'transparent' || color === '') return 0
    if (!color || (!color.includes('/') && color.split(',').length !== 4)) return 1
    const alpha = /(?:,|\/)\s*(\d*\.?\d+)(%?)\s*\)$/.exec(color)
    return alpha ? Number(alpha[1]) / (alpha[2] ? 100 : 1) : 1
  }
  const painted = (el) => {
    const s = getComputedStyle(el)
    return /^(IMG|SVG|CANVAS|VIDEO|PATH|RECT|CIRCLE|LINE|POLYGON|ELLIPSE)$/.test(el.tagName.toUpperCase()) ||
      (s.backgroundImage && s.backgroundImage !== 'none') || colorAlpha(s.backgroundColor) !== 0 ||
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
  const add = (text, excess) => {
    const where = selector(currentElement)
    if (details.length < 20 && !details.some((d) => d.message === text && d.selector === where)) {
      details.push({ message: text, selector: where, ...(excess && { excess }) })
      if (!issues.includes(text)) issues.push(text)
    }
  }
  // Mide el renglón más alejado en cada borde. La tolerancia evita avisos por redondeo,
  // pero la distancia que corrige el modelo se mide desde el borde real del lienzo o caja.
  const excessByEdge = (rects, bounds, tolerance, horizontalOnly = false) => {
    let left = 0, right = 0, top = 0, bottom = 0
    for (const r of rects) {
      left = Math.max(left, bounds.left - r.left)
      right = Math.max(right, r.right - bounds.right)
      if (!horizontalOnly) {
        top = Math.max(top, bounds.top - r.top)
        bottom = Math.max(bottom, r.bottom - bounds.bottom)
      }
    }
    if (Math.max(left, right, top, bottom) <= tolerance) return
    return {
      ...(left > tolerance && { left: Math.ceil(left) }),
      ...(right > tolerance && { right: Math.ceil(right) }),
      ...(top > tolerance && { top: Math.ceil(top) }),
      ...(bottom > tolerance && { bottom: Math.ceil(bottom) })
    }
  }
  const safe = width < height ? { left: 90, right: width - 90, top: 200, bottom: height - 200 } : { left: 54, right: width - 54, top: 54, bottom: height - 54 }
  const shapes = shown.filter(painted)
  // «✦», «★» o «→» sueltos son dibujo hecho con una letra: que asomen por el borde o pasen detrás de un título no corta ninguna lectura.
  const ornament = /^[\u2190-\u2bff\p{Extended_Pictographic}\ufe0f\u200d\s]+$/u
  // Una etiqueta opaca puede esconder dos letras de un renglón largo sin llegar a la mitad: «Alimento» se lee «imento».
  // Cuenta solo lo que tapa de alto a bajo la zona de lectura, seguido y al menos el ancho de una eme. No cuentan los velos,
  // las líneas finas ni las imágenes, cuya transparencia no se conoce desde aquí.
  const opaque = (el) => {
    if (/^(IMG|IMAGE|CANVAS|VIDEO|SVG)$/.test(el.tagName.toUpperCase())) return false
    let opacity = 1
    for (let p = el; p; p = parent(p)) opacity *= ownOpacity(getComputedStyle(p))
    const s = getComputedStyle(el)
    if (/^(PATH|RECT|CIRCLE|POLYGON|ELLIPSE)$/.test(el.tagName.toUpperCase()))
      return s.fill !== 'none' && opacity * colorAlpha(s.fill) * Number(s.fillOpacity || '1') >= 0.6
    const image = s.backgroundImage
    const stops = /gradient/.test(image) && !/url\(/.test(image) ? image.match(/rgba?\([^)]*\)|transparent/g) ?? [] : []
    return opacity * Math.max(colorAlpha(s.backgroundColor), stops.length ? Math.min(...stops.map(colorAlpha)) : 0) >= 0.6
  }
  // Escala horizontal y vertical con la que se ve un elemento. font-size y los bordes se calculan sin ella, pero las cajas ya la traen.
  const scaleOf = (el) => {
    let axes = [[1, 0], [0, 1]]
    const apply = (a, b, c, d) => { axes = axes.map(([x, y]) => [a * x + c * y, b * x + d * y]) }
    for (let p = el; p; p = parent(p)) {
      // En un SVG la matriz de pantalla ya reúne viewBox y todas las transformaciones de sus ancestros.
      const m = p.getScreenCTM?.()
      if (m) { apply(m.a, m.b, m.c, m.d); break }
      const s = getComputedStyle(p)
      const matrix = /^matrix(3d)?\(([^)]+)\)/.exec(s.transform ?? '')
      if (matrix) {
        const v = matrix[2].split(',').map(Number)
        if (matrix[1]) apply(v[0], v[1], v[4], v[5])
        else apply(v[0], v[1], v[2], v[3])
      }
      const [x, y = x] = /^[\d.-]/.test(s.scale ?? '') ? s.scale.split(/\s+/).map(Number) : [1]
      apply(x, 0, 0, y)
    }
    const zoom = el.currentCSSZoom ?? 1
    return axes.map(([x, y]) => Math.hypot(x, y) * zoom)
  }
  // ¿Se pinta `other` encima de `el` en ese punto? Cada shadow root solo ve lo suyo y lo de fuera: una capa de otro se busca por su host.
  const isOver = (other, el, x, y) => {
    const at = (e) => {
      const root = e.getRootNode()
      return (root.elementsFromPoint ? root : document).elementsFromPoint(x, y)
    }
    const stack = at(el), below = stack.indexOf(el)
    if (below < 0 || !(stack.includes(other) || at(other).includes(other))) return false
    let layer = other
    while (layer && !stack.includes(layer)) layer = layer.getRootNode()?.host
    return !!layer && stack.indexOf(layer) < below
  }
  const hidesLetters = (el, em, rects, other, b) => {
    const near = rects.filter((r) => Math.min(r.right, b.right) - Math.max(r.left, b.left) >= em * 0.9 && b.top < r.top + r.height * 0.4 && b.bottom > r.top + r.height * 0.6)
    if (!em || !near.length || !opaque(other)) return false
    const saved = [el, other].map((e) => [e, e.style.getPropertyValue('pointer-events'), e.style.getPropertyPriority('pointer-events')])
    for (const [e] of saved) e.style.setProperty('pointer-events', 'auto', 'important')
    const step = Math.max(2, em * 0.15)
    const hidden = near.some((r) => {
      let run = 0
      for (let x = Math.max(r.left, b.left, 0) + 1; x < Math.min(r.right, b.right, width); x += step) {
        const over = [0.4, 0.5, 0.6].every((fy) => isOver(other, el, x, r.top + r.height * fy))
        run = over ? run + step : 0
        if (run >= em * 0.9) return true
      }
      return false
    })
    for (const [e, value, priority] of saved) {
      if (value) e.style.setProperty('pointer-events', value, priority)
      else e.style.removeProperty('pointer-events')
    }
    return hidden
  }
  // La tarjeta de un texto es su primer ancestro con un borde o un fondo que se ve. Un rótulo a caballo del borde trae su propio fondo y se
  // mide contra él. No cuentan los fondos de escena ni un texto puesto entero fuera, como el pie de un círculo.
  const cardExcess = (el, rects, em) => {
    for (let p = el; p && p !== stage; p = parent(p)) {
      const s = getComputedStyle(p)
      const b = p.getBoundingClientRect()
      const border = ['Top', 'Right', 'Bottom', 'Left'].filter((side) =>
        parseFloat(s[`border${side}Width`]) >= 1 && s[`border${side}Style`] !== 'none' && colorAlpha(s[`border${side}Color`]) >= 0.25).length >= 3
      // Un degradado recortado a las letras (`background-clip: text`) pinta el texto, no una tarjeta.
      if (!border && (!opaque(p) || (s.webkitBackgroundClip ?? s.backgroundClip) === 'text' || s.backgroundClip === 'text')) continue
      if (b.width >= width * 0.9 && b.height >= height * 0.9) return
      // Una franja o media pantalla de lado a lado divide la escena: un título a caballo de ella es diseño, no un desborde.
      if ((b.left <= 2 && b.right >= width - 2) || (b.top <= 2 && b.bottom >= height - 2)) return
      if (!rects.some((r) => Math.min(r.right, b.right) - Math.max(r.left, b.left) > em * 0.5 && Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top) > em * 0.5)) return
      // La caja de la fuente reserva aire por encima y por debajo de las letras.
      const ink = rects.map((r) => ({ left: r.left, right: r.right, top: r.top + em * 0.2, bottom: r.bottom - em * 0.25 }))
      return excessByEdge(ink, b, 3)
    }
  }
  for (const { el, rects, text } of texts) {
    if (ornament.test(text)) continue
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
    const em = (parseFloat(style.fontSize) || 0) * scaleOf(el)[0]
    const boxExcess = excessByEdge(rects, box, 3, true) ?? cardExcess(el, rects, em)
    if (overflow || boxExcess) add(`el texto "${text}" se sale de su caja`, boxExcess)
    // Un zoom de cámara recorta el mundo por diseño; no es un error de maquetación del texto.
    let cameraZoom = false
    for (let p = parent(el); p && p !== stage; p = parent(p)) {
      const matrix = getComputedStyle(p).transform.match(/^matrix\(([^)]+)\)/)
      if (matrix) {
        const [a, b, c, d] = matrix[1].split(',').map(Number)
        if (Math.max(Math.hypot(a, b), Math.hypot(c, d)) > 1.2) cameraZoom = true
      }
    }
    const safeExcess = !cameraZoom && excessByEdge(rects, safe, Math.max(3, Math.min(width, height) * 0.01))
    if (safeExcess) add(`el texto "${text}" se sale del área segura del lienzo`, safeExcess)
    for (let p = parent(el); p && p !== stage; p = parent(p)) {
      const s = getComputedStyle(p)
      if (!cameraZoom && (['hidden', 'clip', 'scroll', 'auto'].includes(s.overflowX) || ['hidden', 'clip', 'scroll', 'auto'].includes(s.overflowY))) {
        const clipped = excessByEdge(rects, p.getBoundingClientRect(), 2)
        if (clipped) { add(`el texto "${text}" queda recortado por su contenedor`, clipped); break }
      }
    }
    const others = [...texts.map((t) => t.el), ...shapes]
    for (const other of new Set(others)) {
      if (other === el || other.contains(el)) continue
      const b = other.getBoundingClientRect()
      if (el.contains(other) && !['absolute', 'fixed'].includes(getComputedStyle(other).position)) continue
      if (other.tagName.toUpperCase() === 'SVG') continue
      // Un velo translúcido oscurece sin tapar. Aunque su fondo sea transparente, puede tener bordes visibles.
      const style = getComputedStyle(other)
      const image = style.backgroundImage
      const colors = /gradient/.test(image) && !/url\(/.test(image) ? image.match(/rgba?\([^)]*\)|transparent/g) ?? [] : []
      const veil = colors.length >= 2 && colors.every((c) => colorAlpha(c) < 0.9) && !other.textContent.trim()
      const clearBackground = colorAlpha(style.backgroundColor) === 0 && (!image || image === 'none' || veil)
      let covered = false
      const [scaleX, scaleY] = clearBackground ? scaleOf(other) : [1, 1]
      const paintedAt = (x, y) => {
        if (clearBackground && !/^(IMG|IMAGE|CANVAS|VIDEO|PATH|RECT|CIRCLE|LINE|POLYGON|ELLIPSE)$/.test(other.tagName.toUpperCase()) &&
          !texts.some((t) => t.el === other)) {
          return x - b.left <= parseFloat(style.borderLeftWidth) * scaleX || b.right - x <= parseFloat(style.borderRightWidth) * scaleX ||
            y - b.top <= parseFloat(style.borderTopWidth) * scaleY || b.bottom - y <= parseFloat(style.borderBottomWidth) * scaleY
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
          if (isOver(other, el, x, y)) blocked++
        }
        for (const [e, value, priority] of saved) {
          if (value) e.style.setProperty('pointer-events', value, priority)
          else e.style.removeProperty('pointer-events')
        }
        if (inside && blocked / inside > 0.5) { covered = true; break }
      }
      if (covered) { add(`el texto "${text}" queda tapado por otro elemento (${selector(other)})`); break }
      if (hidesLetters(el, em, rects, other, b)) { add(`el texto "${text}" queda tapado en parte por otro elemento (${selector(other)})`); break }
    }
  }
  // Un <svg> recorta por defecto lo que sale de su marco: una figura que se mueve dentro de un svg pequeño se corta en el aire.
  // No cuenta si el corte coincide con el borde del lienzo, si el svg es una ventana (fondo o marco propio) ni si hay un recorte declarado.
  const cutDrawings = new Set()
  for (const el of shapes) {
    const frame = el.ownerSVGElement
    if (!frame || cutDrawings.has(frame) || cutDrawings.size >= 3) continue
    const style = getComputedStyle(frame)
    if ([style.overflowX, style.overflowY].includes('visible') || style.overflow === 'visible') continue
    const f = frame.getBoundingClientRect(), r = el.getBoundingClientRect()
    // Un svg del tamaño del lienzo es un fondo: una cámara lo desplaza unos píxeles sin que se note el corte.
    if (f.width >= width * 0.9 && f.height >= height * 0.9) continue
    if (!(f.width > 0 && f.height > 0) || r.right <= f.left || r.left >= f.right || r.bottom <= f.top || r.top >= f.bottom) continue
    const edge = Math.min(width, height) * 0.02
    const inner = { left: f.left > edge ? f.left : -Infinity, right: f.right < width - edge ? f.right : Infinity, top: f.top > edge ? f.top : -Infinity, bottom: f.bottom < height - edge ? f.bottom : Infinity }
    const excess = excessByEdge([r], inner, Math.min(width, height) * 0.03)
    if (!excess) continue
    let framed = colorAlpha(style.backgroundColor) !== 0 || (style.backgroundImage && style.backgroundImage !== 'none') || parseFloat(style.borderTopWidth) > 0
    for (let p = el; p && p !== frame && !framed; p = p.parentElement) {
      const s = getComputedStyle(p)
      framed = [s.clipPath, s.maskImage, p.getAttribute('clip-path'), p.getAttribute('mask')].some((v) => v && v !== 'none')
    }
    // Una figura que llena el svg es el fondo de una viñeta: ahí el corte es el marco de la imagen.
    if (framed || shapes.some((o) => {
      if (o.ownerSVGElement !== frame) return false
      const b = o.getBoundingClientRect()
      return b.left <= f.left + 2 && b.top <= f.top + 2 && b.right >= f.right - 2 && b.bottom >= f.bottom - 2
    })) continue
    cutDrawings.add(frame)
    currentElement = frame
    add('el dibujo queda cortado por el borde de su propio <svg>; haz visible lo que sobresale de ese svg, amplía su viewBox o mueve el svg entero en vez de su interior', excess)
  }
  // Reúne palabras o letras animadas por separado; solo nodos visibles, sin scripts ni texto oculto.
  const blocks = new Map()
  const labels = new Map(texts.map(({ el, text }) => [el, text]))
  const sequences = new Map(), ordinals = new Set()
  for (const item of texts) {
    const block = item.el.closest('p,h1,h2,h3,h4,h5,h6,address,li,button') ?? item.el.parentElement ?? item.el
    const group = blocks.get(block) ?? []
    group.push(item)
    blocks.set(block, group)
    // Un índice necesita filas hermanas de la misma forma y numeradas desde uno.
    // No basta con que haya un número al principio de una oración.
    const { el, text } = item
    if (!/^\d/.test(text) || el.childNodes.length !== 1 || el.closest('address')) continue
    const prefix = /^(\d{1,2})\s*([.)·])\s+\p{L}/u.exec(text)
    const row = prefix ? el : el.parentElement
    if (!row?.parentElement || !/^(DIV|P|LI|H[1-6])$/.test(row.tagName)) continue
    if (!prefix) {
      // Sin puntuación exige una insignia separada, título y explicación.
      // Un KPI como «1 millón de usuarios» no tiene un título con determinante.
      const title = el.nextElementSibling
      if (!/^\d{1,2}$/.test(text) || row.firstElementChild !== el || !labels.has(title?.nextElementSibling) ||
          !/(?:^|[\s_-])(?:num|number|step|ordinal|index|badge|paso|indice)(?:$|[\s_-])/i.test(el.className) ||
          !/^(?:El|La|Los|Las|Tu|Mi|Su|Nuestro|Nuestra|The|Your|My|Our)\s+\p{L}/u.test(labels.get(title) ?? '')) continue
    }
    const series = sequences.get(row.parentElement)
    const number = Number(prefix ? prefix[1] : text)
    const style = row.tagName + ':' + row.className + ':' + (prefix?.[2] ?? 'badge')
    if (number === 1) sequences.set(row.parentElement, { style, first: item, next: 2 })
    else if (style === series?.style && number === series.next) {
      ordinals.add(series.first)
      ordinals.add(item)
      series.next++
    } else sequences.delete(row.parentElement)
  }
  const dataTexts = new Set()
  let unreadData = 0
  for (const [el, items] of blocks) {
    const letters = /^(P|H[1-6]|ADDRESS|LI|BUTTON)$/.test(el.tagName) && items.every((item) => item.text.length === 1)
    const indexes = []
    let text = ''
    for (const item of items) {
      if (text && !letters) text += ' '
      if (ordinals.has(item)) indexes.push(text.length)
      text += item.text
      if (text.length >= 200) break
    }
    text = text.slice(0, 200)
    const markers = indexes.length ? ' ord=' + indexes.join(',') : ''
    if (dataTexts.has(text + markers)) continue
    if (/\d|todos? los dias|cada dia|diariamente|a diario|lunes|martes|miercoles|jueves|viernes|sabados?|domingos?|@/i.test(text.normalize('NFD').replace(/[\u0300-\u036f]/g, ''))) {
      if (dataTexts.size >= 40) {
        unreadData++
        continue
      }
      dataTexts.add(text + markers)
      details.push({ code: 'visible-text', selector: selector(el), message: '@video-text:' + JSON.stringify(text) + markers })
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
    const background = style.backgroundImage && style.backgroundImage !== 'none' || colorAlpha(style.backgroundColor) !== 0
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
  // Un cierre tipográfico también puede equilibrar el plano. Cuenta los renglones, nunca el fondo de la tarjeta.
  const middle = height / 2
  let lowerTextArea = 0
  for (const { rects } of texts) {
    for (const r of rects) {
      const w = Math.max(0, Math.min(safe.right, r.right) - Math.max(safe.left, r.left))
      const h = Math.max(0, Math.min(safe.bottom, r.bottom) - Math.max(middle, r.top))
      lowerTextArea += w * h
    }
  }
  const lowerText = Math.min(1, lowerTextArea / ((safe.right - safe.left) * (safe.bottom - middle)))
  let coverage = 0
  if (content.length) {
    const t = Math.max(0, Math.min(...content.map((r) => r.top))), b = Math.min(height, Math.max(...content.map((r) => r.bottom)))
    coverage = Math.max(0, (Math.min(safe.bottom, b) - Math.max(safe.top, t)) / (safe.bottom - safe.top))
  }
  currentElement = stage
  if (!content.length) add('cuadro casi vacío: no hay contenido visible dentro del lienzo')
  // Un dibujo hecho con cajas de CSS (una maceta: borde, cuerpo, tallo y hojas) también es contenido: tres o más piezas opacas y sin texto
  // que se tocan entre sí. Una barra, un filete o una burbuja sueltos siguen siendo adorno.
  const drawnInside = (card, box) => {
    const cardArea = box.width * box.height
    const pieces = shapes
      .filter((s) => s !== card && card.contains(s) && !s.textContent.trim() && opaque(s))
      .map((s) => s.getBoundingClientRect())
      .filter((r) => r.width * r.height < cardArea * 0.6)
      .slice(0, 80)
    while (pieces.length >= 3) {
      const group = [pieces.pop()]
      for (let i = 0; i < group.length; i++)
        for (let j = pieces.length - 1; j >= 0; j--) {
          const a = group[i], b = pieces[j]
          if (a.left <= b.right + 2 && b.left <= a.right + 2 && a.top <= b.bottom + 2 && b.top <= a.bottom + 2) group.push(...pieces.splice(j, 1))
        }
      const w = Math.max(...group.map((r) => r.right)) - Math.min(...group.map((r) => r.left))
      const h = Math.max(...group.map((r) => r.bottom)) - Math.min(...group.map((r) => r.top))
      if (group.length >= 3 && w * h >= cardArea * 0.04) return true
    }
    return false
  }
  // Una tarjeta con fondo puede tener mucha variación de color y aun así no mostrar su contenido.
  for (const el of shapes) {
    if (el === stage || /^(IMG|SVG|CANVAS|VIDEO|PATH|RECT|CIRCLE|LINE|POLYGON|ELLIPSE)$/.test(el.tagName.toUpperCase())) continue
    const r = el.getBoundingClientRect()
    const area = Math.max(0, Math.min(width, r.right) - Math.max(0, r.left)) * Math.max(0, Math.min(height, r.bottom) - Math.max(0, r.top))
    if (area < width * height * 0.08 || area > width * height * 0.9) continue
    const hasText = texts.some((t) => el === t.el || el.contains(t.el))
    const hasMedia = shown.some((child) => child !== el && el.contains(child) && /^(IMG|SVG|CANVAS|VIDEO)$/.test(child.tagName.toUpperCase()))
    const expectedContent = el.textContent.trim() || el.querySelector('img,svg,canvas,video')
    if (expectedContent && !hasText && !hasMedia && !drawnInside(el, r)) { currentElement = el; add('tarjeta sin contenido visible durante el cambio de escena') }
  }
  if (content.length && coverage < 0.6) add(`el contenido ocupa solo el ${Math.round(coverage * 100)} % del alto útil; revisa el espacio vacío`)
  // Hechos de diseño medidos (no son avisos): explican un cuadro pobre con cifras que el modelo puede corregir.
  // Área: celdas de una rejilla 24×24 del lienzo tocadas por renglones de texto o formas con superficie.
  const grid = new Uint8Array(576)
  for (const r of content) {
    const x0 = Math.max(0, Math.floor(r.left / width * 24)), x1 = Math.min(23, Math.floor((r.right - 0.01) / width * 24))
    const y0 = Math.max(0, Math.floor(r.top / height * 24)), y1 = Math.min(23, Math.floor((r.bottom - 0.01) / height * 24))
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) grid[y * 24 + x] = 1
  }
  let font = 0
  for (const { el, rects } of texts) {
    const size = parseFloat(getComputedStyle(el).fontSize) || 0
    // Una escala de GSAP agranda el renglón sin cambiar font-size: cuenta el tamaño que se ve.
    const line = Math.max(...rects.map((r) => r.height)) / 1.2
    font = Math.max(font, Math.min(size > 0 ? Math.max(size, line) : line, height))
  }
  const design = { font: Math.round(font), area: grid.reduce((n, v) => n + v, 0) / 576, texts: new Set(texts.map((t) => t.el)).size, shapes: shapes.filter(meaningfulShape).length, pictures: shapes.filter((el) => /^(IMG|CANVAS|VIDEO)$/i.test(el.tagName) || /^url\(/.test(getComputedStyle(el).backgroundImage ?? '')).length }
  return { issues, details, unreadData, visibleText: texts.length, coverage, lowerCoverage, lowerText, design }
}

/** Hechos de diseño de un instante, saneados: la página no es de confianza. `null` si no se pudieron medir. */
export function designSample(design) {
  if (!design || typeof design !== 'object') return null
  return Object.fromEntries(['font', 'area', 'texts', 'shapes', 'pictures'].map((key) => [key, Number(design[key])]))
}

/**
 * Todo el clip es texto sobre el fondo, sin ilustración, o con una única figura simple (un círculo, una barra) y ninguna imagen en ningún
 * momento. Las escenas sin texto también cuentan: una foto a pantalla completa entre dos títulos es una imagen del video.
 * Leve: un pedido tipográfico o minimalista lo quiere así.
 */
export function textOnlyNote(samples) {
  const valid = samples.filter((s) => s && Number.isFinite(s.shapes))
  const shapes = Math.max(0, ...valid.map((s) => s.shapes))
  if (valid.filter((s) => s.texts > 0).length < 4 || shapes > 1 || valid.some((s) => s.pictures > 0)) return ''
  const seen = shapes
    ? 'Todo el video es texto y una sola figura simple: no llega a ser una ilustración.'
    : 'Todo el video es texto sobre el fondo: no hay ninguna ilustración, forma ni imagen.'
  return `${seen} Si el pedido no es solo tipográfico o minimalista, dibuja de qué trata (producto, lugar o personaje) con un <svg> grande de figuras rellenas y con detalles que lo hagan reconocible, y reparte el contenido en más de un momento.`
}

/**
 * Diagnóstico de diseño para los cuadros casi lisos que sí declaran texto: la causa no es la visibilidad
 * sino la escala y la ocupación. Devuelve un texto idéntico para todos los instantes (se agrupa en un aviso)
 * con las cifras más desfavorables y una corrección proporcional al formato. Puro: lo prueba la suite.
 */
export function sparseDesignNote(samples, { width, height }) {
  const valid = samples.filter((s) => s && Number.isFinite(s.font) && Number.isFinite(s.area))
  if (!valid.length) return ''
  const short = Math.min(width, height)
  const font = Math.max(...valid.map((s) => s.font))
  const area = Math.max(...valid.map((s) => s.area))
  const texts = Math.max(...valid.map((s) => s.texts ?? 0))
  const shapes = Math.max(...valid.map((s) => s.shapes ?? 0))
  const bg = valid.find((s) => typeof s.background === 'string')?.background
  const title = Math.round(short * 0.11 / 10) * 10, body = Math.round(short * 0.055 / 2) * 2
  const facts = [
    `texto mayor ${font} px = ${Math.round(font / short * 1000) / 10} % del ancho`,
    `contenido en el ${Math.round(area * 100)} % del lienzo`,
    `textos ${texts}, formas ${shapes}`,
    bg && `fondo ${bg}`
  ].filter(Boolean).join('; ')
  return `(${facts}). Es escala, no visibilidad: títulos de ${title}+ px, texto de ${body}+ px, una forma o tarjeta grande por escena y fondo con degradado`
}

/** Color medio de una miniatura RGB, en hexadecimal. */
export function averageColor(rgb) {
  const n = Math.floor(rgb.length / 3)
  if (!n) return ''
  const mean = [0, 1, 2].map((c) => { let s = 0; for (let i = c; i < n * 3; i += 3) s += rgb[i]; return Math.round(s / n) })
  return '#' + mean.map((v) => v.toString(16).padStart(2, '0')).join('')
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

/** Reutiliza miniaturas grises de 64×64. Mide dónde se concentran los bordes, sin leer el texto ni puntuar el estilo. */
export function layoutHint(bytes, duration) {
  const frames = Math.floor(bytes.length / 4096)
  if (duration < 10 || frames < 40) return null
  const samples = []
  const mean = new Float64Array(64)
  for (let i = 0; i < frames; i++) {
    const cells = new Float64Array(64)
    const base = i * 4096
    let total = 0
    for (let y = 1; y < 64; y++) {
      for (let x = 1; x < 64; x++) {
        const p = base + y * 64 + x
        // Suprime diferencias débiles de cuantización y degradados suaves.
        const energy = Math.max(0, Math.abs(bytes[p] - bytes[p - 1]) + Math.abs(bytes[p] - bytes[p - 64]) - 5)
        cells[(y >> 3) * 8 + (x >> 3)] += energy
        total += energy
      }
    }
    if (total < 2500) continue
    for (let k = 0; k < cells.length; k++) {
      cells[k] = Math.sqrt(cells[k] / total)
      mean[k] += cells[k]
    }
    samples.push(cells)
  }
  if (samples.length < frames * 0.8) return null
  // En esta representación cada muestra tiene norma 1. Una media casi unitaria indica muy poca variación.
  const length = Math.hypot(...mean)
  if (length / samples.length < 0.95) return null
  const similar = samples.filter((cells) => cells.reduce((sum, value, i) => sum + value * mean[i], 0) >= 0.93 * length)
  if (similar.length < samples.length * 0.8) return null
  return 'Los detalles visuales se concentran en las mismas zonas durante casi todo el video. Compara los planos. Si solo cambia el texto, muestra la acción o su resultado. Conserva un encuadre fijo cuando sea intencional.'
}

/**
 * Ocupación del lienzo por franjas, sobre las mismas miniaturas grises de 64×64 cada 250 ms.
 * Una franja horizontal sin bordes (texto, ilustración, forma) durante varios segundos es un hueco de composición,
 * aunque el fondo tenga degradado o brillo. Calibrado con MP4 reales (video-calidad/ronda2): salta con la mitad
 * inferior vacía y no con escenas que llenan el alto. Cuadros de fundido casi lisos no cuentan.
 */
export function emptyBands(bytes, duration, step = 0.25, { width = 1080, height = 1920 } = {}) {
  const B = 32, size = 64 * 64, count = Math.floor(bytes.length / size)
  // Mismo criterio en todos los formatos, en proporciones del cuadro (franjas de 1/32 del alto):
  // - hueco: cualquier franja vacía tan alta como un tercio del ancho (en vertical, 6/32 del alto; calibrado con MP4 reales);
  // - desequilibrio: un hueco interior, o un margen que excede al opuesto, de al menos un cuarto del alto
  //   (los márgenes simétricos de un plano centrado no cuentan);
  // - cuadro casi vacío: el contenido cubre menos de un tercio del alto.
  const minRun = Math.max(1, Math.round((B * width) / (3 * height)))
  // Las franjas medidas son las 30 interiores: «menos de un tercio» es más de 20 vacías.
  const offCenter = B / 4, sparse = ((B - 2) * 2) / 3
  if (count < 2 || duration <= 0) return null
  const hits = []
  for (let i = 0; i < count; i++) {
    const energy = new Float64Array(B), base = i * size
    let total = 0
    for (let y = 1; y < 64; y++) for (let x = 1; x < 64; x++) {
      const p = base + y * 64 + x
      // Igual que layoutHint: descarta cuantización y degradados suaves.
      const e = Math.max(0, Math.abs(bytes[p] - bytes[p - 1]) + Math.abs(bytes[p] - bytes[p - 64]) - 6)
      energy[y >> 1] += e
      total += e
    }
    let best = null, inner = null, run = 0, empty = 0
    // La franja exterior (3 %) puede llevar un borde decorativo: no rompe ni crea un hueco.
    for (let k = 1; k < B - 1; k++) {
      run = energy[k] < 60 ? run + 1 : 0
      if (run) empty++
      if (run && (!best || run > best[1] - best[0])) best = [k - run + 1, k + 1]
    }
    let top = 1, bottom = B - 1
    while (top < B - 1 && energy[top] < 60) top++
    while (bottom > top && energy[bottom - 1] < 60) bottom--
    // Huecos entre bloques de contenido (no tocan ningún margen).
    for (let k = top, start = -1; k < bottom; k++) {
      if (energy[k] < 60) { if (start < 0) start = k }
      else if (start >= 0) { if (!inner || k - start > inner[1] - inner[0]) inner = [start, k]; start = -1 }
    }
    const above = top - 1, below = B - 1 - bottom
    const margin = above > below ? [1, top] : [bottom, B - 1]
    let hit = null
    if (total >= 1500 && best) {
      if (best[1] - best[0] >= minRun) hit = best
      else if (inner && inner[1] - inner[0] >= offCenter) hit = inner
      else if (Math.abs(above - below) >= offCenter) hit = margin
      else if (empty > sparse) hit = best
    }
    hits.push(hit)
  }
  const spans = []
  let current = null
  hits.forEach((hit, i) => {
    if (!hit) return
    const t = i * step
    if (current && t - current.end <= 1) { current.end = t; current.hits.push(hit) }
    else { if (current) spans.push(current); current = { start: t, end: t, hits: [hit] } }
  })
  if (current) spans.push(current)
  const median = (values) => values.sort((a, b) => a - b)[values.length >> 1]
  const found = spans.filter((s) => s.end - s.start >= 3).map((s) => ({
    inicio: s.start, fin: Math.min(duration, s.end + step),
    desde: median(s.hits.map((h) => h[0])) / B, hasta: median(s.hits.map((h) => h[1])) / B
  }))
  if (!found.length) return null
  const seconds = found.reduce((n, s) => n + s.fin - s.inicio, 0)
  const pct = (v) => Math.round(v * 100)
  const worst = found.reduce((a, b) => (b.fin - b.inicio > a.fin - a.inicio ? b : a))
  const where = worst.desde >= 0.5 ? 'la parte inferior' : worst.hasta <= 0.5 ? 'la parte superior' : 'el centro'
  // Grave (bloquea) solo si el hueco dura buena parte del clip; un plano corto con márgenes amplios queda como sugerencia.
  const serious = seconds / duration >= 0.35
  return {
    tramos: found,
    grave: serious,
    aviso: `${found.slice(0, 3).map((s) => `${Number(s.inicio.toFixed(2))}–${Number(s.fin.toFixed(2))} s`).join(' y ')}: ${serious ? 'lienzo vacío' : 'franja sin contenido'} en ${where}, del ${pct(worst.desde)} % al ${pct(worst.hasta)} % del alto (unos ${Math.round((worst.hasta - worst.desde) * height)} px) durante el ${pct(Math.min(1, seconds / duration))} % del clip. Ocupa esa franja en cada escena: agranda o baja la ilustración, añade una tarjeta, forma o dato, o reparte título, texto e imagen por todo el alto [lienzo]`
  }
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

/**
 * Corre en la página (autocontenida: Puppeteer la serializa). Textos visibles con su tamaño en pantalla y su
 * opacidad VISIBLE: la propia por la de los fondos que se pintan encima (la escena siguiente que entra con fondo
 * opaco apaga los textos de la anterior aunque su opacidad CSS siga en 1). Solo datos acotados; no decide nada.
 */
export function textSamples({ width, height }) {
  const stage = document.querySelector('[data-composition-id]')
  if (!stage) return []
  const alphaOf = (color) => {
    if (!color || color === 'transparent') return 0
    if (!color.includes('/') && color.split(',').length !== 4) return 1
    const m = /(?:,|\/)\s*(\d*\.?\d+)(%?)\s*\)$/.exec(color)
    return m ? Number(m[1]) / (m[2] ? 100 : 1) : 1
  }
  const opacityOf = (el) => {
    let o = 1
    for (let p = el; p; p = p.parentElement) {
      const s = getComputedStyle(p)
      if (s.display === 'none' || ['hidden', 'collapse'].includes(s.visibility)) return 0
      o *= Number(s.opacity || '1')
    }
    return o
  }
  // Cobertura de un fondo pintado encima del texto (0 = transparente). Un degradado cuenta por su color más opaco.
  const coverOf = (el) => {
    const s = getComputedStyle(el)
    let a = alphaOf(s.backgroundColor)
    const image = s.backgroundImage
    if (image && image !== 'none') {
      if (/url\(/.test(image)) a = 1
      else for (const c of image.match(/rgba?\([^)]*\)|#[0-9a-f]{3,8}\b/gi) ?? []) a = Math.max(a, c.startsWith('#') ? 1 : alphaOf(c))
    }
    if (/^(IMG|CANVAS|VIDEO)$/.test(el.tagName)) a = 1
    return Math.min(1, a) * opacityOf(el)
  }
  const style = document.createElement('style')
  style.textContent = '*{pointer-events:auto!important}'
  document.head.appendChild(style)
  const out = []
  // Líneas dibujadas (separadores, horizontes, conectores): un trazo fino y largo, con sus dos extremos en pantalla.
  const segmentOf = (el) => {
    const s = getComputedStyle(el)
    if (el.tagName.toLowerCase() === 'line') {
      const m = el.getScreenCTM?.()
      const w = m ? (parseFloat(s.strokeWidth) || 0) * Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) : 0
      if (!(w >= 1.5 && w <= 14) || alphaOf(s.stroke === 'none' ? '' : s.stroke) * Number(s.strokeOpacity || '1') * opacityOf(el) < 0.5) return null
      const at = (x, y) => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f]
      return [...at(el.x1.baseVal.value, el.y1.baseVal.value), ...at(el.x2.baseVal.value, el.y2.baseVal.value)]
    }
    if (el.ownerSVGElement && el.tagName.toLowerCase() !== 'rect') return null
    const b = el.getBoundingClientRect()
    if (!(b.height >= 1.5 && b.height <= 14 && b.width >= b.height * 12)) return null
    const border = Math.max(...['Top', 'Bottom'].map((k) => parseFloat(s[`border${k}Width`]) > 0 && s[`border${k}Style`] !== 'none' ? alphaOf(s[`border${k}Color`]) : 0))
    const paint = el.ownerSVGElement ? alphaOf(s.fill === 'none' ? '' : s.fill) * opacityOf(el) : Math.max(coverOf(el), border * opacityOf(el))
    return paint >= 0.5 ? [b.left, b.top + b.height / 2, b.right, b.top + b.height / 2] : null
  }
  // ¿Alguna línea tacha este renglón? Solo cuenta la franja de las letras (ni subrayados ni líneas sobre el texto), si cubre
  // al menos medio renglón, sobresale de él (un tachado a propósito, como el del precio anterior, mide lo mismo que su texto)
  // y se ve: ni la tapa otra capa ni el fondo del propio texto.
  const crossedBy = (el, r) => {
    const top = r.top + r.height * 0.3, bottom = r.top + r.height * 0.74
    for (const { line, seg: [x1, y1, x2, y2] } of lines) {
      if (line.contains(el) || el.contains(line)) continue
      if (Math.abs(x2 - x1) <= r.width * 1.3) continue
      const yAt = (x) => y1 + (y2 - y1) * (x - x1) / (x2 - x1)
      let hits = 0
      for (let i = 0; i < 12; i++) {
        const x = r.left + r.width * (i + 0.5) / 12, y = yAt(x)
        if (x < Math.min(x1, x2) || x > Math.max(x1, x2) || y < top || y > bottom || x < 0 || x >= width || y < 0 || y >= height) continue
        const stack = document.elementsFromPoint(x, y), at = stack.indexOf(line)
        if (at >= 0 && stack.slice(0, at).every((above) => coverOf(above) < 0.5)) hits++
      }
      // Un trazo discontinuo solo se encuentra en sus rayas: basta con un tercio de los puntos.
      if (hits >= 4) return line.id ? '#' + line.id.slice(0, 60) : line.classList?.[0] ? '.' + line.classList[0].slice(0, 60) : line.tagName.toLowerCase()
    }
    return ''
  }
  let lines = [], cut = false
  try {
    lines = [...stage.querySelectorAll('*')].slice(0, 2000).flatMap((line) => {
      const seg = segmentOf(line)
      return seg ? [{ line, seg }] : []
    }).slice(0, 60)
    // En el orden en que se leen: «Ra<span>í</span>z» son tres nodos, y visitados por elemento salían como «Ra z í».
    const nodes = []
    const collect = (parent) => {
      for (const child of parent.childNodes) {
        if (child.nodeType === 1) collect(child)
        else if (child.nodeType === 3 && child.textContent.trim()) {
          if (nodes.length >= 400) { cut = true; return }
          nodes.push(child)
        }
      }
    }
    collect(stage)
    for (let i = 0, n = 0; i < nodes.length; i++) {
      const node = nodes[i]
      const text = node.textContent.replace(/\s+/g, ' ').trim()
      const el = node.parentElement
      if (!text || !el || /^(SCRIPT|STYLE|TITLE)$/.test(el.tagName) || el.closest('[data-lazunox-input]')) continue
      const own = opacityOf(el)
      if (own < 0.05) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      const rects = [...range.getClientRects()].filter((r) => r.width > 1 && r.height > 1 && r.right > 0 && r.bottom > 0 && r.left < width && r.top < height).slice(0, 6)
      if (!rects.length) continue
      if (n >= 120) { cut = true; break }
      n++
      if (text.length > 600) cut = true
      const box = el.getBoundingClientRect()
      const scale = el.offsetWidth > 0 ? box.width / el.offsetWidth : 1
      const size = (parseFloat(getComputedStyle(el).fontSize) || 0) * (Number.isFinite(scale) && scale > 0 ? scale : 1)
      let visible = own
      const r0 = rects[0]
      const x = Math.min(width - 1, Math.max(0, r0.left + r0.width / 2)), y = Math.min(height - 1, Math.max(0, r0.top + r0.height / 2))
      for (const above of document.elementsFromPoint(x, y)) {
        if (above === el || above.contains(el)) break
        if (el.contains(above)) continue
        visible *= 1 - coverOf(above)
        if (visible < 0.02) break
      }
      let id = ''
      for (let p = el; p && p !== stage; p = p.parentElement) if (p.id) { id = '#' + p.id.slice(0, 60); break }
      const block = el.closest('p,h1,h2,h3,h4,h5,h6,li,button') ?? el
      const line = visible >= 0.5 && rects.reduce((found, r) => found || crossedBy(el, r), '')
      out.push({
        ...(line && { line }),
        text: text.slice(0, 600), sel: id || el.tagName.toLowerCase(), block: (block.id || '') + ':' + [...(block.parentElement?.children ?? [])].indexOf(block) + ':' + block.tagName,
        size: Math.round(size * 10) / 10, alpha: Math.round(visible * 100) / 100,
        rects: rects.map((r) => [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)])
      })
    }
  } finally {
    style.remove()
  }
  // Algún tope dejó textos fuera: quien los lea no puede afirmar que uno falta.
  if (cut) out.push({ cut })
  return out
}

/** La página no es de confianza: solo pasan cadenas cortas sin controles y números finitos, con topes. */
export function cleanTextSamples(raw) {
  if (!Array.isArray(raw)) return []
  const str = (v, n) => typeof v === 'string' ? v.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, n) : ''
  const num = (v) => typeof v === 'number' && Number.isFinite(v) ? v : NaN
  return raw.slice(0, 120).flatMap((t) => {
    const rects = Array.isArray(t?.rects) ? t.rects.slice(0, 6).filter((r) => Array.isArray(r) && r.length === 4 && r.every((v) => Number.isFinite(v))) : []
    const item = { text: str(t?.text, 600), sel: str(t?.sel, 80), block: str(t?.block, 80), size: num(t?.size), alpha: num(t?.alpha), rects }
    const line = str(t?.line, 80)
    return item.text && rects.length && Number.isFinite(item.size) && Number.isFinite(item.alpha) ? [line ? { ...item, line } : item] : []
  })
}

/** Textos de un instante. `cut`: la medición no llegó a leerlo todo (o no pudo leer nada). */
export function textSample(time, raw) {
  const cut = !Array.isArray(raw) || raw.some((t) => t?.cut === true)
  return { time, items: cleanTextSamples(raw), ...(cut && { cut }) }
}

/** Letras sueltas, símbolos y cifras de un carácter animados por separado no son un texto que leer. */
const readable = (text) => (String(text).match(/\p{L}|\p{N}/gu) ?? []).length >= 3

/**
 * Texto demasiado pequeño para un teléfono: su tamaño asentado (el mayor con el que se ve con opacidad ≥ 0,5,
 * así una entrada con escala no cuenta) queda bajo el 2,6 % del lado corto (28 px a 1080), el piso de la guía.
 * Leve: no bloquea. Calibrado con los MP4 reales de video-calidad/ronda5.
 */
export function smallTextFindings(samples, { width, height }) {
  const floor = Math.round(Math.min(width, height) * 0.026)
  const body = width > height ? 40 : 48
  const settled = new Map()
  for (const { items } of samples) for (const item of items ?? []) {
    if (!readable(item.text) || !(item.alpha >= 0.5) || !Number.isFinite(item.size)) continue
    const key = item.sel + '|' + item.text
    const seen = settled.get(key)
    if (!seen || item.size > seen.size) settled.set(key, { text: item.text, sel: item.sel, size: item.size })
  }
  const small = [...settled.values()].filter((t) => t.size < floor - 0.5).sort((a, b) => a.size - b.size)
  if (!small.length) return []
  const list = small.slice(0, 3).map((t) => `"${t.text.slice(0, 40)}" (${Math.round(t.size)} px)`).join(', ')
  return [{ code: 'texto-pequeno', message: `texto demasiado pequeño para leerlo en un teléfono: ${list}${small.length > 3 ? ` y ${small.length - 3} más` : ''}. El mínimo es ${floor} px en este lienzo; súbelo a ${body} px o más (o quítalo si sobra) [textos]` }]
}

/**
 * Dos textos distintos que se ven a la vez en el mismo sitio (fundido entre escenas o maquetación encimada).
 * Cuenta solo la tinta aproximada de cada renglón (sin el interlineado) y la opacidad visible de ambos ≥ 0,35,
 * durante al menos 3 muestras y 0,1 s. Leve: no bloquea. Calibrado con los MP4 reales de video-calidad/ronda5.
 */
export function crossingTextFindings(samples) {
  const ink = (r) => { const h = r[3] - r[1]; return [r[0], r[1] + h * 0.22, r[2], r[3] - h * 0.04] }
  const area = (r) => Math.max(0, r[2] - r[0]) * Math.max(0, r[3] - r[1])
  const overlap = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]))
  const pairs = new Map()
  for (const { time, items } of [...samples].sort((a, b) => a.time - b.time)) {
    const shown = (items ?? []).filter((t) => readable(t.text) && t.alpha >= 0.35 && Array.isArray(t.rects))
    for (let i = 0; i < shown.length; i++) for (let j = i + 1; j < shown.length; j++) {
      const a = shown[i], b = shown[j]
      if (a.block === b.block && a.sel === b.sel) continue
      if (a.text.trim().toLowerCase() === b.text.trim().toLowerCase()) continue
      const ia = a.rects.map(ink), ib = b.rects.map(ink)
      const common = ia.reduce((n, x) => n + ib.reduce((m, y) => m + overlap(x, y), 0), 0)
      const smaller = Math.min(ia.reduce((n, x) => n + area(x), 0), ib.reduce((n, y) => n + area(y), 0))
      if (!smaller || common / smaller < 0.1) continue
      const [first, second] = a.text < b.text ? [a, b] : [b, a]
      const key = first.text + '\u0000' + second.text
      const list = pairs.get(key) ?? { first, second, times: [] }
      list.times.push(time)
      pairs.set(key, list)
    }
  }
  const spans = []
  for (const { first, second, times } of pairs.values()) {
    let run = [times[0]]
    const flush = () => { if (run.length >= 3 && run.at(-1) - run[0] >= 0.1 - 1e-9) spans.push({ first, second, start: run[0], end: run.at(-1) }) }
    for (const t of times.slice(1)) {
      if (t - run.at(-1) <= 0.26) run.push(t)
      else { flush(); run = [t] }
    }
    flush()
  }
  const round = (n) => Number(n.toFixed(2))
  return spans.sort((a, b) => a.start - b.start).slice(0, 3).map(({ first, second, start, end }) => {
    const q = (t) => `"${t.text.slice(0, 32)}"`
    return {
      code: 'textos-cruzados',
      message: `${round(start)}–${round(end)} s: los textos ${q(first)} y ${q(second)} se ven a la vez en el mismo sitio y se mezclan. Si es un cambio de escena, que uno termine de salir antes de que entre el otro (o ponlos en zonas distintas); si conviven, sepáralos [${first.sel}]`
    }
  })
}

/**
 * Una línea del dibujo (horizonte, separador, conector) que cruza las letras de un texto en reposo: medio segundo seguido o más.
 * Leve: no bloquea. Los subrayados, los tachados a propósito y las líneas tapadas por el fondo del texto no llegan aquí.
 */
export function crossedByLineFindings(samples) {
  const seen = new Map()
  for (const { time, items } of [...samples].sort((a, b) => a.time - b.time)) for (const t of items ?? []) {
    if (!t.line || !readable(t.text)) continue
    const key = t.sel + '|' + t.text
    const spans = seen.get(key) ?? []
    const last = spans.at(-1)
    if (last && time - last.end <= 0.26) last.end = time
    else spans.push({ item: t, start: time, end: time })
    seen.set(key, spans)
  }
  const round = (n) => Number(n.toFixed(2))
  return [...seen.values()].flat().filter((s) => s.end - s.start >= 0.5 - 1e-9).sort((a, b) => a.start - b.start).slice(0, 3).map(({ item, start, end }) => ({
    code: 'linea-sobre-texto',
    message: `${round(start)}–${round(end)} s: una línea del dibujo (${item.line}) cruza las letras de "${item.text.slice(0, 40)}" y parece tachado. Mueve el texto o la línea, o dale al texto un fondo sólido [${item.sel}]`
  }))
}

/**
 * Instantes en los que medir el contraste real: los menos posibles que muestren cada texto asentado (opaco y quieto entre dos
 * muestras seguidas). Un texto que entra o sale no se mide.
 */
export function contrastTimes(samples, limit = 5) {
  const ordered = [...samples].sort((a, b) => a.time - b.time)
  const keyOf = (t) => t.sel + '|' + t.text
  const still = ordered.map(({ time, items }, i) => {
    const next = new Map((ordered[i + 1]?.items ?? []).map((t) => [keyOf(t), t]))
    return { time, items: (items ?? []).filter((t) => {
      const n = next.get(keyOf(t))
      return n && readable(t.text) && t.alpha >= 0.9 && n.alpha >= 0.9 && t.rects.length === n.rects.length &&
        t.rects.every((r, k) => r.every((v, c) => Math.abs(v - n.rects[k][c]) <= 4))
    }) }
  })
  const pending = new Set(still.flatMap((s) => s.items.map(keyOf)))
  const chosen = []
  while (pending.size && chosen.length < limit) {
    const best = still.map((s) => ({ time: s.time, items: s.items.filter((t) => pending.has(keyOf(t))) })).reduce((a, b) => b.items.length > a.items.length ? b : a)
    if (!best.items.length) break
    chosen.push(best)
    for (const t of best.items) pending.delete(keyOf(t))
  }
  return chosen
}

/**
 * Corre en la página: con `true` oculta solo las letras (y su sombra) para fotografiar lo que tienen detrás; con `'molde'` las pinta de un
 * color imposible para saber dónde están aunque su color sea el del fondo; con `false` las devuelve. El molde no pinta lo que el autor hizo
 * tenue o solo de contorno: eso es una marca de agua o un estilo, no un texto perdido.
 */
export function toggleTextInk(mode) {
  document.getElementById('lzx-sin-letras')?.remove()
  for (const el of document.querySelectorAll('[data-lzx-tinta]')) el.removeAttribute('data-lzx-tinta')
  if (!mode) return
  const alphaOf = (color) => {
    if (!color || color === 'none' || color === 'transparent') return 0
    const alpha = /(?:,[^,]*,[^,]*,|\/)\s*(\d*\.?\d+)(%?)\s*\)$/.exec(color)
    return alpha ? Number(alpha[1]) / (alpha[2] ? 100 : 1) : 1
  }
  for (const el of document.querySelectorAll('[data-composition-id] *')) {
    if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue
    const s = getComputedStyle(el)
    const clipped = s.webkitBackgroundClip === 'text' || s.backgroundClip === 'text' // letras rellenas con un degradado
    const solid = el.ownerSVGElement ? alphaOf(s.fill) * Number(s.fillOpacity || '1') : alphaOf(s.webkitTextFillColor || s.color)
    if (clipped) el.setAttribute('data-lzx-tinta', 'recorte')
    else if (solid < 0.5) el.setAttribute('data-lzx-tinta', 'tenue')
  }
  const all = '[data-composition-id],[data-composition-id] *'
  const paint = (color, not = '') => `:is(${all})${not}{color:${color}!important;-webkit-text-fill-color:${color}!important}` +
    `:is([data-composition-id] text,[data-composition-id] tspan)${not}{fill:${color}!important}`
  const style = document.createElement('style')
  style.id = 'lzx-sin-letras'
  style.textContent = `:is(${all}){transition:none!important;-webkit-text-stroke-color:transparent!important;text-shadow:none!important}` +
    ':is([data-composition-id] text,[data-composition-id] tspan){stroke:transparent!important}' +
    '[data-lzx-tinta=recorte]{background:none!important}' + paint('transparent') +
    (mode === 'molde' ? paint('#f0f', ':not([data-lzx-tinta=tenue])') : '')
  document.head.append(style)
}

/**
 * Contraste real de un texto con lo que tiene detrás, sea fondo, degradado, foto o dibujo: compara el cuadro con y sin letras.
 * Devuelve la parte del texto (0 a 1) cuyo contraste WCAG no llega a 1,5:1. `ink`, `back` y `mold` son RGB de `width`×`height`; `mold`
 * (opcional) dice dónde hay letras cuando su color es casi el del fondo y no se distinguen de un espacio.
 */
export function paleShare({ ink, back, mold, width, height, scale = 1 }, rects) {
  const linear = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }
  const luminance = (px, i) => 0.2126 * linear(px[i]) + 0.7152 * linear(px[i + 1]) + 0.0722 * linear(px[i + 2])
  let cells = 0, pale = 0
  for (const rect of rects) {
    const [left, top, right, bottom] = rect.map((v) => Math.round(v * scale))
    const step = Math.max(6, Math.round((bottom - top) * 0.6))
    for (let x0 = left; x0 < right; x0 += step) {
      const ratios = []
      let seen = 0, lost = 0
      for (let y = Math.max(0, top); y < Math.min(height, bottom); y++) for (let x = Math.max(0, x0); x < Math.min(width, right, x0 + step); x++) {
        const i = (y * width + x) * 3
        seen++
        if (Math.max(Math.abs(ink[i] - back[i]), Math.abs(ink[i + 1] - back[i + 1]), Math.abs(ink[i + 2] - back[i + 2])) < 24) {
          if (mold && Math.max(Math.abs(mold[i] - back[i]), Math.abs(mold[i + 1] - back[i + 1]), Math.abs(mold[i + 2] - back[i + 2])) >= 96) lost++
          continue
        }
        const a = luminance(ink, i), b = luminance(back, i)
        ratios.push((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05))
      }
      // Un espacio entre palabras no tiene tinta: no cuenta. Una letra del color del fondo tampoco la muestra, pero sí deja molde.
      if (!seen || ratios.length < seen * 0.03) {
        if (seen && lost >= seen * 0.08) { cells++; pale++ }
        continue
      }
      cells++
      ratios.sort((a, b) => a - b)
      if (ratios[Math.floor(ratios.length * 0.9)] < 1.5) pale++
    }
  }
  return pale >= 3 ? pale / cells : 0
}

/** Textos asentados que se pierden sobre el dibujo que tienen detrás. Leve, salvo que se pierda la mitad del texto: «casi ilegible» frena el primer render. */
export function paleTextFindings(shots) {
  return shots.flatMap(({ time, items, ...frame }) => items.flatMap((t) => {
    const share = paleShare(frame, t.rects)
    return share < 0.3 ? [] : [{ time, share, code: 'contraste-dibujo', message: `el texto "${t.text.slice(0, 40)}" ${share >= 0.5 ? 'queda casi ilegible: ' : ''}se confunde con lo que tiene detrás en el ${Math.round(share * 100)} % de sus letras. Cambia su color, muévelo o ponle un fondo sólido [${t.sel}]` }]
  })).sort((a, b) => b.share - a.share).slice(0, 3).map(({ share, ...finding }) => finding)
}

/**
 * Lo que se lee en cada instante, en el orden del documento, para compararlo con los datos del pedido. `limit` es el tamaño máximo de la
 * lista ya escrita en JSON (con sus escapes). Un instante contenido en el anterior o en el siguiente (un texto que se escribe poco a poco)
 * no se repite. Si no cabe todo, conserva los textos que cada instante estrena, repartidos por todo el clip, y lo dice en `recortado`:
 * lo que falte en una lista recortada no se puede dar por ausente del video.
 */
export function readableText(samples, limit = 32 * 1024) {
  const fits = (list) => JSON.stringify(list).length <= limit
  const shown = samples.map(({ items }) => (items ?? []).filter((t) => t.alpha >= 0.5).map((t) => t.text)).filter((texts) => texts.length)
  let recortado = samples.some((s) => s.cut === true)
  const whole = []
  for (const text of shown.map((texts) => texts.join(' '))) {
    const last = whole.at(-1)
    if (last?.includes(text)) continue
    if (last !== undefined && text.includes(last)) whole.pop()
    whole.push(text)
  }
  let textos = [...new Set(whole)]
  if (fits(textos)) return { textos, recortado }
  recortado = true
  for (let step = 1; ; step *= 2) {
    const seen = new Set()
    textos = shown.filter((_, i) => i % step === 0 || i === shown.length - 1).flatMap((texts) => {
      const fresh = texts.filter((t) => !seen.has(t))
      for (const t of fresh) seen.add(t)
      return fresh.length ? [fresh.join(' ')] : []
    })
    if (fits(textos)) return { textos, recortado }
    if (step >= shown.length) break
  }
  // Ni el primer y el último instante caben enteros.
  while (textos.length && !fits(textos)) textos = textos.map((t) => t.slice(0, Math.floor(t.length / 2))).filter(Boolean)
  return { textos, recortado }
}
/** Solo la lista, con su tope por defecto. */
export function readableFrames(samples) {
  return readableText(samples).textos
}

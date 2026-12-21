// Serialized into the composition page. Work once, after the fonts load, never on each seek.
export function refineLayout() {
  const stage = document.querySelector('[data-composition-id]')
  if (!stage) return 0
  const width = Number(stage.getAttribute('data-width')), height = Number(stage.getAttribute('data-height'))
  const full = (el) => {
    const r = el.getBoundingClientRect()
    return !r.left && !r.top && r.width === width && r.height === height && getComputedStyle(el).transform === 'none'
  }
  if (!(width >= 540 && height > width) || !full(stage) || stage.children.length > 160) return 0
  // An initially neutral camera or box animated by position must keep the author's coordinates.
  const locked = new Set()
  const tweens = window.__timelines?.main?.getChildren?.(true, true, false) ?? []
  // Las ondas y partículas suelen reutilizar unos pocos nodos en cientos de pasos.
  // Limita el trabajo total sin descartar la revisión por el número de barras.
  if (!Array.isArray(tweens) || tweens.length > 4096) return 0
  let targetBudget = 8192
  const geometry = (v) => v && typeof v === 'object' && (
    ['left', 'right', 'top', 'bottom', 'width', 'height', 'fontSize', 'xPercent', 'motionPath', 'transform'].some(k => k in v) ||
    ['scale', 'scaleX', 'scaleY'].some(k => k in v && !(Number(v[k]) >= 0.92 && Number(v[k]) <= 1.08)))
  for (const tween of tweens) {
    if (!geometry(tween.vars) && !geometry(tween.vars?.startAt)) continue
    const targets = tween.targets?.()
    if (!Array.isArray(targets) || targets.length > 256 || (targetBudget -= targets.length) < 0) return 0
    for (const target of targets) locked.add(target)
  }
  if (locked.has(stage)) return 0
  const safe = { left: 90, right: width - 90, top: 200, bottom: height - 200 }
  const media = 'img, video, svg, canvas, picture, iframe, [data-composition-src]'
  const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
  const outside = (r) => r.left < safe.left - 1 || r.right > safe.right + 1 || r.top < safe.top - 1 || r.bottom > safe.bottom + 1
  const entrance = (transform) => {
    if (transform === 'none') return true
    const matrix = transform.match(/^matrix\(([^)]+)\)$/)
    if (!matrix) return false
    const [sx, b, c, sy, x, y] = matrix[1].split(',').map(Number)
    return sx === sy && sx >= 1 && sx <= 1.08 && !b && !c && !x && Math.abs(y) <= 80
  }
  const scopes = [stage, ...Array.from(stage.children).filter((el) => el.matches('section, .clip, [data-beat]') && full(el))]
  let changed = 0, budget = 256
  for (const scope of scopes) {
    if (scope.children.length > 160 || locked.has(scope) || getComputedStyle(scope).backgroundImage.includes('url(')) continue
    const layers = Array.from(scope.children, (node) => {
      const css = getComputedStyle(node)
      const image = node.matches(media) || !!node.querySelector(media) || css.backgroundImage.includes('url(')
      const glow = !image && !node.childNodes.length && css.backgroundImage.includes('gradient(') && css.backgroundImage.includes('rgba(')
      return { node, image, glow }
    })
    for (const el of scope.children) {
      if (--budget < 0) return changed
      if (!/^(DIV|P|H[1-6]|SPAN|ASIDE|LABEL|HEADER|FOOTER)$/.test(el.tagName) || el.children.length > 10) continue
      const s = getComputedStyle(el)
      if (s.position !== 'absolute' || el.offsetParent !== scope || s.direction !== 'ltr' || !entrance(s.transform) ||
          s.backgroundImage.includes('url(') || s.animationName !== 'none' || s.transitionDuration !== '0s') continue
      // Never detach text from a screenshot, camera layer, kinetic lettering or nested component.
      const nodes = [el, ...el.children]
      if (nodes.slice(1).some((n) => n.children.length || !/^(SPAN|EM|B|STRONG|I|SMALL|BR)$/.test(n.tagName) ||
          getComputedStyle(n).position !== 'static' || getComputedStyle(n).transform !== 'none')) continue
      if (nodes.some((n) => n.childNodes.length > 32 || locked.has(n))) continue
      const texts = nodes.flatMap((n) => Array.from(n.childNodes).filter((t) => t.nodeType === 3 && t.textContent.trim()))
      if (!texts.length || texts.length > 12 || el.textContent.length > 500) continue
      // Range boxes give real line widths, including overlong nowrap captions. Measure resting
      // coordinates independently of a small vertical slide or scale at the start of a tween.
      const measure = () => {
        const box = el.getBoundingClientRect()
        if (!box.width || !box.height) return null
        const rects = texts.flatMap((text) => {
          const range = document.createRange()
          range.selectNodeContents(text)
          return Array.from(range.getClientRects()).filter((r) => r.width && r.height)
        })
        if (!rects.length) return null
        return {
          left: Math.min(el.offsetLeft, box.left) + Math.min(...rects.map((r) => r.left)) - box.left,
          right: Math.max(el.offsetLeft + el.offsetWidth, box.right) - (box.right - Math.max(...rects.map((r) => r.right))),
          top: Math.min(el.offsetTop, box.top) + Math.min(...rects.map((r) => r.top)) - box.top,
          bottom: Math.max(el.offsetTop + el.offsetHeight, box.bottom) - (box.bottom - Math.max(...rects.map((r) => r.bottom)))
        }
      }
      const before = measure()
      if (!before || !outside(before) || before.left < -1 || before.top < -1 || before.left >= width || before.top >= height) continue
      // An invisible, smaller media layer can belong to a later shot. Never move a
      // caption that is laid over a visible photo or shares a larger camera surface.
      if (layers.some(({ node, image }) => {
        if (!image) return false
        const r = node.getBoundingClientRect()
        return overlaps(before, r) && (Number(getComputedStyle(node).opacity) > 0 || r.width >= before.right - before.left)
      })) continue
      const original = el.getAttribute('style')
      let keep = false
      try {
        if (before.right - before.left > safe.right - safe.left) {
          const padding = el.offsetWidth - parseFloat(s.width)
          el.style.width = Math.min(parseFloat(s.width), safe.right - safe.left - padding) + 'px'
          if (s.whiteSpace === 'nowrap') el.style.whiteSpace = 'normal'
        }
        const wrapped = measure()
        if (!wrapped) continue
        const dx = Math.max(0, safe.left - wrapped.left) + Math.min(0, safe.right - wrapped.right)
        const dy = Math.max(0, safe.top - wrapped.top) + Math.min(0, safe.bottom - wrapped.bottom)
        if (dx) el.style.left = parseFloat(s.left) + dx + 'px'
        if (dy) el.style.top = parseFloat(s.top) + dy + 'px'
        const after = measure()
        if (!after || outside(after) || nodes.some((n) => (n.clientWidth && n.scrollWidth > n.clientWidth + 3) ||
            (n.clientHeight && n.scrollHeight > n.clientHeight + 3 && n !== el && getComputedStyle(n).overflowY !== 'visible'))) continue
        if (after.bottom - after.top > el.offsetHeight + Math.abs(el.offsetTop - el.getBoundingClientRect().top) + parseFloat(s.fontSize) * 0.4) continue
        if (layers.some(({ node, glow }) => {
          if (node === el || glow) return false
          const r = node.getBoundingClientRect()
          return r.width && r.height && overlaps(after, r) && !overlaps(before, r)
        })) continue
        keep = true
        changed++
      } finally {
        if (!keep) {
          if (original === null) el.removeAttribute('style')
          else el.setAttribute('style', original)
        }
      }
    }
  }
  // Una palabra indivisible en un encabezado en flujo no se arregla moviendo la caja.
  // Ajuste tipográfico acotado, sólo en columnas de texto de una línea sin cámara.
  const columns = Array.from(stage.children).filter((el) => el.matches('section, article, .clip, [data-beat]'))
  for (const column of columns) {
    const css = getComputedStyle(column)
    if (column.children.length > 16 || locked.has(column) || column.querySelector(media) ||
        css.display !== 'block' || !entrance(css.transform) || css.backgroundImage !== 'none' ||
        css.animationName !== 'none' || css.transitionDuration !== '0s') continue
    const headings = [...column.children].filter((el) => /^H[1-6]$/.test(el.tagName))
    for (const el of headings) {
      if (--budget < 0) return changed
      if (locked.has(el) || el.childElementCount || !/^\S{2,80}$/u.test(el.textContent.trim())) continue
      const s = getComputedStyle(el)
      const size = parseFloat(s.fontSize)
      if (s.position !== 'static' || s.display !== 'block' || s.transform !== 'none' ||
          s.transitionDuration !== '0s' || s.animationName !== 'none' || size < 48 ||
          el.clientWidth < width / 2 || el.scrollWidth <= el.clientWidth + 3) continue
      const range = document.createRange()
      range.selectNodeContents(el.firstChild)
      const lines = range.getClientRects()
      if (lines.length !== 1 || lines[0].width <= el.clientWidth) continue
      const fit = Math.floor(size * (el.clientWidth - 4) / lines[0].width)
      if (!(fit >= Math.max(48, size * 0.78) && fit < size)) continue
      const original = el.getAttribute('style')
      el.style.fontSize = fit + 'px'
      const after = range.getClientRects()
      if (after.length === 1 && !outside(after[0]) && el.scrollWidth <= el.clientWidth + 1) changed++
      else if (original === null) el.removeAttribute('style')
      else el.setAttribute('style', original)
    }
  }
  return changed
}

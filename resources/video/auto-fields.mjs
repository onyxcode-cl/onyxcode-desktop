/** Dentro del navegador aislado. Ajusta el fondo de campos simulados sobre una captura.
 * No es OCR ni una garantía de anonimización. Nunca devuelve píxeles ni escribe en la imagen. */
export function refineFields(hidePicker) {
  const changes = { campos: 0, selectores: 0 }
  const stage = document.querySelector('[data-composition-id]')
  if (!stage) return changes
  for (const img of Array.from(stage.querySelectorAll('img')).slice(0, 24)) {
    const host = img.parentElement
    const w = img.offsetWidth, h = img.offsetHeight
    if (!img.naturalWidth || !img.naturalHeight || !host || host.children.length > 48 ||
        w < 360 || h < 180 || w > 4096 || h > 4096 || img.offsetParent !== host ||
        Math.abs((w / h) / (img.naturalWidth / img.naturalHeight) - 1) > 0.01 ||
        getComputedStyle(img).transform !== 'none') continue
    const layers = [...host.children].filter(el => el.tagName === 'DIV' && el.offsetParent === host &&
      !el.childElementCount && !el.textContent.trim() && getComputedStyle(el).position === 'absolute')
    // Evita interpretar rótulos, titulares o una foto sin un campo de escritura como UI.
    const field = layers.find(el => el.hasAttribute('data-lazunox-input') ||
      (getComputedStyle(el).whiteSpace === 'pre-wrap' && el.offsetHeight === 0))
    if (!field) continue
    const x = field.offsetLeft, y = field.offsetTop, width = field.offsetWidth
    const em = parseFloat(getComputedStyle(field).fontSize)
    const height = Math.ceil(em * 5.5)
    if (!(em >= 14 && em <= 80 && width >= 12 * em && width <= 2048 &&
      x >= img.offsetLeft && x + width <= img.offsetLeft + w && y >= img.offsetTop && y + height <= img.offsetTop + h)) continue
    const plate = layers.find(el => el !== field && el.offsetWidth >= width * 0.75 && el.offsetWidth <= width * 1.2 &&
      Math.abs(el.offsetLeft - x) <= em && Math.abs(el.offsetTop - y) <= em &&
      el.offsetHeight >= em && el.offsetHeight <= 3 * em && /^rgb\(/.test(getComputedStyle(el).backgroundColor))
    if (!plate && !field.hasAttribute('data-lazunox-input')) continue
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) continue
    let pixels
    try {
      ctx.drawImage(img, img.offsetLeft - x, img.offsetTop - y, w, h)
      pixels = ctx.getImageData(0, 0, width, height).data
    } catch { continue }
    const p = 4 * (Math.floor(em / 2) * width + Math.floor(width / 2))
    const [r, g, b, alpha] = pixels.subarray(p, p + 4)
    if (alpha !== 255) continue
    const delta = (col, row) => {
      const i = (row * width + col) * 4
      return Math.max(Math.abs(pixels[i] - r), Math.abs(pixels[i + 1] - g), Math.abs(pixels[i + 2] - b))
    }
    let matching = 0, total = 0
    for (let j = 0; j < em * 1.8; j += 3) for (let i = 0; i < width; i += 4) {
      if (delta(i, j) < 6) matching++
      total++
    }
    if (matching < total * 0.84) continue
    const background = `rgb(${r},${g},${b})`
    if (plate) Object.assign(plate.style, { left: x - 2 + 'px', top: y + 'px', width: width + 2 + 'px', background })
    else field.style.backgroundColor = background
    for (let panel = host; panel && panel !== stage; panel = panel.parentElement) {
      if (getComputedStyle(panel).overflow === 'hidden') {
        panel.setAttribute('data-lazunox-field', '')
        break
      }
    }
    changes.campos++
    if (!hidePicker) continue
    // Sólo a petición expresa. Busca un botón compacto a la derecha y una etiqueta
    // aislada a su izquierda. Si la forma es ambigua no se oculta nada por inferencia.
    let best = 0, center = 0, end = 0
    for (let j = Math.ceil(em * 2); j < height - em * 0.6; j++) {
      let hits = 0, right = 0
      for (let i = width - 1; i >= width - 2.5 * em; i--) {
        if (delta(i, j) > 48) { hits++; right ||= i }
      }
      if (hits > best) { best = hits; center = j; end = right }
    }
    if (best < em * 0.85 || best > em * 2.1 || end < width - em) continue
    const columns = []
    const radius = Math.floor(em * 0.48)
    for (let i = Math.ceil(width * 0.55); i <= end; i++) {
      for (let j = center - radius; j <= center + radius; j++) {
        if (delta(i, j) > 40) { columns.push(i); break }
      }
    }
    const groups = []
    for (const col of columns) {
      if (!groups.length || col - groups.at(-1).right > em * 0.42) groups.push({ left: col, right: col })
      else groups.at(-1).right = col
    }
    const button = groups.at(-1), label = groups.at(-2)
    if (!label || button.right - button.left < em * 0.8 || button.right - button.left > em * 2.3 ||
        label.right - label.left < em * 1.25 || label.left < width * 0.58 || button.left - label.right > em * 1.4) continue
    const cover = document.createElement('span')
    cover.setAttribute('aria-hidden', 'true')
    Object.assign(cover.style, {
      position: 'absolute', background, pointerEvents: 'none',
      left: x + label.left - em * 0.3 + 'px', top: y + center - em * 0.66 + 'px',
      width: label.right - label.left + em * 0.6 + 'px', height: em * 1.32 + 'px'
    })
    host.append(cover)
    changes.selectores++
  }
  return changes
}

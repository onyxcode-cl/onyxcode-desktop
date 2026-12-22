// Funciones serializadas en la página de la composición (Puppeteer): cada una es autónoma.
// El texto de la página es contenido no confiable: solo vuelven selectores, nombres y números acotados.

/**
 * Registra la timeline que el autor creó pero no registró como `main`, y la pausa.
 * El render salta a cada instante con seek(), así que una timeline en reproducción
 * o registrada con el id de la composición produce los mismos cuadros.
 */
export function adoptTimeline() {
  const stage = document.querySelector('[data-composition-id]')
  const id = stage?.getAttribute('data-composition-id') ?? ''
  if (!window.__timelines || typeof window.__timelines !== 'object') window.__timelines = {}
  const registry = window.__timelines
  const isTimeline = (t) => !!t && typeof t === 'object' && typeof t.seek === 'function' &&
    typeof t.paused === 'function' && typeof t.getChildren === 'function' && typeof t.duration === 'function'
  let origin = null
  // Tras un error del script la timeline puede estar a medias: el error se informa, no se adopta.
  if (!isTimeline(registry.main) && window.__lzxScriptError) return { adoptada: null, pausada: false }
  if (!isTimeline(registry.main)) {
    let found = /^[\w-]{1,64}$/.test(id) && isTimeline(registry[id]) ? registry[id] : null
    if (found) origin = 'id'
    if (!found) {
      const registered = [...new Set(Object.values(registry).filter(isTimeline))]
      if (registered.length === 1) { found = registered[0]; origin = 'otra-clave' }
    }
    if (!found && typeof window.gsap?.globalTimeline?.getChildren === 'function') {
      // Solo una timeline raíz con animaciones: si hay varias no se adivina cuál es la composición.
      const roots = window.gsap.globalTimeline.getChildren(false, false, true).filter((t) => isTimeline(t) && t.getChildren(true, true, false).length)
      if (roots.length === 1) { found = roots[0]; origin = 'sin-registrar' }
    }
    if (!found) return { adoptada: null, pausada: false }
    registry.main = found
  }
  const tl = registry.main
  const playing = !tl.paused()
  if (playing) tl.pause()
  if (/^[\w-]{1,64}$/.test(id) && id !== 'main' && !isTimeline(registry[id])) registry[id] = tl
  return { adoptada: origin, pausada: playing }
}

/**
 * Traduce el primer error del script a una corrección concreta. Usa la propia GSAP cargada
 * para proponer el método existente más parecido (por ejemplo label → addLabel).
 */
export function scriptHint(message) {
  const text = String(message ?? '').slice(0, 300)
  const gsap = window.gsap
  const method = /(?:^|[\s(])([A-Za-z_$][\w$]{0,40})\.([A-Za-z_$][\w$]{0,40}) is not a function/.exec(text)
  if (method) {
    const [, owner, name] = method
    const names = new Set()
    const timeline = gsap?.core?.Timeline?.prototype
    for (let p = timeline; p && p !== Object.prototype; p = Object.getPrototypeOf(p))
      for (const key of Object.getOwnPropertyNames(p)) if (/^[a-zA-Z]{2,24}$/.test(key) && typeof p[key] === 'function' && key !== 'constructor') names.add(key)
    if (owner === 'gsap' && gsap) for (const key of Object.keys(gsap)) if (/^[a-zA-Z]{2,24}$/.test(key) && typeof gsap[key] === 'function') names.add(key)
    if (!names.size) return undefined
    const lower = name.toLowerCase()
    const distance = (a, b) => {
      const row = Array.from({ length: b.length + 1 }, (_, i) => i)
      for (let i = 1; i <= a.length; i++) {
        let previous = row[0]
        row[0] = i
        for (let j = 1; j <= b.length; j++) {
          const current = row[j]
          row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1))
          previous = current
        }
      }
      return row[b.length]
    }
    const ranked = [...names].map((key) => {
      const k = key.toLowerCase()
      return { key, score: k.includes(lower) || lower.includes(k) ? Math.abs(k.length - lower.length) * 0.1 : distance(lower, k) }
    }).sort((a, b) => a.score - b.score || a.key.localeCompare(b.key))
    // Un nombre que contiene al pedido (label → addLabel) es la corrección; si no, las dos más cercanas.
    const best = ranked[0] && ranked[0].score < 1 ? [ranked[0].key] : ranked.filter((r) => r.score <= Math.max(1, lower.length / 3)).slice(0, 2).map((r) => r.key)
    const usage = { addLabel: `${owner}.addLabel("nombre", segundos) y luego úsala como posición: ${owner}.to(selector, {…}, "nombre")` }
    if (!best.length) return `${owner}.${name}() no existe en GSAP 3. Usa to, fromTo, set o addLabel con tiempos absolutos en segundos.`
    return `${owner}.${name}() no existe en GSAP 3. Usa ${best.map((b) => usage[b] ?? `${owner}.${b}()`).join(' o ')}.`
  }
  const undefinedName = /(?:ReferenceError: )?([A-Za-z_$][\w$]{0,40}) is not defined/.exec(text)
  if (undefinedName) {
    const name = undefinedName[1]
    if (name === 'gsap' || name === 'TweenMax' || name === 'TimelineMax')
      return 'GSAP no está cargada. Incluye <script src="assets/vendor/gsap.min.js"></script> antes de tu script y usa gsap.timeline().'
    const scripts = [...document.scripts].filter((s) => !s.src).map((s) => s.textContent).join('\n').slice(0, 200000)
    const escaped = name.replace(/\$/g, '\\$')
    const declared = new RegExp(`(?:const|let|var|function)\\s+${escaped}\\b`).test(scripts)
    if (declared)
      return `"${name}" se declara dentro de una función o bloque (por ejemplo addEventListener("DOMContentLoaded", …)) y se usa fuera. Crea la timeline y window.__timelines={main:${name}} en el nivel superior del script, al final del documento: el DOM ya existe y no hace falta esperar a DOMContentLoaded.`
    return `"${name}" no existe al ejecutar el script. Decláralo antes de usarlo, en el mismo alcance.`
  }
  if (/Cannot read propert(?:y|ies) of (?:null|undefined)|null is not an object|undefined is not an object/.test(text))
    return 'Un selector o variable no encontró su elemento. Comprueba que los id coinciden y que el script está al final del documento, después del HTML.'
  // `color: #ffcc00` dentro de un objeto de JavaScript: el navegador habla de un «private field» y el modelo no lo relaciona con el color.
  const bareColor = /Private field '(#[0-9a-f]{3,8})'/i.exec(text)
  if (bareColor) return `Falta poner entre comillas un color en el script: escribe "${bareColor[1]}" en vez de ${bareColor[1]}. Revisa igual los demás colores del script.`
  if (/SyntaxError|Unexpected (?:token|identifier|end of input)|missing \) after|Invalid or unexpected token/.test(text))
    return 'Error de sintaxis: revisa comillas, comas, llaves y paréntesis en esa línea. Un comentario // en un script de una sola línea anula todo lo que le sigue.'
  return undefined
}

/**
 * GSAP from() anima DESDE el valor dado HACIA el valor que el elemento ya tiene.
 * Si el CSS lo deja con opacity 0, from({opacity:0}) va de 0 a 0 y el elemento nunca aparece.
 * Esa animación no hace nada en ningún caso, así que se completa hacia opacidad 1, el destino
 * evidente de una entrada. No cambia tiempos, curvas ni otras propiedades.
 */
export function repairHiddenFroms() {
  const tl = window.__timelines?.main
  const root = document.querySelector('[data-composition-id]')
  if (!root || !tl || typeof tl.getChildren !== 'function' || typeof tl.invalidate !== 'function') return []
  const tweens = tl.getChildren(true, true, false)
  if (tweens.length > 500) return []
  const origin = tl.globalTime?.(0) ?? 0
  const describe = (el) => {
    if (el.id && /^[\w-]{1,60}$/.test(el.id)) return '#' + el.id
    const cls = [...el.classList].find((c) => /^[\w-]{1,40}$/.test(c))
    return el.tagName.toLowerCase() + (cls ? '.' + cls : '')
  }
  const own = (el) => {
    const style = getComputedStyle(el)
    return { opacity: Number(style.opacity || '1'), hidden: style.visibility === 'hidden' }
  }
  const candidates = []
  for (const tween of tweens) {
    const vars = tween.vars ?? {}
    if (!vars.runBackwards || typeof tween.targets !== 'function' || !(tween.duration() > 0)) continue
    const props = ['opacity', 'autoAlpha'].filter((p) => p in vars && Number(vars[p]) <= 0.06)
    if (!props.length) continue
    const end = (tween.globalTime?.(tween.duration()) ?? NaN) - origin
    if (!Number.isFinite(end)) continue
    for (const el of tween.targets()) if (el instanceof Element && root.contains(el)) candidates.push({ tween, el, end, props })
    if (candidates.length > 40) break
  }
  if (!candidates.length) return []
  const confirmed = []
  for (const c of candidates) {
    // Justo al terminar la entrada: si sigue sin verse, la animación iba de 0 a 0.
    tl.seek(Math.max(0, Math.min(tl.duration(), c.end)), false)
    const state = own(c.el)
    if (state.opacity <= 0.06 || (c.props.includes('autoAlpha') && state.hidden)) confirmed.push(c)
  }
  tl.seek(0, false)
  if (!confirmed.length) return []
  for (const { el, props } of confirmed) {
    el.style.setProperty('opacity', '1')
    if (props.includes('autoAlpha')) el.style.setProperty('visibility', 'inherit')
  }
  // Las animaciones vuelven a medir su destino desde el estado actual. Un barrido hacia
  // delante inicializa todas en orden, igual que una reproducción desde el principio.
  tl.invalidate()
  tl.seek(tl.duration(), false)
  tl.seek(0, false)
  const names = []
  for (const { el, props } of confirmed) {
    const label = `${describe(el)} (${props.includes('autoAlpha') ? 'autoAlpha' : 'opacity'})`
    if (!names.includes(label)) names.push(label)
  }
  return names.slice(0, 8)
}

/** Contenedores más externos con texto que no se ven por opacidad o visibility en este instante. */
export function hiddenTextContainers() {
  const root = document.querySelector('[data-composition-id]')
  if (!root) return []
  const result = []
  const nodes = []
  const visit = (parent) => {
    for (const child of parent.childNodes) {
      if (nodes.length >= 3000) return
      if (child.nodeType === 3) { if (child.textContent.trim()) nodes.push(child) }
      else if (child.nodeType === 1 && !/^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/i.test(child.tagName)) visit(child)
    }
  }
  visit(root)
  for (const node of nodes) {
    if (result.length >= 12) break
    let culprit = null
    for (let p = node.parentElement; p; p = p.parentElement) {
      const s = getComputedStyle(p)
      if (s.display === 'none') { culprit = null; break }
      if (Number(s.opacity || '1') <= 0.06 || s.visibility === 'hidden') culprit = p
      if (p === root) break
    }
    if (!culprit || result.includes(culprit)) continue
    // Conserva solo el más externo: un hijo de un contenedor ya oculto no añade información.
    if (result.some((el) => el.contains(culprit))) continue
    for (let i = result.length - 1; i >= 0; i--) if (culprit.contains(result[i])) result.splice(i, 1)
    result.push(culprit)
  }
  const selector = (el) => {
    const parts = []
    for (let p = el; p && parts.length < 4; p = p.parentElement) {
      if (p.id && /^[\w-]{1,60}$/.test(p.id)) { parts.unshift('#' + p.id); break }
      parts.unshift(p.tagName.toLowerCase() + ':nth-child(' + (Array.from(p.parentElement?.children ?? []).indexOf(p) + 1) + ')')
    }
    return parts.join(' > ')
  }
  return result.map(selector)
}

/**
 * Explica por qué un contenedor no se ve en todo el clip: el CSS lo oculta y ninguna
 * animación de la timeline cambia su opacidad o visibilidad.
 */
export function explainHidden(selectors) {
  const tl = window.__timelines?.main
  const tweens = typeof tl?.getChildren === 'function' ? tl.getChildren(true, true, false).slice(0, 600) : []
  const out = []
  for (const sel of selectors.slice(0, 6)) {
    let el
    try { el = document.querySelector(sel) } catch { continue }
    if (!el) continue
    const own = tweens.filter((t) => typeof t.targets === 'function' && t.targets().includes(el))
    const shows = own.some((t) => ['opacity', 'autoAlpha', 'visibility'].some((p) => p in (t.vars ?? {}) || p in (t.vars?.startAt ?? {})))
    const inner = tweens.some((t) => typeof t.targets === 'function' && t.targets().some((x) => x !== el && x instanceof Element && el.contains(x)))
    const label = /^#[\w-]+$/.test(sel) ? sel : sel.split(' > ').at(-1)
    out.push({ selector: sel, label, conAnimacion: shows, hijosAnimados: inner && !shows })
  }
  return out
}

/**
 * Elementos que la timeline anima y que en este instante no pintan nada: ni texto, ni fondo, ni borde, ni dibujo, tampoco en sus
 * hijos. El autor cree que hay una forma en pantalla y no la hay. Un contador vacío al principio se descarta al cruzar instantes.
 */
export function unpaintedTargets() {
  const root = document.querySelector('[data-composition-id]')
  const tl = window.__timelines?.main
  if (!root || typeof tl?.getChildren !== 'function') return []
  const targets = new Set()
  for (const tween of tl.getChildren(true, true, false).slice(0, 600)) {
    // Si la propia animación pone el color, la forma sí llega a verse.
    if (Object.keys(tween.vars ?? {}).some((k) => /background|border|shadow|outline|filter|css|class|fill|stroke/i.test(k))) continue
    for (const el of typeof tween.targets === 'function' ? tween.targets() : []) if (el instanceof Element && el !== root && root.contains(el)) targets.add(el)
  }
  const clear = (c) => !c || c === 'transparent' || /(?:,\s*|\/\s*)0(?:\.0+)?%?\s*\)$/.test(c) && (c.includes('/') || c.split(',').length === 4)
  const paints = (el) => {
    if (/^(?:img|image|canvas|video|picture|iframe|object|use|path|rect|circle|line|polygon|polyline|ellipse|input|hr)$/i.test(el.tagName) || el.shadowRoot || el.hasAttribute('data-composition-src')) return true
    if ([...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) return true
    for (const pseudo of [undefined, '::before', '::after']) {
      const s = getComputedStyle(el, pseudo)
      if (pseudo && (!s.content || /^(?:none|normal)$/.test(s.content))) continue
      if (pseudo && /[^"'\s]/.test(s.content)) return true
      if (!clear(s.backgroundColor) || (s.backgroundImage && s.backgroundImage !== 'none') || (s.boxShadow && s.boxShadow !== 'none') || (s.backdropFilter && s.backdropFilter !== 'none')) return true
      if (['Top', 'Right', 'Bottom', 'Left'].some((k) => parseFloat(s[`border${k}Width`]) > 0 && s[`border${k}Style`] !== 'none' && !clear(s[`border${k}Color`]))) return true
      if (parseFloat(s.outlineWidth) > 0 && s.outlineStyle && s.outlineStyle !== 'none') return true
    }
    return false
  }
  const bare = (el) => !paints(el) && ![...el.querySelectorAll('*')].slice(0, 400).some(paints)
  const out = new Set()
  for (const el of [...targets].slice(0, 200)) {
    // El espacio de un texto animado letra a letra no es una forma que falte: basta con que una pieza hermana sí se vea.
    if (!el.children.length && el.textContent.length) continue
    const name = el.id ? '#' + el.id.slice(0, 60) : el.classList[0] ? '.' + el.classList[0].slice(0, 60) : el.tagName.toLowerCase()
    if (!bare(el) || (!el.id && [...targets].some((o) => o !== el && o.className === el.className && o.tagName === el.tagName && !bare(o)))) continue
    out.add(name)
    if (out.size >= 12) break
  }
  return [...out]
}

/**
 * Las animaciones @keyframes corren con el reloj del navegador: sin sincronizarlas, el mismo instante
 * muestra otro estado en cada captura y la vista previa no coincide con el MP4. Las transiciones CSS no se tocan.
 */
export function syncCssAnimations(time) {
  if (typeof CSSAnimation === 'undefined' || !Number.isFinite(time)) return 0
  let count = 0
  for (const animation of document.getAnimations()) {
    if (!(animation instanceof CSSAnimation) || count >= 500) continue
    animation.pause()
    animation.currentTime = time * 1000
    count++
  }
  return count
}

/**
 * Una transición CSS suaviza con el reloj del navegador cada valor que fija la timeline: el cuadro depende
 * de cuánto tardó la captura. Se desactivan para que la vista previa y el MP4 vean el valor de la timeline.
 * Devuelve cuántos elementos tenían transiciones.
 */
export function disableCssTransitions() {
  const root = document.querySelector('[data-composition-id]')
  if (!root) return 0
  let count = 0
  for (const el of [root, ...root.querySelectorAll('*')].slice(0, 3000)) {
    const durations = getComputedStyle(el).transitionDuration ?? ''
    if (durations.split(',').some((d) => parseFloat(d) > 0)) count++
  }
  if (count && !document.getElementById('lzx-sin-transiciones')) {
    const style = document.createElement('style')
    style.id = 'lzx-sin-transiciones'
    style.textContent = '[data-composition-id], [data-composition-id] * { transition: none !important; }'
    document.head.append(style)
  }
  return count
}

/** Textos visibles casi del mismo color que su fondo liso (contraste WCAG menor que 1,6:1). */
export function faintText() {
  const root = document.querySelector('[data-composition-id]')
  if (!root) return []
  const parse = (c) => {
    const hex = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(String(c).trim())
    if (hex) {
      const h = hex[1].length === 3 ? [...hex[1]].map((x) => x + x).join('') : hex[1]
      return { rgb: [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)), alpha: 1 }
    }
    const m = /^rgba?\(([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+)(%?))?\)$/.exec(String(c).trim())
    if (!m) return null
    const alpha = m[4] === undefined ? 1 : Number(m[4]) / (m[5] ? 100 : 1)
    return { rgb: [Number(m[1]), Number(m[2]), Number(m[3])], alpha }
  }
  const luminance = ([r, g, b]) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
  }
  const out = []
  const nodes = []
  const visit = (parent) => {
    for (const child of parent.childNodes) {
      if (nodes.length >= 2000) return
      if (child.nodeType === 3) { if (child.textContent.trim()) nodes.push(child) }
      else if (child.nodeType === 1 && !/^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/i.test(child.tagName)) visit(child)
    }
  }
  visit(root)
  for (const node of nodes) {
    if (out.length >= 3) break
    const el = node.parentElement
    const text = node.textContent.replace(/\s+/g, ' ').trim()
    if (!el || !text) continue
    let opacity = 1, hidden = false
    for (let p = el; p; p = p.parentElement) {
      const st = getComputedStyle(p)
      if (st.display === 'none' || st.visibility === 'hidden') { hidden = true; break }
      opacity *= Number(st.opacity || '1')
      if (p === root) break
    }
    if (hidden || opacity <= 0.5) continue
    const r = el.getBoundingClientRect()
    if (!(r.width > 0 && r.height > 0)) continue
    const color = parse(getComputedStyle(el).color)
    if (!color || color.alpha < 0.9) continue
    // Primer fondo liso opaco hacia arriba; con imagen o degradado no se puede afirmar nada.
    let background = null
    for (let p = el; p; p = p.parentElement) {
      const st = getComputedStyle(p)
      if (st.backgroundImage && !/^(?:none|initial)$/.test(st.backgroundImage)) break
      const bg = parse(st.backgroundColor)
      if (bg && bg.alpha >= 0.9) { background = bg.rgb; break }
      if (bg && bg.alpha > 0.05) break
    }
    if (!background) continue
    const [a, b] = [luminance(color.rgb), luminance(background)].sort((x, y) => y - x)
    const ratio = (a + 0.05) / (b + 0.05)
    if (ratio < 1.6 && !out.some((o) => o.text === text.slice(0, 40))) out.push({ text: text.slice(0, 40), ratio: Math.round(ratio * 100) / 100 })
  }
  return out
}

/** Escenas a pantalla completa que se ven a la vez en el mismo lugar (cada una al menos a media opacidad). */
export function stackedScenes({ width, height }) {
  const root = document.querySelector('[data-composition-id]')
  if (!root) return []
  const visible = (el) => {
    let opacity = 1
    for (let p = el; p; p = p.parentElement) {
      const s = getComputedStyle(p)
      if (s.display === 'none' || s.visibility === 'hidden') return false
      opacity *= Number(s.opacity || '1')
      if (p === root) break
    }
    return opacity >= 0.5
  }
  const scenes = [...root.children].filter((el) => {
    const s = getComputedStyle(el)
    if (!['absolute', 'fixed'].includes(s.position) || !el.textContent.trim()) return false
    const r = el.getBoundingClientRect()
    return r.width * r.height >= width * height * 0.5 && visible(el)
  })
  if (scenes.length < 2) return []
  const names = scenes.map((el) => el.id && /^[\w-]{1,60}$/.test(el.id) ? '#' + el.id : el.tagName.toLowerCase() + ':nth-child(' + ([...root.children].indexOf(el) + 1) + ')')
  return names.slice(0, 6)
}

/**
 * La timeline más larga que el video: las posiciones relativas («+=5», «<») se acumulan y empujan escenas
 * más allá del final, donde nunca se ven. Devuelve solo números y selectores acotados.
 */
export function timelineOverrun(duration) {
  const tl = window.__timelines?.main
  if (!tl || typeof tl.getChildren !== 'function' || typeof tl.duration !== 'function' || !(duration > 0)) return null
  const total = tl.duration()
  if (!Number.isFinite(total) || total <= duration + 0.05) return null
  const origin = tl.globalTime?.(0) ?? 0
  const root = document.querySelector('[data-composition-id]')
  const describe = (el) => {
    if (el.id && /^[\w-]{1,60}$/.test(el.id)) return '#' + el.id
    // Todas las clases: «.text.t1» y «.text.t3» son escenas distintas.
    const cls = [...el.classList].filter((c) => /^[\w-]{1,40}$/.test(c)).slice(0, 3)
    return el.tagName.toLowerCase() + cls.map((c) => '.' + c).join('')
  }
  const round = (n) => Math.round(n * 100) / 100
  const late = []
  for (const tween of tl.getChildren(true, true, false).slice(0, 500)) {
    if (typeof tween.targets !== 'function' || typeof tween.globalTime !== 'function') continue
    const start = tween.globalTime(0) - origin, end = tween.globalTime(tween.duration()) - origin
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= duration + 0.05) continue
    const el = tween.targets().find((t) => t instanceof Element && (!root || root.contains(t)))
    if (!el) continue
    const sel = describe(el)
    if (late.some((l) => l.sel === sel)) continue
    late.push({ sel, start: round(start), end: round(end) })
    if (late.length >= 4) break
  }
  const relative = [...document.scripts].some((s) => /["'`](?:[+-]=\s*\d|[<>](?:[+-]?=?\s*\d+(?:\.\d+)?)?["'`])/.test(s.textContent ?? ''))
  return { total: round(total), late, relative }
}

const clean = (value, max = 120) => String(value ?? '').replace(/[\x00-\x1f\x7f"`]/g, ' ').slice(0, max)

/**
 * Convierte el muestreo en avisos accionables para el modelo (puro, se ejecuta en el worker).
 * No son avisos graves: explican la causa de los avisos de vacío o texto tapado, que siguen intactos.
 */
export function timelineFindings({ hidden = [], explanations = [], stacked = [], faint = [], repaired = [], adoption = null, gsapWarnings = [], cssSynced = 0, transitions = 0, overrun = null, duration = 0, unpainted = [] }) {
  const findings = []
  const bare = [...new Set(unpainted)].slice(0, 3).map((u) => clean(u, 60))
  if (bare.length)
    findings.push({ code: 'animado-sin-dibujo', message: `La timeline anima ${bare.join(', ')}, pero no pinta nada: no tiene fondo, borde, texto ni dibujo, y en el video no aparece. Ponle dentro el dibujo que falta (un <svg> con figuras rellenas) o un background.` })
  if (overrun && Number.isFinite(overrun.total) && duration > 0 && overrun.total > duration + 0.05) {
    const parts = (overrun.late ?? []).filter((l) => Number.isFinite(l.start) && Number.isFinite(l.end)).slice(0, 2).map((l) =>
      l.start >= duration ? `${clean(l.sel, 40)} empieza en ${l.start} s y nunca aparece` : `${clean(l.sel, 40)} termina en ${l.end} s y queda cortado`)
    // La corrección va antes que la lista: el aviso se corta a 320 caracteres.
    findings.push({ code: 'timeline-larga', message: `La timeline tiene una duración de ${overrun.total} s y el video de ${duration} s. ` +
      `Pon a cada escena su segundo absoluto al final, como tl.fromTo(sel, {...}, {...}, 4), y acaba antes de ${duration} s. ` +
      'Sin posición cada tween va tras el anterior' + (overrun.relative ? ' ("+=5" y "<" también)' : '') + (parts.length ? ': ' + parts.join('; ') : '') + '.' })
  }
  if (transitions > 0)
    findings.push({ code: 'css-transicion', message: 'Las transiciones CSS siguen el reloj del navegador y no se pueden reproducir cuadro a cuadro; el render las desactiva. Anima esos cambios con la timeline.' })
  if (cssSynced > 0)
    findings.push({ code: 'css-reloj', message: 'Las animaciones CSS (@keyframes) corrían con el reloj del navegador y cada cuadro las mostraba en otro punto; el render las sincronizó con el tiempo del video. Declara data-lazunox-clock="css" en la raíz o anímalas con la timeline.' })
  if (repaired.length) {
    const many = repaired.length > 1
    findings.push({ code: 'entrada-nula', message: `Entrada corregida en el render: ${repaired.map((r) => clean(r, 80)).join(', ')} ${many ? 'usaban' : 'usaba'} from() con opacidad 0, pero el CSS ya ${many ? 'los' : 'lo'} ocultaba y GSAP animaba de 0 a 0. En el video ${many ? 'aparecen' : 'aparece'} con opacidad 1. Para decidirlo tú, usa fromTo(selector, {opacity: 0}, {opacity: 1, …}) o quita opacity:0 del CSS.` })
  }
  // Solo los contenedores ocultos en TODOS los instantes revisados.
  const never = hidden.length ? hidden.reduce((acc, list) => acc.filter((s) => list.includes(s))) : []
  for (const item of explanations) {
    if (!never.includes(item.selector)) continue
    const label = clean(item.label, 80)
    findings.push({
      code: 'oculto-todo-el-clip',
      selector: clean(item.selector, 180),
      message: item.conAnimacion
        ? `${label} no llega a verse en ningún instante: sus animaciones de opacidad terminan en 0. Revisa from/to y sus tiempos absolutos.`
        : `${label} no se ve en todo el clip: el CSS lo oculta (opacity 0 o visibility hidden) y ninguna animación lo muestra${item.hijosAnimados ? '; solo se animan sus hijos' : ''}. Las clases y transiciones CSS no corren en el render. Muéstralo con tl.fromTo("${label}", {opacity: 0}, {opacity: 1, duration: 0.6}, inicio).`
    })
  }
  // Un fundido cruzado dura menos de un segundo; solo se avisa cuando las escenas conviven más tiempo.
  const runs = []
  for (const item of [...stacked].filter((s) => Number.isFinite(s.time) && s.names?.length >= 2).sort((a, b) => a.time - b.time)) {
    const key = item.names.join('|'), last = runs.at(-1)
    if (last && last.key === key && item.time - last.items.at(-1).time <= 0.30001) last.items.push(item)
    else runs.push({ key, items: [item] })
  }
  for (const { time, names } of runs.filter((r) => r.items.at(-1).time - r.items[0].time >= 1).flatMap((r) => r.items)) {
    findings.push({ time, code: 'escenas-a-la-vez', message: `${names.map((n) => clean(n, 60)).join(', ')} se ven a la vez en el mismo lugar y sus textos se mezclan. Muestra una escena por tramo: entrada con fromTo y salida con to en la timeline, o deja visible en el CSS solo la primera.` })
  }
  if (adoption?.adoptada)
    findings.push({ code: 'timeline-adoptada', message: adoption.adoptada === 'sin-registrar'
      ? 'La timeline GSAP no estaba registrada; el render usó la única timeline creada. Regístrala con window.__timelines={main:tl}.'
      : 'La timeline estaba registrada con otra clave; el render la usó como main. Regístrala con window.__timelines={main:tl}.' })
  for (const { time, text, ratio } of faint) {
    if (!Number.isFinite(time) || !Number.isFinite(ratio)) continue
    findings.push({ time, code: 'contraste', message: `el texto "${clean(text, 40)}" casi no contrasta con su fondo liso: cambia su color o el del fondo en ese tramo` })
  }
  for (const raw of gsapWarnings.slice(0, 3)) {
    const text = clean(raw, 160)
    const target = /target (.{1,80}?) not found/i.exec(text)
    findings.push({ code: 'gsap', message: target
      ? `GSAP no encontró ${target[1].trim()} al crear su animación: comprueba el selector y que el script vaya al final del documento, después del HTML.`
      : `GSAP avisó: "${text}". Usa solo propiedades CSS o transformaciones (x, y, scale, rotation, opacity).` })
  }
  return findings
}

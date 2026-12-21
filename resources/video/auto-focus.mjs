/** Reacciona a pausas medidas en los píxeles. Acerca como unidad la captura y sus controles,
 * sin mover el texto editorial ni las máscaras por separado. Una sola entrada por panel. */
export function focusQuietPanels(spans) {
  const stage = document.querySelector('[data-composition-id]')
  const tl = window.__timelines?.main
  if (!stage || !tl?.paused?.() || !tl.getChildren || !tl.fromTo || tl.repeat?.() ||
      tl.getChildren(false, false, true).length || document.querySelector('audio,video,[data-composition-src]')) return 0
  const width = Number(stage.dataset.width), height = Number(stage.dataset.height)
  const tweens = tl.getChildren(false, true, false)
  if (tweens.length > 500 || !(height > width)) return 0
  let count = 0
  for (const img of Array.from(stage.querySelectorAll('img')).slice(0, 24)) {
    // Solo una ventana recortada, con margen de sobra y sin animación de escala propia.
    const card = img.closest('div[data-lazunox-field]')
    if (!card || card.querySelectorAll('img').length !== 1 || card.offsetWidth < width * 0.55 ||
        card.offsetHeight < height * 0.2 || getComputedStyle(card).overflow !== 'hidden') continue
    const scene = card.parentElement
    if (!scene || (stage !== scene && (scene.parentElement !== stage || !scene.hasAttribute('data-start'))) ||
        card.offsetParent !== scene || scene.offsetWidth !== width || scene.offsetHeight !== height) continue
    const margin = Math.min(card.offsetLeft, width - card.offsetLeft - card.offsetWidth,
      card.offsetTop, height - card.offsetTop - card.offsetHeight)
    if (margin < 32 || getComputedStyle(card).scale !== 'none') continue
    const track = tweens.filter(t => t.targets().includes(card))
    if (track.some(t => ['scale', 'scaleX', 'scaleY', 'rotation', 'transform', 'transformOrigin', 'keyframes'].some(key =>
      key in t.vars || key in (t.vars.startAt ?? {})))) continue
    const start = Number(scene.dataset.start || 0)
    const enter = track.find(t => t.vars.opacity === 1)
    const exit = track.find(t => t.vars.opacity === 0)
    const visible = enter ? enter.endTime() : start
    const end = Math.min(start + Number(scene.dataset.duration), tl.duration(), exit?.startTime() ?? Infinity)
    // No perseguir el movimiento de cada palabra. Una aproximación lenta y luego lectura estable.
    const still = spans.find(s => s.inicio >= visible - 0.1 && s.fin <= end && s.fin - s.inicio >= 1.25)
    if (!still || !(end - visible >= 3)) continue
    const from = Math.max(visible, still.inicio - 0.65)
    const duration = Math.min(4, end - from - 0.3)
    if (duration < 2.2) continue
    const scale = 1 + Math.min(0.035, (margin - 20) * 2 / Math.max(card.offsetWidth, card.offsetHeight))
    tl.fromTo(card, { scale: 1 }, { scale, duration, ease: 'sine.inOut' }, from)
    count++
    if (count === 6) break
  }
  return count
}

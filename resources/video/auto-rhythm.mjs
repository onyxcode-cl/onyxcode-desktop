/** Serialized into the isolated page once, before sampling and encoding the same timeline. */
export function refineRhythm() {
  const changes = { entradas: 0, listas: 0 }
  const root = document.querySelector('[data-composition-id]')
  const tl = window.__timelines?.main
  if (!root || !tl?.paused?.() || tl.time?.() !== 0 || !tl.getChildren || !tl.fromTo || tl.repeat?.() ||
    window.lazunoxFrame !== undefined || root.dataset.lazunoxClock === 'css' ||
    document.querySelector('audio,video,[data-composition-src]') || tl.getChildren(false, false, true).length) return changes
  const tweens = tl.getChildren(false, true, false)
  if (tweens.length > 500) return changes
  const targets = new Map()
  for (const tween of tweens) {
    for (const el of tween.targets()) {
      const track = targets.get(el) ?? []
      track.push(tween)
      targets.set(el, track)
    }
  }
  const direct = (t) => t.targets().length === 1 && t.targets()[0] instanceof Element &&
    !t.vars.stagger && !t.vars.repeat && !t.vars.delay && !t.vars.keyframes &&
    !Object.keys(t.vars).some((k) => /^on[A-Z]/.test(k))
  const fade = (t) => direct(t) && t.vars.startAt?.opacity === 0 && t.vars.opacity === 1 &&
    t.duration() > 0 && t.duration() <= 1
  const height = Number(root.dataset.height), width = Number(root.dataset.width)
  const duration = tl.duration()
  // Bring forward late lower-half text in silent, text-only scenes. Preserve the order
  // of the reveal and its connecting strokes. Never move a cut, exit or callback.
  for (const scene of root.children) {
    const start = Number(scene.dataset.start), end = start + Number(scene.dataset.duration)
    if (!(start >= 0 && end - start >= 3 && end <= duration + 0.01 && height > width) ||
      scene.querySelector('canvas,[data-start]') ||
      [...scene.querySelectorAll('img')].some((img) => !(parseFloat(getComputedStyle(img).height) < height * 0.15))) continue
    const lower = [...scene.children].filter((el) => el.textContent.trim() &&
      parseFloat(getComputedStyle(el).top) >= height / 2)
    if (!lower.length || !lower.every((el) => targets.get(el)?.length === 1 && fade(targets.get(el)[0]))) continue
    const wait = Math.min(...lower.map((el) => targets.get(el)[0].startTime())) - start
    if (!(wait > 1.9 && wait <= 4 && wait < end - start)) continue
    const interval = tweens.filter((t) => t.startTime() < end && t.endTime() >= start)
    if (interval.some((t) => !direct(t))) continue
    // A separate caption can arrive earlier without rushing an already staged
    // answer inside a card. Leave that sequence and its annotations together.
    const nested = interval.some((t) => {
      const el = t.targets()[0]
      return fade(t) && scene.contains(el) && el.parentElement !== scene
    })
    const steps = interval.filter((t) => {
      const el = t.targets()[0]
      return (nested ? lower.includes(el) && !el.childElementCount : scene.contains(el)) &&
        t.startTime() - start > 0.4 && t.startTime() - start <= wait + 0.001
    })
    if (steps.some((t) => t.endTime() >= duration || t.targets()[0].getAnimations?.().length ||
      targets.get(t.targets()[0]).length !== 1 || (!fade(t) && t.vars.strokeDashoffset === undefined))) continue
    for (const t of steps) {
      const offset = t.startTime() - start
      t.startTime(start + 0.4 + (offset - 0.4) * (1.25 / (wait - 0.4)))
      changes.entradas++
    }
  }
  // Limit vertical motion to measured spare space in the same coordinate system.
  // An existing transform or uncertain geometry gets opacity only.
  const rise = (el, panel) => {
    const next = el.nextElementSibling
    if (el.offsetParent !== panel || !el.offsetHeight || (next && next.offsetParent !== panel)) return 0
    if (getComputedStyle(el).transform !== 'none' || (next && getComputedStyle(next).transform !== 'none')) return 0
    const limit = Math.min(next?.offsetTop ?? panel.clientHeight, panel.clientHeight)
    return Math.max(0, Math.min(16, limit - el.offsetTop - el.offsetHeight - 2))
  }
  // Explicit lists on a panel with a single fade-in and fade-out. Keep the first
  // title visible and show each description just after its title.
  for (const [panel, track] of targets) {
    if (!(panel instanceof Element) || track.length !== 2 || !root.contains(panel)) continue
    const [enter, exit] = track
    if (!fade(enter) || !direct(exit) || exit.vars.opacity !== 0 || exit.startTime() - enter.startTime() < 3.5 ||
      panel.children.length > 16 || panel.querySelector('img,canvas,svg,[data-start]')) continue
    const rows = []
    for (const el of panel.children) {
      if (el.matches('li,[role="listitem"]') || /^\s*(?:\d{1,2}\s*[.)·]|[•✓])\s+/.test(el.textContent)) rows.push([])
      rows.at(-1)?.push(el)
    }
    if (rows.length < 3 || rows.length > 8 || rows.some((row) => row.length > 2 ||
      row.reduce((n, el) => n + el.textContent.trim().length, 0) > 100 ||
      row.some((el) => targets.has(el) || el.childElementCount || !el.textContent.trim() ||
        Number(getComputedStyle(el).opacity || 1) !== 1 || el.getAnimations?.().length))) continue
    const step = Math.min(1.9, (exit.startTime() - enter.startTime() - 2.4) / (rows.length - 1))
    if (step < 0.55) continue
    rows.forEach((row, i) => row.forEach((el, j) => {
      if (!i && !j) return
      const at = enter.startTime() + i * step + j * Math.min(0.4, step / 2)
      const y = rise(el, panel)
      const start = y ? { opacity: 0, y } : { opacity: 0 }
      const end = { opacity: 1, duration: 0.5, ease: 'sine.out' }
      tl.fromTo(el, start, y ? { ...end, y: 0 } : end, at)
    }))
    changes.listas++
  }
  return changes
}

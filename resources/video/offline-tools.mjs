/** Helpers puros del worker. Solo consumen datos del paquete fijado y resultados del muestreo. */
export const FONT_NAMES = ['Inter', 'Montserrat', 'Outfit', 'Nunito', 'Oswald', 'League Gothic', 'Archivo Black', 'Space Mono', 'IBM Plex Mono', 'JetBrains Mono', 'EB Garamond', 'Playfair Display', 'Source Code Pro', 'Noto Sans JP', 'Roboto', 'Open Sans', 'Lato', 'Poppins']
export function embeddedFonts(data, base) {
  const files = new Map()
  const css = []
  for (const [key, url] of data) {
    const match = /^@fontsource\/([a-z-]+):(\d+):normal$/.exec(key)
    if (!match) continue
    const [, slug, weight] = match
    const family = FONT_NAMES.find((name) => name.toLowerCase().replaceAll(' ', '-') === slug)
    if (!family || !/^data:font\/woff2;base64,[A-Za-z0-9+/=]+$/.test(url)) continue
    const name = `${slug}-${weight}.woff2`
    files.set(name, Buffer.from(url.split(',')[1], 'base64'))
    css.push(`@font-face{font-family:"${family}";font-weight:${weight};font-style:normal;src:url("${base}${name}") format("woff2");font-display:block}`)
  }
  if (files.size !== 42) throw Error('El paquete fijado no contiene las 42 fuentes esperadas.')
  return { files, css: css.join('\n') }
}
export function seriousWarning(message) {
  return !/^(?:[\d.]+(?:–[\d.]+)? s: )?el contenido ocupa solo/.test(message) && /vacío|sin contenido visible|tapado|recortado|se sale|overflow|overlap|occlu/i.test(message)
}
const edges = { left: 'por la izquierda', right: 'por la derecha', top: 'por arriba', bottom: 'por abajo' }
function maxExcess(target, sample) {
  for (const key of Object.keys(edges)) {
    const px = sample[key]
    if (Number.isSafeInteger(px) && px > (target[key] ?? 0)) target[key] = px
  }
  return target
}
function describeExcess(span, measurements) {
  if (!measurements) return ''
  const peak = {}
  for (const time of span) {
    const sample = measurements.get(time)
    if (sample) maxExcess(peak, sample)
  }
  const parts = Object.entries(edges).filter(([key]) => peak[key]).map(([key, edge]) => `${peak[key]} px ${edge}`)
  return parts.length ? ` (exceso máximo de ${parts.join(', ')})` : ''
}
export function groupWarnings(findings) {
  const groups = new Map()
  for (const finding of findings) {
    const message = String(finding.message).replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, String(finding.message).startsWith('@video-text:') ? 600 : 320)
    const selector = String(finding.selector ?? '').slice(0, 180)
    const key = `${finding.code ?? ''}|${selector}|${message.replace(/ocupa solo el \d+ %/, 'ocupa poco')}`
    const entry = groups.get(key) ?? { message, selector, times: [] }
    // Para la ocupación muestra el cuadro más despejado. No atribuyas el primer porcentaje a todo el clip.
    const coverage = /^el contenido ocupa solo el (\d+) %/.exec(message)
    if (coverage && Number.isFinite(finding.time)) {
      const value = Number(coverage[1])
      if (value < (entry.minimum ?? Infinity) || (value === entry.minimum && finding.time < entry.times[0]))
        groups.set(key, { message, selector, minimum: value, times: [finding.time] })
      continue
    }
    if (Number.isFinite(finding.time)) {
      entry.times.push(finding.time)
      // La distancia cambia al animar el texto. Medirla aparte conserva el intervalo del aviso.
      if (finding.excess) {
        entry.measurements ??= new Map()
        const sample = entry.measurements.get(finding.time) ?? {}
        entry.measurements.set(finding.time, maxExcess(sample, finding.excess))
      }
    }
    groups.set(key, entry)
  }
  // La causa de un plano vacío va antes que los síntomas para que el modelo corrija primero la ejecución.
  const priority = (s) => s.startsWith('@video-text:') ? 4 : /no se ve en todo el clip|no llega a verse en ningún instante|^Entrada corregida en el render/.test(s) ? 3.5 : /cuadro casi vacío|tarjeta sin contenido visible/.test(s) ? 3 : s.startsWith('MP4 final:') ? 2 : Number(seriousWarning(s))
  let dataCount = 0
  return [...groups.values()].sort((a, b) => priority(b.message) - priority(a.message)).flatMap(({ message, selector, times, measurements }) => {
    const sorted = [...new Set(times)].sort((a, b) => a - b)
    const encodedSpan = /cuadro casi vacío entre ([\d.]+) y ([\d.]+) s/.exec(message)
    if (encodedSpan) return Number(encodedSpan[2]) - Number(encodedSpan[1]) > 1 ? [message] : []
    const label = (n) => Number(n.toFixed(2))
    if (message.startsWith('@video-text:')) return [message + (sorted.length ? ` (${label(sorted[0])}–${label(sorted.at(-1))} s)` : '') + (selector ? ` [${selector}]` : '')]
    // Los informes oficiales incluyen intersecciones geométricas sin comprobar el orden de pintura.
    // La puerta usa los hallazgos propios, que comprueban el texto y la pila visible.
    if (/^Revisión oficial/.test(message) && seriousWarning(message)) return []
    if (!seriousWarning(message)) return [`${sorted.length ? `${label(sorted[0])}${sorted.length > 1 ? `–${label(sorted.at(-1))}` : ''} s: ` : ''}${message}${selector ? ` [${selector}]` : ''}`]
    const spans = []
    for (const time of sorted) {
      const last = spans.at(-1)
      if (last && time - last.at(-1) <= 0.30001) last.push(time)
      else spans.push([time])
    }
    if (!spans.length) {
      const encoded = /cuadro casi vacío entre ([\d.]+) y ([\d.]+) s/.exec(message)
      if (encoded && Number(encoded[2]) - Number(encoded[1]) <= 1) return []
      return [message + (selector ? ` [${selector}]` : '')]
    }
    return spans.filter((span) => !seriousWarning(message) || span.at(-1) - span[0] > 1).map((span) =>
      `${label(span[0])}${span.length > 1 ? `–${label(span.at(-1))}` : ''} s: ${message}${describeExcess(span, measurements)}${selector ? ` [${selector}]` : ''}`)
  }).filter((warning) => !warning.startsWith('@video-text:') || ++dataCount <= 40).slice(0, 80)
}
/** Filtro sin rutas ni expresiones del autor; todos los números ya están comprobados. */
export function audioFilter(tracks, seconds) {
  const chains = tracks.map((t, i) => {
    const filters = [`atrim=start=${t.desde}:duration=${t.duration}`, 'asetpts=PTS-STARTPTS']
    let rate = t.rate ?? 1
    while (rate > 2) { filters.push('atempo=2'); rate /= 2 }
    while (rate < 0.5) { filters.push('atempo=0.5'); rate /= 0.5 }
    if (rate !== 1) filters.push(`atempo=${rate}`)
    filters.push(`volume=${t.volumen}`)
    const played = t.duration / (t.rate ?? 1)
    if (t.fundidoEntrada) filters.push(`afade=t=in:st=0:d=${Math.min(t.fundidoEntrada, played)}`)
    if (t.fundidoSalida) filters.push(`afade=t=out:st=${Math.max(0, played - t.fundidoSalida)}:d=${Math.min(t.fundidoSalida, played)}`)
    filters.push(`adelay=${Math.round(t.inicio * 1000)}:all=1`)
    return `[${i + 1}:a]${filters.join(',')}[a${i}]`
  })
  chains.push(`${tracks.map((_, i) => `[a${i}]`).join('')}amix=inputs=${tracks.length}:duration=longest:normalize=0,alimiter=limit=0.891:level=0,apad,atrim=duration=${seconds}[mix]`)
  return chains.join(';')
}

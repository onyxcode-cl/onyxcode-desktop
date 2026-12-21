import { validControl } from './screen-target'

export interface FoundElement {
  role: string
  title?: string
  description?: string
  value?: string
  identifier?: string
  enabled: boolean
  x: number
  y: number
  width: number
  height: number
  screenPoint: { x: number; y: number }
}

type Match = 'exact' | 'partial' | 'fuzzy' | 'role'
const rank = { exact: 0, partial: 1, fuzzy: 2, role: 3 }
const normalize = (s: string) => s.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase()

// La respuesta procede de AX/UIA. Los valores de campos y los identificadores internos
// pueden coincidir sin que la etiqueta diga lo mismo. No sirven para decidir un clic.
function classify(el: FoundElement, wanted: string): Match {
  if (el.role === 'Document' && el.value && (el.title === el.value || el.description === el.value)) return 'fuzzy'
  const label = normalize(el.title?.trim() || el.description || '')
  if (label && label === wanted) return 'exact'
  if (label && (label.includes(wanted) || wanted.includes(label))) return 'partial'
  return 'fuzzy'
}

function usable(el: FoundElement): boolean {
  return !!el && el.role !== 'AXSecureTextField' && (el.value == null || typeof el.value === 'string') && validControl(el)
}

export function rankControls(text: FoundElement[], role: FoundElement[], query: string) {
  const wanted = normalize(query)
  const scored = text.filter(usable).map((el) => ({ el, tier: classify(el, wanted) }))
  const points = new Set(scored.map(({ el }) => el.screenPoint.x + ',' + el.screenPoint.y))
  for (const el of role) {
    if (!usable(el)) continue
    const key = el.screenPoint.x + ',' + el.screenPoint.y
    if (points.has(key)) continue
    points.add(key)
    scored.push({ el, tier: 'role' })
  }
  scored.sort((a, b) => rank[a.tier] - rank[b.tier] || Number(b.el.enabled) - Number(a.el.enabled))
  const first = scored[0]
  let warning = ''
  if (first?.tier === 'exact') {
    if (scored[1]?.tier === 'exact') warning = 'Varias etiquetas idénticas. Distingue el control por su contexto antes de actuar.'
    else if (!first.el.enabled) warning = 'El control exacto está deshabilitado. Comprueba qué lo habilita antes de continuar.'
  } else if (first) {
    warning = 'Sin etiqueta exacta. No elijas por orden. Comprueba el texto y la zona en la captura o usa visual:true.'
  }
  return { candidates: scored.slice(0, 5), warning }
}

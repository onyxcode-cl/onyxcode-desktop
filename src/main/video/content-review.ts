/** Datos comprobables: solo se aceptan los aportados por la persona, nunca el HTML del modelo. */
const normalized = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/(?:todos? los dias|cada dia|diariamente|a diario|(?:de )?lunes (?:a|al|hasta) domingo)/g, ' diario ')
    .replace(/\b(\d{1,2})(?::00)?\s*(?:h|horas)?\s*(?:a|hasta|–|-)\s*(?:las\s+)?(\d{1,2})(?::00)?\s*(?:h|horas)?\b/g, '$1:00 a $2:00')
    .replace(/\b(\d{1,2})\s*(?:h|horas)\b/g, '$1:00')
    .replace(/(\d[\d.,]*)\s*(?:euros?\b|eur\b|€)/g, (_, value: string) => '€' + value)
    .replace(/(\d[\d.,]*)\s*(?:pesos?\b|clp\b)/g, (_, value: string) => '$' + value)
    .replace(/\bavenida\b|\bav\./g, 'av')
    .replace(/\bcalle\b|\bc\//g, 'calle')
    .replace(/\s+/g, ' ')
    .trim()

export function visibleFacts(text: string): string[] {
  const s = normalized(text)
  const patterns = [
    /\bdiario\b/g,
    /\b(?:lunes|martes|miercoles|jueves|viernes|sabados?|domingos?)(?:\s+(?:a|y|al|hasta)\s+(?:lunes|martes|miercoles|jueves|viernes|sabados?|domingos?))?\b/g,
    /\b\d{1,2}:\d{2}(?:\s*(?:a|hasta|–|-)\s*(?:las\s+)?\d{1,2}:\d{2})?\b/g,
    /[\w.+-]+@[\w.-]+\.[a-z]{2,}/g,
    /(?:\+\d[\d ()-]{6,}\d)/g,
    /\b(?:\d{7,15}|\d{3}[ -]\d{3}[ -]\d{3}|\d[ -]\d{4}[ -]\d{4})\b/g,
    /(?:\b(?:av|calle|paseo|pasaje|camino|carretera|plaza)\s+[a-zñ ]{2,60}\s+\d+[a-z]?)/g,
    /\b(?:av|calle|paseo|pasaje|camino|carretera|plaza)\s+[a-zñ]+(?:\s+[a-zñ]+){0,3}(?=[.,;!?]|$)/g,
    /(?:[$€£]\s*\d[\d.,]*|\d[\d.,]*\s*(?:%|euros?\b|pesos?\b|clp\b|usd\b|eur\b|€))/g,
    /\b\d+(?:[.,]\d+)*\b/g
  ]
  // Consume primero los datos compuestos para no aceptar un teléfono por sus dígitos sueltos.
  const facts: string[] = []
  let rest = s
  for (const pattern of patterns)
    rest = rest.replace(pattern, (fact) => {
      facts.push(fact)
      return ' '.repeat(fact.length)
    })
  return facts
}
const factKey = (s: string): string => normalized(s).replace(/[\s.,()-]/g, '')

export function unsupportedData(text: string, evidence: string): boolean {
  if (!evidence.trim()) return false
  const supplied = new Set(
    visibleFacts(evidence).flatMap((fact) => [
      factKey(fact),
      ...[...fact.matchAll(/\b\d{1,2}:\d{2}\b/g)].map((m) => factKey(m[0])),
      ...[...fact.matchAll(/\d+(?:[.,]\d+)*/g)].map((m) => factKey(m[0]))
    ])
  )
  const source = normalized(evidence)
  const present = (fact: string): boolean => {
    for (let at = source.indexOf(fact); at >= 0; at = source.indexOf(fact, at + 1)) {
      if (!/[a-z0-9ñ]/.test(source[at - 1] ?? '') && !/[a-z0-9ñ]/.test(source[at + fact.length] ?? '')) return true
    }
    return false
  }
  return visibleFacts(text).some((fact) => !supplied.has(factKey(fact)) && !present(fact))
}

export function contentWarnings(warnings: readonly string[], evidence: string): string[] {
  return warnings.flatMap((warning) => {
    if (!warning.startsWith('@video-text:')) return [warning]
    const match = /^@video-text:("(?:\\.|[^"\\])*")(.*)$/.exec(warning)
    if (!match) return []
    const text: string = JSON.parse(match[1])
    // Un valor que se ve menos de 0,4 s es un paso intermedio (reloj o contador que avanza), no un dato que la persona lee.
    const range = /\(([\d.]+)–([\d.]+) s\)/.exec(match[2])
    if (range && Number(range[2]) - Number(range[1]) < 0.4) return []
    return unsupportedData(text, evidence) ? [`Dato que la persona no dio: "${text}"${match[2]}`] : []
  })
}

export function needsMusic(request: string): boolean {
  const text = normalized(request)
  if (!/\bpromo|\breel\b|publicitari|\banunci/.test(text)) return false
  const silent =
    /sin (?:musica|audio|sonido|banda sonora)(?:\s+(?:ni|o)\s+(?:musica|audio|sonido))*|\bmud[oa]\b|silenci\w*|no (?:pongas|agregues|anadas|incluyas|quiero|lleve|debe llevar)(?: que (?:tenga|lleve))? (?:musica|audio|sonido)/g
  // La última indicación humana sobre audio manda: una corrección puede pedir música tras un reel mudo.
  const mentions = [...text.matchAll(new RegExp(silent.source + '|\\b(?:musica|audio|sonido)\\b', 'g'))]
  const last = mentions.at(-1)?.[0]
  return !last || !new RegExp('^(?:' + silent.source + ')$').test(last)
}

export function coverageWarnings(samples: readonly { segundo: number; proporcion: number; inferior?: number }[]): string[] {
  const warnings: string[] = []
  let start: number | undefined,
    end = 0
  const flush = (): void => {
    if (start !== undefined && end - start > 2)
      warnings.push(
        `${Number(start.toFixed(2))}–${Number(end.toFixed(2))} s: lienzo casi vacío en la mitad inferior; distribuye el contenido por el alto útil [lienzo]`
      )
    start = undefined
  }
  for (const sample of [...samples].sort((a, b) => a.segundo - b.segundo)) {
    if (start !== undefined && sample.segundo - end > 1.5) flush()
    // En vertical, una franja de texto arriba no se compensa con un fondo decorativo abajo.
    if (sample.proporcion <= 0.5 || (sample.proporcion <= 0.7 && sample.inferior !== undefined && sample.inferior < 0.12)) {
      start ??= sample.segundo
      end = sample.segundo
    } else flush()
  }
  flush()
  return warnings
}
export const seriousWarning = (text: string): boolean =>
  !/^(?:[\d.]+(?:–[\d.]+)? s: )?el contenido ocupa solo/.test(text) &&
  // container_overflow de la revisión oficial marca recortes de cámara, vapor o piezas que salen de su capa a propósito; el texto que se sale lo cubre la revisión propia.
  !/Revisión oficial \(container_overflow\)/.test(text) &&
  /vacío|sin contenido visible|tapado|recortado|se sale|overflow|overlap|occlu|Dato que la persona no dio|sin pista de audio/i.test(text)

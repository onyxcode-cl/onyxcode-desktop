/** Datos comprobables: solo se aceptan los aportados por la persona, nunca el HTML del modelo. */
const normalized = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/(?:todos? los dias|cada dia|diariamente|a diario|(?:de )?lunes (?:a|al|hasta) domingo)/g, ' diario ')
    // «sábado 14 a las 18:00» es un día y una hora, no un horario de 14 a 18: tras un día de la semana el número es la fecha.
    // El espacio final solo se consume si sigue «h» u «horas»; si no, «18 y sábados» quedaba pegado y el rango perdía su cierre.
    // Un extremo con minutos («17:30») no se reescribe como «17:00»: el horario completo lo reconoce el patrón de horas.
    .replace(
      /(?<!\b(?:lunes|martes|miercoles|jueves|viernes|sabados?|domingos?|dia)\s)(?<!:)\b(\d{1,2})(?::00)?(?!:\d)\s*(?:h|horas)?\s*(?:a|hasta|–|-)\s*(?:las\s+)?(\d{1,2})(?::00)?(?!:\d)(?:\s*(?:h|horas))?\b/g,
      '$1:00 a $2:00'
    )
    .replace(/\b(\d{1,2})\s*(?:h|horas)\b/g, '$1:00')
    // «08:00» y «8:00» son la misma hora; «sábados» y «sábado», el mismo día.
    .replace(/\b0(\d:\d{2})\b/g, '$1')
    .replace(/\b(sabado|domingo)s\b/g, '$1')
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
    /\b(?:lunes|martes|miercoles|jueves|viernes|sabados?|domingos?)(?:(?:\s+(?:a|y|al|hasta)\s+|\s*[–-]\s*)(?:lunes|martes|miercoles|jueves|viernes|sabados?|domingos?))?\b/g,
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

// ── Datos que la persona dio con palabras ───────────────────────────────────────────────────────
// Solo amplían la evidencia con la forma en cifras de lo que la persona escribió («tres» → 3, «cincuenta por ciento» → 50 %,
// «6 de la tarde» → 18:00). Nunca se aplican al texto del video: un número que no está en el pedido se sigue avisando.
// «un», «una» y «one» se omiten: casi siempre son artículos o pronombres, no cantidades.
const UNITS_ES = [
  'cero',
  'uno',
  'dos',
  'tres',
  'cuatro',
  'cinco',
  'seis',
  'siete',
  'ocho',
  'nueve',
  'diez',
  'once',
  'doce',
  'trece',
  'catorce',
  'quince',
  'dieciseis',
  'diecisiete',
  'dieciocho',
  'diecinueve',
  'veinte',
  'veintiuno',
  'veintidos',
  'veintitres',
  'veinticuatro',
  'veinticinco',
  'veintiseis',
  'veintisiete',
  'veintiocho',
  'veintinueve'
]
const TENS_ES = { treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, setenta: 70, ochenta: 80, noventa: 90 } as Record<string, number>
const UNITS_EN = [
  'zero',
  '',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen'
]
const TENS_EN = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 } as Record<string, number>
const SMALL: Record<string, number> = { cien: 100, hundred: 100, 'one hundred': 100, 'a hundred': 100 }
UNITS_ES.forEach((w, n) => (SMALL[w] = n))
UNITS_EN.forEach((w, n) => w && (SMALL[w] = n))
for (const [w, n] of Object.entries(TENS_ES)) {
  SMALL[w] = n
  UNITS_ES.slice(1, 10).forEach((u, i) => (SMALL[`${w} y ${u}`] = n + i + 1))
}
for (const [w, n] of Object.entries(TENS_EN)) {
  SMALL[w] = n
  ;['one', ...UNITS_EN.slice(2, 10)].forEach((u, i) => {
    SMALL[`${w}-${u}`] = n + i + 1
    SMALL[`${w} ${u}`] = n + i + 1
  })
}
const NUMBER_WORDS = new RegExp(
  '\\b(?:' +
    Object.keys(SMALL)
      .sort((a, b) => b.length - a.length)
      .map((w) => w.replace(/[-\s]/g, '[-\\s]'))
      .join('|') +
    ')\\b',
  'g'
)

const ORDINALS_ES = ['tercer[oa]?', 'cuart[oa]', 'quint[oa]', 'sext[oa]', 'septim[oa]', 'octav[oa]', 'noven[oa]', 'decim[oa]'].map(
  (word) => new RegExp(`\\b${word}\\b`)
)

function hour(h: number, minutes: string, period: string): string | null {
  if (!(h >= 1 && h <= 12) || (minutes && Number(minutes) > 59)) return null
  let value = h
  if (/^(?:pm|p\.m\.?|de la tarde)$/.test(period)) value = h === 12 ? 12 : h + 12
  // «Las 10 de la noche» son las 22:00; «la 1 de la noche», de madrugada.
  else if (period === 'de la noche') value = h === 12 ? 0 : h >= 6 ? h + 12 : h
  else if (h === 12 && /^(?:am|a\.m\.?|de la madrugada)$/.test(period)) value = 0
  return `${value}:${minutes || '00'}`
}

/** Cifras equivalentes a lo que la persona escribió con palabras. Se añaden a la evidencia, nunca la sustituyen. */
export function spelledFacts(evidence: string): string {
  const plain = evidence
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
  const digits = plain.replace(NUMBER_WORDS, (word) => String(SMALL[word.replace(/\s+/g, ' ')] ?? SMALL[word] ?? word))
  const extra: string[] = []
  if (digits !== plain) extra.push(digits)
  for (const m of digits.matchAll(/\b(\d{1,3}(?:[.,]\d+)?)\s*(?:por ciento|por cien|por 100|percent|per cent)\b/g)) extra.push(m[1] + '%')
  for (const m of digits.matchAll(
    /\b(\d{1,2})(?::(\d{2}))?\s*(pm|am|p\.m\.?|a\.m\.?|de la tarde|de la noche|de la manana|de la madrugada)(?![a-z])/g
  )) {
    const value = hour(Number(m[1]), m[2] ?? '', m[3]!)
    if (value) extra.push(value)
  }
  // «Viernes 10 a 19» es un horario escrito sin minutos. Con «a las» el número es la fecha («sábado 14 a las 18:00»).
  for (const m of plain.matchAll(
    /\b(?:lunes|martes|miercoles|jueves|viernes|sabados?|domingos?)\s+(?:de\s+)?(\d{1,2})(?::00)?\s*(?:hrs?|h|horas)?\s*(?:a|hasta|–|-)\s*(\d{1,2})(?::00)?(?![:.,]?\d)/g
  ))
    if (Number(m[1]) <= 24 && Number(m[2]) <= 24) extra.push(`${m[1]}:00 a ${m[2]}:00`)
  // «6to básico», «6.º» y «sexto» son el mismo curso. «Primero» y «segundo» se omiten: casi nunca son una cifra que mostrar.
  for (const m of plain.matchAll(/\b(\d{1,2})\s?\.?(?:[ºª°]|(?:er|ro|do|to|mo|vo|no|ra|da|ta|ma|va|na|st|nd|rd|th)\b)/g)) extra.push(m[1]!)
  ORDINALS_ES.forEach((word, i) => {
    if (word.test(plain)) extra.push(String(i + 3))
  })
  // Quien pide una cuenta regresiva «del 10 al 1» o «desde 5» pide también los números intermedios.
  // «De 10 segundos» pegado a la cuenta es su recorrido; una duración que llega después («…, 12 segundos») es la del clip.
  const COUNTDOWN = '(?:cuenta (?:regresiva|atras)|conteo regresivo|countdown)'
  for (const pattern of [
    `\\b${COUNTDOWN}\\s+(?:de|del|desde(?: el)?|from|of)\\s+(\\d{1,2})\\b`,
    `\\b(\\d{1,2})[- ](?:seconds?|sec)[- ]countdown\\b`,
    `\\b${COUNTDOWN}\\b[^.,;\\n\\d]{0,40}?\\b(\\d{1,2})\\b(?!\\s*(?:s|seg|segundos?|seconds?|h|horas?|hours?|dias?|days?)\\b)`
  ])
    for (const m of digits.matchAll(new RegExp(pattern, 'g')))
      extra.push(Array.from({ length: Number(m[1]) + 1 }, (_, n) => String(n)).join(' ; '))
  return extra.join('\n')
}

const WEEK = ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo']
/** Días que nombra un texto; los rangos («lunes a viernes») incluyen los intermedios. */
function namedDays(source: string): Set<string> {
  const days = new Set<string>()
  for (const m of source.matchAll(
    /\b(lunes|martes|miercoles|jueves|viernes|sabado|domingo)s?\b(?:(?:\s+(?:a|al|hasta)\s+|\s*[–-]\s*)(lunes|martes|miercoles|jueves|viernes|sabado|domingo)s?\b)?/g
  )) {
    // La semana da la vuelta: «viernes a lunes» pasa por el sábado y el domingo, y «lunes a lunes» son los siete días.
    const from = WEEK.indexOf(m[1]!)
    const span = m[2] ? (WEEK.indexOf(m[2]) - from + 7) % 7 || 7 : 0
    for (let i = 0; i <= span; i++) days.add(WEEK[(from + i) % 7]!)
  }
  return days
}

export function unsupportedData(text: string, evidence: string): boolean {
  if (!evidence.trim()) return false
  const derived = spelledFacts(evidence)
  if (derived) evidence = evidence + '\n' + derived
  const supplied = new Set(
    visibleFacts(evidence).flatMap((fact) => [
      factKey(fact),
      ...[...fact.matchAll(/\b\d{1,2}:\d{2}\b/g)].map((m) => factKey(m[0])),
      ...[...fact.matchAll(/\d+(?:[.,]\d+)*/g)].map((m) => factKey(m[0]))
    ])
  )
  // Una hora escrita tal cual en el pedido la dio la persona, aunque la normalización la haya unido a otro número.
  for (const m of evidence.matchAll(/\b\d{1,2}:\d{2}\b/g)) supplied.add(factKey(m[0]))
  const source = normalized(evidence)
  const present = (fact: string): boolean => {
    for (let at = source.indexOf(fact); at >= 0; at = source.indexOf(fact, at + 1)) {
      if (!/[a-z0-9ñ]/.test(source[at - 1] ?? '') && !/[a-z0-9ñ]/.test(source[at + fact.length] ?? '')) return true
    }
    return false
  }
  // Un horario «9:00 a 17:30» está respaldado si la persona dio sus dos extremos, aunque los escribiera por separado.
  const range = (fact: string): boolean => {
    const ends = /^(\d{1,2}:\d{2})\s*(?:a|hasta|–|-)\s*(?:las\s+)?(\d{1,2}:\d{2})$/.exec(fact)
    return !!ends && supplied.has(factKey(ends[1]!)) && supplied.has(factKey(ends[2]!))
  }
  // «Lunes a viernes» resume cinco días que la persona dio uno por uno (un menú, un horario por día). Si falta alguno, se avisa.
  const given = namedDays(source)
  const days = (fact: string): boolean => {
    const named = namedDays(fact)
    return named.size > 0 && !/\d/.test(fact) && [...named].every((day) => given.has(day))
  }
  // Tres cifras contiguas («120 180 260», las barras de una gráfica) no son un teléfono si la persona dio cada una por separado.
  const row = (fact: string): boolean => {
    const cells = fact.split(' ')
    return cells.length === 3 && cells.every((cell) => /^\d{3}$/.test(cell) && supplied.has(cell))
  }
  return visibleFacts(text).some((fact) => !supplied.has(factKey(fact)) && !present(fact) && !range(fact) && !days(fact) && !row(fact))
}

function parseCaption(warning: string) {
  const match = /^@video-text:("(?:\\.|[^"\\])*")(?: ord=(\d+(?:,\d+)*))?(.*)$/.exec(warning)
  if (!match) return null
  const text: string = JSON.parse(match[1])
  const suffix = match[3]
  const selector = /\[(.+)\]$/.exec(suffix)?.[1]
  return { text, suffix, selector, markers: match[2]?.split(',').map(Number) }
}

function withoutOrdinals(text: string, markers: readonly number[]): string {
  // Los separadores mantienen las frases independientes (p. ej. una dirección antes del paso siguiente).
  return text.replace(/(^|\s)\d{1,2}(?:\s*[.)·])?(?=\s+\p{L})/gu, (raw, space: string, offset: number) => {
    if (!markers.includes(offset + space.length) || /[$€£+]\s*$/.test(text.slice(0, offset))) return raw
    return offset ? '.' : ''
  })
}

function withoutStepLabel(text: string): string {
  // El índice puede aparecer dos veces si la etiqueta tiene una insignia. Nunca descartar el texto del paso.
  const label = /^(?:(0?[1-9]|[1-9]\d)\s+)?(?:paso|step)\s+(0?[1-9]|[1-9]\d)(?:$|\s*[·:]\s+(?=\p{L}))/iu.exec(text)
  if (!label || (label[1] && Number(label[1]) !== Number(label[2]))) return text
  return text.slice(label[0].length)
}

// ── Secuencias de pasos repartidas entre escenas ────────────────────────────────────────────────
// El inspector solo marca `ord=` cuando las filas de una lista comparten padre. Un tutorial por escenas
// («1. Abre…» en #s1, «2. Escribe…» en #s2) no lo cumple, aunque el índice sea evidente. Aquí se acepta un
// índice solo si los índices de TODA la composición forman 1, 2, …, k sin huecos. Un número suelto, una
// secuencia incompleta (1, 3, 7) o un dato junto al índice («1. 50 % de descuento») siguen avisándose.
type IndexKind = 'punct' | 'word' | 'ordinal' | 'bare'
type IndexToken = { value: number; start: number; end: number; kind: IndexKind }

// Palabras tras las que un «N.» es una cantidad o un número de lista ajeno («de 3. Luego…»).
const QUANTITY_LEAD =
  /(?:^|\s)(?:de|del|con|por|y|e|o|a|al|en|hasta|desde|solo|sólo|top|x|como|cada|entre|para|total|hay|tiene|tienes|son|es|ya|más|mas|menos|casi|unos|unas|of|with|by|and|or|to|at|only|top|each|about)\s*$/iu
// Tras un número inicial sin puntuación estas palabras indican cantidad, no un paso («3 usuarios», «2 por 1»).
const QUANTITY_FOLLOW =
  /^(?:por|de|del|x|veces|vez|o|y|a|al|en|con|sin|para|mil|millon(?:es)?|k|m|h|hs|min|s|seg|kg|g|km|cm|mm|l|ml|usd|eur|clp|ano|anos|mes|meses|semana|semanas|dia|dias|hora|horas|minuto|minutos|segundo|segundos|euro|euros|peso|pesos|dolar|dolares|usuario|usuarios|cliente|clientes|persona|personas|punto|puntos|item|items|opcion|opciones|razon|razones|motivo|motivos|consejo|consejos|truco|trucos|idea|ideas|tips?|reasons?|ways?|things?|times?|years?|days?|hours?|users?|people|steps?)$/u

// Órdenes y consejos: nunca son la unidad ni lo que se cuenta detrás de una cifra. Los infinitivos se reconocen por su terminación.
const ACTION =
  /^(?:usa|apaga|evita|cambia|revisa|lava|cierra|abre|pon|haz|compra|come|bebe|toma|elige|limpia|guarda|desenchufa|aprovecha|instala|reduce|ahorra|baja|sube|prende|enciende|corta|mezcla|agrega|anade|sirve|calienta|deja|espera|busca|escribe|lee|mira|pide|paga|planifica|organiza|ordena|respira|estira|camina|corre|duerme|descansa|recicla|separa|riega|planta|cuida|habla|escucha|practica|aprende|define|crea|publica|comparte|envia|llama|visita|reserva|llega|lleva|trae|usar|no|nunca|siempre|use|turn|avoid|choose|buy|make|keep|check|clean|close|open|wash|drink|eat|walk|write|read|plan|set|switch|unplug|add|mix|cut|cook|serve|try|start|stop|never|always|don|do|find|take|get|go|save|share|call|book)$|^[a-zñ]{3,}(?:ar|er|ir)$/
const unaccented = (word: string): string =>
  word
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
const isQuantity = (word: string): boolean => QUANTITY_FOLLOW.test(unaccented(word))
const isAction = (word: string): boolean => ACTION.test(unaccented(word)) && !isQuantity(word)

function indexTokens(text: string, units: ReadonlySet<string>): IndexToken[] {
  const found: IndexToken[] = []
  const lead = (at: number): boolean => !QUANTITY_LEAD.test(text.slice(Math.max(0, at - 24), at))
  // «1.», «2)», «(3)» seguido de una palabra o de otro dato. No «1.200», «$9.», «24/7.» ni «Top 3.».
  for (const m of text.matchAll(/(?<![\p{L}\p{N}$€£+.,:/\\\-–])(\d{1,2})(?:\)|\.)(?=\s+[\p{L}\p{N}$€£])/gu))
    if (lead(m.index)) found.push({ value: Number(m[1]), start: m.index, end: m.index + m[0].length, kind: 'punct' })
  for (const m of text.matchAll(/(?<![\p{L}\p{N}.,:/$€£+])\((\d{1,2})\)(?=\s+\p{L})/gu))
    if (lead(m.index)) found.push({ value: Number(m[1]), start: m.index, end: m.index + m[0].length, kind: 'punct' })
  // «Paso 2», «Step 3:», «Etapa 4 ·». Sin separador («Paso 3 llamadas») no es un rótulo.
  for (const m of text.matchAll(
    /(?<![\p{L}\p{N}])(?:paso|step|etapa)\s*(\d{1,2})(?![\p{N}])(?![.,:]\d)(?:\s*[·:–-](?=\s+\p{L})|(?=\s*$))/giu
  ))
    found.push({ value: Number(m[1]), start: m.index, end: m.index + m[0].length, kind: 'word' })
  // «PASO 1 Las placas se mueven»: rótulo e insignia unidos sin separador. Necesita una secuencia de al menos tres.
  // Si tras el rótulo viene otra cifra («PASO 3 2 minutos») solo se quita el rótulo: la cifra se comprueba igual.
  const label = /^(\s*(?:paso|step|etapa|fase)\s+)(\d{1,2})(?=\s+(?:(\p{L}{2,})|\d))/iu.exec(text)
  if (label && !(label[3] && isQuantity(label[3]))) found.push({ value: Number(label[2]), start: 0, end: label[0].length, kind: 'bare' })
  // «1 · EVAPORACIÓN», «MARCA 02 · EJECUTAR»: índice con punto medio delante de un título. También exige tres o más.
  for (const m of text.matchAll(/(?<![\p{L}\p{N}$€£+.,:/\\\-–])(?<!(?:paso|step|etapa)\s+)0?(\d{1,2})\s*·(?=\s+\p{L})/giu))
    if (lead(m.index)) found.push({ value: Number(m[1]), start: m.index, end: m.index + m[0].length, kind: 'bare' })
  // «1º», «2.º», «3er», «4to».
  for (const m of text.matchAll(/(?<![\p{L}\p{N}.,:/$€£+])(\d{1,2})\s?(?:\.?[ºª°]|\.?(?:er|ro|do|to|ra|ta|ero))(?![\p{L}\p{N}])/giu))
    found.push({ value: Number(m[1]), start: m.index, end: m.index + m[0].length, kind: 'ordinal' })
  // «1 Abre…» al comienzo del texto, sin puntuación. Necesita una secuencia de al menos tres.
  const bare = /^(\s*)(\d{1,2})(?=\s+(\p{L}{2,}))/u.exec(text)
  if (bare && !isQuantity(bare[3]!) && !units.has(bare[3]!))
    found.push({ value: Number(bare[2]), start: bare[1]!.length, end: bare[1]!.length + bare[2]!.length, kind: 'bare' })
  return found.sort((a, b) => a.start - b.start)
}

/** «1 kWh», «2 kWh», «3 kWh»: lo que se repite detrás de tres cifras distintas es una unidad o lo que se cuenta, no el título de un paso. */
function repeatedUnits(texts: readonly string[]): Set<string> {
  const values = new Map<string, Set<number>>()
  for (const text of texts) {
    const match = /^\s*(\d{1,2})\s+(\p{L}{2,})/u.exec(text)
    if (!match || /^\p{Lu}\p{Ll}/u.test(match[2]!) || isAction(match[2]!)) continue
    values.set(match[2]!, (values.get(match[2]!) ?? new Set()).add(Number(match[1])))
  }
  return new Set([...values].flatMap(([word, seen]) => (seen.size >= 3 ? [word] : [])))
}

/** Mayor k tal que los índices 1…k aparecen en algún texto de la composición. */
function sequenceLength(texts: readonly string[], units: ReadonlySet<string>): number {
  const values = new Set(texts.flatMap((text) => indexTokens(text, units).map((token) => token.value)))
  let run = 0
  while (values.has(run + 1)) run++
  return run
}

function withoutSequenceIndices(text: string, run: number, units: ReadonlySet<string>): string {
  const accepted = indexTokens(text, units).filter(
    (token) => token.kind === 'word' || (token.value <= run && (token.kind === 'bare' ? run >= 3 : run >= 2))
  )
  let result = text
  for (const token of accepted.reverse()) result = result.slice(0, token.start) + (token.start ? '.' : '') + result.slice(token.end)
  return result
}

const ASKED_LIST = /(?<!\p{L})(?:consejos|pasos|trucos|recomendaciones|razones|motivos|ideas|tips|steps|reasons|ways)(?!\p{L})/iu

/**
 * ¿Lo que sigue a los números 1, 2, 3… son títulos de pasos? Que los números vayan seguidos no lo prueba: «1 kWh», «2 kWh», «3 kWh» también lo
 * hacen. Un título empieza con mayúscula y cambia en cada paso; una unidad o lo que se cuenta se repite («UF») o va en minúscula. Solo si la
 * persona pidió consejos o pasos se admite que el título se repita.
 *
 * Si todos los títulos empiezan en minúscula, o todo va en mayúsculas, falta esa pista. Si la persona pidió una lista, vale lo que no puede contarse: una
 * acción, o una palabra que no se repite y que tras un dos o más no va en plural («2 motos» es una cantidad; «2 luz natural», no).
 */
function areStepTitles(titles: readonly string[], evidence: string): boolean {
  const first = titles.map((title) => /^[¿¡"«“]?(\p{L}+)/u.exec(title)?.[1] ?? '')
  const letters = titles.join('')
  if (first.every((word) => /^\p{Ll}/u.test(word)) || letters === letters.toUpperCase())
    return (
      ASKED_LIST.test(evidence) &&
      first.every(
        (word, i) =>
          isAction(word) || (word.length > 1 && first.indexOf(word) === first.lastIndexOf(word) && (i === 0 || !/s$/i.test(word)))
      )
    )
  if (first.some((word) => !/^\p{Lu}/u.test(word))) return false
  if (new Set(titles).size < titles.length && !ASKED_LIST.test(evidence)) return false
  // «1 UF enero», «2 UF febrero»: una sigla repetida es una unidad. «Usa luz natural», «Usa LED» son dos pasos.
  return !first.some((word, i) => /^\p{Lu}+$/u.test(word) && word.length <= 4 && first.indexOf(word) !== i)
}

type Caption = NonNullable<ReturnType<typeof parseCaption>>

/**
 * Insignias numeradas de un tutorial por escenas: «1», «2», «3»… solos, cada uno en su elemento y uno detrás de otro en el tiempo.
 * Un contador cambia dentro del mismo elemento y las cifras de una gráfica se ven a la vez: ninguno cumple, y se siguen avisando.
 * Devuelve las posiciones de esas apariciones: otra cifra que pase después por el mismo elemento no es un paso.
 */
function sceneBadges(captions: readonly (Caption | null)[]): Set<number> {
  const shown = captions
    .flatMap((c, index) => {
      const value = c && /^0?([1-9]|[1-9]\d)$/.exec(c.text)?.[1]
      const start = c && /^ \(([\d.]+)–[\d.]+ s\)/.exec(c.suffix)?.[1]
      return c?.selector && value && start ? [{ index, selector: c.selector, value: Number(value), start: Number(start) }] : []
    })
    .sort((a, b) => a.start - b.start)
  const badges = new Map<string, number>()
  let last = -1
  for (const { index, selector, value, start } of shown) {
    if (value !== badges.size + 1 || start <= last || badges.has(selector)) continue
    badges.set(selector, index)
    last = start
  }
  return new Set(badges.size >= 3 ? badges.values() : [])
}

/**
 * Índices tras un encabezado que se repite en cada escena: «Ahorra luz en casa 1 Apaga la luz», «Ahorra luz en casa 2 Usa luz natural»…
 * Exige el mismo encabezado palabra por palabra, un elemento distinto por número, la secuencia 1, 2, 3… en orden de aparición y un título
 * propio detrás de cada número.
 * Devuelve dónde está el índice de cada texto; el resto del texto se comprueba igual.
 */
function headedIndices(captions: readonly (Caption | null)[], evidence: string): Map<number, { start: number; end: number }> {
  const series = new Map<string, { index: number; selector: string; value: number; from: number; start: number; end: number }[]>()
  captions.forEach((c, index) => {
    const from = c && !c.suffix.includes('en narración') && /^ \(([\d.]+)–[\d.]+ s\)/.exec(c.suffix)?.[1]
    const match = c && /^(\P{N}*\p{L}\P{N}*\s)0?([1-9]\d?)(?=\s+(\p{L}{2,}))/u.exec(c.text)
    if (!from || !match || !c.selector || isQuantity(match[3]!) || QUANTITY_LEAD.test(match[1]!) || /[$€£+]\s*$/.test(match[1]!)) return
    const rows = series.get(match[1]!) ?? []
    rows.push({ index, selector: c.selector, value: Number(match[2]), from: Number(from), start: match[1]!.length, end: match[0].length })
    series.set(match[1]!, rows)
  })
  const found = new Map<number, { start: number; end: number }>()
  for (const rows of series.values()) {
    const steps: typeof rows = []
    // Una escena que se revela por etapas da varios textos con el mismo índice y el mismo elemento.
    for (const row of rows.sort((a, b) => a.from - b.from)) {
      const last = steps.at(-1)
      if (last && row.value === last.value && row.selector === last.selector) continue
      if (row.value !== steps.length + 1 || (last && row.from <= last.from) || steps.some((s) => s.selector === row.selector)) {
        steps.length = 0
        break
      }
      steps.push(row)
    }
    if (
      steps.length < 3 ||
      !areStepTitles(
        steps.map((s) => captions[s.index]!.text.slice(s.end).trim()),
        evidence
      )
    )
      continue
    for (const { index, start, end } of rows) found.set(index, { start, end })
    // El número puede asomar un momento antes que su título: vale si es el mismo elemento de un paso ya aceptado.
    for (const step of steps) {
      const alone = captions[step.index]!.text.slice(0, step.end)
      captions.forEach((c, index) => {
        if (c?.selector === step.selector && c.text === alone) found.set(index, { start: step.start, end: step.end })
      })
    }
  }
  return found
}

export function contentWarnings(warnings: readonly string[], evidence: string): string[] {
  const captions = warnings.map(parseCaption)
  const shown = captions.flatMap((c) => (c && !c.suffix.includes('en narración') ? [c.text] : []))
  const units = repeatedUnits(shown)
  const run = sequenceLength(shown, units)
  const badges = sceneBadges(captions)
  const headed = headedIndices(captions, evidence)
  return warnings.flatMap((warning, i) => {
    const caption = captions[i]
    if (!caption) return warning.startsWith('@video-text:') ? [] : [warning]
    const { text, suffix, selector } = caption
    let visible = text
    if (!suffix.includes('en narración')) {
      if (badges.has(i)) return []
      // Un valor que se ve menos de 0,4 s es un paso intermedio (reloj o contador que avanza).
      const range = /\(([\d.]+)–([\d.]+) s\)/.exec(suffix)
      if (range && Number(range[2]) - Number(range[1]) < 0.4) return []
      // Si una lista se revela por etapas, la segunda fila confirma el índice de la primera.
      // Solo usa posiciones comprobadas en el DOM del mismo bloque y con idéntico prefijo.
      let markers = caption.markers
      if (!markers && selector) {
        for (const other of captions) {
          if (!other?.markers || other.selector !== selector) continue
          // La siguiente fila puede intercalarse antes de un pie de texto que ya estaba en pantalla.
          const first = other.text.slice(0, other.markers[1]).trimEnd()
          if (first === text || first.startsWith(text + ' ') || text.startsWith(first + ' ')) {
            markers = [other.markers[0]]
            break
          }
        }
      }
      const step = headed.get(i)
      if (step) visible = text.slice(0, step.start) + '.' + text.slice(step.end)
      else if (markers) visible = withoutOrdinals(text, markers)
      visible = withoutStepLabel(visible.replace(/^\s*0[1-9]\s*·\s*(?=\p{L})/u, ''))
      visible = withoutSequenceIndices(visible, run, units)
    }
    return unsupportedData(visible, evidence) ? [`Dato que la persona no dio: "${text}"${suffix}`] : []
  })
}

const MUSIC = '(?:musica|music|musiquita|soundtrack|banda sonora|cancion(?:es)?|songs?)'
const VOICE = '(?:voz|voces|voice|voiceover|voice-over|voces? en off|narracion|narration|narrador[ae]?|narrator|locucion|locutor[ae]?)'
const SOUND = '(?:audio|sonidos?|sounds?|som)'
const HEARD = `(?:${MUSIC}|${VOICE}|${SOUND})`
const DENIED = `(?:sin|ni|no|without|sem|cero|zero|nada de)(?: (?:nada de|any|ninguna?|la|el|una?))? ${HEARD}\\b(?:(?:\\s*,\\s*|\\s+)(?:ni |o |or |nor )?(?:sin |de )?${HEARD}\\b)*`
const REFUSED = `\\bno (?:le |les |me )?(?:pongas|agregues|anadas|incluyas|uses|quiero|lleve|tenga|debe (?:llevar|tener))(?: que (?:tenga|lleve))?(?: (?:ningun|ninguna|la|el|una?))? ${HEARD}\\b(?:\\s*,?\\s*(?:ni|o)\\s+${HEARD}\\b)*`
// «Cine mudo» y «leer en silencio» son temas; «una promo en silencio» o «déjalo mudo» describen el video.
const MUTED =
  '(?<!\\b(?:cine|peliculas?|personajes?|era)\\s)\\bmud[oa]s?\\b|(?<!\\b\\w+(?:ar|er|ir|ando|iendo)\\s)\\ben (?:completo |total )?silencio\\b|\\bsilencios[oa]\\b|\\bsilenci(?:ad[oa]|alo)\\b|\\b(?:silent|muted?)\\b(?!\\s+(?:films?|movies?|night|era|cinema))'
const ASKED = `\\b(?:con|with|pon(?:le|gas|ga|er(?:le)?)?|agreg\\w+|anad\\w+|incluy\\w+|add|include|lleve|tenga|quiero)\\s+(?:(?:algo|un poco) de\\s+)?(?:(?!(?:sin|no|cero|zero|ni|de)\\b)[\\w-]+\\s+){0,2}?${HEARD}\\b|\\b${MUSIC} (?:de fondo|sea)\\b|\\bbackground music\\b|\\bvoz en off\\b|\\bnarrad[oa]\\b|\\bnarrated\\b`
const AUDIO = new RegExp(`(?<refused>${REFUSED}|\\b${DENIED})|(?<muted>${MUTED})|(?<asked>${ASKED})|(?<named>\\b${HEARD}\\b)`, 'g')

type Wish = 'pedido' | 'rechazado' | 'mencionado' | undefined

/**
 * Qué dijo la persona de la música y de la voz. La última indicación manda: una corrección puede pedir música tras un reel mudo.
 * Nombrarlas sin pedirlas («un video sobre la historia de la música») no es una instrucción, salvo que sea una corrección posterior.
 */
function audioWishes(text: string): { music: Wish; voice: Wish } {
  const wish: { music: Wish; voice: Wish } = { music: undefined, voice: undefined }
  text.split('\n').forEach((line) => {
    const inherited = { ...wish }
    for (const { 0: found, groups } of normalized(line).matchAll(AUDIO)) {
      const both = !!groups?.muted || new RegExp(`\\b${SOUND}\\b`).test(found)
      const to: Wish = groups?.refused || groups?.muted ? 'rechazado' : groups?.asked ? 'pedido' : 'mencionado'
      const about = {
        music: both || new RegExp(`\\b${MUSIC}\\b`).test(found),
        voice: both || new RegExp(`\\b${VOICE}\\b|narra`).test(found)
      }
      for (const kind of ['music', 'voice'] as const)
        if (about[kind] && (to !== 'mencionado' || !wish[kind] || wish[kind] === inherited[kind])) wish[kind] = to
    }
  })
  return wish
}

/**
 * Qué pista debe llevar el video según el pedido: `silent` si la persona no quiere música y tampoco pidió voz, `required` si pidió música, voz
 * o sonido, `any` si no lo dijo. «Sin voz» a secas deja libre la música.
 */
export function expectedAudio(request: string): 'silent' | 'required' | 'any' {
  const { music, voice } = audioWishes(request)
  if (music === 'pedido' || voice === 'pedido') return 'required'
  return music === 'rechazado' ? 'silent' : 'any'
}

const promotional = /\bpromo|\breel\b|publicitari|\banunci/

export function needsMusic(request: string): boolean {
  return promotional.test(normalized(request)) && audioWishes(request).music !== 'rechazado'
}

/** En cuadros, reserva los tiempos de la pista que puede llegar recién en el MP4. */
export function expectsSoundtrack(request: string): boolean {
  const { music } = audioWishes(request)
  return music ? music !== 'rechazado' : promotional.test(normalized(request))
}

type CoverageSample = { segundo: number; proporcion: number; inferior?: number; textoInferior?: number }

/** El análisis usa todas las muestras. Al modelo le basta el mínimo de cada tramo y los extremos. */
export function coverageSummary(samples: readonly CoverageSample[]): readonly CoverageSample[] {
  if (samples.length <= 14) return samples
  const sorted = [...samples].sort((a, b) => a.segundo - b.segundo)
  const step = (sorted.length - 2) / 12
  const minima = Array.from({ length: 12 }, (_, i) => {
    const block = sorted.slice(1 + Math.floor(i * step), 1 + Math.floor((i + 1) * step))
    return block.reduce((lowest, s) => (s.proporcion < lowest.proporcion ? s : lowest))
  })
  return [sorted[0], ...minima, sorted.at(-1)!]
}

export function coverageWarnings(
  samples: readonly CoverageSample[],
  { width = 1080, height = 1920 }: { width?: number; height?: number } = {}
): string[] {
  const warnings: string[] = []
  // Mismo criterio en todos los formatos: el espacio sin contenido cuenta en proporción al ancho. En 9:16 la mitad
  // del alto útil equivale a 8/9 del ancho; en cuadrado y horizontal un plano centrado no es un hueco, y un cuadro
  // cuyo contenido cubre menos de un tercio del alto útil está casi vacío en cualquier formato.
  const limit = Math.max(1 / 3, 1 - ((8 / 9) * width) / height)
  const portrait = width < height
  let start: number | undefined,
    end = 0
  const flush = (): void => {
    if (start !== undefined && end - start > 2)
      warnings.push(
        `${Number(start.toFixed(2))}–${Number(end.toFixed(2))} s: lienzo casi vacío ${portrait ? 'en la mitad inferior' : 'en buena parte del alto'}; distribuye el contenido por el alto útil [lienzo]`
      )
    start = undefined
  }
  for (const sample of [...samples].sort((a, b) => a.segundo - b.segundo)) {
    if (start !== undefined && sample.segundo - end > 1.5) flush()
    // En vertical, una franja de texto arriba no se compensa con un fondo decorativo abajo.
    // El 8 % equivale a un renglón de unos 61 px a ancho útil completo en 9:16. Una firma al pie no basta.
    const typography = sample.proporcion >= 0.4 && (sample.textoInferior ?? 0) >= 0.08
    if (
      !typography &&
      (sample.proporcion <= limit + 1e-9 || (sample.proporcion <= 0.7 && sample.inferior !== undefined && sample.inferior < 0.12))
    ) {
      start ??= sample.segundo
      end = sample.segundo
    } else flush()
  }
  flush()
  return warnings
}
/**
 * El aviso sin lo que cita: los textos del video o del pedido entre comillas y el selector final. Su tipo lo dicen las palabras de la app;
 * un negocio llamado «El Vacío» no es un cuadro vacío.
 */
export const withoutCitations = (warning: string): string =>
  warning.replace(/(^|[\s(,:])".*?"(?=$|[\s,.;:)\]])/g, '$1""').replace(/ \[[^\n]{1,200}\]$/, '')
export const seriousWarning = (text: string): boolean =>
  !/^(?:[\d.]+(?:–[\d.]+)? s: )?el contenido ocupa solo/.test(text) &&
  // container_overflow de la revisión oficial marca recortes de cámara, vapor o piezas que salen de su capa a propósito; el texto que se sale lo cubre la revisión propia.
  !/Revisión oficial \(container_overflow\)/.test(text) &&
  /vacío|sin contenido visible|tapado|casi ilegible|recortado|se sale|overflow|overlap|occlu|Dato que la persona no dio|sin pista de audio/i.test(
    withoutCitations(text)
  )

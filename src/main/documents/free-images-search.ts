import { plainMetadata } from './free-images-license'
import type { FreeImageRequirements } from './free-images'

export type FreeImageOrientation = 'landscape' | 'portrait' | 'square' | 'any'
export type FreeImageOrientationInput = FreeImageOrientation | 'horizontal' | 'vertical' | 'cuadrada' | 'cualquiera'

export function normalizeOrientation(value: unknown): FreeImageOrientation | undefined {
  if (value === undefined) return undefined
  const aliases: Record<string, FreeImageOrientation> = {
    landscape: 'landscape',
    horizontal: 'landscape',
    portrait: 'portrait',
    vertical: 'portrait',
    square: 'square',
    cuadrada: 'square',
    any: 'any',
    cualquiera: 'any'
  }
  return typeof value === 'string' && Object.hasOwn(aliases, value) ? aliases[value] : undefined
}

/** Explicit evidence of an overlay, not a copyright notice attached to otherwise usable pixels. */
export function hasImageOverlay(title: unknown, metadata: unknown): boolean {
  const m = metadata && typeof metadata === 'object' ? (metadata as Record<string, { value?: unknown }>) : {}
  const text = [title, m.ObjectName?.value, m.ImageDescription?.value, m.Categories?.value, m.Assessments?.value]
    .map((value) => plainMetadata(value, 20000))
    .join(' ')
  return (
    /\b(?:watermark(?:ed|s)?|watermarked images|marca(?:s)? de agua|text overlay|overlaid text|texto superpuesto)\b/i.test(text) ||
    /(?:copyright|©)/i.test([title, m.ObjectName?.value].map((v) => plainMetadata(v)).join(' ')) ||
    /\b(?:watermark|watermarked)\b/i.test(plainMetadata(m.Watermark?.value)) ||
    /^(?:true|yes|1)$/i.test(plainMetadata(m.Watermark?.value))
  )
}

/** Small deterministic expansion, bounded and inspectable; it never rewrites identity or mandatory constraints. */
export function fallbackImageQueries(r: FreeImageRequirements, originals: readonly string[]): string[] {
  const subject = r.subject.normalize('NFKC')
  const concepts: Array<[RegExp, string, string]> = [
    [/cafeter[ií]a|coffee shop|caf[eé]/i, 'coffee shop interior', 'cafe interior'],
    [/colibr[ií]|hummingbird/i, 'hummingbird', 'hummingbird flowers'],
    [/ping[uü]ino.*Humboldt|Humboldt.*penguin/i, 'Humboldt penguin', 'Spheniscus humboldti'],
    [/f[oó]sil.*dinosaurio|dinosaur.*fossil/i, 'dinosaur fossil museum', 'dinosaur skeleton museum'],
    [/mercado.*fruta|fruit market/i, 'fruit market', 'fruit market stalls'],
    [/sala de clases|aula|classroom/i, 'classroom', 'school classroom interior'],
    [/puerto.*Valpara[ií]so|Valpara[ií]so.*(?:port|harbou?r)/i, 'Valparaíso port', 'Valparaíso harbour']
  ]
  const match = concepts.find(([pattern]) => pattern.test(subject))
  // Mandatory terms survive both variants, including geographical qualifiers and proper names.
  const constraints = [...new Set([r.action, r.place, ...r.required].filter((v): v is string => !!v?.trim()))]
  // Preserve a named place even when the caller put it only in subject.
  const namedPlace = /\b(?:en|in)\s+([A-ZÁÉÍÓÚÑ][\p{L}]+(?:\s+[A-ZÁÉÍÓÚÑ][\p{L}]+)*)/u.exec(subject)?.[1]
  if (namedPlace && !constraints.includes(namedPlace)) constraints.push(namedPlace)
  const seen = new Set(originals.map((q) => q.trim().toLocaleLowerCase()))
  return (match ? [match[1], match[2]] : [subject])
    .map((q) => [q, ...constraints.filter((c) => !q.toLowerCase().includes(c.toLowerCase()))].join(' '))
    .filter((q) => {
      const key = q.toLocaleLowerCase()
      if (q.length > 200 || seen.has(key)) return false
      seen.add(key)
      return true
    })
}

const fold = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
const topics: Array<[RegExp, RegExp]> = [
  [/cafeteria|coffee shop|cafe/i, /\b(?:caf[eéè]s?|cafeteria|coffee|coffeeshop)\b/i],
  [/colibri|hummingbird/i, /hummingbird|colibri|picaflor|trochil/i],
  [/pinguino|penguin/i, /penguin|pinguin|spheniscus/i],
  [/fosil.*dinosaurio|dinosaur.*fossil/i, /dinosaur|fossil|fosil|skeleton|esqueleto|saur|ceratops/i],
  [/mercado.*fruta|fruit market/i, /fruit|fruta|produce|vegetable|verdura/i],
  [/sala de clases|aula|classroom/i, /classroom|school|sala de clases|escuela|aula|pupils|students/i],
  [/puerto.*valparaiso|valparaiso.*(?:port|harbou?r)/i, /valparaiso/i]
]

/** Rank the combined pools, not six arbitrary page ids or just the first query.
 * Explicit places require metadata evidence; this is still not a visual certification. */
export function rankImageCandidates<T extends { title: string; description: string; categories?: string }>(
  files: readonly T[],
  r: FreeImageRequirements
): T[] {
  const topic = topics.find(([pattern]) => pattern.test(fold(r.subject)))?.[1]
  const terms = [r.subject, r.action ?? '', r.place ?? '', ...r.required].map(fold).filter(Boolean)
  return files
    .map((file, index) => {
      const title = fold(file.title),
        text = `${title} ${fold(file.description)} ${fold(file.categories ?? '')}`
      const evidence = text.replace(
        /reserva(?: nacional)? pinguino de humboldt|(?:humboldt penguin|pinguino de humboldt) (?:national|nature) reserve/g,
        ''
      )
      let score = topic?.test(title) ? 30 : topic?.test(text) ? 10 : 0
      for (const term of terms) {
        if (title.includes(term)) score += 15
        else if (text.includes(term)) score += 5
      }
      const requested = terms.join(' ')
      for (const concepts of [/vuelo|volando|flight|flying/, /flores|flowers|blossoms/, /frutas|fruits|produce/]) {
        if (concepts.test(requested) && concepts.test(text)) score += 20
      }
      if (/mercado.*fruta|fruit market/.test(fold(r.subject)) && /market stalls|fruit shops|puestos de fruta/.test(text)) score += 25
      if (/cafeteria|coffee shop|cafe/.test(fold(r.subject)) && /interior|inside|seating|tables|mesas/.test(text)) score += 20
      if (/barrio|neighbo[u]?rhood/.test(fold(r.subject))) {
        if (/barrio|neighbo[u]?rhood/.test(text)) score += 25
        if (/starbucks|costa coffee|dunkin|mcdonald/.test(text)) score -= 50
      }
      const humboldt =
        /spheniscus humboldti/.test(fold(r.subject)) || (/humboldt/.test(fold(r.subject)) && /pinguino|penguin/.test(fold(r.subject)))
      const speciesMatches = !humboldt || /spheniscus humboldti|humboldt(?:'s)? penguins?|pinguinos? de humboldt/.test(evidence)
      const placeMatches = !r.place || text.includes(fold(r.place))
      const misleadingMoth =
        /colibri|hummingbird/.test(fold(r.subject)) && /hummingbird (?:hawk[ -]?)?moth|macroglossum|esfinge colibri/.test(text)
      const unsuitableComposite =
        r.realPhoto && /stereoscopic|side.by.side|anaglyph|3d render|computer.generated/.test(`${title} ${fold(file.categories ?? '')}`)
      return {
        file,
        index,
        score,
        relevant:
          speciesMatches &&
          placeMatches &&
          !misleadingMoth &&
          !unsuitableComposite &&
          (!topic || topic.test(evidence)) &&
          !r.excluded.some((term) => text.includes(fold(term)))
      }
    })
    .filter((entry) => entry.relevant)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.file)
}

export function matchesOrientation(width: number, height: number, orientation?: FreeImageOrientationInput): boolean {
  const value = normalizeOrientation(orientation)
  return value === 'landscape' ? width > height : value === 'portrait' ? height > width : value === 'square' ? width === height : true
}

// La etiqueta del catálogo se obtiene solo de la primera palabra. No puede reemplazar
// un nombre compuesto, una referencia entre comillas o un identificador de modelo.
function videoIdentity(subject: string, terms: string[], originals: readonly string[], category?: RegExp): string | undefined {
  const phrase = subject
    .normalize('NFKC')
    .trim()
    .replace(/^(?:(?:una?|a)\s+)?(?:fotos?|fotografías?|imágenes|imagen|photos?|images?)\s+(?:de\s+|of\s+)?/iu, '')
    .replace(/\s+/g, ' ')
  if (/["“«].+["”»]|\p{N}/u.test(phrase)) return phrase
  if (terms.length < 2) return undefined
  const [first, ...rest] = terms
  const named = rest.some((word) => /\p{Lu}/u.test(word))
  // Ejemplos con el nombre delante del sustantivo o escrito en minúsculas.
  const prefix = category && !category.test(fold(first)) && /\p{Lu}/u.test(first)
  const compound = /^(?:(?:el|la|los|las|the)\s+)?[\p{L}-]+\s+(?:de|del|en|of|in)\s+/iu.test(phrase)
  const repeated = originals.length >= 2 && originals.every((q) => fold(q).includes(fold(phrase)))
  if (named || prefix || compound || repeated) return phrase
  return undefined
}

/** En video, priorizar un nombre repetido en el título y un detalle del encuadre.
 * Un lugar citado solo en la descripción puede ser donde se fotografió otro sujeto. */
export function videoTitleQueries(r: FreeImageRequirements, originals: readonly string[]): string[] {
  const repeated = [...r.required, r.subject]
    .map((s) => s.trim())
    .filter(
      (s) =>
        s.length <= 90 && /^[\p{L}\p{N}-]+(?: +[\p{L}\p{N}-]+)+$/u.test(s) && originals.filter((q) => fold(q).includes(fold(s))).length >= 2
    )
  const name = repeated.sort((a, b) => b.length - a.length)[0]
  if (!name) return []
  const cues = [...r.required, ...r.subject.split(/[^\p{L}]+/u)].filter(
    (w) =>
      /^(?:lakes?|lagos?|mountains?|montañas?|rivers?|ríos?|costa|coast|interior|exterior|playa|beach|sunset|atardecer|sunrise|amanecer)$/iu.test(
        w
      ) &&
      !fold(name).includes(fold(w)) &&
      !r.excluded.some((e) => fold(e) === fold(w))
  )
  if (!cues.length) return []
  return [...new Set(cues)].slice(0, 2).map((word) => 'intitle:"' + name + '" ' + word)
}

/** Short bilingual discovery queries for video; mandatory identity/place constraints remain intact. */
export function videoSubjectQueries(r: FreeImageRequirements, originals: readonly string[], english?: string): string[] {
  const subject = fold(r.subject)
  const dictionary: Array<[RegExp, string, string]> = [
    [/\b(?:pan|panaderia|bread|bakery)\b/, 'bread', 'pan'],
    [/\b(?:cafeteria|cafe|coffee)\b/, 'coffee', 'café'],
    [/\b(?:empanadas?|pastry)\b/, 'pastry', 'empanada'],
    [/\b(?:perros?|dogs?)\b/, 'dog', 'perro'],
    [/\b(?:gatos?|cats?)\b/, 'cat', 'gato'],
    [/\b(?:playa|beach)\b/, 'beach', 'playa'],
    [/\b(?:montana|mountain)\b/, 'mountain', 'montaña'],
    [/\b(?:flores?|flowers?)\b/, 'flowers', 'flores'],
    [/\b(?:colibri|hummingbird)\b/, 'hummingbird', 'colibrí'],
    [/\b(?:pinguinos?|penguins?)\b/, 'penguin', 'pingüino'],
    [/\b(?:fosiles?|fossils?)\b/, 'fossil', 'fósil'],
    [/\b(?:frutas?|fruits?)\b/, 'fruit', 'fruta'],
    [/\b(?:aula|classroom)\b/, 'classroom', 'aula'],
    [/\b(?:comida|food)\b/, 'food', 'comida']
  ]
  const concept = dictionary.find(([pattern]) => pattern.test(subject))
  const words = r.subject.match(/[\p{L}\p{N}-]+/gu) ?? []
  const meaningful = words.filter(
    (w) => !/^(?:un[ao]?s?|el|la|los|las|de|del|en|con|para|y|a|the|of|with|for|and|photo|fotos?|imagen(?:es)?)$/i.test(w)
  )
  const constraints = [...new Set([r.action, r.place, ...r.required].filter((s): s is string => !!s?.trim()))]
  const seen = new Set(originals.map(fold))
  const identity = videoIdentity(r.subject, meaningful, originals, concept?.[0])
  const variants = identity
    ? [identity, identity + ' photo']
    : concept
      ? [concept[1], concept[2]]
      : [english ?? '', meaningful.slice(0, 2).join(' '), meaningful[0] ?? '']
  return variants
    .filter(Boolean)
    .map((q) => [q, ...constraints.filter((c) => !fold(q).includes(fold(c)))].join(' '))
    .filter((q) => {
      if (q.length > 200 || seen.has(fold(q))) return false
      seen.add(fold(q))
      return true
    })
}

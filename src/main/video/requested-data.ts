import type { ReviewCuts } from './render-process'

/**
 * Datos concretos del pedido que el video nunca muestra: el nombre del negocio, el precio, el teléfono o la frase entre comillas.
 * `content-review.ts` vigila lo contrario (datos que nadie dio). Solo se mira lo que casi siempre debe verse escrito; un tema o una
 * instrucción («haz un video de…») no son datos. El aviso no impide exportar: la persona puede haber nombrado algo solo de referencia.
 */
const squash = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}$€£@%]/gu, '')

/** Nombres propios que hablan del encargo (dónde se publica, en qué idioma), no de lo que se ve. */
const NOT_SHOWN =
  /^(?:instagram|tiktok|tik tok|youtube|whatsapp|facebook|twitter|linkedin|shorts|reels?|stories|mp4|hd|full hd|ingles|espanol|english|spanish|portugues|lazunox|gsap|html|svg)$/
/** «sin…», «no pongas…», «quita…»: lo que viene después no debe verse. */
const EXCLUDED =
  /\b(?:sin|no|ni|nunca|quita\w*|elimina\w*|borra\w*|saca\w*|estilo|parecido|tipo|como|without|not|no|remove|delete|like|style)\b[^.;:\n]{0,40}$/i

export interface RequestedItem {
  text: string
  kind: 'cita' | 'dato' | 'nombre'
}

export function requestedItems(request: string): RequestedItem[] {
  const out = new Map<string, RequestedItem>()
  const add = (text: string, kind: RequestedItem['kind'], index: number): void => {
    const clean = text.trim().replace(/[.,;:]+$/, '')
    const key = squash(clean)
    if (key.length < 2 || out.has(key) || EXCLUDED.test(request.slice(Math.max(0, index - 60), index))) return
    out.set(key, { text: clean, kind })
  }
  const quotes = /"([^"\n]{2,80})"|“([^”\n]{2,80})”|«([^»\n]{2,80})»|(?<![\p{L}\p{N}])'([^'\n]{2,80})'(?![\p{L}\p{N}])/gu
  const rest = request.replace(quotes, (whole: string, a: string, b: string, c: string, d: string, index: number) => {
    add(a ?? b ?? c ?? d, 'cita', index)
    return ' '.repeat(whole.length)
  })
  for (const pattern of [
    /[$€£]\s?\d[\d.,]*/g,
    /[\w.+-]+@[\w-]+\.[a-z.]{2,}/gi,
    /(?<![\d.,])(?:\+\d{1,3}[ -]?)?\d(?:[ -]?\d){7,11}(?![\d.,])/g
  ])
    for (const m of rest.matchAll(pattern)) add(m[0], 'dato', m.index)
  // Mayúscula a mitad de frase: tras un punto, un salto de línea o al empezar no distingue un nombre de una palabra corriente.
  const names = [...rest.matchAll(/(?<=[\p{Ll}\d,]\s)\p{Lu}[\p{L}'’]+(?:\s\p{Lu}[\p{L}'’]*)*(?:\s\d{1,4}(?![\d:.,]))?/gu)]
  // Un encargo largo o en estilo de título nombra muchas cosas que no van escritas.
  if (names.length <= 12)
    for (const m of names) if (!NOT_SHOWN.test(m[0].normalize('NFD').replace(/\p{M}/gu, '').toLowerCase())) add(m[0], 'nombre', m.index)
  return [...out.values()]
}

/**
 * `shown`: lo que se lee en cada instante revisado, en el orden del documento (así una frase animada letra a letra se reconoce), y la
 * narración si la hay. Un nombre o una frase repartidos en escenas cuentan si todas sus palabras aparecen en algún momento.
 */
export function missingRequested(request: string, shown: readonly string[]): string[] {
  if (!shown.length) return []
  const frames = shown.map(squash)
  const visible = (key: string): boolean => frames.some((f) => f.includes(key))
  return requestedItems(request)
    .filter(({ text, kind }) => {
      if (visible(squash(text))) return false
      if (kind === 'dato') return true
      const words = text.split(/\s+/).map(squash).filter(Boolean)
      return !words.every(visible)
    })
    .map(({ text }) => text)
    .slice(0, 4)
}

export function missingRequestedWarning(missing: readonly string[]): string {
  const list = missing.map((t) => `"${t.slice(0, 60)}"`).join(', ')
  return `El pedido menciona ${list} y no aparece escrito en ningún momento del video. Si la persona espera verlo, añádelo a un tamaño legible.`
}

const quoted = (texts: readonly string[]): string => texts.map((t) => `"${t.slice(0, 60)}"`).join(', ')
const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/**
 * El análisis no cupo entero (mucho texto en pantalla). `unverified`: lo que el pedido nombra y no está en la parte leída. No es un aviso
 * del video: puede verse perfectamente en un instante que quedó fuera. Con `final` la app ya ordenó entregar: solo informa, sin pedir nada.
 */
export function trimmedReviewNote(recortes: ReviewCuts, unverified: readonly string[], final = false): string {
  const { avisos = 0, bloqueos = 0, datos = 0 } = recortes
  const data = count(datos, 'texto con cifras o fechas', 'textos con cifras o fechas')
  if (final)
    return [
      'La revisión automática no cubrió todo el video.',
      ...(unverified.length ? [`No se pudo comprobar si se lee ${quoted(unverified)}.`] : []),
      ...(datos ? [`Sin comparar con el pedido: ${data}.`] : []),
      ...(avisos ? [`No caben aquí ${count(avisos, 'aviso', 'avisos')}${bloqueos ? ` (graves: ${bloqueos})` : ''}.`] : []),
      'Díselo a la persona al entregar.'
    ].join(' ')
  return [
    'El video tiene más texto o avisos de los que caben en la revisión automática, así que se analizó una parte.',
    ...(unverified.length
      ? [`No se pudo comprobar si se lee ${quoted(unverified)}: compruébalo en tu composición y no lo des por ausente.`]
      : []),
    ...(datos ? [`Sin comprobar: ${data}. Compáralos tú con el pedido y cambia solo lo que no coincida.`] : []),
    ...(bloqueos
      ? [`Quedaron fuera ${count(avisos, 'aviso', 'avisos')}, graves: ${bloqueos}. Aparecerán al corregir los que ves.`]
      : avisos
        ? [`Quedaron fuera ${count(avisos, 'aviso leve', 'avisos leves')}: no hace falta que los busques.`]
        : []),
    // Con bloqueos ocultos sí queda algo por corregir.
    ...(bloqueos ? [] : ['Este recorte no es un defecto del video ni un motivo para rehacerlo.'])
  ].join(' ')
}

const isTextOnly = (warning: string): boolean => warning.startsWith('Todo el video es texto')

/** Hay avisos graves y ninguno cabe en la respuesta: no se puede exportar ni dar el video por limpio. */
export const hiddenBlocksAction = (hidden: number): string =>
  `No exportes todavía: hay ${count(hidden, 'aviso grave que no cabe', 'avisos graves que no caben')} en esta respuesta. Reduce la cantidad de elementos de la composición y vuelve a llamar a video_cuadros.`

/** Lo que una versión sin bloqueos deja por aclarar, sin cifras que cambien entre intentos: así se sabe si ya se había dicho. */
export const openPoints = (missing: readonly string[], warnings: readonly string[], unchecked = 0): string[] => [
  ...missing.map((t) => `no aparece escrito ${quoted([t])}`),
  ...(warnings.some(isTextOnly) ? ['el video es casi solo texto'] : []),
  ...(unchecked ? ['la app no pudo comparar todas las cifras con el pedido'] : [])
]

/**
 * Siguiente paso tras una vista previa sin bloqueos: exportar, salvo que falte un dato del pedido, el video se quede en texto sin dibujo o
 * queden datos sin comparar con el pedido (`unchecked`).
 */
export function previewReadyAction(missing: readonly string[], warnings: readonly string[], unchecked = 0): string {
  const pending = [
    ...(missing.length ? [`${quoted(missing)} viene en el pedido y no aparece escrito en el video`] : []),
    ...(warnings.some(isTextOnly) ? ['el video es casi solo texto, sin un dibujo que cuente el tema'] : [])
  ]
  const complete =
    'Si la persona lo espera, complétalo y revisa una vez más; si el pedido lo quiere así, pasa a video_render con la composicion devuelta.'
  if (unchecked) {
    const compare = `Sin bloqueos en la parte revisada, pero ${count(unchecked, 'texto con cifras o fechas quedó', 'textos con cifras o fechas quedaron')} sin comprobar. Compara cada precio, cifra y fecha de tu composición con el pedido y cambia solo lo que no coincida.`
    return pending.length
      ? `${compare} Además, ${pending.join('; además, ')}. ${complete}`
      : `${compare} Si todo coincide, pasa a video_render con la composicion devuelta.`
  }
  if (!pending.length)
    return 'Sin bloqueos técnicos. Comprueba los cuadros y la fidelidad al pedido. Si se ven bien, pasa a video_render con la composicion devuelta. No regeneres por avisos informativos de estructura.'
  return `Sin bloqueos técnicos, pero ${pending.join('; además, ')}. ${complete}`
}

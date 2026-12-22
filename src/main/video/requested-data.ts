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

/**
 * El análisis no cupo entero (mucho texto en pantalla). `unverified`: lo que el pedido nombra y no está en la parte leída. No es un aviso
 * del video: puede verse perfectamente en un instante que quedó fuera.
 */
export function trimmedReviewNote(recortes: { textos?: boolean; avisos?: number }, unverified: readonly string[]): string {
  return [
    'El video tiene más texto o avisos de los que caben en la revisión automática, así que se analizó una parte.',
    ...(unverified.length
      ? [
          `No se pudo comprobar si se lee ${unverified.map((t) => `"${t.slice(0, 60)}"`).join(', ')}: compruébalo en tu composición y no lo des por ausente.`
        ]
      : []),
    ...(recortes.avisos ? [`Quedaron fuera ${recortes.avisos} avisos: pueden aparecer al corregir los que ves.`] : []),
    'Este recorte no es un defecto del video ni un motivo para rehacerlo.'
  ].join(' ')
}

/** Siguiente paso tras una vista previa sin bloqueos: exportar, salvo que falte un dato del pedido o el video se quede en texto sin dibujo. */
export function previewReadyAction(missing: readonly string[], warnings: readonly string[]): string {
  const pending = [
    ...(missing.length
      ? [`${missing.map((t) => `"${t.slice(0, 60)}"`).join(', ')} viene en el pedido y no aparece escrito en el video`]
      : []),
    ...(warnings.some((w) => w.startsWith('Todo el video es texto'))
      ? ['el video es casi solo texto, sin un dibujo que cuente el tema']
      : [])
  ]
  if (!pending.length)
    return 'Sin bloqueos técnicos. Comprueba los cuadros y la fidelidad al pedido. Si se ven bien, pasa a video_render con la composicion devuelta. No regeneres por avisos informativos de estructura.'
  return `Sin bloqueos técnicos, pero ${pending.join('; además, ')}. Si la persona lo espera, complétalo y revisa una vez más; si el pedido lo quiere así, pasa a video_render con la composicion devuelta.`
}

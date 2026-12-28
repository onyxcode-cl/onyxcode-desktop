import { expectsSoundtrack, suggestsSpokenVideo, wantsVideo } from '@shared/video-request'
import { seriousWarning, withoutCitations } from './content-review'
import type { RenderOutput } from './render-process'

const plainText = (text: string): string =>
  text
    .slice(-8192)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')

/**
 * El navegador solo recibe indicadores, nunca mensajes ni texto de los adjuntos. `context` son las instrucciones humanas
 * anteriores del mismo pedido: un turno de corrección («cambia el color del título») conserva los retoques del encargo.
 */
export function videoRefinement(instruction: string, audio: boolean, context = '') {
  const text = plainText(instruction.slice(0, 8192))
  const preserve =
    /\b(tal cual|sin (?:cambios|modificar|ajustes|retocar)|no (?:modifiques|cambies|ajustes|retoques)|as[ -]is|unchanged|without changes|do not (?:change|edit))\b/
  const exportOnly =
    /^[¿¡\s]*(?:(?:por favor|porfa|please|puedes|podrias|can you|could you|solo|solamente|just|only|me)[,\s]+)*(?:export|render|convert|convierte|pasa(?:me|lo|la)?\b)/
  if (preserve.test(text) || exportOnly.test(text)) return
  let intent = text
  if (!wantsVideo(text)) {
    const earlier = plainText(context)
    if (!earlier.split('\n').some((line) => wantsVideo(line))) return
    intent = earlier + '\n' + text
  }
  const fixedTiming =
    /\b(?:estatic[oa]|quiet[oa]|pausa|inmovil|tiempos? exactos?|sin movimiento|sin animacion|conserva el ritmo|static|still frame|hold|keep timing|no motion)\b/
  const hidePicker =
    /\b(?:oculta|tapa|evita mostrar|no (?:muestres|mostrar)|hide|do not show) (?:el |the )?(?:nombre de[l]? |selector de[l]? )?(?:modelo|model)\b/
  return {
    // Ante la duda sobre una pista (voz sugerida, música o audio en la llamada) se conservan los tiempos del autor.
    rhythm: !audio && !suggestsSpokenVideo(intent) && !expectsSoundtrack(intent) && !fixedTiming.test(intent),
    hidePicker: hidePicker.test(intent)
  }
}

/** Prioriza reparaciones concretas frente a reenviar el mismo HTML. Mantiene separados los avisos y la decisión de publicar. */
export function repairAdvice(
  issues: string[],
  motion?: RenderOutput['movimiento'],
  duration?: number,
  previousStill?: number
): string[] | undefined {
  const messages = issues.map(withoutCitations).join('\n')
  const steps = []
  if (/área segura/.test(messages))
    steps.push(
      'Desplaza el texto hacia dentro del área segura. Los excesos se miden en píxeles del lienzo. Si rebasa bordes opuestos, reduce el recorrido o usa un salto de línea. Revisa todo el intervalo.'
    )
  if (/recortado|se sale de su caja/.test(messages))
    steps.push('Ajusta la caja que recorta el texto. Amplíala por los bordes afectados o permite un salto de línea y adapta su altura.')
  if (!steps.length && /se sale/.test(messages))
    steps.push('Ajusta el bloque indicado. Permite salto de línea, recalcula su ancho y comprueba los dos extremos de la animación.')
  if (/cortado por el borde de su propio <svg>/.test(messages))
    steps.push(
      'Un <svg> corta lo que sale de su marco. Pon overflow:visible en el svg indicado, o anima la posición del svg entero y no la de su interior. Comprueba el recorrido completo de la figura.'
    )
  if (/tapado|overlap|occlu/.test(messages))
    steps.push('Separa las capas en el intervalo indicado. Retira la anterior antes de que entre el texto nuevo.')
  // Aquí no sobra ninguna escena: es el color del texto o su sitio.
  if (/se confunde con lo que tiene detrás/.test(messages))
    steps.push(
      'Cambia el color del texto indicado o ponle un fondo sólido detrás hasta que se lea bien. No ocultes escenas ni toques lo demás.'
    )
  if (/cruza las letras/.test(messages))
    steps.push('Separa la línea del dibujo y el texto indicado. No ocultes escenas ni toques lo demás.')
  // «Es escala, no visibilidad» lo marca el render cuando el contenido se ve pero ocupa poco: es diseño, no opacidad.
  if (/Es escala, no visibilidad/.test(messages))
    steps.push(
      'El contenido sí se ve, pero ocupa poco del lienzo. Agranda la tipografía según las cifras del aviso y da a cada escena una forma, tarjeta o ilustración grande y un fondo con degradado. No toques las opacidades.'
    )
  // Un cuadro vacío no es un hueco de composición: la escena no llega a mostrarse. El consejo de adelantar entradas no lo arregla.
  else if (/cuadro casi vacío|sin contenido visible|no se ve en todo el clip|no llega a verse/.test(messages))
    steps.push(
      'El contenido no llega a verse en ese tramo. Si es un hueco breve entre escenas, prolonga el plano anterior o adelanta el siguiente. Si dura casi todo el clip, la escena nunca se hace visible: cuando el CSS la oculta (opacity:0, visibility o display), muéstrala con tl.fromTo(sel, {opacity:0}, {opacity:1}) o tl.set, no con tl.from, y comprueba que su entrada cae dentro del tramo indicado.'
    )
  // Franja vacía medida en la imagen durante toda una escena: es composición, no tiempos.
  else if (/lienzo vacío en (?:la parte|el centro)|franja sin contenido/.test(messages))
    steps.push(
      'Una franja del lienzo queda vacía durante la escena. No cambies tiempos: agranda o baja la ilustración, añade una tarjeta, forma o dato en esa franja, o reparte título, texto e imagen por todo el alto.'
    )
  else if (/vacío/.test(messages))
    steps.push('Adelanta la entrada del contenido inferior o prolonga el plano anterior. Conserva la sincronía del audio.')
  if (/Dato que la persona no dio/.test(messages))
    steps.push('Comprueba cada dato con el pedido. Si son índices de una lista, usa una lista HTML o viñetas. No inventes cantidades.')
  if (issues.some(isMissingData))
    steps.push('Añade al video lo que falta, escrito igual que en el pedido y a un tamaño legible. No quites nada por este aviso.')
  if (/css_transition_used/.test(messages))
    steps.push(
      'Sustituye las `transition` de CSS por animaciones de la línea de tiempo (tl.to / tl.from) para que el render pueda saltar a cualquier instante.'
    )
  if (/sin pista de audio/.test(messages)) steps.push('Comprueba las pistas de audio solicitadas antes de volver a exportar.')
  if (motion?.aviso && duration) {
    // El cierre puede ser una pausa de lectura. Prioriza la pausa más larga antes del cierre.
    const longest = motion.tramos
      .map(({ inicio, fin }) => ({ inicio, fin: Math.min(fin, duration - 1.5) }))
      .filter(({ inicio, fin }) => fin - inicio >= 1)
      .sort((a, b) => b.fin - b.inicio - (a.fin - a.inicio))[0]
    if (longest) {
      const stagnant = previousStill !== undefined && motion.porcentajeQuieto >= previousStill
      const lead = stagnant ? 'La corrección no redujo la quietud. Cambia la puesta en escena.' : 'Revisa la acción principal.'
      steps.push(
        `${lead} Entre ${longest.inicio} y ${longest.fin} s, muestra un cambio claro en el sujeto, su escala o su relación con el entorno. Compruébalo a tamaño de móvil. Las partículas y el fondo por sí solos no cuentan la acción. Conserva las pausas de lectura necesarias.`
      )
    }
  }
  return steps.length ? steps : undefined
}

// ── Ciclo diagnóstico → corrección → comprobación ───────────────────────────────────────────────
// Funciones puras: el servidor las conecta, guarda el historial y devuelve el resumen compacto al modelo.

export type WarningCategory = 'ejecucion' | 'visibilidad' | 'superposicion' | 'datos' | 'tiempos' | 'pulido'

/** Orden de atención: errores de ejecución > visibilidad/vacío > superposición > datos > tiempos > pulido. */
export const CATEGORY_ORDER: readonly WarningCategory[] = ['ejecucion', 'visibilidad', 'superposicion', 'datos', 'tiempos', 'pulido']
// Gravedad para comparar versiones (no es el orden de atención): un cuadro vacío es un fallo total del video.
const WEIGHT: Record<WarningCategory, number> = { ejecucion: 400, visibilidad: 300, superposicion: 250, datos: 60, tiempos: 30, pulido: 5 }
// Un aviso que no impide exportar (un adorno que sangra fuera del lienzo, un consejo de estructura) solo desempata: veinte de
// ellos no pueden hacer pasar por peor una versión sin bloqueos que otra con el texto tapado.
const INFORMATIVE = 1 / 100
const warningWeight = (warning: string): number =>
  /cuadro casi vac|sin contenido visible/.test(withoutCitations(warning))
    ? 1000
    : WEIGHT[warningCategory(warning)] * (seriousWarning(warning) || warning.startsWith('NO SE') ? 1 : INFORMATIVE)

/** Falta algo que la persona pidió. Es de la categoría `datos`, pero se corrige al revés que un dato inventado: añadiendo. */
const isMissingData = (warning: string): boolean => warning.startsWith('El pedido menciona ')

export function warningCategory(cited: string): WarningCategory {
  const warning = withoutCitations(cited)
  if (/Revisión oficial \((?:escaped_container|panel_out_of_canvas)\)/.test(warning)) return 'visibilidad'
  // No cambian lo que se exporta: recortes de cámara a propósito, ids para otro editor y movimientos redondeados al píxel.
  if (/Revisión oficial \((?:container_overflow|studio_missing|gsap_non_transform_motion)/.test(warning)) return 'pulido'
  if (/Revisión oficial \((?:gsap_|css_transition|root_missing)/.test(warning) || /sin pista de audio|NO SE ADJUNT/.test(warning))
    return 'ejecucion'
  if (/^Revisión oficial/.test(warning)) return 'pulido'
  if (/^(?:[\d.]+(?:–[\d.]+)? s: )?el contenido ocupa solo/.test(warning)) return 'pulido'
  if (/cuadro casi vac|lienzo casi vac|vacío|sin contenido visible|recortado|cortado por|se sale|overflow/i.test(warning))
    return 'visibilidad'
  if (/pero no pinta nada/.test(warning)) return 'visibilidad'
  if (/tapado|overlap|occlu|cruza las letras|se confunde con lo que tiene detrás/i.test(warning)) return 'superposicion'
  if (/Dato que la persona no dio/.test(warning) || isMissingData(warning)) return 'datos'
  if (/quieta|quietud|ritmo|duraci/i.test(warning)) return 'tiempos'
  return 'pulido'
}

/** Identidad estable entre intentos: sin tiempos, porcentajes ni selectores, que cambian al reescribir. */
export function warningKey(warning: string): string {
  const category = warningCategory(warning)
  const type = withoutCitations(warning)
  const quoted = /"((?:[^"\\]|\\.)*)"/.exec(warning)?.[1]
  const body =
    category === 'tiempos' || category === 'visibilidad'
      ? warning
          .replace(/^[\d.]+(?:–[\d.]+)? s: /, '')
          .replace(/\[[^\]]*\]\s*$/, '')
          .replace(/\([^)]*\)/g, '')
          .replace(/\d+(?:[.,]\d+)?/g, '#')
          .replace(/\s+/g, ' ')
      : (quoted ??
        warning
          .replace(/^[\d.]+(?:–[\d.]+)? s: /, '')
          .replace(/\[[^\]]*\]\s*$/, '')
          .replace(/\d+(?:[.,]\d+)?/g, '#'))
  const kind = /tapado|overlap|occlu/i.test(type) ? 'tapado' : /recortado/.test(type) ? 'recortado' : /Dato que/.test(type) ? 'dato' : ''
  return `${category}:${kind}:${body.trim().slice(0, 140)}`
}

export const scoreWarnings = (warnings: readonly string[]): number => warnings.reduce((sum, w) => sum + warningWeight(w), 0)

/** Lo que bloquea la entrega va primero; dentro de cada grupo, por categoría y, a igualdad, en el orden recibido. No descarta nada. */
export function orderWarnings(warnings: readonly string[]): string[] {
  const blocking = (w: string): number => Number(seriousWarning(w) || w.startsWith('NO SE'))
  return warnings
    .map((text, i) => ({ text, i, rank: CATEGORY_ORDER.indexOf(warningCategory(text)), block: blocking(text) }))
    .sort((a, b) => b.block - a.block || a.rank - b.rank || a.i - b.i)
    .map((x) => x.text)
}

const SUMMARY_CORRECTION: Record<WarningCategory, string> = {
  ejecucion: 'Corrige primero el error de la revisión oficial; afecta a cómo se anima y se exporta.',
  visibilidad: 'Haz visible el contenido: que el texto principal esté en pantalla y dentro del lienzo en cada tramo.',
  superposicion: 'Muestra una escena a la vez: oculta las demás (opacity:0) y entra/sale cada una con la línea de tiempo en su intervalo.',
  datos: 'Compara los datos del video con los del pedido: deben ser los mismos.',
  tiempos: 'Añade un cambio continuo y claro en el sujeto en los tramos quietos.',
  pulido: 'Ajuste visual menor; déjalo para el final.'
}

export interface PlanItem {
  prioridad: number
  categoria: WarningCategory
  avisos: number
  aviso: string
  correccion: string
}

/** Lista corta (máx. 3 grupos) con la corrección concreta de cada categoría, de lo más grave a lo menos. */
export function priorityPlan(
  warnings: readonly string[],
  motion?: RenderOutput['movimiento'],
  duration?: number,
  previousStill?: number
): PlanItem[] {
  const plan: PlanItem[] = []
  // La app pide «corrige solo el punto 1»: debe ser lo que impide exportar. Los errores de ejecución siguen delante porque
  // afectan a todo lo demás; un aviso informativo (un panel decorativo fuera del lienzo) nunca se adelanta a un bloqueo.
  // Los datos inventados y los que faltan van en puntos distintos: unos se quitan y otros se añaden.
  const kinds = CATEGORY_ORDER.flatMap((category) =>
    (category === 'datos' ? [false, true] : [false]).map((missing) => ({ category, missing }))
  )
  const groups = kinds.map(({ category, missing }) => {
    const all = warnings.filter((w) => warningCategory(w) === category && isMissingData(w) === missing)
    const blocking = all.filter(seriousWarning)
    return {
      category,
      group: [...blocking, ...all.filter((w) => !blocking.includes(w))],
      blocks: category === 'ejecucion' || blocking.length > 0
    }
  })
  for (const { category, group } of [...groups.filter((g) => g.blocks), ...groups.filter((g) => !g.blocks)]) {
    if (!group.length) continue
    // El consejo debe corresponder al aviso que se muestra; el del grupo completo solo sirve de respaldo.
    const tempo = category === 'tiempos' ? motion : undefined
    const advice = repairAdvice([group[0]!], tempo, duration, previousStill) ?? repairAdvice(group, tempo, duration, previousStill)
    plan.push({
      prioridad: plan.length + 1,
      categoria: category,
      avisos: group.length,
      aviso: group[0]!.slice(0, 160),
      correccion: advice?.[0] ?? SUMMARY_CORRECTION[category]
    })
  }
  return plan.slice(0, 3)
}

export interface AttemptRecord {
  n: number
  composition: string
  digest: string
  score: number
  total: number
  keys: string[]
  /** Versión sin bloqueos y todavía sin exportar, con lo que dejaba por aclarar (`openPoints`). Al exportar se quita. */
  clean?: readonly string[]
}
export interface ReviewHistory {
  attempts: AttemptRecord[]
}
export const MAX_HISTORY = 8
/** A partir de aquí no se pide otra vuelta: se entrega la mejor versión explicando lo que queda. */
export const MAX_ATTEMPTS = 6
/** Intentos seguidos sin mejorar la mejor versión antes de cambiar la instrucción. */
export const STALL_AFTER = 2

export interface Progress {
  intento: number
  estado: 'primero' | 'mejora' | 'igual' | 'empeora' | 'repetido'
  resueltos: string[]
  persisten: number
  nuevos: string[]
  /** `composicion` solo si esa versión sigue en su ruta; si otro intento la reescribió, ya no se puede volver a ella. */
  mejor?: { intento: number; composicion?: string; avisos: number }
  sinProgreso: number
  detener: boolean
  /** Ya hubo una versión limpia sin exportar: `accion` manda exportarla (la actual o, si esta tiene bloqueos, aquella). */
  exportar?: boolean
  accion?: string
  /** Chat: composición anterior de la que hay que partir. La app adjunta su HTML, porque el modelo no puede leer el archivo. */
  volverA?: string
  plan: PlanItem[]
}

const short = (key: string): string => key.split(':').slice(2).join(':').slice(0, 90)

/** Con el MP4 entregado, las versiones limpias anteriores dejan de estar pendientes de exportar. */
export const withoutPendingExport = (history: ReviewHistory): ReviewHistory => ({
  attempts: history.attempts.map(({ clean: _, ...attempt }) => attempt)
})

/** Registra el intento y compara con el anterior. `history` puede ser undefined (primer intento). */
export function reviewAttempt(
  history: ReviewHistory | undefined,
  input: {
    composition: string
    digest: string
    warnings: readonly string[]
    /** Sin bloqueos ni reparaciones pendientes: lo que queda por aclarar, o vacío. Sin definir, no está lista para exportar. */
    clean?: readonly string[]
    motion?: RenderOutput['movimiento']
    duration?: number
    previousStill?: number
    /** La herramienta admite corregir una composición anterior con cambios (Chat). */
    patchable?: boolean
    /** Versiones anteriores que el servidor buscó en disco y ya no son las revisadas. */
    gone?: ReadonlySet<AttemptRecord>
    /** La pieza es HTML libre y la herramienta ofrece componentes gráficos como alternativa. */
    graphicsAvailable?: boolean
  }
): {
  history: ReviewHistory
  progress: Progress
  /** Versión ya revisada que la app ordena exportar tal cual (detenerse o volver a la mejor). Solo esa huella exacta. */
  order?: { digest: string; composition: string }
  /** Versión anterior a la que remite la respuesta. Quien pueda leer el disco debe comprobar que sigue intacta. */
  target?: AttemptRecord
} {
  const prior = history?.attempts ?? []
  const previous = prior.at(-1)
  const keys = [...new Set(input.warnings.map(warningKey))].slice(0, 24)
  const record: AttemptRecord = {
    n: (previous?.n ?? 0) + 1,
    composition: input.composition,
    digest: input.digest,
    score: scoreWarnings(input.warnings),
    total: input.warnings.length,
    keys,
    ...(input.clean ? { clean: input.clean } : {})
  }
  const attempts = [...prior, record].slice(-MAX_HISTORY)
  const repeated = prior.some((a) => a.digest === record.digest)
  const better = (b: AttemptRecord, a: AttemptRecord): AttemptRecord => {
    // Una versión que se puede exportar gana a otra con bloqueos, por muchos avisos informativos que sume.
    const [x, y] = [Number(!a.clean), Number(!b.clean)]
    return x < y || (x === y && a.score < b.score) ? a : b
  }
  const best = attempts.reduce(better)
  // Un intento posterior pudo escribir en la misma ruta: de cada una solo queda la última versión.
  const available = attempts.filter(
    (a) => !input.gone?.has(a) && attempts.findLast((b) => b.composition === a.composition)!.digest === a.digest
  )
  const final = available.reduce(better)
  const resolved = previous ? previous.keys.filter((k) => !keys.includes(k)) : []
  const added = previous ? keys.filter((k) => !previous.keys.includes(k)) : []
  const estado: Progress['estado'] = !previous
    ? 'primero'
    : repeated && previous.digest === record.digest
      ? 'repetido'
      : record.score < previous.score
        ? 'mejora'
        : record.score > previous.score
          ? 'empeora'
          : 'igual'
  // Intentos consecutivos al final que no superan el mejor anterior.
  let stalled = 0
  for (let i = attempts.length - 1; i > 0; i--) {
    const earlier = Math.min(...attempts.slice(0, i).map((a) => a.score))
    if (attempts[i]!.score >= earlier) stalled++
    else break
  }
  const detener = record.n >= MAX_ATTEMPTS && record.score > 0
  // Una versión limpia puede pulirse una vez. A la segunda se exporta: seguir editando gasta el turno y la persona se queda sin video.
  const earlier = prior.filter((a) => a.clean)
  const told = new Set(earlier.flatMap((a) => a.clean ?? []))
  const exportNow = !detener && !!earlier.length && !!record.clean?.every((point) => told.has(point))
  // Con bloqueos nuevos que no se resuelven a la primera, vale la última versión limpia que siga en su ruta.
  const sinceClean = attempts.length - 1 - attempts.findLastIndex((a) => a.clean)
  const fallback = !detener && sinceClean >= STALL_AFTER ? available.findLast((a) => a.clean) : undefined
  const exportar = exportNow || !!fallback
  // La orden de entregar sin cambios no puede ir junto a una lista de correcciones. Lo pendiente se sigue viendo en los avisos.
  const plan = detener || exportar ? [] : priorityPlan(input.warnings, input.motion, input.duration, input.previousStill)
  const first = plan[0]
  // Se compara con una versión a la que se pueda volver; sin ninguna, con la mejor, aunque solo sirva de referencia.
  const backTo = final.n !== record.n ? final : best.n !== record.n ? best : undefined
  let target: AttemptRecord | undefined
  let accion: string | undefined
  let volverA: string | undefined
  if (detener) {
    if (final !== record) target = final
    const which = final === best ? 'la mejor versión' : final === record ? 'la versión actual' : 'la mejor versión que se conserva'
    accion = `Llevas ${record.n} intentos sin cerrar los avisos. No repitas: entrega ${which} (intento ${final.n}, ${final.composition}). Llama a video_render con composicion "${final.composition}" sin modificarla: la app la exporta con sus avisos pendientes. Di con claridad qué avisos persisten, o pide a la persona una decisión.`
  } else if (exportNow) {
    accion = `Exporta ya: llama ahora a video_render con composicion "${record.composition}" sin modificarla. Ya pasó otra revisión sin bloqueos y todavía no hay MP4. Se puede mejorar después de entregarlo.`
    if (record.clean?.length) accion += ` Al entregar, di a la persona: ${record.clean.join('; ')}.`
  } else if (fallback) {
    target = fallback
    accion = `Exporta ya la última versión sin bloqueos (intento ${fallback.n}): llama ahora a video_render con composicion "${fallback.composition}" sin modificarla. La actual lleva ${sinceClean} revisiones con bloqueos. Se puede mejorar después de entregar el MP4.`
  } else if (estado === 'repetido')
    accion = `La composición es idéntica a la del intento anterior. No la reenvíes: cambia ${first ? `lo indicado en el punto 1 (${first.categoria})` : 'el contenido'} antes de volver a llamar.`
  else if (backTo && (estado === 'empeora' || stalled >= STALL_AFTER)) {
    const gap = record.total >= backTo.total ? `${record.total} avisos frente a ${backTo.total}` : 'menos avisos, pero más graves'
    const point = `el punto 1${first ? ` (${first.categoria})` : ''}`
    // En Chat la versión anterior sigue en su carpeta y se corrige con cambios; en un proyecto el archivo es el mismo.
    if (backTo === final) target = final
    if (target && input.patchable) volverA = target.composition
    const how =
      target && input.patchable
        ? `Parte de la del intento ${target.n}: llama a video_cuadros con composicion "${target.composition}" y cambios [{antes, despues}] para corregir solo ${point}. No reenvíes el HTML entero.`
        : target
          ? `Vuelve a la composición del intento ${target.n} (${target.composition}) y corrige solo ${point}.`
          : backTo.composition === record.composition
            ? `Deshaz en ${record.composition} lo que cambiaste después del intento ${backTo.n} y corrige solo ${point}.`
            : `Aquella versión ya no se conserva: sigue desde la actual y corrige solo ${point}.`
    // Tras varios intentos sin avance en HTML libre, los componentes gráficos son una salida general, no una plantilla.
    const alt =
      input.graphicsAvailable && stalled >= STALL_AFTER
        ? ' Si el HTML libre no avanza, puedes rehacer la pieza con grafica en video_cuadros: tú decides escenas, textos, estilo y paleta.'
        : ''
    accion = `Esta versión no supera a la del intento ${backTo.n} (${gap}). ${how} No rehagas el resto.${alt}`
  } else if (estado === 'mejora' && first)
    accion = `Mejoró: ${resolved.length} resueltos, quedan ${record.total}. Conserva lo ya resuelto y corrige solo el punto 1 (${first.categoria}).`
  // La orden de la app autoriza exportar sin aceptar_avisos solo la versión señalada, con la misma huella de contenido,
  // y solo cuando la app manda entregarla tal cual (tope de intentos). «Volver a la mejor» pide corregirla: esa versión
  // corregida es otra huella y sigue la regla general (un segundo render distinto del mismo pedido sale con su nota).
  const order = detener ? { digest: final.digest, composition: final.composition } : undefined
  return {
    ...(order ? { order } : {}),
    ...(target ? { target } : {}),
    history: { attempts },
    progress: {
      intento: record.n,
      estado,
      resueltos: resolved.slice(0, 3).map(short),
      persisten: keys.length - added.length,
      nuevos: added.slice(0, 3).map(short),
      ...(best.n !== record.n || attempts.length > 1
        ? { mejor: { intento: best.n, ...(available.includes(best) ? { composicion: best.composition } : {}), avisos: best.total } }
        : {}),
      sinProgreso: stalled,
      detener,
      ...(exportar ? { exportar } : {}),
      ...(accion ? { accion } : {}),
      ...(volverA ? { volverA } : {}),
      plan
    }
  }
}

/** Refuerzo de la skill de video para pedidos de producción. Solo se clasifica el texto
 * del turno. Ni el pedido ni el contenido de los adjuntos se copian al sistema. */
import { isAutoVariant } from './model-change'
import { audioWishes, isProduction, normalizeRequest as normalize, suggestsSpokenVideo, wantsVideo } from './video-request'

type VideoMode = 'chat' | 'code' | 'tasks'

const SCREEN = /\b(?:capturas?(?: de pantalla)?|screenshots?)\b/
const PHOTO = /\b(?:fotos?|fotografias?|imagen(?:es)?|capturas?(?: de pantalla)?|screenshots?|photos?|photographs?|pictures?|images?)\b/
const SEARCH =
  /\b(?:busca\w*|busque\w*|encuentra\w*|consegu\w*|consigue\w*|trae\w*|traig\w*|baja\w*|descarga\w*|internet|web|online|find|fetch|search|look (?:up|for)|download|get)\b/
const NO_SEARCH =
  /\b(?:no|sin|evita|never|don't|dont|do not|without) (?:me |usar? |uses |use |using )?(?:busca\w*|busque\w*|descarg\w*|baja\w*|traig\w*|internet|red|conexion|la web|search\w*|look\w*|fetch\w*|download\w*|(?:going )?online|the web)\b/
const LOCAL_ONLY =
  /\b(?:solo|solamente|unicamente|only) (?:mis|estas|las|los|my|these|the) (?:fotos?|imagenes|capturas?|screenshots?|archivos|adjuntos|photos?|images?|files|attachments)\b|\b(?:sin|no uses|without|no) (?:fotos?|imagenes?|capturas?(?: de pantalla)?|screenshots?|photos?|images?) (?:de internet|externas?|online|from the web)\b/
const NO_PHOTOS =
  /\b(?:sin|no uses|without|no) (?:fotos?|imagenes|capturas?(?: de pantalla)?|screenshots?|photos?|images?)(?=[.,;!?\n]| ni | or |$)/

function photoPrompt(plain: string, mode: VideoMode): string {
  if (NO_PHOTOS.test(plain)) return 'No incluyas fotos ni busques imágenes.'
  const localOnly = NO_SEARCH.test(plain) || LOCAL_ONLY.test(plain)
  const restriction = 'Respeta las restricciones de acceso a internet. No busques ni descargues fotos externas.'
  if (!PHOTO.test(plain)) return localOnly ? restriction : ''
  const supplied = 'Conserva las fotos y URL aportadas. No sustituyas un referente específico por una imagen genérica ni inventes fuentes.'
  if (SCREEN.test(plain)) {
    const source = localOnly
      ? restriction
      : 'Si te encargan conseguir capturas, busca primero en la web, documentación o repositorio oficial. Con acceso permitido comprueba el enlace al archivo de imagen real. No adivines la URL.'
    return [
      supplied,
      source,
      'En video_cuadros integra cada captura mediante fotos con origen y destino en assets/fotos/. Usa el destino en el HTML. En una demo comprueba a tamaño móvil que se reconoce el control. Amplía la zona, guía la vista con un cursor o un resaltado si confirmaste su posición y mantén visible el resultado. Evita encadenar capturas con el mismo zoom.'
    ].join(' ')
  }
  const montage =
    'Para un montaje fotográfico puedes pasar montaje y fotos a video_cuadros sin composicion, html ni archivos y usar la composicion devuelta. Cada escena lleva foto igual al destino y duracion en segundos.'
  if (localOnly || !SEARCH.test(plain)) return [supplied, localOnly && restriction, montage].filter(Boolean).join(' ')
  const prefix = mode === 'chat' ? 'chat_fotos' : 'documentos'
  const folder = mode === 'code' ? 'Pasa carpeta absoluta del proyecto a las tres herramientas.' : 'Omite carpeta.'
  const source = mode === 'chat' ? 'source (imagen:ID)' : 'id o path'
  return [
    supplied,
    `Para las fotos que pidan buscar usa ${prefix}_imagenes_buscar con uso: "video", 2–4 queries y requirements (subject exacto, usage, required y excluded). ${folder}`,
    `Compara la hoja y amplía 1–2 ids con ${prefix}_imagenes_ver. Contrasta la foto con su ficha de origen. Si tu modelo solo procesa texto, usa evaluation.mode "metadata" para video cuando el título contiene el sujeto exacto y no hay exclusiones. Informa la falta de revisión visual. Si no coincide pide selección manual.`,
    `Prepara solo la elegida con ${prefix}_imagenes_usar (id, uso: "video" y evaluation real). En video_cuadros pasa fotos con origen igual al ${source} devuelto y destino dentro de assets/fotos/. El HTML usa la ruta destino, nunca una vista previa ni una URL remota.`,
    montage
  ].join(' ')
}

// Conservar las instrucciones de los dos formatos en encargos mixtos.
const ALSO_DOCUMENT =
  /\b(?:pdf|docs?|docx|xlsx?|pptx?|word|powerpoint|excel|slides?|decks?|presentaciones?|presentacion|diapositivas?|planillas?|hojas? de calculo|informes?|documentos?|documents?|spreadsheets?|presentations?|report|afiches?|posters?)\b/

const TEMPLATE =
  /\b(?:con|usa|utiliza|usando|mediante|with|use|using) (?:(?:una?|la|las|el|los|a|an|the|tu|tus|your) )?(?:plantillas?|templates?|presets?)\b/
const NO_TEMPLATE =
  /\b(?:sin|evita|no (?:uses?|quiero|usar)|without|no|do not use|don't use) (?:una? |an? |las? |los? |any )?(?:plantillas?|templates?|presets?)\b/
const graphics =
  'Si la plantilla solicitada encaja, puedes usar grafica en video_cuadros. Envía duracion y escenas con texto. Elige estilo (luz, papel, geometrico, tipografia o pulso), combina capas por escena y adapta la paleta al encargo. La app crea el HTML. Omite fotos, html, archivos y composicion en esa llamada.'
const original =
  'Diseña una composición original en HTML, CSS y JavaScript con GSAP local y window.__timelines.main pausada. Decide la historia antes de elegir los efectos. Para cada plano define qué cambia, qué se ve y cuánto tiempo hay para leer. Muestra cada idea con una acción visual propia. Evita repetir el mismo fondo animado y cambiar solo el texto. ' +
  'Haz reconocible el motivo desde la apertura a tamaño de móvil. Si empieza pequeño, muestra primero un detalle y abre el encuadre para revelar el contexto. En una transformación conserva un punto de unión y muestra las etapas intermedias. Da al sujeto volumen, textura y una iluminación coherente con el estilo pedido. Mantén contraste durante las transiciones. ' +
  'Si hay referencia, conserva su ritmo, jerarquía y modo de mostrar la acción sin copiar su guion. Para una demo usa capturas auténticas disponibles, encuadra la zona relevante y muestra acción y resultado. Si faltan, identifica cualquier ilustración como tal. Respeta logos y materiales específicos.'

const narration =
  'Si piden locución sintética o un video hablado, solo en video_render añade narracion con frases breves de voz local (texto, inicio, hasta, idioma es o en). Usa tiempos en segundos sin superponer frases. Si piden una voz concreta usa su grabación en audio o solicítala. No clones voces. Añade música de fondo solo si la piden.'

const spokenClip =
  'Para un clip hablado breve, alinea cada acción visual con la frase que la explica. Escribe para el oído en el idioma del público. Reserva unas dos palabras por segundo. Si hay subtítulos, respeta la transcripción y sus tiempos. No simules precisión por palabra sin marcas de tiempo.'

// El contrato para dibujar desde cero cabe en el propio turno. No depende del modelo ni de la tarifa.
const directAnimation =
  'Para animar desde cero sin recursos externos empieza la composición directamente, sin cargar manuales. Si necesitas integrar archivos, música, voz, fotos o una plantilla, carga la skill video. Si te falta una técnica, lee references/animacion.md. ' +
  'Crea index.html sin red. Usa <script src="assets/vendor/gsap.min.js"></script> sin plugins. Un div raíz en body lleva data-composition-id="main", data-start="0", data-duration en segundos (máximo 120), data-fps="30", data-width y data-height. Fija html, body y raíz al tamaño del formato con margin:0 y overflow:hidden. ' +
  'Vertical 1080×1920 por defecto, con 90 px a los lados y texto y motivo entre y=200 y 1330. Cuadrado 1080×1080 u horizontal 1920×1080 con margen de 54 px. En vertical títulos de 120–170 px y textos de 56–72 px; en cuadrado u horizontal, 100 y 48 px. Cada escena llena el alto, sin franjas vacías de un quinto del lienzo: junto al texto, una forma, tarjeta o ilustración CSS/SVG de 60 % del ancho o más, sobre fondo con degradado o formas, nunca liso. ' +
  'Crea const tl=gsap.timeline({paused:true}) en el nivel superior del script, sin DOMContentLoaded, y al final window.__timelines={main:tl}. Reparte la duración en escenas de 3 a 6 s y muestra una cada vez. Pon a cada tween su segundo absoluto al final: tl.fromTo("#e1",{opacity:0,y:60},{opacity:1,y:0,duration:0.6},0); tl.to("#e1",{opacity:0,duration:0.4},3.6); y la siguiente entra en 4. No uses "+=" ni "<". La última escena llega al final. Mueve algo en cada escena. Usa fromTo solo al iniciar cada propiedad y luego to. El render salta a cada instante: lo que la timeline no anima queda como lo deja el CSS, y las clases o transiciones CSS no se ven. Si el CSS oculta algo con opacity:0, muéstralo con fromTo; from() anima hacia el valor del CSS. Para SVG o Canvas puedes definir window.lazunoxFrame(t) síncrona desde el segundo absoluto t. Sin timers ni azar sin semilla. ' +
  'Envía la versión completa a video_cuadros. Al usar segundos el último instante es como máximo duracion menos 1/30. Sin imágenes usa avisos, cobertura y tramos quietos, sin afirmar revisión visual. Corrige en conjunto y vuelve a comprobar lo modificado, hasta tres rondas. Si bastan texto y formas abstractas, si la persona da cifras (grafica las dibuja con datos: barras, linea o cifra) o dos rondas no reducen los avisos graves, puedes usar grafica en video_cuadros en lugar de html: tú decides duracion, escenas con texto y detalle, estilo, capas y paleta.'

const destination: Record<VideoMode, string> = {
  chat: 'Omite carpeta en Chat. Para diseño libre envía el HTML completo en html de video_cuadros (o archivos para varias fuentes). Para corregir index.html usa composicion y cambios con pares antes y despues de texto exacto. Conserva el resto de la pieza. Para sustituir un archivo entero incluye composicion junto al html o archivos.',
  code: 'En Code pasa carpeta absoluta del proyecto abierto a ambas herramientas. Para diseño libre crea una carpeta por pieza y usa composicion relativa al proyecto, por ejemplo .lazunox/trabajo/promo/index.html.',
  tasks:
    'Omite carpeta en Overdrive. Para diseño libre crea una carpeta por pieza y usa composicion relativa a la tarea, por ejemplo .lazunox/trabajo/promo/index.html.'
}

/** Con este límite de respuesta o menos, un razonamiento largo no deja sitio para escribir la composición. */
const TIGHT_OUTPUT = 32_000

/**
 * Nivel de esfuerzo para un pedido de video. El razonamiento y la composición salen del mismo límite de respuesta: en los
 * modelos con límite corto el nivel estándar puede agotarlo pensando y cerrar el turno sin escribir nada. Ahí se pide el nivel
 * bajo si el modelo lo ofrece. Nunca cambia un nivel elegido por la persona, un modelo con margen ni un mensaje que no pide video.
 */
export function videoEffort(
  text: string,
  chosen: string | null | undefined,
  model: { limit?: { output?: number }; variants?: Record<string, unknown> } | undefined
): string | undefined {
  if (chosen) return chosen
  const output = model?.limit?.output
  if (!output || output > TIGHT_OUTPUT || !Object.hasOwn(model.variants ?? {}, 'low') || !wantsVideo(text)) return undefined
  return 'low'
}

const RESPECT = 'Si faltan video_cuadros o video_render, indica la limitación. Respeta los permisos del modo.'
const VERIFY =
  'Verifica con video_cuadros (formato y planos con inicio y fin en segundos, o segundos con 1 a 6 instantes). Comprueba apertura, cambios de plano y cierre.'
const FIX =
  'Corrige los avisos en la misma ruta antes de exportar. Conserva la última composicion devuelta. Resuelve los defectos de encuadre y ritmo sin pedir decisiones de diseño a la persona. No uses aceptar_avisos sin su petición expresa.'
const DELIVER =
  'Llama a video_render con composicion, formato, duracion, fps 30 y nombre. Entrega el MP4 solo si devuelve ruta y bytes positivos. Informa los avisos pendientes y cualquier revisión visual que no pudiste hacer.'
/** Turno exclusivo de video en Chat: el motor omite el manual de documentos. Solo la app la escribe, siempre al final. */
const EXCLUSIVE = '<!-- produccion-video -->'

export function withVideoPrompt(system: string | undefined, text: string, mode?: VideoMode): string | undefined {
  if (!mode) return system
  const plain = normalize(text)
  if (!isProduction(plain)) return system
  const useTemplate = TEMPLATE.test(plain) && !NO_TEMPLATE.test(plain) && !PHOTO.test(plain)
  const { voice } = audioWishes(text)
  const spoken = !!voice && voice !== 'rechazado'
  return [
    system,
    RESPECT +
      ' Si ya dieron el tema, decide el diseño y empieza. No vuelvas a preguntar por decisiones explícitas de audio, formato o duración.',
    useTemplate || (PHOTO.test(plain) && !NO_PHOTOS.test(plain)) || spoken
      ? 'Para integrar recursos o plantillas carga la skill video. Consulta references/animacion.md si necesitas componer escenas originales. Lee otras guías solo ante una necesidad concreta.'
      : directAnimation,
    useTemplate ? graphics : original,
    'Respeta el formato, la duración y el movimiento pedidos. En ausencia de voz el video debe entenderse al verlo en silencio. Usa solo cifras aportadas por la persona y evita notas de producción en pantalla.',
    destination[mode],
    photoPrompt(plain, mode),
    spoken && narration,
    suggestsSpokenVideo(text) && spokenClip,
    `${VERIFY} Si se repite la composición sin explicar algo nuevo, rediseña el plano. Revisa ajustes y reparaciones. ${FIX}`,
    DELIVER,
    mode === 'chat' && !ALSO_DOCUMENT.test(plain) && text.length <= 8192 && EXCLUSIVE
  ]
    .filter(Boolean)
    .join('\n\n')
}

// ── Correcciones cortas en Chat ─────────────────────────────────────────────────────────────────
const EDIT =
  /\b(?:cambi(?:a(?:le|lo|la|me|r)?|es?)|pon(?:le|lo|la|me|er(?:le|lo|la)?|gas)?|quit(?:a(?:le|lo|la|me|r)?|es)|sac(?:a(?:le|lo|la|r)?)|agreg(?:a(?:le|lo|la|r)?|ues)|anad(?:e(?:le|lo|la)?|ir)|sub(?:e(?:le|lo|la)?|ir)|baj(?:a(?:le|lo|la|r)?)|haz(?:lo|la|los|las)?|hacer(?:lo|la)|dej(?:a(?:lo|la|r)?)|muev(?:e(?:lo|la)?)|mover|corrig(?:e(?:lo|la)?)|corregir|ajust(?:a(?:lo|la|r)?)|acort(?:a(?:lo|la|r)?)|alarg(?:a(?:lo|la|r)?)|recort(?:a(?:lo|la|r)?)|aceler(?:a(?:lo|la|r)?)|reemplaz(?:a(?:lo|la|r)?)|us(?:a|ar|es)|sea|quede|salga|dure|diga|aparezca|change|make|put|remove|add|move|fix|replace|shorten|extend|swap|use|set|turn)\b/
/** Partes de un video, o una comparación sobre la pieza entera («más corto», «slower»). */
const PIECE =
  /\b(?:cierre|final|apertura|inicio|intro|outro|escenas?|planos?|transicion(?:es)?|logos?|logotipos?|textos?|titulos?|subtitulos?|letras?|fuente|tipografia|colou?r(?:es|s)?|fondos?|musica|voz|narracion|locucion|audio|sonido|volumen|ritmo|velocidad|duracion|segundos?|vertical|horizontal|cuadrad[oa]|formato|animacion(?:es)?|zoom|foto(?:s|grafias?)?|imagen(?:es)?|ending|opening|scenes?|shots?|transitions?|text|titles?|captions?|subtitles?|font|background|music|voice(?:over)?|sound|volume|pace|speed|length|seconds?|photos?|pictures?|images?|(?:mas|menos) (?:cort[oa]|larg[oa]|rapid[oa]|lent[oa]|dinamic[oa]|alegre|seri[oa]|elegante|brillante|oscur[oa]|clar[oa]|suave)|shorter|longer|faster|slower|brighter|darker|smoother)\b/
/** Otros encargos: con cualquiera de ellos la duda se resuelve conservando el manual de documentos. */
const OTHER_TASK =
  /\b(?:cartas?|correos?|emails?|mails?|cotizacion(?:es)?|contratos?|facturas?|curriculum|cv|folletos?|flyers?|volantes?|tablas?|graficos?|codigo|script|html|css|pagina|web|sitio|articulos?|ensayos?|recetas?|resumen|resume|resumir|traduce|traducir|traduccion|explica(?:me)?|escrib\w+|redact\w+|letters?|invoices?|quotes?|contracts?|tables?|charts?|code|essays?|articles?|recipes?|summar\w+|translat\w+|explain|write)\b/
/** «¿Puedes poner el logo más grande?» es un pedido; las demás preguntas no. */
const POLITE = /^[\s¿¡]*(?:puedes|podrias|me puedes|can you|could you|would you)\b/
/** Un documento escrito en la respuesta anterior: «el título» puede ser el suyo. */
const DOCUMENT_BLOCK = /```[ \t]*(?:html|slides|xlsx|pptx|docx)\b/i
const CORRECTION_LIMIT = 600
/** Pidió ver el cambio antes de exportarlo: terminar sin MP4 es lo correcto. */
const PREVIEW_ONLY =
  /\b(?:sin|no|without|don't|dont|do not) (?:lo |la |me |los )?(?:export(?:ar(?:lo|la)?|es|ing)?|render(?:i[zc](?:ar(?:lo|la)?|es)|ing)?)\b|\b(?:solo|solamente|only|just|primero|first)\b[^.!?]{0,30}\b(?:vista previa|previsualizacion|cuadros|preview|frames)\b|\b(?:vista previa|previsualizacion|cuadros|preview|frames)\b[^.!?]{0,20}\b(?:primero|first|antes|before)\b/
/** Más de una pieza pedida: aunque se haya exportado una sola, no se sabe de cuál habla la corrección. */
const SEVERAL =
  /\b(?:videos|clips|reels|shorts|anuncios|comerciales|spots|versiones|variantes|opciones|ads|versions|variants|options)\b|\b(?:un[oa]|one)\b[^.!?]{1,80}\b(?:otr[oa]|another|the other)\b/
/** Habla de otra entrega («el primero», «el anterior», «ambos»). «La primera escena» o «el segundo 3» son partes de esta. */
const OTHER_DELIVERY =
  /\b(?:primer[oa]?|segund[oa]|tercer[oa]?|cuart[oa]|penultim[oa]|anterior|previo|otr[oa]|first|second|third|previous|earlier|other) (?:de (?:los|las) )?(?:videos?|clips?|reels?|mp4|version(?:es)?|piezas?|anuncios?|entregas?|one)\b|\b(?:videos?|clip|reel|mp4|version|pieza|anuncio|entrega) (?:anterior|previ[oa]|original|inicial|de antes|(?:numero )?\d+)\b|\b(?:el|al|del|la) (?:primer[oa]|segund[oa]|tercer[oa]|cuart[oa]|anterior|otr[oa])(?=\s*(?:$|[,.;:!?]|(?:y|e|pon|cambia|con|por|para)\b))|\b(?:ambos|ambas|both|los (?:dos|tres|\d+)|cada uno|each)\b/

/** La persona pidió una versión aparte: desde ahí conviven dos entregas (o debían convivir). */
const ANOTHER_VERSION = /\b(?:otra|nueva|segunda|another|new|second) (?:version|variante|opcion|variant|option)\b/

/**
 * Composición del ÚNICO video entregado en la conversación, o null si hay más de un destino posible. La identidad la da la salida del
 * exportador (el archivo publicado y la composición que resolvió), no lo que el modelo escribió: `index.html` puede ser otra pieza en
 * otro turno. Es la misma entrega si se vuelve a exportar al mismo archivo con el mismo formato y nombre. Hay duda si se pidió o se
 * exportó otra versión, si falta saber dónde quedó alguna, si falló la exportación de otra pieza, o si después del MP4 quedó trabajo
 * de video sin exportar.
 */
function onlyDelivery(messages: readonly ReminderMessage[]): { composition?: string } | null {
  const video = messages
    .filter((m) => m.info.role === 'assistant')
    .flatMap((m) => m.parts)
    .map(turnPart)
    .filter((p) => p.type === 'tool' && VIDEO_TOOL.test(p.tool ?? ''))
  const last = video.at(-1)
  if (!last || !/video_render$/.test(last.tool ?? '') || last.status !== 'completed') return null
  const identity = (p: TurnPart): { path: string; format: string; name: string; file?: string; apart: boolean } => {
    const input = record(p.input)
    const value = (key: string): string => (typeof input?.[key] === 'string' ? (input[key] as string).trim() : '')
    const reply = p.status === 'completed' ? toolReply(p.output) : {}
    return {
      path: reply.composicion ?? value('composicion').replace(/^(?:\.\/)+/, ''),
      format: value('formato'),
      name: normalize(value('nombre')),
      file: reply.ruta,
      apart: input?.nueva_version === true
    }
  }
  const target = identity(last)
  if (!target.path) return null
  const renders = video.filter((p) => /video_render$/.test(p.tool ?? '')).map((p) => ({ ...identity(p), done: p.status === 'completed' }))
  const several = renders.filter((p) => p.done).length > 1
  for (const other of renders) {
    // Una versión aparte solo es inequívoca si no hay ninguna otra exportación con la que confundirla.
    if (other.apart && renders.length > 1) return null
    if (other.done) {
      if (several && (!other.file || other.file !== target.file)) return null
      if (other.path !== target.path || other.format !== target.format || other.name !== target.name) return null
    } else if (other.path !== target.path && other.name !== target.name) return null
  }
  const composition = quotedPath(target.path)
  return composition ? { composition } : {}
}

/**
 * ¿El mensaje corrige el video recién entregado en esta conversación de Chat («cambia el cierre y pon el logo más grande»)?
 * Solo si el turno anterior fue exclusivo de video (la marca que puso la app, no el texto), terminó bien con un MP4 exportado y
 * lo escrito ahora nombra un cambio y una parte del video. Además el destino debe ser inequívoco: una sola pieza pedida y entregada
 * en toda la conversación. Ante la duda, null: se conserva el camino completo, que no le impone al modelo cuál corregir.
 * No lee adjuntos ni sigue nada que venga en ellos o en la respuesta del modelo.
 */
export function videoCorrection(
  text: string,
  attachments: readonly { readonly mime: string }[],
  messages: readonly ReminderMessage[]
): { composition?: string } | null {
  if (text.length > CORRECTION_LIMIT || text.includes('```')) return null
  const plain = normalize(text)
  if (isProduction(plain) || !EDIT.test(plain) || !PIECE.test(plain)) return null
  if (ALSO_DOCUMENT.test(plain) || OTHER_TASK.test(plain) || (plain.includes('?') && !POLITE.test(plain))) return null
  if (OTHER_DELIVERY.test(plain)) return null
  if (attachments.some((f) => !/^(?:image|audio|video)\//.test(f.mime))) return null

  const previous = messages.findLastIndex((m) => m.info.role === 'user' && !videoReminderOf(m.parts))
  if (previous < 0 || !messages[previous]!.info.system?.endsWith(EXCLUSIVE)) return null
  const turn = messages.slice(previous + 1).filter((m) => m.info.role === 'assistant')
  const last = turn.at(-1)
  if (!last?.info.time?.completed || turn.some((m) => m.info.error || m.info.summary)) return null
  const parts = turn.flatMap((m) => m.parts).map(turnPart)
  if (videoWorkState(parts).state !== 'exportado') return null
  if (parts.some((p) => p.type === 'text' && DOCUMENT_BLOCK.test(p.text ?? ''))) return null
  // Los encargos de varias piezas de cualquier turno dejan la duda, aunque solo una se haya exportado.
  const asked = messages.filter((m) => m.info.role === 'user' && !videoReminderOf(m.parts)).map((m) => normalize(humanText(m)))
  if (asked.some((t) => SEVERAL.test(t) || ANOTHER_VERSION.test(t))) return null
  return onlyDelivery(messages)
}

/** Instrucciones de una corrección: las de verificar y entregar, sin volver a explicar cómo diseñar una pieza desde cero. */
export function withVideoCorrection(system: string | undefined, text: string, { composition }: { composition?: string }): string {
  const plain = normalize(text)
  const { voice } = audioWishes(text)
  return [
    system,
    'La persona corrige el único video que entregaste en esta conversación. Aplica lo que pide y conserva todo lo demás: textos, datos, estilo, formato, duración y audio. Si el mensaje no se refiere al video, respóndelo con normalidad.',
    RESPECT,
    `Parte de la composición exportada${composition ? ` (composicion "${composition}")` : ''}. ${destination.chat}`,
    'Mantén la timeline pausada en window.__timelines.main con segundos absolutos, sin red, timers ni azar, y los textos legibles a tamaño de móvil.',
    photoPrompt(plain, 'chat'),
    voice && voice !== 'rechazado' && narration,
    `${VERIFY} Revisa también los planos que cambiaste. ${FIX}`,
    `${DELIVER} Repite en video_render el nombre, el audio y la narracion de la exportación anterior, salvo que pidan cambiarlos. No des por hecho el cambio sin un MP4 nuevo.`,
    EXCLUSIVE
  ]
    .filter(Boolean)
    .join('\n\n')
}

const record = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null

type TurnPart = {
  readonly type: string
  readonly tool?: string
  readonly text?: string
  /** Estado de una herramienta (`completed`, `error`…) y su salida o error en texto, si el motor los guardó. */
  readonly status?: string
  readonly input?: unknown
  readonly output?: string
}

/** Enlaces que solo existen en otra plataforma (sandbox:, /mnt/data) o MP4 citados sin que la app haya exportado nada. */
const PHANTOM_FILE = /\bsandbox:|\/mnt\/(?:user-)?data\/|\.mp4\b/i

const VIDEO_TOOL = /video_(?:cuadros|render)$/
/** Ruta de composición segura para citarla en el recordatorio (relativa, sin saltos ni comillas). */
const quotedPath = (v: unknown): string | undefined =>
  typeof v === 'string' && /^[\w./ -]{1,200}$/u.test(v) && !v.includes('..') ? v : undefined
/** Respuesta JSON de video_cuadros o video_render (la primera parte de texto); si no se puede leer, lo mínimo por patrón. */
function toolReply(text: string | undefined): {
  composicion?: string
  /** Archivo publicado. Solo sirve para comparar entregas: nunca se copia a un texto para el modelo. */
  ruta?: string
  accion?: string
  detener?: boolean
  avisos?: boolean
} {
  const raw = text ?? ''
  // El JSON va primero; el motor puede añadir notas después de una línea en blanco.
  for (const candidate of [raw, raw.split(/\n\s*\n/)[0] ?? '']) {
    try {
      const value = record(JSON.parse(candidate))
      if (value)
        return {
          composicion: quotedPath(value.composicion),
          ruta: typeof value.ruta === 'string' && /\.mp4$/i.test(value.ruta) ? value.ruta : undefined,
          accion: typeof value.accion === 'string' ? value.accion : undefined,
          detener: record(value.progreso)?.detener === true,
          avisos: Array.isArray(value.avisos)
        }
    } catch {
      // salida recortada o con otro formato: se lee por patrón
    }
  }
  return {
    composicion: quotedPath(/"composicion"\s*:\s*"([^"\\]{1,200})"/.exec(raw)?.[1]),
    detener: /"detener"\s*:\s*true/.test(raw),
    avisos: /"avisos"\s*:\s*\[/.test(raw)
  }
}

/**
 * Estado del video al cerrar el turno, según las herramientas que se llamaron (nunca según lo que diga el texto):
 * - `sin-herramientas`: ninguna llamada a video_cuadros ni a video_render;
 * - `exportado`: algún video_render terminó bien (hay MP4);
 * - `bloqueado`: el último video_render fue rechazado por avisos y no hubo vista previa después;
 * - `orden`: la última vista previa trae la orden de la app de entregar la mejor versión tal cual (tope de intentos);
 * - `sin-exportar`: hay una vista previa revisada que no se exportó;
 * - `sin-vista`: solo llamadas a video_cuadros con argumentos rechazados;
 * - `otro`: un fallo que no corrige el modelo (instalación no autorizada, tiempo, disco…) o estados desconocidos.
 */
export function videoWorkState(parts: readonly TurnPart[]): {
  state: 'sin-herramientas' | 'exportado' | 'bloqueado' | 'orden' | 'sin-exportar' | 'sin-vista' | 'otro'
  composition?: string
  /** Última indicación de la app en la vista previa (volver a la mejor versión, qué corregir). */
  action?: string
} {
  const video = parts.filter((p) => p.type === 'tool' && VIDEO_TOOL.test(p.tool ?? ''))
  if (!video.length) return { state: 'sin-herramientas' }
  const isRender = (p: TurnPart): boolean => /video_render$/.test(p.tool ?? '')
  if (video.some((p) => isRender(p) && p.status === 'completed')) return { state: 'exportado' }
  const lastRender = video.findLastIndex(isRender)
  const lastPreview = video.findLastIndex((p) => !isRender(p) && p.status === 'completed')
  // Una vista previa posterior deja atrás el fallo de un render anterior (por ejemplo, una ruta mal escrita ya corregida).
  if (lastRender > lastPreview) {
    const render = video[lastRender]!
    const reply = toolReply(render.output)
    // Solo el rechazo por avisos lo corrige el modelo; instalación no autorizada, tiempo, disco o errores internos no se insisten.
    if (render.status !== 'error' || !(reply.avisos || /La composición no cambió/.test(render.output ?? ''))) return { state: 'otro' }
    return { state: 'bloqueado', composition: reply.composicion ?? quotedPath(record(render.input)?.composicion) }
  }
  if (lastPreview >= 0) {
    const preview = video[lastPreview]!
    const reply = toolReply(preview.output)
    const ordered = reply.detener ? /video_render con composicion "([^"]{1,200})"/.exec(reply.accion ?? '')?.[1] : undefined
    if (quotedPath(ordered)) return { state: 'orden', composition: ordered }
    const action = reply.accion?.replace(/\s+/g, ' ').trim().slice(0, 400)
    return {
      state: 'sin-exportar',
      composition: reply.composicion ?? quotedPath(record(preview.input)?.composicion),
      ...(action ? { action } : {})
    }
  }
  // Solo argumentos rechazados: el modelo puede corregirlos. Instalación no autorizada, piezas, disco, otra operación en
  // curso o conversación inactiva dependen de la persona o del equipo, y no se insiste.
  const fixable = (p: TurnPart): boolean =>
    p.status === 'error' &&
    !/\b(?:instal|piezas|autoriz|espacio en disco|Node de la app|no está disponible|en curso|ya no está activa|MCP error)/i.test(
      p.output ?? ''
    )
  return video.every(fixable) ? { state: 'sin-vista' } : { state: 'otro' }
}

const NO_CONFIRM = 'Continúa sin pedir confirmación: la persona ya pidió el video completo. '
const ASK_ONLY = ' Pregunta a la persona solo si falta un dato que no dio (un texto, una fecha, un nombre).'

/**
 * Turno cerrado de un pedido de video sin MP4: no se llamó a ninguna herramienta de video, o el trabajo quedó a medias
 * (vista previa sin exportar, exportación bloqueada por avisos, orden de entregar sin cumplir). Devuelve un único
 * recordatorio que dice qué falta (la persona no tiene que reescribir el pedido), o null si no aplica o ya se recordó una
 * vez para este pedido. Puro: la interfaz decide si lo envía y lo muestra.
 */
export function videoTurnReminder(
  request: string,
  parts: readonly TurnPart[],
  alreadyReminded: boolean,
  /** Ya se entregó un MP4 antes de este pedido; `correction`: el pedido lo corrige aunque no nombre la palabra «video». */
  { delivered = false, correction = false }: { delivered?: boolean; correction?: boolean } = {}
): string | null {
  if (alreadyReminded || !(correction || wantsVideo(request))) return null
  const missing = delivered ? 'El MP4 anterior no incluye lo que se pidió ahora y todavía no hay uno nuevo' : 'Todavía no existe ningún MP4'
  const work = videoWorkState(parts)
  const at = (path?: string): string => (path ? ` (composicion "${path}")` : '')
  switch (work.state) {
    case 'exportado':
    case 'otro':
      return null
    case 'bloqueado':
      return (
        `${missing}: video_render rechazó la exportación${at(work.composition)} por los avisos que devolvió. ` +
        NO_CONFIRM +
        'Corrige esos avisos en esa misma composición, compruébalo con video_cuadros y vuelve a exportar con video_render. Si un aviso no se puede cerrar, dilo a la persona con exactitud al entregar.' +
        ASK_ONLY
      )
    case 'orden':
      return (
        `${missing}: la app ya ordenó entregar la mejor versión revisada. Llama ahora a video_render${at(work.composition)} sin modificarla; se exporta con sus avisos pendientes. ` +
        'No pidas confirmación. Después di a la persona qué avisos quedan.'
      )
    case 'sin-exportar':
      return (
        `${missing}: revisaste la composición con video_cuadros${at(work.composition)} pero no la exportaste. ` +
        NO_CONFIRM +
        (work.action ? `Sigue la última indicación de la app: «${work.action}». ` : '') +
        'Si quedan avisos graves, corrígelos y vuelve a revisar; después exporta con video_render y muestra solo la ruta que devuelva.' +
        ASK_ONLY
      )
    case 'sin-vista':
      return (
        `${missing}: video_cuadros rechazó los argumentos y no se revisó ninguna composición. ` +
        NO_CONFIRM +
        'Corrige los argumentos según el error, envía la composición a video_cuadros, revisa los cuadros y exporta con video_render.' +
        ASK_ONLY
      )
  }
  const text = parts
    .filter((p) => p.type === 'text')
    .map((p) => p.text ?? '')
    .join('\n')
  const phantom = PHANTOM_FILE.test(text)
  return (
    `${missing}: en este turno no se llamó a video_cuadros ni a video_render` +
    (phantom ? ', así que el enlace o archivo que mencionaste no es real' : '') +
    '. Continúa sin pedir confirmación: envía la composición a video_cuadros (html o grafica), revisa los cuadros y exporta con video_render. Muestra solo la ruta que devuelva video_render.'
  )
}

/** Marca del recordatorio automático: la interfaz lo pinta como aviso de la app, no como burbuja de la persona. */
export const VIDEO_REMINDER_KEY = 'video-turn-reminder'
export const VIDEO_REMINDER_HEAD = '[Recordatorio automático de Lazunox, no lo escribió la persona]'

interface MarkedPart {
  readonly type?: unknown
  readonly text?: unknown
  readonly synthetic?: unknown
  readonly ignored?: unknown
  readonly metadata?: unknown
}

/** Texto del recordatorio si el mensaje lo es (por la marca o, si el motor la perdió, por el encabezado); si no, null. */
export function videoReminderOf(parts: readonly MarkedPart[]): string | null {
  const first = parts.find((p) => p.type === 'text' && p.synthetic !== true && typeof p.text === 'string' && p.text.length > 0)
  if (!first) return null
  const text = first.text as string
  return record(first.metadata)?.lazunox === VIDEO_REMINDER_KEY || text.startsWith(VIDEO_REMINDER_HEAD) ? text : null
}

/** Mensaje del motor, en la forma mínima que necesita la decisión (sirve para Chat, Code y Overdrive). */
export interface ReminderMessage {
  readonly info: {
    readonly id: string
    readonly role: string
    readonly error?: unknown
    readonly finish?: string
    readonly summary?: unknown
    readonly time?: { readonly completed?: number }
    readonly agent?: string
    readonly model?: { readonly providerID?: string; readonly modelID?: string; readonly variant?: string }
    readonly system?: string
    readonly tools?: Record<string, boolean>
  }
  readonly parts: ReadonlyArray<
    MarkedPart & { readonly tool?: string; readonly state?: { readonly status?: string } | unknown; readonly type?: unknown }
  >
}

export type ReminderDecision =
  | { readonly send: false; readonly reason: string }
  | {
      readonly send: true
      /** Mensaje de la persona al que responde el recordatorio: la clave de «una vez por pedido». */
      readonly requestID: string
      readonly text: string
      readonly agent: string
      readonly model: { readonly providerID: string; readonly modelID: string }
      readonly variant?: string
      /** El esfuerzo del pedido lo puso la app: el recordatorio lo mantiene sin convertirlo en una elección. */
      readonly autoVariant?: true
      readonly system?: string
      readonly tools?: Record<string, boolean>
      readonly freeOnly: boolean
      /** Cierre del turno (ms): quien envía descarta los turnos antiguos. */
      readonly completedAt: number
    }

/** Parte del motor reducida a lo que necesita `videoWorkState`. */
function turnPart(p: ReminderMessage['parts'][number]): TurnPart {
  const state = record(p.state)
  const out = state?.status === 'error' ? state.error : state?.output
  return {
    type: String(p.type),
    tool: p.tool,
    text: typeof p.text === 'string' ? p.text : undefined,
    ...(typeof state?.status === 'string' ? { status: state.status } : {}),
    ...(state && 'input' in state ? { input: state.input } : {}),
    ...(typeof out === 'string' ? { output: out.slice(0, 65536) } : {})
  }
}

const humanText = (m: ReminderMessage): string =>
  m.parts
    .filter((p) => p.type === 'text' && p.synthetic !== true && p.ignored !== true && typeof p.text === 'string')
    .map((p) => p.text as string)
    .join('\n')
    .trim()

/**
 * Prosa del asistente sin bloques de código (el HTML o el JS escritos como texto no cuentan como pregunta), sin títulos
 * de Markdown («## ¿Qué se necesita para solucionarlo?» es un rótulo, no una pregunta a la persona) ni texto citado.
 */
const prose = (text: string): string =>
  text
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/^[ \t]{0,3}#{1,6}[ \t].*$/gm, ' ')
    // Lo citado es contenido del video («¿Bus o bici?», “¿Cumple lo pedido?”), no una pregunta a la persona.
    .replace(/«[^»\n]*»|“[^”\n]*”|"[^"\n]*"/g, ' ')

const plain = (text: string): string =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[*_]/g, '')

/** Seguir con el trabajo ya pedido: continuar, corregir, exportar, pasar a otro modo… (es/en, sin tildes). */
const PROCEED =
  /\b(?:continu(?:e|o|ar|amos|emos)|sig(?:o|a|amos)|seguir|seguimos|proced(?:a|o|er|amos)|reintent\w*|intent(?:e|o|ar|emos)(?: de nuevo| otra vez)?|repit(?:a|o)|repetir|vuelv(?:a|o) a (?:intentar|exportar|renderizar|revisar|generar)|corrij(?:a|o|amos)|corregir|ajust(?:e|o|ar|emos)|apli(?:que|co|car|quemos)|export(?:e|o|ar|emos)|renderic(?:e|emos)|renderiz(?:o|ar|amos)|entreg(?:ue|o|ar)|lanc(?:e|o)|lanzar|pas(?:e|o|ar|emos) (?:la tarea |el video |esto )?(?:a|al) (?:modo )?(?:overdrive|code)|cambi(?:e|o|ar|emos) (?:a|al) (?:modo )?(?:overdrive|code)|(?:gener|cre|hag)(?:e|o|a|ar|amos)? (?:el |un |ya el )?(?:video|mp4|render)(?: final)?|continue|proceed|go ahead|keep going|carry on|retry|try again|fix (?:it|them|this|these|the)|apply (?:the|these|those|it)|export|render|deliver|switch to|move (?:it )?to)\b/
/** Quien pregunta ofrece seguir o pide permiso para seguir: «¿Te parece bien que…?», «Shall I…?». */
const PERMISSION =
  /\b(?:te parece(?: bien)?|le parece(?: bien)?|quieres que|quiere que|deseas que|prefieres que|te gustaria que|necesitas que|me (?:das|autorizas)|autorizas|puedo|podemos|procedo|como (?:quieres|prefieres|deseas|seguimos|continuamos|sigo|continuo)|que (?:quieres|prefieres) que haga|shall i|should i|can i|may i|do you want me to|would you like me to|want me to|is it ok(?:ay)? (?:if|to)|how (?:would|do) you (?:like|want) (?:me )?to)\b/
/** «¿Qué prefieres?», «¿Cuál eliges?», «Which option…?»: la respuesta está en las opciones que se ofrecen. */
const CHOICE =
  /\b(?:que prefieres|cual (?:prefieres|eliges|te conviene|te resulta)|cual de (?:ellas|estas|las)|which (?:one|option)|which do you prefer)\b/
/** «Opción 1», «Opción A – …», «Sugerencia (opción B)», «- A. …» o la fila «| A. … |» de una tabla de caminos. */
const OPTION_LINE =
  /^[ \t]*(?:[-*•][ \t]*)?(?:(?:sugerencia|suggestion)[ \t]*\(?)?(?:opcion|option)[ \t]*(?:\d+\b|[a-e](?=[ \t]*[).:|–—-])).*$|^[ \t]*\|[ \t]*[a-e1-9][.)][ \t].*$|^[ \t]*(?:[-*•][ \t]*)?[a-e][.)][ \t].*$/gim
/** «¿Qué hacer ahora?», «What next?»: pregunta por el proceso. Sin opciones de contenido, la respuesta es terminar lo pedido. */
const NEXT_STEP =
  /^¿?(?:y )?(?:(?:que|como) (?:hacer|hacemos|hago|sigue|seguimos|sigo|procedemos|procedo)(?: (?:ahora|entonces|a continuacion))?|cual es el siguiente paso|what(?:'s| is)? next|what now|what should (?:i|we) do(?: next| now)?)\?$/
/** Vocabulario del proceso de producción, no del contenido del video. */
const PROCESS =
  /\b(?:continu\w*|segui\w*|reintent\w*|repet\w*|puli\w*|correg\w*|corrij\w*|simplific\w*|export\w*|renderi\w*|render|mp4|html|script|css|gsap|composicion|overdrive|avisos?|imagenes estaticas|continue|proceed|retry|polish\w*|simplif\w*|warnings?)\b/

/**
 * ¿La prosa hace una pregunta que la persona debe contestar? Una aclaración real (falta un dato, elegir entre opciones
 * de contenido) sí; ofrecer o pedir permiso para seguir con lo que ya se pidió («¿Te parece bien que continúe?»,
 * «¿Cómo quieres continuar?», elegir entre caminos técnicos) no. Las preguntas con alternativas («¿vertical u
 * horizontal?», «¿continúo o cambio el texto?») cuentan como aclaración: ante la duda, no se insiste.
 */
export function asksPerson(text: string): boolean {
  const body = prose(text)
  const questions = body.match(/¿[^?]*\?|[^.!?¿\n]*\?/g) ?? []
  const options = plain(body).match(OPTION_LINE) ?? []
  const processOptions = options.filter((o) => PROCESS.test(o)).length
  return questions.some((raw) => {
    const q = plain(raw).replace(/\s+/g, ' ').trim()
    if (!/[a-z0-9]/.test(q)) return false
    if (CHOICE.test(q)) return !(options.length >= 2 && processOptions * 2 >= options.length)
    if (NEXT_STEP.test(q)) return options.length >= 2 && processOptions * 2 < options.length
    if (/\s(?:o|u|or)\s/.test(q)) return true
    const words = q.replace(/[¿?]/g, '').split(' ').filter(Boolean).length
    return !(PROCEED.test(q) && (PERMISSION.test(q) || words <= 4))
  })
}

/**
 * ¿Hay que recordar al modelo que termine el video? Solo cuando el ÚLTIMO mensaje de la persona pidió un video y el
 * turno que lo siguió terminó limpio (`finish: stop`, sin error ni parada) sin MP4: sin llamar a video_cuadros ni a
 * video_render, o con el trabajo a medias (ver `videoWorkState`). Ante la duda, no: nada pendiente (herramientas en
 * curso, pregunta), ningún recordatorio previo para ese pedido, y ninguna pregunta a la persona en la prosa (`asksPerson`;
 * ofrecer o pedir permiso para seguir no cuenta), salvo que afirme un MP4 que no existe.
 */
export function videoReminderDecision(messages: readonly ReminderMessage[]): ReminderDecision {
  const no = (reason: string): ReminderDecision => ({ send: false, reason })
  let human = -1
  for (let i = messages.length - 1; i >= 0; i--)
    if (messages[i]!.info.role === 'user') {
      human = i
      break
    }
  if (human < 0) return no('sin-pedido')
  const request = messages[human]!
  if (videoReminderOf(request.parts)) return no('ya-recordado')
  if (request.parts.some((p) => p.type === 'compaction') || !humanText(request)) return no('no-humano')
  const turn = messages.slice(human + 1)
  const last = turn[turn.length - 1]
  if (!last || last.info.role !== 'assistant') return no('sin-respuesta')
  for (const m of turn) {
    const error = record(m.info.error)
    if (error) return no(error.name === 'MessageAbortedError' ? 'detenido' : 'error')
    if (m.info.summary) return no('compactacion')
  }
  if (!last.info.time?.completed || last.info.finish !== 'stop') return no('sin-cierre')
  const parts = turn.flatMap((m) => m.parts)
  for (const p of parts) {
    if (p.type !== 'tool') continue
    const status = record(p.state)?.status
    if (status === 'pending' || status === 'running') return no('pendiente')
    if (/(?:^|_)question$/.test(p.tool ?? '')) return no('pregunta')
  }
  const said = last.parts
    .filter((p) => p.type === 'text' && p.synthetic !== true && typeof p.text === 'string')
    .map((p) => p.text as string)
    .join('\n')
  const text = humanText(request)
  const work = parts.map(turnPart)
  const delivered = messages
    .slice(0, human)
    .some(
      (m) => m.info.role === 'assistant' && m.parts.some((p) => /video_render$/.test(p.tool ?? '') && turnPart(p).status === 'completed')
    )
  // Corrige lo entregado si la app ya lo trató así o si pidió un cambio y el modelo se puso a trabajar en el video. Sin esas señales
  // podía hablar de otra cosa, y no se insiste.
  const correction =
    delivered &&
    !PREVIEW_ONLY.test(normalize(text)) &&
    (!!request.info.system?.endsWith(EXCLUSIVE) || (EDIT.test(normalize(text)) && work.some((p) => VIDEO_TOOL.test(p.tool ?? ''))))
  const body = videoTurnReminder(text, work, false, { delivered, correction })
  if (!body) return no('no-aplica')
  if (!PHANTOM_FILE.test(said) && asksPerson(said)) return no('aclaracion')
  const model = request.info.model
  if (!request.info.agent || !model?.providerID || !model.modelID) return no('sin-modelo')
  const freeOnly = request.parts.some((p) => record(p.metadata)?.lazunox_free_only === true)
  return {
    send: true,
    requestID: request.info.id,
    text: `${VIDEO_REMINDER_HEAD}\n${body}`,
    agent: request.info.agent,
    model: { providerID: model.providerID, modelID: model.modelID },
    ...(model.variant ? { variant: model.variant, ...(isAutoVariant(request.parts) ? { autoVariant: true as const } : {}) } : {}),
    ...(request.info.system ? { system: request.info.system } : {}),
    ...(request.info.tools ? { tools: request.info.tools } : {}),
    freeOnly,
    completedAt: last.info.time.completed
  }
}

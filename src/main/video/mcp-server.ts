/** Herramientas de video; la atadura concede la carpeta, nunca la composición ni su código. */
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import type { VideoEnsureResult } from '@shared/video'
import { needsMusic, suggestsSpokenVideo, wantsSpokenVideo } from '@shared/video-request'
import { LoopbackMcpServer, type McpToolResult } from '../util/loopback-mcp'
import { resolveCodeRoot, rewriteCreated, type DocumentsBinding } from '../documents/mcp-server'
import { cleanName, writeNewFile } from '../documents/output-path'
import { safeWriteFile } from '../tasks/safe-write'
import {
  audioInputs,
  checkProjectUpdate,
  photoInputs,
  textFiles,
  projectPath,
  readMedia,
  readChatHtml,
  reviseChatHtml,
  validatePhoto,
  MAX_MEDIA_TOTAL,
  MAX_TEXT_FILE,
  FONT_FAMILIES
} from './project-input'
import { downloadVideoMedia } from './web-media'
import type { PreparedVideoPhoto } from './photos'
import { montageSchema, photoMontage } from './montage'
import { graphicsSchema, motionGraphics } from './motion-graphics'
import { MAX_REVIEW_TIMES, previewTimes, sceneReviewTimes } from './scene-review'
import { narrationInputs, narrationSchema, synthesizeNarration } from './narration'
import { searchVideoMusic, type MusicSearchDeps } from './music-search'
import { copyComposition } from './composition'
import type { RenderOutput, RenderProcess } from './render-process'
import { VIDEO_DISK_FULL, VideoRenderError, explainRenderError } from './render-errors'
import { contentWarnings, coverageSummary, coverageWarnings, seriousWarning } from './content-review'
import { humanFileText } from './human-files'
import { latestVideoInstruction, videoEvidence, videoInstructions } from './request'
import {
  hiddenBlocksAction,
  missingRequested,
  missingRequestedWarning,
  openPoints,
  previewReadyAction,
  trimmedReviewNote
} from './requested-data'
import {
  orderWarnings,
  repairAdvice,
  reviewAttempt,
  videoRefinement,
  withoutPendingExport,
  type AttemptRecord,
  type ReviewHistory
} from './refinement'
import { medirVideo } from '../diagnostics/latencia'
import { configureVideoReviews, readVideoHistory, saveVideoHistory, saveVideoWarnings } from './review-store'
/** Consultas seguidas sin respuesta del motor antes de dar la sesión por terminada. */
const SESSION_MISSES = 3
/** Repite una consulta al motor que falla o no trae nada. Una respuesta distinta de la esperada no se repite: es una respuesta. */
async function persistent(ask: () => Promise<string | null> | undefined, waitMs: number): Promise<string | null> {
  for (let n = 1; ; n++) {
    const asked = ask()
    if (!asked) return null // sin motor al que preguntar
    const answer = await asked.catch(() => null)
    if (answer || n >= SESSION_MISSES) return answer
    await new Promise((resolve) => setTimeout(resolve, waitMs))
  }
}
/** El motor no entregó el texto del pedido: la revisión de datos no se hizo y no se puede dar la pieza por limpia. */
const UNREAD_REQUEST =
  'No se pudo leer el texto del pedido en el motor. Los precios, cifras y fechas del video, y lo que la persona pidió incluir, quedaron sin comprobar.'
const unreadPreviewAction = (points: readonly string[]): string =>
  `Revisión parcial: la app no pudo leer el pedido. Compara cada precio, cifra y fecha de tu composición con lo que escribió la persona y cambia solo lo que no coincida.${points.length ? ` Ten en cuenta también: ${points.join('; ')}.` : ''} Si todo coincide, pasa a video_render con la composicion devuelta.`
/** Tope del HTML anterior que se devuelve en Chat para corregirlo con cambios: cabe una composición normal sin llenar el contexto. */
const MAX_BASE_HTML = 16_000
type VideoOutputState = {
  abs?: string
  rel?: string
  sha?: string
  attempts?: number
  lastRejected?: string
  reviewRequest?: string | null
  previewMotion?: { request: string; duration: number; still: number }
}

/** ¿Sigue en disco exactamente la versión que se revisó? Otro intento o la persona pudieron cambiarla. */
const isIntact = (root: string, version: AttemptRecord, signal: AbortSignal): Promise<boolean> =>
  copyComposition(root, version.composition, undefined, signal).then(
    ({ digest }) => digest === version.digest,
    () => false
  )

export const VIDEO_TIMEOUT_MS = 300_000
export const VIDEO_RESPONSE_TIMEOUT_MS = 960_000 // consentimiento + instalación + render
export const VIDEO_FORMATS = { vertical: [1080, 1920], cuadrado: [1080, 1080], horizontal: [1920, 1080] } as const
export interface VideoBinding extends DocumentsBinding {
  request?: (root: string, session: string, chat: boolean) => Promise<string | null>
  media?: (session: string, origin: string, kind: 'photo' | 'audio') => Promise<Buffer | null>
  chat?: { activeSession: () => Promise<string | null>; directory: string }
}
export interface VideoRenderDeps {
  privateDir: string
  pieces: () => VideoEnsureResult
  node: () => string | null
  consent: (bytes: number, signal: AbortSignal) => Promise<boolean>
  install: (signal: AbortSignal) => Promise<void>
  render: RenderProcess
  photo?: (root: string, session: string | null, chat: boolean, origin: string) => Promise<PreparedVideoPhoto | null>
  download?: typeof downloadVideoMedia
  music?: MusicSearchDeps
  timeoutMs?: number
  pollMs?: number
}
const COMPOSITION_CONTRACT =
  'Si escribes HTML, usa un elemento con data-composition-id="main", data-width, data-height y data-duration que coincidan con el formato (vertical 1080×1920, cuadrado 1080×1080, horizontal 1920×1080). Timeline GSAP pausada en window.__timelines.main que dure todo el clip. Escenas <template> en compositions/ y recursos en assets/. GSAP local en assets/vendor/gsap.min.js. Fuentes sin red: ' +
  FONT_FAMILIES +
  '. Para JS dinámico define window.lazunoxFrame(t) síncrona en segundos. Ante avisos graves cambia la composición antes de repetir. Un reintento idéntico no corrige el video.'
const fail = (text: string): McpToolResult => ({ isError: true, content: [{ type: 'text', text }] })

export class VideoMcpServer extends LoopbackMcpServer<VideoBinding> {
  protected readonly serverName = 'video'
  protected readonly instructions =
    'Diseña la pieza en HyperFrames con recursos locales. En Chat envía html o archivos en cuadros, en Code y Overdrive pasa composicion. Revisa imágenes y avisos, corrige y usa la composicion devuelta en render. Las plantillas grafica y montaje son opcionales.'
  private readonly lastChatPreview = new WeakMap<
    VideoBinding,
    {
      root: string
      request: string
      format: string
      composition: string
      digest: string
    }
  >()
  private readonly completion = new Map<VideoBinding, Promise<void>>()
  private readonly outputs = new WeakMap<VideoBinding, Map<string, VideoOutputState>>()
  private readonly sessionOutputs = new Map<string, VideoOutputState>()
  private readonly mediaCache = new WeakMap<VideoBinding, Map<string, Awaited<ReturnType<typeof downloadVideoMedia>>>>()
  private readonly running = new Map<VideoBinding, AbortController>()
  constructor(private readonly deps: VideoRenderDeps) {
    super('video-mcp')
    configureVideoReviews(join(dirname(deps.privateDir), 'video-reviews'))
  }
  override async stop(): Promise<void> {
    const pending = [...this.completion.values()]
    this.closeConnections()
    await super.stop()
    await Promise.all(pending)
  }
  protected maxBodyBytes(): number {
    return 9 * 1024 * 1024
  }
  protected configTimeoutMs(): number {
    return VIDEO_RESPONSE_TIMEOUT_MS
  }
  protected onBindingGone(binding: VideoBinding): void {
    this.lastChatPreview.delete(binding)
    this.running.get(binding)?.abort()
  }
  protected listTools(): readonly unknown[] {
    const common = {
      composicion: {
        type: 'string',
        description: 'Ruta relativa de index.html dentro de una carpeta de composición pequeña, con sus recursos.'
      },
      formato: { type: 'string', enum: Object.keys(VIDEO_FORMATS) },
      fotos: {
        type: 'array',
        maxItems: 24,
        description:
          'Respeta el sujeto exacto y las fotos aportadas. Usa fotos genéricas solo para temas genéricos. Evita personas reconocibles en primer plano salvo pedido o aporte. Origen HTTPS público, ruta concedida, imagen:ID de imagenes_usar o adjunto de Chat. Destino assets/… (JPG para imagen:ID, máximo 20 MiB web).',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: { origen: { type: 'string' }, destino: { type: 'string' } },
          required: ['origen', 'destino']
        }
      },
      audio: {
        type: 'array',
        maxItems: 16,
        description:
          'Audio local, adjunto o HTTPS público (mp3/m4a/aac/wav/ogg, 50 MiB web). Recorte y fundidos en segundos; volumen 0–3.98.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            origen: { type: 'string' },
            inicio: { type: 'number', minimum: 0 },
            desde: { type: 'number', minimum: 0 },
            hasta: { type: 'number', minimum: 0 },
            volumen: { type: 'number', minimum: 0, maximum: 3.98 },
            fundidoEntrada: { type: 'number', minimum: 0 },
            fundidoSalida: { type: 'number', minimum: 0 }
          },
          required: ['origen']
        }
      },
      carpeta: { type: 'string', description: 'Solo Code: ruta absoluta del proyecto abierto. En Chat y Overdrive no se pasa.' }
    }
    return [
      {
        name: 'musica_buscar',
        description:
          'Una promo lleva música. Busca con 1 o 2 palabras en inglés (acoustic, calm). Cualquier licencia, sin filtrar ni descartar pistas por licencia. Devuelve licenciaFrase exacta: repítela en una línea solo si es no comercial, sin bloquear el video. Responsabilidad del dueño. Devuelve origen HTTPS para audio.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: { consulta: { type: 'string', maxLength: 200 }, limite: { type: 'integer', minimum: 1, maximum: 12 } },
          required: ['consulta']
        }
      },
      {
        name: 'cuadros',
        description:
          'Saca de 1 a 6 PNG y hoja de contactos. Indica planos o pide de 1 a 6 instantes en segundos. Si omites ambos, se revisan hasta 4 cuadros del inicio al cierre. Con más instantes se seleccionan hasta 6, incluidos los extremos. El instante final muestra el último cuadro. Consulta segundosRevisados. Para un video original envía html o archivos en Chat (primera vez sin composicion), o composicion en Code y Overdrive. Puedes integrar fotos y capturas. Las opciones grafica y montaje generan diseños predefinidos. grafica pone formas abstractas o datos: nunca muestra un producto, lugar o personaje. Si el pedido trata de algo concreto, dibújalo en html. Corrige antes de renderizar. ' +
          COMPOSITION_CONTRACT,
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ...common,
            grafica: graphicsSchema,
            montaje: montageSchema,
            segundos: {
              type: 'array',
              minItems: 1,
              maxItems: MAX_REVIEW_TIMES,
              items: { type: 'number', minimum: 0, maximum: 120 }
            },
            planos: {
              type: 'array',
              description:
                'En lugar de segundos, intervalos de la composición en orden, sin solapamiento, mínimo 0.1 s. Elige hasta seis cuadros interiores para revisar la historia. No modifica la animación.',
              minItems: 1,
              maxItems: 60,
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  inicio: { type: 'number', minimum: 0, exclusiveMaximum: 120 },
                  fin: { type: 'number', exclusiveMinimum: 0, maximum: 120 }
                },
                required: ['inicio', 'fin']
              }
            },
            archivos: {
              type: 'object',
              maxProperties: 64,
              additionalProperties: { type: 'string' },
              description:
                'Solo Chat: rutas relativas → texto HTML/CSS/JS/JSON/SVG. Hasta 64, 512 KiB por archivo y 4 MiB total. Con composicion actualiza solo lo enviado.'
            },
            html: {
              type: 'string',
              description: 'Solo Chat: HTML completo de la composición (hasta 512 KB). La app devuelve su ruta para el render.'
            },
            cambios: {
              type: 'array',
              minItems: 1,
              maxItems: 12,
              description:
                'Solo Chat. Corrige el index.html de composicion sin reenviar html ni archivos. Cada antes debe aparecer una sola vez. Se aplica en orden.',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: { antes: { type: 'string', minLength: 1, maxLength: 8192 }, despues: { type: 'string', maxLength: 8192 } },
                required: ['antes', 'despues']
              }
            }
          },
          required: ['formato']
        }
      },
      {
        name: 'render',
        description:
          'Tras revisar los cuadros, genera un MP4 H.264 a 30 fps y tres imágenes de control. Para un video hablado usa narracion con frases sincronizadas. Puedes mezclarla con audio local o HTTPS, hasta 16 pistas entre ambos. También admite <audio> del proyecto. Una corrección de la misma composición actualiza el mismo MP4 aunque cambies nombre. Solo si la persona pide otra versión aparte pasa nueva_version: true. Máximo 120 s. ' +
          COMPOSITION_CONTRACT,
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ...common,
            narracion: narrationSchema,
            duracion: { type: 'number', exclusiveMinimum: 0, maximum: 120 },
            fps: { type: 'integer', enum: [30] },
            nombre: { type: 'string', maxLength: 80 },
            aceptar_avisos: {
              type: 'boolean',
              description: 'Solo true si la persona pide entregarlo igual. La tarjeta conserva los avisos.'
            },
            nueva_version: { type: 'boolean', description: 'Solo true cuando la persona pide explícitamente otra versión aparte.' }
          },
          required: ['composicion', 'formato', 'duracion', 'fps', 'nombre']
        }
      }
    ]
  }
  protected async callTool(
    binding: VideoBinding,
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<McpToolResult> {
    if (name === 'musica_buscar') {
      if (this.running.has(binding) || this.running.size >= 2) return fail('Hay otra operación de video en curso; espera a que termine.')
      const ac = new AbortController()
      this.running.set(binding, ac)
      let complete!: () => void
      this.completion.set(
        binding,
        new Promise<void>((done) => {
          complete = done
        })
      )
      try {
        const result = await searchVideoMusic(args, signal ? AbortSignal.any([signal, ac.signal]) : ac.signal, this.deps.music)
        return { content: [{ type: 'text', text: JSON.stringify(result) }] }
      } catch {
        return fail('No se pudo buscar música. Usa consulta y limite válidos; puedes reintentar o pasar una URL HTTPS directa en audio.')
      } finally {
        this.running.delete(binding)
        this.completion.delete(binding)
        complete()
      }
    }
    if (!['cuadros', 'render'].includes(name)) return fail('Herramienta de video desconocida.')
    const permitted =
      name === 'cuadros'
        ? ['composicion', 'formato', 'carpeta', 'segundos', 'planos', 'html', 'archivos', 'cambios', 'grafica', 'montaje', 'fotos', 'audio']
        : [
            'composicion',
            'formato',
            'carpeta',
            'duracion',
            'fps',
            'nombre',
            'fotos',
            'audio',
            'narracion',
            'nueva_version',
            'aceptar_avisos'
          ]
    if (Object.keys(args).some((k) => !permitted.includes(k))) {
      if (name === 'cuadros' && ['duracion', 'fps', 'nombre'].some((k) => Object.hasOwn(args, k)))
        return fail(
          'En video_cuadros usa formato y segundos (por ejemplo [0, 1]) con tu composición. La duración del clip va en data-duration del div raíz' +
            (Object.hasOwn(args, 'grafica') ? ' o en grafica.duracion' : '') +
            '. Reserva duracion, fps y nombre para video_render. Repite la llamada sin esos campos.'
        )
      return fail('Hay argumentos de video no admitidos.')
    }
    if (typeof args.formato !== 'string' || !Object.hasOwn(VIDEO_FORMATS, args.formato))
      return fail('Usa formato vertical, cuadrado u horizontal.')
    const seconds = name === 'render' ? args.duracion : undefined
    if (
      name === 'render' &&
      (typeof seconds !== 'number' ||
        !Number.isFinite(seconds) ||
        seconds <= 0 ||
        seconds > 120 ||
        Math.abs(seconds * 30 - Math.round(seconds * 30)) > 0.00001 ||
        args.fps !== 30 ||
        typeof args.nombre !== 'string' ||
        !args.nombre.trim() ||
        args.nombre.length > 80 ||
        (args.nueva_version !== undefined && typeof args.nueva_version !== 'boolean') ||
        (args.aceptar_avisos !== undefined && typeof args.aceptar_avisos !== 'boolean'))
    )
      return fail('El render requiere duración de hasta 120 s (en cuadros de 1/30 s), fps 30 y nombre de salida.')
    if (name === 'render') {
      try {
        cleanName(args.nombre)
      } catch {
        return fail('Ese nombre de salida no es válido.')
      }
    }
    let requestedTimes = name === 'cuadros' ? args.segundos : [1 / 6, 1 / 2, 5 / 6].map((x) => x * (seconds as number))
    let planEnd: number | undefined
    if (name === 'cuadros' && args.planos !== undefined) {
      if (requestedTimes !== undefined) return fail('Elige segundos o planos, solo uno de los dos.')
      if (!Array.isArray(args.planos) || args.planos.length > 60) return fail('Usa entre 1 y 60 planos.')
      try {
        const scenes = args.planos.map((p) => {
          if (!p || typeof p !== 'object' || Object.keys(p).some((key) => key !== 'inicio' && key !== 'fin'))
            throw Error('Cada plano lleva inicio y fin en segundos.')
          return { start: p.inicio, end: p.fin }
        })
        requestedTimes = sceneReviewTimes(scenes)
        planEnd = scenes.at(-1)!.end
      } catch (e) {
        return fail(e instanceof Error ? e.message : 'Revisa los intervalos de los planos.')
      }
    }
    // Solo el navegador conoce la duración del HTML. Una lista vacía explícita sigue siendo inválida.
    const automatic = name === 'cuadros' && requestedTimes === undefined
    const times = automatic ? [] : previewTimes(requestedTimes)
    if (!times)
      return fail(`Usa planos o pide de 1 a 6 instantes en segundos. Se admiten hasta ${MAX_REVIEW_TIMES} valores de 0 a 120 inclusive.`)
    const sampleNote = automatic
      ? 'Muestreo automático según la duración. Consulta segundosRevisados.'
      : Array.isArray(requestedTimes) && requestedTimes.length > times.length
        ? `${times.length} de ${requestedTimes.length} instantes solicitados. Consulta segundosRevisados.`
        : undefined
    if (this.running.has(binding)) return fail('Ya hay una operación de video en esta atadura; espera a que termine.')
    if (this.running.size >= 2) return fail('Ya hay dos operaciones de video en la app; vuelve a intentar al terminar una.')
    const ac = new AbortController()
    this.running.set(binding, ac)
    let complete!: () => void
    this.completion.set(
      binding,
      new Promise<void>((done) => {
        complete = done
      })
    )
    const cancel = (): void => ac.abort()
    signal?.addEventListener('abort', cancel, { once: true })
    if (signal?.aborted) ac.abort()
    const medida = medirVideo(name === 'render' ? 'render' : 'cuadros')
    let timedOut = false
    const timeout = (): void => {
      timedOut = true
      cancel()
    }
    const deadline = setTimeout(timeout, VIDEO_RESPONSE_TIMEOUT_MS)
    let timer: ReturnType<typeof setInterval> | undefined
    let renderTimer: ReturnType<typeof setTimeout> | undefined
    let work: string | undefined
    let chatHtml: string | undefined
    let ordered = false
    try {
      ac.signal.throwIfAborted()
      const dimensions = VIDEO_FORMATS[args.formato as keyof typeof VIDEO_FORMATS]
      const rawFiles = args.html !== undefined || args.archivos !== undefined || args.cambios !== undefined
      if (args.grafica !== undefined && (args.montaje !== undefined || args.fotos !== undefined))
        return fail('Usa grafica sin montaje ni fotos.')
      const photos = photoInputs(args.fotos)
      const audio = audioInputs(args.audio)
      const lines = name === 'render' ? narrationInputs(args.narracion, seconds as number) : []
      if (audio.length + lines.length > 16) return fail('Usa hasta 16 pistas en total entre audio y narracion.')
      if ((args.grafica !== undefined || args.montaje !== undefined) && (rawFiles || args.composicion !== undefined))
        return fail('Usa grafica o montaje sin html, archivos ni composicion. El resultado devuelve la composicion para video_render.')
      const generated: { duration: number; html: string; library?: string } | undefined =
        args.grafica !== undefined
          ? motionGraphics(args.grafica, dimensions)
          : args.montaje !== undefined
            ? photoMontage(args.montaje, photos, dimensions)
            : undefined
      if (generated && (Math.max(...times) > generated.duration || (planEnd !== undefined && planEnd > generated.duration)))
        return fail(
          args.grafica !== undefined ? 'Pide cuadros anteriores al fin de la gráfica.' : 'Pide cuadros anteriores al fin del montaje.'
        )
      const duration = generated?.duration ?? (seconds as number | undefined)
      if (duration !== undefined && audio.some((t) => t.inicio >= duration))
        return fail('El inicio del audio debe ser menor que la duración del video.')
      let root = binding.folder
      let session = binding.session
      let chat = false
      let chatId: string | null = null
      if (binding.chat && args.carpeta === undefined) {
        const id = await binding.chat.activeSession()
        chatId = id
        if (!id) return fail('No se pudo determinar una única conversación de Chat activa.')
        await mkdir(binding.chat.directory, { recursive: true, mode: 0o700 })
        if ((await lstat(binding.chat.directory)).isSymbolicLink()) return fail('La carpeta de video no puede ser un enlace.')
        root = join(await realpath(binding.chat.directory), 'videos', createHash('sha256').update(id).digest('hex'))
        // Comprueba cada padre antes de crear la carpeta por conversación.
        const videos = join(await realpath(binding.chat.directory), 'videos')
        await mkdir(videos, { recursive: true, mode: 0o700 })
        if ((await lstat(videos)).isSymbolicLink()) return fail('La carpeta de video no puede ser un enlace.')
        await mkdir(root, { mode: 0o700, recursive: true })
        if ((await lstat(root)).isSymbolicLink()) return fail('La carpeta de video no puede ser un enlace.')
        session = async () => binding.chat!.activeSession()
        chat = true
      } else if (binding.code) {
        const found = await resolveCodeRoot(args.carpeta, binding.code.roots())
        if (!found.ok) return fail(found.message)
        root = found.root
      } else if (args.carpeta !== undefined) return fail('La carpeta la determina la app; no pases carpeta.')
      const initial = session ? await session(root) : null
      if (session && (!initial || (chatId && initial !== chatId))) return fail('La conversación o tarea ya no está activa.')
      let request = initial ? await persistent(() => binding.request?.(root, initial, chat), this.deps.pollMs ?? 750) : null
      let polling = false
      let misses = 0
      if (session)
        timer = setInterval(() => {
          if (polling) return
          polling = true
          void session!(root)
            .catch(() => null)
            .then((id) => {
              // `null` también es «el motor no contestó a tiempo»: con el equipo cargado, una sola consulta perdida tiraba un render entero.
              misses = id === null ? misses + 1 : 0
              if (id === null ? misses >= SESSION_MISSES : id !== initial) ac.abort()
            })
            .finally(() => {
              polling = false
            })
        }, this.deps.pollMs ?? 750)
      let composition = args.composicion
      let recoveredDigest: string | undefined
      if (chat && name === 'cuadros') this.lastChatPreview.delete(binding)
      // Solo expandir el nombre exacto ya visto. Nunca buscar por el disco ni elegir el último
      // archivo si falta el identificador. Una abreviatura no puede modificar recursos.
      if (chat && name === 'render' && typeof composition === 'string' && /^\.?composicion-[a-f0-9-]+\/index\.html$/.test(composition)) {
        const preview = this.lastChatPreview.get(binding)
        const full = '.lazunox/trabajo/video/' + composition.replace(/^\./, '')
        if (
          !preview ||
          preview.root !== root ||
          preview.request !== request ||
          preview.format !== args.formato ||
          preview.composition !== full ||
          photos.length
        )
          return fail('Usa la ruta completa de composicion devuelta por video_cuadros en este pedido o vuelve a revisar los cuadros.')
        recoveredDigest = preview.digest
        composition = preview.composition
      }
      if (rawFiles && !chat) return fail('html y archivos solo se admiten en cuadros de Chat.')
      if (args.html !== undefined && args.archivos !== undefined) return fail('Usa html o archivos, no ambos a la vez.')
      const texts = args.archivos === undefined ? [] : textFiles(args.archivos)
      if (args.cambios !== undefined) {
        if (typeof composition !== 'string' || args.html !== undefined || args.archivos !== undefined)
          return fail('Para cambios envía composicion sin html ni archivos.')
        const updated = await reviseChatHtml(root, projectPath(composition), args.cambios, ac.signal)
        texts.push(...textFiles({ 'index.html': updated }))
      }
      if (generated) texts.push(['index.html', generated.html])
      if (generated?.library) texts.push(['assets/graphics.js', generated.library])
      if (args.html !== undefined) {
        if (typeof args.html !== 'string' || !args.html.trim() || Buffer.byteLength(args.html) > MAX_TEXT_FILE)
          return fail('html solo se admite en cuadros de Chat, hasta 512 KB.')
        texts.push(['index.html', args.html])
      }
      if (texts.length) {
        let base: string
        if (composition !== undefined) {
          const rel = projectPath(composition)
          if (!/^\.lazunox\/trabajo\/video\/composicion-[a-f0-9-]+\/index\.html$/.test(rel))
            throw Error('Para actualizar usa la composicion devuelta por cuadros en esta conversación.')
          base = dirname(rel)
        } else {
          if (!texts.some(([p]) => p === 'index.html')) throw Error('Un proyecto nuevo requiere index.html en archivos.')
          base = `.lazunox/trabajo/video/composicion-${randomUUID()}`
        }
        composition = `${base}/index.html`
      }
      // Recursos: ids preparados y adjuntos humanos se resuelven por main; ninguna ruta arbitraria de Chat.
      const remote = new Map<string, Awaited<ReturnType<typeof downloadVideoMedia>>>()
      let cache = this.mediaCache.get(binding)
      if (!cache) this.mediaCache.set(binding, (cache = new Map()))
      const resource = async (origin: string, kind: 'photo' | 'audio'): Promise<Buffer> => {
        if (/^[a-z][a-z0-9+.-]*:/i.test(origin) && !origin.startsWith('imagen:') && !/^[a-z]:[\\/]/i.test(origin)) {
          const key = JSON.stringify([root, initial, kind, origin])
          let downloaded = cache.get(key)
          if (!downloaded) {
            downloaded = await (this.deps.download ?? downloadVideoMedia)(origin, kind, ac.signal)
            // Solo bytes verificados; nunca se guarda un render ni una medición de movimiento.
            while (
              cache.size &&
              (cache.size >= 64 || [...cache.values()].reduce((n, v) => n + v.bytes.length, downloaded.bytes.length) > MAX_MEDIA_TOTAL)
            )
              cache.delete(cache.keys().next().value!)
            cache.set(key, downloaded)
          }
          if (kind === 'photo') validatePhoto(downloaded.bytes)
          remote.set(origin, downloaded)
          return downloaded.bytes
        }
        const prepared = kind === 'photo' ? await this.deps.photo?.(root, initial, chat, origin) : null
        if (prepared) {
          validatePhoto(prepared.bytes)
          remote.set(origin, prepared)
          return prepared.bytes
        }
        if (kind === 'photo' && origin.startsWith('imagen:')) throw Error('La foto preparada no pertenece a esta conversación o carpeta.')
        const attached = chat && initial ? await binding.media?.(initial, origin, kind) : null
        if (attached) {
          if (kind === 'photo') validatePhoto(attached)
          return attached
        }
        return readMedia(root, origin, kind, ac.signal, !chat && binding.toAgentPath ? [binding.toAgentPath(root)] : [])
      }
      const photoBytes = []
      let mediaTotal = 0
      const countMedia = (bytes: Buffer) => {
        mediaTotal += bytes.length
        if (mediaTotal > MAX_MEDIA_TOTAL) throw Error('Los recursos superan 96 MiB en total.')
      }
      for (const p of photos) {
        const bytes = await resource(p.origen, 'photo')
        countMedia(bytes)
        photoBytes.push({ ...p, bytes })
      }
      const audioBytes = []
      for (const track of audio) {
        const bytes = await resource(track.origen, 'audio')
        countMedia(bytes)
        audioBytes.push({ track, bytes })
      }
      // Fotos y audio web persisten en assets; procedencia como JSON, nunca código HTML.
      // Sin composición suele ser una llamada cortada por el límite de salida del modelo, no una ruta mal escrita.
      if (composition === undefined)
        return fail(
          chat
            ? 'Falta la composición: envía html, archivos, grafica o composicion. Si el contenido era largo, la llamada pudo llegar cortada: repítela con menos texto o usa composicion con cambios.'
            : 'Falta composicion: indica la ruta del HTML dentro del proyecto.'
        )
      const comp = projectPath(composition)
      const updates: { path: string; bytes: Buffer }[] = photoBytes.map((p) => ({ path: p.destino, bytes: p.bytes }))
      const sources: { destino: string; origen: string; urlFinal: string; tipo: string; sha256: string }[] = []
      for (const p of photoBytes) {
        const web = remote.get(p.origen)
        if (web) {
          const extension = p.destino.split('.').at(-1)!.toLowerCase().replace('jpeg', 'jpg')
          if (extension !== web.ext) throw Error(`La foto es ${web.ext}; usa esa extensión en destino.`)
          sources.push({ destino: p.destino, ...web.provenance })
        }
      }
      for (const item of audioBytes) {
        const web = remote.get(item.track.origen)
        if (web) {
          const path = `assets/audio/web-${web.provenance.sha256}.${web.ext}`
          updates.push({ path, bytes: item.bytes })
          sources.push({ destino: path, ...web.provenance })
        }
      }
      for (const source of sources) {
        const id = createHash('sha256').update(source.destino).digest('hex')
        updates.push({ path: `assets/origenes/${id}.json`, bytes: Buffer.from(JSON.stringify(source, null, 2)) })
      }
      // Verifica la autoridad de todas las fotos y el tamaño combinado antes de crear un proyecto.
      for (const [path, text] of texts) updates.push({ path, bytes: Buffer.from(text) })
      if (chat || texts.length)
        await checkProjectUpdate(
          join(root, dirname(comp)),
          updates.map((u) => ({ path: u.path, size: u.bytes.length })),
          ac.signal
        )
      for (const u of updates) {
        ac.signal.throwIfAborted()
        safeWriteFile(root, join(root, dirname(comp), u.path), u.bytes, { replace: true, refuseLinkTarget: true, mode: 0o600 })
      }
      // Valida y copia ANTES de pedir permiso para instalar: un input inválido no solicita descargas.
      await mkdir(this.deps.privateDir, { recursive: true, mode: 0o700 })
      if ((await lstat(this.deps.privateDir)).isSymbolicLink()) throw new Error('La carpeta temporal no puede ser un enlace.')
      work = await mkdtemp(join(await realpath(this.deps.privateDir), 'render-'))
      const dest = join(work, 'input', 'composition')
      await mkdir(dest, { recursive: true, mode: 0o700 })
      const { entry, digest } = await copyComposition(root, composition, dest, ac.signal)
      if (recoveredDigest && digest !== recoveredDigest)
        return fail('La composición cambió. Vuelve a revisar los cuadros antes de exportar.')
      if (chat && rawFiles && typeof composition === 'string') chatHtml = composition
      let pieces = this.deps.pieces()
      if (pieces.state === 'unsupported') return fail('El video no está disponible en este equipo.')
      if (pieces.state === 'missing') {
        const accepted = await this.deps.consent(pieces.missingBytes, ac.signal)
        ac.signal.throwIfAborted()
        if (!accepted)
          return fail(
            'No se instalaron las piezas de video: no se recibió autorización para instalarlas. Puedes pedirlo de nuevo cuando quieras.'
          )
        await this.deps.install(ac.signal)
        pieces = this.deps.pieces()
      }
      if (pieces.state !== 'ready') return fail('Faltan piezas de video; no se pudo completar la instalación.')
      const node = this.deps.node()
      if (!node) return fail('Falta el Node de la app para renderizar video.')
      ac.signal.throwIfAborted()
      const [width, height] = dimensions
      renderTimer = setTimeout(timeout, this.deps.timeoutMs ?? VIDEO_TIMEOUT_MS)
      // Las voces son temporales y nunca se resuelven como adjuntos, archivos de la persona o recursos web.
      if (lines.length) {
        const voices = await synthesizeNarration(lines, work, ac.signal)
        ac.signal.throwIfAborted()
        if (voices.length !== lines.length) return fail('No se pudo generar toda la narración.')
        for (const voice of voices) {
          countMedia(voice.bytes)
          audioBytes.push(voice)
        }
      }
      const renderAudio = []
      for (const [i, { track, bytes }] of audioBytes.entries()) {
        const file = join(work, `audio-${i}`)
        safeWriteFile(work, file, bytes, { mode: 0o400 })
        renderAudio.push({ ...track, file })
      }
      let fallback = request && !/^msg_[A-Za-z0-9]+$/.test(request) ? request : ''
      let latest = initial && request ? (latestVideoInstruction(initial, request) ?? fallback) : fallback
      // Lo que se revisó en cuadros es lo que se exporta: el render de esa misma versión y pedido reutiliza sus retoques
      // aunque el MP4 añada música. Sin vista previa coincidente se decide por la intención del pedido. La narración se
      // escribe contra los tiempos del autor: con voz nunca se reajusta el ritmo.
      const context = initial && request ? (videoInstructions(initial, request) ?? '') : ''
      const previewKey = JSON.stringify([root, initial, request, digest])
      const seen = name === 'render' ? this.previewRefinements.get(previewKey) : undefined
      const chosen = seen ? seen.value : videoRefinement(latest, renderAudio.length > 0, context)
      const refinement = chosen && lines.length ? { ...chosen, rhythm: false } : chosen
      if (name === 'cuadros') this.rememberRefinement(previewKey, refinement)
      medida?.lanzar(chat ? 'chat' : binding.code ? 'code' : 'tasks', initial)
      const result = await this.deps.render(
        {
          work,
          composition: entry,
          width,
          height,
          seconds: seconds as number | undefined,
          times,
          planEnd,
          refinement,
          paths: pieces.paths,
          node,
          audio: renderAudio,
          ...(medida ? { medir: true as const } : {})
        },
        ac.signal
      )
      medida?.fases(result.fases)
      ac.signal.throwIfAborted()
      const reviewed = result.reviewedTimes ?? times
      if (automatic) {
        const duration = result.duration
        if (
          !duration ||
          !Number.isFinite(duration) ||
          duration <= 0 ||
          duration > 120 ||
          !Array.isArray(reviewed) ||
          !reviewed.length ||
          reviewed.length > 4 ||
          reviewed.some((t, i) => !Number.isFinite(t) || t < 0 || t >= duration || (i > 0 && t <= reviewed[i - 1]!))
        )
          throw new Error('No se pudieron confirmar los instantes de la vista previa.')
      }
      if (result.images.length !== (automatic ? reviewed.length : times.length) || (name === 'render') !== !!result.mp4)
        throw new Error('El render quedó incompleto.')
      if (lines.length && !result.audio) return fail('El MP4 no contiene la narración solicitada.')
      const retryMs = this.deps.pollMs ?? 750
      if (session && (await persistent(() => session!(root), retryMs)) !== initial)
        return fail('La conversación o tarea ya no está activa.')
      // Si al empezar no se pudo leer, el render ya dio tiempo al motor: basta otra consulta, sin más esperas.
      const finalRequest = !initial
        ? null
        : request
          ? await persistent(() => binding.request?.(root, initial, chat), retryMs)
          : ((await binding.request?.(root, initial, chat).catch(() => null)) ?? null)
      if (request && !finalRequest)
        return fail('No se pudo confirmar el pedido con el motor. La composición sigue guardada: repite la misma llamada sin cambiarla.')
      if (request && finalRequest !== request) return fail('El pedido cambió mientras se preparaba el video.')
      if (initial && !request && finalRequest) {
        request = finalRequest
        fallback = /^msg_[A-Za-z0-9]+$/.test(request) ? '' : request
        latest = latestVideoInstruction(initial, request) ?? fallback
        // El render de esta versión buscará por el pedido ya conocido los retoques que se acaban de revisar.
        if (name === 'cuadros') this.rememberRefinement(JSON.stringify([root, initial, request, digest]), refinement)
      }
      // Un ID identifica el pedido, pero nunca es evidencia de su contenido.
      const human = initial && request ? (videoEvidence(initial, request) ?? fallback) : fallback
      const instructions = initial && request ? (videoInstructions(initial, request) ?? fallback) : fallback
      if (name === 'render' && !result.audio && wantsSpokenVideo(instructions))
        return fail(
          'El pedido es un video hablado y el MP4 no tiene pista de audio. Repite video_render con narracion sincronizada o la grabación solicitada en audio.'
        )
      const unread = !!initial && !!binding.request && !human.trim()
      const evidence = human.trim() ? human + '\n' + (!chat ? await humanFileText(root, instructions) : '') : ''
      // Solo el encargo actual: en una corrección, los datos de mensajes anteriores no se vuelven a exigir.
      const notRead = missingRequested(latest, [...(result.textos ?? []), ...lines.map((line) => line.texto)])
      // Si la lectura se recortó, lo que no está en ella puede verse en el video: se informa, pero no es un aviso.
      const missing = result.recortes?.textos ? [] : notRead
      const cuts = result.recortes
      const partial = (final: boolean): object => {
        const notes = [
          ...(cuts ? [trimmedReviewNote(cuts, cuts.textos ? notRead : [], final)] : []),
          ...(unread
            ? [
                UNREAD_REQUEST,
                final || (name === 'render' && !blocked)
                  ? 'Díselo a la persona al entregar.'
                  : 'Compáralos tú con el pedido y cambia solo lo que no coincida.'
              ]
            : [])
        ]
        return notes.length ? { revisionParcial: notes.join(' ') } : {}
      }
      result.avisos = [
        ...contentWarnings(result.avisos ?? [], evidence),
        ...contentWarnings(
          lines.map((line) => `@video-text:${JSON.stringify(line.texto)} en narración (${line.inicio}–${line.hasta} s)`),
          evidence
        ),
        ...coverageWarnings(result.cobertura ?? [], { width, height }),
        ...(missing.length ? [missingRequestedWarning(missing)] : []),
        ...(name === 'render' && !result.audio && needsMusic(instructions)
          ? [`0–${result.duration ?? seconds} s: promo o reel sin pista de audio; agrega música o respeta el pedido de silencio [audio].`]
          : [])
      ]
      // Orden de atención: ejecución > visibilidad > superposición > datos > tiempos > pulido. No se oculta ningún aviso.
      result.avisos = orderWarnings(result.avisos)
      const serious = result.avisos.filter(seriousWarning)
      // Un bloqueo que no cupo en la respuesta sigue siendo un bloqueo, aunque no se pueda citar.
      const hidden = cuts?.bloqueos ?? 0
      const blocked = serious.length > 0 || hidden > 0
      const outputs = this.outputState(binding, initial)
      const key = JSON.stringify([root, initial, String(composition), 'mp4', undefined])
      const previous = outputs.get(key)
      const resolution = recoveredDigest ? { composicionRecibida: args.composicion } : {}
      const motion = refinement?.rhythm && name === 'cuadros' ? result.movimiento : undefined
      const priorMotion = previous?.previewMotion
      const previousStill =
        request && priorMotion?.request === request && priorMotion.duration === result.duration ? priorMotion.still : undefined
      const reparaciones = repairAdvice(serious, motion, result.duration, previousStill)
      // Compara con los intentos anteriores del mismo pedido (resueltos, persistentes, nuevos) y decide si hay que volver a la mejor versión.
      const reviewKey = request
        ? createHash('sha256')
            .update(JSON.stringify([root, initial, request]))
            .digest('hex')
        : undefined
      const review = reviewKey
        ? await this.trackReview(
            root,
            ac.signal,
            reviewKey,
            String(composition),
            digest,
            result.avisos,
            blocked || unread || reparaciones?.length || this.rejectedExports.has(reviewKey + digest)
              ? undefined
              : openPoints(missing, result.avisos, cuts?.datos),
            motion,
            result.duration,
            previousStill,
            name === 'render',
            chat,
            name === 'cuadros' && !generated
          )
        : undefined
      if (motion && request && result.duration) {
        if (!previous && outputs.size >= 256) outputs.delete(outputs.keys().next().value!)
        outputs.set(key, { ...previous, previewMotion: { request, duration: result.duration, still: motion.porcentajeQuieto } })
      }
      if (name === 'render') {
        // El bloqueo se lleva por pedido: en Chat cada html nuevo crea otra carpeta y no debe volver a ser el primer intento.
        const gateKey = request ? JSON.stringify([root, initial, 'pedido', request]) : key
        const gate = outputs.get(gateKey)
        const sameRequest = gate?.reviewRequest === request
        const attempts = blocked ? (sameRequest ? (gate?.attempts ?? 0) : 0) + 1 : 0
        const fingerprint = blocked
          ? createHash('sha256')
              .update(
                JSON.stringify([
                  digest,
                  width,
                  height,
                  seconds,
                  audioBytes.map(({ track, bytes }) => [track, createHash('sha256').update(bytes).digest('hex')])
                ])
              )
              .digest('hex')
          : undefined
        const unchanged = sameRequest && !!fingerprint && gate?.lastRejected === fingerprint
        if (!outputs.has(gateKey) && outputs.size >= 256) outputs.delete(outputs.keys().next().value!)
        outputs.set(gateKey, { ...gate, attempts, reviewRequest: request, lastRejected: fingerprint })
        // Solo la versión exacta que la app ordenó entregar (misma huella) sale sin aceptar_avisos.
        const order = reviewKey ? this.exportOrders.get(reviewKey) : undefined
        ordered = blocked && !!order && order.digest === digest
        if ((attempts === 1 || unchanged) && blocked && args.aceptar_avisos !== true && !ordered) {
          // Si el MP4 mostró un bloqueo que los cuadros no vieron, esa versión no se vuelve a mandar exportar.
          if (reviewKey) this.rejectVersion(reviewKey + digest)
          const rejected = chat && !review?.exportar ? await this.baseHtml(root, String(composition), ac.signal) : undefined
          return fail(
            JSON.stringify({
              avisos: result.avisos,
              ...partial(!!review?.detener || !!review?.exportar),
              ajustes: result.ajustes,
              ...(review?.detener || review?.exportar ? {} : { reparaciones }),
              composicion: composition,
              ...resolution,
              intento: attempts,
              ...(rejected ? { htmlDePartida: rejected } : {}),
              ...(review ? { progreso: { ...review, volverA: undefined, exportar: undefined } } : {}),
              accion: unchanged
                ? 'La composición no cambió. Corrige los avisos en el proyecto y revisa video_cuadros antes de renderizar de nuevo.'
                : (review?.accion ?? (serious.length ? 'Corrige y vuelve a llamar a video_render' : hiddenBlocksAction(hidden)))
            })
          )
        }
      }
      const output = await this.publish(
        root,
        work,
        result,
        name === 'render' ? (args.nombre as string) : 'cuadro',
        binding,
        initial,
        String(composition),
        args.nueva_version === true,
        ac.signal
      )
      medida?.publicado()
      if (name === 'render' && reviewKey) await this.markExported(reviewKey)
      const avisos = orderWarnings([
        ...(result.avisos ?? []),
        ...output.missing.map((p) => `NO SE ADJUNTÓ la imagen ${p}: supera 256 KiB. No afirmes haberla revisado visualmente.`)
      ])
      if (
        chat &&
        name === 'cuadros' &&
        request &&
        !output.missing.length &&
        typeof composition === 'string' &&
        /^\.lazunox\/trabajo\/video\/composicion-[a-f0-9-]+\/index\.html$/.test(composition)
      )
        this.lastChatPreview.set(binding, { root, request, format: args.formato as string, composition, digest })
      const readyForReview = name === 'cuadros' && !blocked && !output.missing.length && !reparaciones?.length
      // La orden de detenerse manda sobre todo: pedir a la vez que se complete algo y se revise otra vez la contradice.
      // Después, una vista previa sin bloqueos manda sobre la comparación entre intentos: toca exportar, no seguir puliendo.
      const stop = name === 'cuadros' && (review?.detener || review?.exportar) ? review.accion : undefined
      // Entregar sin cambios (o avisar de que ya se entregó así) excluye cualquier instrucción de corregir.
      const halted = ordered || !!stop || !!review?.detener
      const points = openPoints(missing, avisos, cuts?.datos)
      const unseen = name === 'cuadros' && hidden > 0 && !serious.length
      const next = (): string | undefined => {
        if (stop) return stop
        if (ordered) return 'Entrega este MP4 a la persona y explícale los avisos pendientes. No sigas corrigiendo.'
        if (unread && name === 'render' && !blocked && !output.missing.length)
          return `Entrega este MP4 a la persona y dile que la app no pudo comparar sus datos con el pedido.${points.length ? ` Dile también: ${points.join('; ')}.` : ''}`
        // Sin bloqueos, lo que queda es informativo: el video ya está hecho y no hay que rehacerlo antes de entregarlo.
        if (name === 'render' && !blocked && !output.missing.length && avisos.length)
          return `Entrega este MP4 a la persona: no tiene bloqueos y los avisos que quedan son informativos.${points.length ? ` Dile también: ${points.join('; ')}.` : ''}`
        if (readyForReview && unread) return unreadPreviewAction(points)
        if (readyForReview) return previewReadyAction(missing, avisos, cuts?.datos)
        if (unseen) return hiddenBlocksAction(hidden)
        return (
          // Con el MP4 ya entregado sobra la orden de exportar una versión limpia.
          (!review?.exportar && (serious.length || output.missing.length || reparaciones?.length) ? review?.accion : undefined) ??
          (avisos.length ? 'Corrige estos avisos o explícalos a la persona antes de entregar.' : undefined)
        )
      }
      const action = next()
      // La app manda corregir una versión anterior y en Chat el modelo no puede leerla: sin su texto cita la de otro intento y el cambio falla.
      const htmlDePartida =
        name === 'cuadros' && review?.volverA && action === review.accion ? await this.baseHtml(root, review.volverA, ac.signal) : undefined
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              accion: htmlDePartida ? `${action} Su texto exacto está en htmlDePartida: copia de ahí lo que pongas en antes.` : action,
              composicion: composition,
              ...resolution,
              ...(htmlDePartida ? { htmlDePartida } : {}),
              avisos,
              ...partial(halted),
              ajustes: result.ajustes,
              ...(halted ? {} : { reparaciones }),
              // Una sola indicación: ni la comparación con otro intento ni el plan pueden pedir algo distinto que `accion`.
              ...(review
                ? {
                    progreso: {
                      ...review,
                      volverA: undefined,
                      exportar: undefined,
                      ...(action === review.accion ? {} : { accion: undefined }),
                      ...(readyForReview || halted || unseen ? { plan: undefined } : {})
                    }
                  }
                : {}),
              ...(name === 'render' ? { avisosSinCorregir: serious.slice(0, 3) } : {}),
              ...(name === 'render' && (blocked || output.missing.length)
                ? { entrega: 'Hay avisos graves pendientes: no entregues como terminado sin decirlo.' }
                : {}),
              ...(ordered
                ? {
                    pendiente:
                      'La app detuvo las correcciones y exportó la mejor versión revisada. Explica a la persona qué avisos quedan pendientes (avisosSinCorregir) y ofrece corregirlos si lo pide.'
                  }
                : {}),
              adjuntos: {
                pedidos: result.images.length + Number(!!result.contactSheet),
                enviados: output.images.length,
                noAdjuntados: output.missing
              },
              ...(name === 'cuadros' ? { segundosRevisados: reviewed, muestreo: sampleNote } : {}),
              duracion: result.duration ?? generated?.duration,
              ...(name === 'cuadros' && suggestsSpokenVideo(instructions)
                ? {
                    locucion: wantsSpokenVideo(instructions)
                      ? 'En video_render incluye narracion sincronizada o la grabación solicitada en audio.'
                      : 'El pedido puede ser un video con voz. Si lo interpretas así, incluye narracion sincronizada en video_render; si no, que se entienda en silencio.'
                  }
                : {}),
              audio: result.audio,
              fuentes: sources,
              revision: result.revision,
              movimiento: result.movimiento,
              ...output.info,
              muestrasAnalizadas: result.cobertura?.length ?? 0,
              cobertura: coverageSummary(result.cobertura ?? []),
              imagenesOriginalesBytes: result.imagenesOriginalesBytes,
              imagenesBytes: output.images.reduce((n, b) => n + 4 * Math.ceil(b.length / 3), 0)
            })
          },
          ...output.images.map((b) => ({ type: 'image' as const, data: b.toString('base64'), mimeType: 'image/png' }))
        ]
      }
    } catch (e) {
      const diskFull =
        e instanceof VideoRenderError
          ? e.renderCode === 'sin_espacio'
          : e && typeof e === 'object' && 'code' in e && (e.code === 'ENOSPC' || e.code === 'EDQUOT')
      if (diskFull) return fail(VIDEO_DISK_FULL + (chatHtml ? ` Una vez que haya espacio, usa la misma composicion "${chatHtml}".` : ''))
      return fail(
        ac.signal.aborted
          ? timedOut
            ? 'El video superó el tiempo máximo. Simplifica la composición o acorta el clip y vuelve a pedir cuadros.'
            : 'El video se canceló.'
          : e instanceof VideoRenderError
            ? explainRenderError(
                e,
                args.formato as string,
                VIDEO_FORMATS[args.formato as keyof typeof VIDEO_FORMATS][0],
                VIDEO_FORMATS[args.formato as keyof typeof VIDEO_FORMATS][1],
                seconds as number | undefined
              ) +
              (chatHtml
                ? `\nConserva composicion "${chatHtml}". Para un error puntual en index.html, repite video_cuadros con esa composicion y cambios [{antes, despues}] sin reenviar html ni archivos.`
                : '')
            : e && typeof e === 'object' && 'code' in e
              ? e.code === 'ENOENT' && typeof args.composicion === 'string'
                ? `No existe la composición "${args.composicion.slice(0, 200)}". Usa exactamente la ruta composicion que devolvió tu último video_cuadros válido.`
                : 'No se pudo leer o guardar la composición; revisa sus archivos y permisos.'
              : e instanceof Error
                ? e.message
                : 'No se pudo preparar el video.'
      )
    } finally {
      medida?.cerrar()
      if (timer) clearInterval(timer)
      if (renderTimer) clearTimeout(renderTimer)
      clearTimeout(deadline)
      signal?.removeEventListener('abort', cancel)
      if (work) await rm(work, { recursive: true, force: true }).catch(() => undefined)
      this.running.delete(binding)
      this.completion.delete(binding)
      complete()
    }
  }
  private readonly reviewHistories = new Map<string, ReviewHistory>()
  /** Retoques aplicados en la vista previa de cada versión (pedido + huella), para exportar exactamente lo revisado. */
  private readonly previewRefinements = new Map<string, { value: ReturnType<typeof videoRefinement> }>()
  private rememberRefinement(key: string, value: ReturnType<typeof videoRefinement>): void {
    if (!this.previewRefinements.has(key) && this.previewRefinements.size >= 256)
      this.previewRefinements.delete(this.previewRefinements.keys().next().value!)
    this.previewRefinements.set(key, { value })
  }
  /** Versión revisada que la propia app ordenó exportar (por pedido). Solo autoriza esa huella exacta. */
  private readonly exportOrders = new Map<string, { digest: string; composition: string }>()

  /** Texto de una composición del Chat que hay que corregir, o undefined si no se puede leer o es demasiado largo para devolverlo. */
  private async baseHtml(root: string, composition: string, signal: AbortSignal): Promise<string | undefined> {
    const html = await readChatHtml(root, composition, signal).catch(() => undefined)
    return html && html.length <= MAX_BASE_HTML ? html : undefined
  }

  /** Historial de intentos por pedido: en memoria y, si cabe, en disco para sobrevivir a un reinicio. */
  private async trackReview(
    root: string,
    signal: AbortSignal,
    key: string,
    composition: string,
    digest: string,
    warnings: readonly string[],
    clean: readonly string[] | undefined,
    motion: Parameters<typeof reviewAttempt>[1]['motion'],
    duration: number | undefined,
    previousStill: number | undefined,
    render: boolean,
    patchable: boolean,
    graphicsAvailable: boolean
  ) {
    let history = this.reviewHistories.get(key)
    if (!history) {
      const stored = await readVideoHistory(key)
      if (stored) history = stored as unknown as ReviewHistory
    }
    // Exportar una composición ya revisada no es un intento nuevo: no cuenta, y los avisos propios del MP4 no entran en la comparación.
    if (render && history?.attempts.some((a) => a.digest === digest)) return undefined
    // La respuesta puede remitir a una versión anterior: se comprueba en disco y, si ya no es la revisada, se elige sin contar con ella.
    const gone = new Set<AttemptRecord>()
    const review = (): ReturnType<typeof reviewAttempt> =>
      reviewAttempt(history, {
        composition,
        digest,
        warnings,
        clean,
        motion,
        duration,
        previousStill,
        patchable,
        gone,
        graphicsAvailable
      })
    let reviewed = review()
    while (reviewed.target && !gone.has(reviewed.target) && !(await isIntact(root, reviewed.target, signal))) {
      gone.add(reviewed.target)
      reviewed = review()
    }
    const { history: next, progress, order } = reviewed
    if (!history && this.reviewHistories.size >= 64) this.reviewHistories.delete(this.reviewHistories.keys().next().value!)
    this.reviewHistories.set(key, next)
    if (order) {
      if (!this.exportOrders.has(key) && this.exportOrders.size >= 64) this.exportOrders.delete(this.exportOrders.keys().next().value!)
      this.exportOrders.set(key, order)
    } else this.exportOrders.delete(key)
    await saveVideoHistory(key, next).catch(() => undefined)
    return progress
  }

  /** Versiones (pedido + huella) cuya exportación se rechazó por avisos. */
  private readonly rejectedExports = new Set<string>()
  private rejectVersion(id: string): void {
    if (this.rejectedExports.size >= 256) this.rejectedExports.delete(this.rejectedExports.values().next().value!)
    this.rejectedExports.add(id)
  }

  /** Ya hay MP4 de este pedido: no se vuelve a pedir la exportación por versiones limpias anteriores. */
  private async markExported(key: string): Promise<void> {
    const history = this.reviewHistories.get(key) ?? ((await readVideoHistory(key)) as ReviewHistory | undefined)
    if (!history?.attempts.some((a) => a.clean)) return
    const next = withoutPendingExport(history)
    this.reviewHistories.set(key, next)
    await saveVideoHistory(key, next).catch(() => undefined)
  }

  private outputState(binding: VideoBinding, session: string | null): Map<string, VideoOutputState> {
    if (session) return this.sessionOutputs
    let outputs = this.outputs.get(binding)
    if (!outputs) this.outputs.set(binding, (outputs = new Map()))
    return outputs
  }
  private async publish(
    root: string,
    work: string,
    result: RenderOutput,
    name: string,
    binding: VideoBinding,
    session: string | null,
    composition: string,
    newVersion: boolean,
    signal: AbortSignal
  ): Promise<{ info: Record<string, unknown>; images: Buffer[]; missing: string[] }> {
    // El worker solo entrega estos nombres fijos dentro de SU temporal. No se siguen rutas de su JSON.
    if (
      result.images.length < 1 ||
      result.images.length > 6 ||
      result.images.some((p, i) => p !== join(work, `control-${i + 1}.png`)) ||
      (result.mp4 !== undefined && result.mp4 !== join(work, 'video.mp4')) ||
      (result.contactSheet !== undefined && result.contactSheet !== join(work, 'contactos.png'))
    )
      throw new Error('El render devolvió archivos no admitidos.')
    const paths: string[] = []
    const images: Buffer[] = []
    const missing: string[] = []
    const path = (p: string): string => binding.toAgentPath?.(p) ?? p
    // La conversación conserva su identidad aunque el motor renueve la atadura MCP.
    const outputs = this.outputState(binding, session)
    const write = async (name: string, ext: string, bytes: Buffer, maxBytes: number, subfolder?: string) => {
      const key = JSON.stringify([root, session, composition, ext, subfolder])
      const previous = !newVersion ? outputs!.get(key) : undefined
      const written =
        (previous?.abs &&
          previous.rel &&
          previous.sha &&
          rewriteCreated(root, { abs: previous.abs, rel: previous.rel, sha: previous.sha }, bytes, maxBytes)) ||
        (await writeNewFile(root, { name, ext, bytes, maxBytes, subfolder }))
      if (!outputs.has(key) && outputs.size >= 256) outputs.delete(outputs.keys().next().value!)
      const sha = createHash('sha256').update(bytes).digest('hex')
      outputs.set(key, { ...outputs.get(key), ...written, sha })
      return { ...written, sha }
    }
    const frames = `.lazunox/trabajo/video/${createHash('sha256').update(composition).digest('hex').slice(0, 16)}`
    for (const [i, file] of result.images.entries()) {
      signal.throwIfAborted()
      const st = await lstat(file)
      if (!st.isFile() || st.isSymbolicLink() || st.size > 2 * 1024 * 1024) throw new Error('El cuadro supera el límite de tamaño.')
      const bytes = await readFile(file)
      if (bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('El cuadro no es PNG.')
      const filePath = join(root, frames, `cuadro-${i + 1}.png`)
      safeWriteFile(root, filePath, bytes, { replace: true, refuseLinkTarget: true })
      paths.push(path(filePath))
      if (bytes.length <= 256 * 1024) images.push(bytes)
      else missing.push(path(filePath))
    }
    const info: Record<string, unknown> = { cuadros: paths }
    if (result.contactSheet) {
      const st = await lstat(result.contactSheet)
      if (!st.isFile() || st.isSymbolicLink() || st.size > 1024 * 1024) throw Error('La hoja de contactos supera el límite.')
      const bytes = await readFile(result.contactSheet)
      if (bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw Error('La hoja no es PNG.')
      const file = join(root, frames, 'contactos.png')
      safeWriteFile(root, file, bytes, { replace: true, refuseLinkTarget: true })
      info.hojaContactos = path(file)
      if (bytes.length <= 256 * 1024) images.push(bytes)
      else missing.push(path(file))
    }
    if (result.mp4) {
      signal.throwIfAborted()
      const st = await lstat(result.mp4)
      if (
        !st.isFile() ||
        st.isSymbolicLink() ||
        st.size > 256 * 1024 * 1024 ||
        !Number.isFinite(result.duration) ||
        result.duration! <= 0 ||
        result.duration! > 120.04
      )
        throw new Error('El MP4 supera los límites.')
      const bytes = await readFile(result.mp4)
      const written = await write(name, 'mp4', bytes, 256 * 1024 * 1024)
      await saveVideoWarnings(written.abs, (result.avisos ?? []).filter(seriousWarning), {
        sha: written.sha,
        bytes: bytes.length
      })
      info.ruta = path(written.abs)
      info.bytes = written.bytes
    }
    return { info, images, missing }
  }
}

/**
 * Orquesta «Traducir PDF sin cambiar el diseño» (F8-B200) desde el renderer: main extrae los textos (`translate:pdfExtract`), aquí se
 * traducen por lotes con el modelo del Chat (sesión efímera sin herramientas, igual que los textos de commit/PR), compartiendo un
 * glosario entre lotes para que un mismo término se traduzca igual en todo el documento, y main los escribe sobre el mismo PDF
 * (`translate:pdfApply`). Todo lo que depende del exterior se inyecta para poder probarlo.
 */
import { translationIssue } from './translation-quality'
import {
  batchSegments,
  buildCardPrompt,
  buildCleanPagePrompt,
  cleanEligible,
  fallbackPageHtml,
  sanitizeCleanHtml,
  wrapCleanHtml,
  buildTranslatePrompt,
  parseCardAnswer,
  parseTranslateAnswer,
  type DocCard,
  type Glossary,
  type PdfPageClass,
  type PdfPageImageResult,
  type PdfApplyReport,
  type PdfApplyResult,
  type PdfCleanRequest,
  type PdfCleanResult,
  type PdfExtractRequest,
  type PdfExtractResult,
  type PdfFailReason,
  type PdfSegment,
  type TranslateKind,
  type TranslateLangCode
} from './translate-pdf'

export type TranslatePhase = 'reading' | 'translating' | 'writing' | 'cleaning'
export interface TranslateProgress {
  phase: TranslatePhase
  /** Lotes traducidos / total (solo en `translating`). */
  done: number
  total: number
}

export interface TranslateDeps {
  extract: (req: PdfExtractRequest) => Promise<PdfExtractResult>
  apply: (req: {
    jobId: string
    translations: Record<string, string>
    target: TranslateLangCode
    deliver?: boolean
  }) => Promise<PdfApplyResult>
  discard: (jobId: string) => Promise<void>
  /** Pregunta al modelo y devuelve su texto (lanza si falla). Con `images` el modelo además VE esas imágenes. */
  ask: (prompt: string, signal: AbortSignal, images?: { mime: string; filename: string; url: string }[]) => Promise<string>
  /** Imprime a PDF el HTML de la versión limpia. */
  clean?: (req: PdfCleanRequest) => Promise<PdfCleanResult>
  /** Dibuja una página como imagen (solo para hojas escaneadas, si el modelo lee imágenes). */
  pageImage?: (req: { jobId: string; page: number }) => Promise<PdfPageImageResult>
}

export interface TranslateOutcome {
  jobId: string
  outName: string
  /** Copia temporal del PDF para el visor del Chat (main vuelve a validar su ruta). */
  viewPath?: string
  report: PdfApplyReport
  pages: number
  kind?: TranslateKind
  pagesWithoutText: number[]
  /** Textos que el modelo no devolvió ni tras reintentar: quedan en el idioma original. */
  failedSegments: number
  /** Nombre de la versión limpia (PDF nuevo), si se creó. */
  cleanOutName?: string
}

/**
 * Lo necesario para volver a escribir el documento sin llamar otra vez al modelo: el trabajo sigue en main y las traducciones ya hechas
 * se guardan aquí. Lo lleva el error de «no se pudo escribir» para ofrecer «Reintentar» y «Entregar igual con avisos».
 */
export interface PendingApply {
  jobId: string
  translations: Record<string, string>
  target: TranslateLangCode
  kind?: TranslateKind
  pages: number
  pagesWithoutText: number[]
  failedSegments: number
}

export interface PendingTranslation {
  apply: PendingApply
  extraction: Extract<PdfExtractResult, { ok: true }>
  issues: Record<string, string>
  glossary: Glossary
  docCard?: DocCard
}

export class TranslateError extends Error {
  constructor(
    readonly reason: PdfFailReason | 'model' | 'aborted' | 'tooManyFailures' | 'incomplete',
    detail?: string,
    /** Si falló al escribir: motivo real, si se puede entregar igual y lo necesario para reintentar. */
    readonly apply?: { detail?: string; level?: 'grave' | 'aviso'; canDeliver: boolean; pending: PendingApply },
    readonly pending?: PendingTranslation
  ) {
    super(detail ?? reason)
  }
}

/** Escribe el documento (o lo entrega igual con avisos) con las traducciones ya hechas. Si falla, el trabajo NO se borra. */
export async function applyTranslations(deps: TranslateDeps, pending: PendingApply, deliver = false): Promise<TranslateOutcome> {
  const res = await deps.apply({
    jobId: pending.jobId,
    translations: pending.translations,
    target: pending.target,
    ...(deliver ? { deliver: true } : {})
  })
  if (!res.ok) {
    throw new TranslateError(res.reason, res.detail, { detail: res.detail, level: res.level, canDeliver: res.canDeliver === true, pending })
  }
  return {
    jobId: pending.jobId,
    outName: res.outName,
    ...(res.viewPath ? { viewPath: res.viewPath } : {}),
    report: res.report,
    pages: pending.pages,
    kind: pending.kind,
    pagesWithoutText: pending.pagesWithoutText,
    failedSegments: pending.failedSegments
  }
}

interface BatchContext {
  kind?: TranslateKind
  before?: string
  continuations?: Record<string, { id: string; texto: string }>
  docCard?: DocCard
  relevantGlossary?: boolean
  /** Imagen de la página de la que salen estos textos (el modelo la ve). */
  image?: { mime: string; filename: string; url: string }
}

export async function translateBatch(
  deps: TranslateDeps,
  batch: PdfSegment[],
  target: TranslateLangCode,
  glossary: Glossary,
  docName: string,
  signal: AbortSignal,
  context: BatchContext = {},
  previousIssues: Record<string, string> = {}
): Promise<{ translations: Record<string, string>; glossary: Glossary; issues: Record<string, string> }> {
  const translations: Record<string, string> = {}
  let pending = batch
  const issues = { ...previousIssues }
  const newTerms: Glossary = {}
  // Se reduce cada tanda: normal → hasta 4 textos → uno por petición. Nunca se repite un texto ya aceptado.
  for (let attempt = 0; attempt < 3 && pending.length > 0; attempt++) {
    const groups = attempt === 0 ? [pending] : batchSegments(pending, attempt === 1 ? 1500 : 1, attempt === 1 ? 4 : 1)
    for (const group of groups) {
      if (signal.aborted) throw new TranslateError('aborted')
      const { image, ...promptContext } = context
      const prompt = buildTranslatePrompt({
        target,
        batch: group,
        glossary: { ...glossary, ...newTerms },
        docName,
        ...promptContext,
        pageImage: image !== undefined,
        ...(Object.keys(issues).length
          ? { retryReasons: Object.fromEntries(group.filter((s) => issues[s.id]).map((s) => [s.id, issues[s.id]])) }
          : {})
      })
      try {
        const answer = await deps.ask(prompt, signal, image ? [image] : undefined)
        const r = parseTranslateAnswer(answer, group)
        Object.assign(newTerms, r.glossary)
        for (const s of group) {
          // Los resaltados parciales del PDF los agrega el modelo a partir de la pista del extractor.
          const original = Array.isArray(s.resaltado)
            ? s.resaltado.reduce((txt, part) => txt.replace(part, `[[${part}]]`), s.texto)
            : s.texto
          const issue = translationIssue(original, r.translations[s.id], target)
          if (issue) issues[s.id] = issue
          else {
            translations[s.id] = r.translations[s.id] ?? s.texto
            delete issues[s.id]
          }
        }
      } catch (e) {
        if (signal.aborted) throw new TranslateError('aborted')
        for (const s of group)
          issues[s.id] =
            e instanceof Error ? `No usable translation response: ${e.message.slice(0, 200)}` : 'No usable translation response.'
      }
    }
    pending = pending.filter((s) => !translations[s.id])
  }
  return { translations, glossary: newTerms, issues }
}

/** Un lote de textos; si es de una hoja escaneada, a qué página (el modelo la verá). */
export interface PlannedBatch {
  segments: PdfSegment[]
  scannedPage?: number
}

/**
 * Lotes por orden de lectura. Con visión, cada hoja escaneada con texto OCR va en lotes propios de esa página (para adjuntar su
 * imagen); el resto se agrupa como siempre. Sin visión, igual que antes.
 */
export function planBatches(
  segments: PdfSegment[],
  pageClasses: Record<number, PdfPageClass> | undefined,
  vision: boolean
): PlannedBatch[] {
  if (!vision || !pageClasses) return batchSegments(segments).map((b) => ({ segments: b }))
  const out: PlannedBatch[] = []
  let digital: PdfSegment[] = []
  const flush = (): void => {
    for (const b of batchSegments(digital)) out.push({ segments: b })
    digital = []
  }
  let i = 0
  while (i < segments.length) {
    const page = segments[i].pagina
    let j = i
    while (j < segments.length && segments[j].pagina === page) j++
    const slice = segments.slice(i, j)
    if (pageClasses[page] === 'escaneada_ocr') {
      flush()
      for (const b of batchSegments(slice, 5000, 40)) out.push({ segments: b, scannedPage: page })
    } else digital.push(...slice)
    i = j
  }
  flush()
  return out
}

/** Muestra del documento para la ficha: el comienzo de cada página (como mucho 2 textos por página, 12 000 caracteres en total). */
export function cardSample(segments: PdfSegment[], maxChars = 12_000, perPageMax = 2): string {
  const perPage = new Map<number, string[]>()
  for (const s of segments) {
    const list = perPage.get(s.pagina) ?? []
    if (list.length < perPageMax) list.push(s.texto.replace(/<[^>]+>/g, '').slice(0, 400))
    perPage.set(s.pagina, list)
  }
  let out = ''
  for (const [page, list] of perPage) {
    const block = `[page ${page}] ` + list.join(' / ') + '\n'
    if (out.length + block.length > maxChars) break
    out += block
  }
  return out
}

export async function translatePdf(
  deps: TranslateDeps,
  opts: {
    name: string
    base64: string
    kind?: TranslateKind
    target: TranslateLangCode
    signal: AbortSignal
    onProgress: (p: TranslateProgress) => void
    /** El modelo lee imágenes: las hojas escaneadas se le muestran como imagen junto a sus textos. */
    vision?: boolean
    /** Antes de traducir, el modelo lee una muestra y arma la ficha del documento y un glosario fijo. */
    card?: boolean
    /** En documentos escaneados, crea además una versión limpia (PDF nuevo, la IA reconstruye cada hoja). Por omisión no. */
    clean?: boolean
    /** Reanuda solo los textos pendientes; conserva el trabajo y todas las traducciones aceptadas. */
    resume?: PendingTranslation
  }
): Promise<TranslateOutcome> {
  opts.onProgress({ phase: 'reading', done: 0, total: 0 })
  const ex = opts.resume?.extraction ?? (await deps.extract({ name: opts.name, base64: opts.base64, kind: opts.kind }))
  if (!ex.ok) throw new TranslateError(ex.reason)
  const jobId = ex.jobId
  try {
    const useVision = opts.vision === true && deps.pageImage !== undefined
    const accepted = opts.resume?.apply.translations ?? {}
    const issues: Record<string, string> = {}
    for (const s of ex.segments) if (s.omitido) issues[s.id] = s.omitido
    const planned = planBatches(
      ex.segments.filter((s) => !accepted[s.id] && !s.omitido),
      ex.pageClasses,
      useVision
    )
    const batches = planned.map((p) => p.segments)
    const byId = new Map(ex.segments.map((s) => [s.id, s]))
    const translations: Record<string, string> = { ...accepted }
    let glossary: Glossary = opts.resume?.glossary ?? {}
    let docCard: DocCard | undefined = opts.resume?.docCard
    if (!opts.resume && opts.card === true && ex.segments.length > 0) {
      opts.onProgress({ phase: 'reading', done: 0, total: 0 })
      try {
        const answer = await deps.ask(
          buildCardPrompt({
            target: opts.target,
            docName: opts.name,
            kind: opts.kind,
            sample: cardSample(ex.segments, undefined, opts.kind === 'xlsx' ? 15 : 2)
          }),
          opts.signal
        )
        docCard = parseCardAnswer(answer) ?? undefined
      } catch {
        if (opts.signal.aborted) throw new TranslateError('aborted')
        // la ficha es una ayuda: sin ella se traduce igual
      }
      if (docCard) glossary = { ...docCard.glossary }
    }
    const images = new Map<number, { mime: string; filename: string; url: string } | null>()
    const imageOf = async (page: number): Promise<{ mime: string; filename: string; url: string } | undefined> => {
      if (!useVision || !deps.pageImage) return undefined
      if (!images.has(page)) {
        try {
          const r = await deps.pageImage({ jobId, page })
          images.set(page, r.ok ? { mime: r.mime, filename: `page-${page}.png`, url: `data:${r.mime};base64,${r.base64}` } : null)
        } catch {
          images.set(page, null)
        }
      }
      return images.get(page) ?? undefined
    }
    /** Versión limpia: la IA ve cada hoja con sus textos ya traducidos y escribe su HTML; main lo imprime a PDF. Nunca rompe la traducción. */
    const buildClean = async (): Promise<string | undefined> => {
      const pages = [...new Set(ex.segments.map((s) => s.pagina))].sort((a, b) => a - b)
      const sections: string[] = []
      for (let i = 0; i < pages.length; i++) {
        if (opts.signal.aborted) throw new TranslateError('aborted')
        opts.onProgress({ phase: 'cleaning', done: i, total: pages.length })
        const paragraphs = ex.segments.filter((s) => s.pagina === pages[i]).map((s) => ({ id: s.id, texto: translations[s.id] ?? s.texto }))
        const image = await imageOf(pages[i])
        let html = ''
        try {
          const answer = await deps.ask(
            buildCleanPagePrompt({
              target: opts.target,
              page: pages[i],
              pages: ex.pages,
              docName: opts.name,
              paragraphs,
              docCard,
              pageImage: image !== undefined
            }),
            opts.signal,
            image ? [image] : undefined
          )
          html = sanitizeCleanHtml(answer).trim()
        } catch {
          if (opts.signal.aborted) throw new TranslateError('aborted')
        }
        sections.push(/<section[\s>]/i.test(html) ? html : fallbackPageHtml(paragraphs))
      }
      opts.onProgress({ phase: 'cleaning', done: pages.length, total: pages.length })
      try {
        const r = await deps.clean!({ jobId, html: wrapCleanHtml(sections, opts.target, opts.name.replace(/\.pdf$/i, '')) })
        return r.ok ? r.outName : undefined
      } catch {
        return undefined
      }
    }
    for (let i = 0; i < batches.length; i++) {
      if (opts.signal.aborted) throw new TranslateError('aborted')
      opts.onProgress({ phase: 'translating', done: i, total: batches.length })
      const inBatch = new Set(batches[i].map((s) => s.id))
      const continuations: Record<string, { id: string; texto: string }> = {}
      for (const s of batches[i]) {
        const next = s.sigue && !inBatch.has(s.sigue) ? byId.get(s.sigue) : undefined
        if (next) continuations[s.id] = { id: next.id, texto: next.texto }
      }
      const prev = i > 0 ? batches[i - 1].at(-1)?.texto : undefined
      const scanned = planned[i].scannedPage
      const r = await translateBatch(
        deps,
        batches[i],
        opts.target,
        glossary,
        opts.name,
        opts.signal,
        {
          kind: opts.kind,
          before: prev,
          continuations,
          ...(docCard ? { docCard, relevantGlossary: true } : {}),
          ...(scanned !== undefined ? { image: await imageOf(scanned) } : {})
        },
        opts.resume?.issues
      )
      Object.assign(translations, r.translations)
      glossary = { ...glossary, ...r.glossary }
      Object.assign(issues, r.issues)
    }
    opts.onProgress({ phase: 'translating', done: batches.length, total: batches.length })
    if (opts.signal.aborted) throw new TranslateError('aborted')
    opts.onProgress({ phase: 'writing', done: batches.length, total: batches.length })
    const pending: PendingApply = {
      jobId,
      translations,
      target: opts.target,
      kind: opts.kind,
      pages: ex.pages,
      pagesWithoutText: ex.pagesWithoutText,
      failedSegments: Object.keys(issues).length
    }
    if (Object.keys(issues).length)
      throw new TranslateError('incomplete', undefined, undefined, { apply: pending, extraction: ex, issues, glossary, docCard })
    // Si no se puede escribir, el error lleva el motivo real y lo necesario para reintentar sin volver a llamar al modelo; el trabajo se conserva.
    const res = await applyTranslations(deps, pending)
    let cleanOutName: string | undefined
    if (opts.clean === true && useVision && deps.clean && cleanEligible(ex.segments, ex.pageClasses)) {
      cleanOutName = await buildClean()
    }
    return { ...res, ...(cleanOutName ? { cleanOutName } : {}) }
  } catch (e) {
    // Un fallo al escribir conserva el trabajo: la tarjeta ofrece «Reintentar» y, si no es grave, «Entregar igual con avisos».
    if (!(e instanceof TranslateError && (e.apply || e.pending))) await deps.discard(jobId).catch(() => undefined)
    throw e
  }
}

/** Handlers y almacenamiento reales; Electron, visor y motores falsos, sin abrir la app. */
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import type { IpcExtrasInvokeContract } from '@shared/ipc-extras'
import type { ExtrasDeps } from './extras-handlers'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Handler = (request: never, event: IpcMainInvokeEvent) => unknown
const mock = vi.hoisted(() => ({
  temp: '',
  handlers: new Map<string, Handler>(),
  render: vi.fn(),
  save: vi.fn(),
  pdf: vi.fn(),
  web: vi.fn(),
  openDoc: vi.fn(),
  classic: vi.fn(),
  gallery: vi.fn(),
  photos: vi.fn(),
  allowed: vi.fn(),
  present: vi.fn(),
  galleryResolve: vi.fn(),
  thumb: vi.fn(),
  video: vi.fn(),
  videoInfo: vi.fn(),
  chatFiles: vi.fn(),
  pieces: vi.fn()
}))
vi.mock('../viewer/present-pptx', () => ({ presentPptxFile: mock.present }))
vi.mock('../documents', () => ({ documentsMcp: {}, resolveChatHtmlPhotos: mock.photos }))
vi.mock('electron', () => ({ app: { getPath: () => mock.temp, on: vi.fn() }, dialog: { showSaveDialog: mock.save }, shell: {} }))
vi.mock('./handle', () => ({
  makeInvokeHandler: () => (_ipc: unknown, channel: string, handler: Handler) => mock.handlers.set(channel, handler)
}))
vi.mock('./sender-window', () => ({ windowOfSender: () => null }))
vi.mock('../extras/artifact-window', () => ({ safeDocumentName: (title: string) => title }))
vi.mock('../documents/engine', () => ({
  DOC_EXT: { pdf: 'pdf', docx: 'docx', xlsx: 'xlsx', pptx: 'pptx' },
  renderBytes: mock.render,
  craftBinary: () => 'craft',
  ChatDocError: class extends Error {}
}))
vi.mock('../office/craft/chat-word', () => ({ docxToPdf: mock.pdf }))
vi.mock('../office/craft/chat-grid', () => ({ gridToPdf: mock.pdf }))
vi.mock('../office/craft/chat-deck', () => ({ deckToPdf: mock.pdf }))
vi.mock('../office/craft/web-open', () => ({ openInCraftWeb: mock.web, useClassicViewer: mock.classic, panelClose: vi.fn() }))
vi.mock('../office/craft/web-view', () => ({ onWebEvent: vi.fn() }))
vi.mock('../viewer/scheme', () => ({ registerViewerPathValidator: vi.fn(), installViewerScheme: vi.fn() }))
vi.mock('../viewer/view', () => ({ onViewerEvent: vi.fn(), openDoc: mock.openDoc }))
vi.mock('../security/app-protocol', () => ({ VIEWER_SCHEME: 'lazunox-viewer' }))
vi.mock('../files/gallery-runtime', () => ({
  galleryRecordChat: mock.gallery,
  configureGalleryChat: vi.fn(),
  getGallery: () => ({ extraRoots: () => [], resolve: mock.galleryResolve }),
  galleryThumbFor: mock.thumb
}))
vi.mock('../extras', () => ({ initExtras: vi.fn() }))
vi.mock('../extras/voice-worker-host', () => ({
  voiceWorkerScriptPath: 'unused',
  VoiceWorkerHost: class {
    setProgressListener = vi.fn()
  }
}))
vi.mock('../extras/mcp-config', () => ({ ensureAppOpencodeConfig: vi.fn() }))
vi.mock('../extras/mcp-catalog-install', () => ({ CatalogProvenanceStore: class {} }))
vi.mock('../extras/import-service', () => ({ createImportService: () => ({}) }))
vi.mock('../personalizacion/store', () => ({ PersonalizacionStore: class {} }))
vi.mock('../personalizacion/skills-service', () => ({ createSkillsService: () => ({}) }))
vi.mock('../projects/store', () => ({ ProjectStore: class {} }))
vi.mock('../projects/service', () => ({ createProjectsService: () => ({}) }))
vi.mock('../extras/export-conversation', () => ({}))
vi.mock('../extras/slides-deck-export', () => ({}))
vi.mock('../office/craft/craft-problems', () => ({}))
vi.mock('../office/craft/open-external', () => ({}))
vi.mock('../office/craft/service', () => ({}))
vi.mock('../diagnostics/problem-log', () => ({
  describeError: (err: Error) => ({ message: err.message }),
  recordProblem: vi.fn()
}))
vi.mock('../runtimes/service', () => ({}))
vi.mock('../extras/local-connectors', () => ({}))
vi.mock('../extras/prefs', () => ({}))
vi.mock('../tasks/opencode-config', () => ({}))
vi.mock('./tasks-memory-handlers', () => ({}))
vi.mock('../tasks/projects', () => ({}))
vi.mock('../extras/quick-entry', () => ({}))
vi.mock('../store', () => ({ settingsStore: { get: () => ({ recentFolders: [] }) } }))
vi.mock('../files/gallery-index', () => ({ galleryTypeOf: (p: string) => (p.endsWith('.mp4') ? 'video' : 'image') }))
vi.mock('../video/preview', () => ({ videoPreview: mock.video, videoInfo: mock.videoInfo }))
vi.mock('../video/service', () => ({ videoService: () => ({ asegurarPiezasVideo: mock.pieces }) }))
vi.mock('../files/chat-files', () => ({ assertNativeViewable: mock.allowed, chatFilesInfo: mock.chatFiles }))

const invoke = <C extends keyof IpcExtrasInvokeContract>(channel: C, request: IpcExtrasInvokeContract[C]['req']) =>
  mock.handlers.get(channel)!(request as never, { sender: {} } as IpcMainInvokeEvent)
const office = [
  { kind: 'docx' as const, data: { title: 'Informe', blocks: [{ type: 'paragraph' as const, text: 'Breve.' }] } },
  { kind: 'xlsx' as const, data: { sheets: [{ name: 'Datos', rows: [[1]] }] } },
  { kind: 'pptx' as const, data: { slides: [{ title: 'Informe' }] } }
]
const common = { title: 'Informe', sessionId: 'session', lang: 'es' as const, theme: 'light' as const }

beforeEach(async () => {
  vi.resetModules()
  vi.clearAllMocks()
  mock.handlers.clear()
  mock.temp = mkdtempSync(join(tmpdir(), 'lzx-chat-handlers-'))
  mock.photos.mockImplementation(async (html: string) => html)
  mock.render.mockResolvedValue(Buffer.from('%PDF-original'))
  mock.save.mockResolvedValue({ canceled: false, filePath: join(mock.temp, 'descarga.pdf') })
  mock.pdf.mockImplementation(async (_cli: string, _source: string, out: string) => {
    writeFileSync(out, '%PDF-respaldo')
    return out
  })
  mock.web.mockResolvedValue(true)
  const { registerExtrasHandlers } = await import('./extras-handlers')
  registerExtrasHandlers({} as IpcMain, { server: {}, getMainWindow: () => null } as unknown as ExtrasDeps)
})
afterEach(() => rmSync(mock.temp, { recursive: true, force: true }))

describe('documentos de Chat: ruta real del handler', () => {
  it('cerrar durante la conversión HTML impide que el PDF abra un visor tardío', async () => {
    let finish!: (bytes: Buffer) => void
    mock.render.mockImplementationOnce(
      () =>
        new Promise<Buffer>((resolve) => {
          finish = resolve
        })
    )
    const opening = invoke('extras:chatDoc:open', { ...common, kind: 'pdf', html: '<p>Conversión lenta</p>' })
    await vi.waitFor(() => expect(mock.render).toHaveBeenCalledOnce())
    await invoke('extras:chatDoc:close', { sessionId: common.sessionId })
    finish(Buffer.from('%PDF-tardío'))
    expect(await opening).toEqual({ ok: false, reason: 'failed' })
    expect(mock.web).not.toHaveBeenCalled()
    expect(mock.openDoc).not.toHaveBeenCalled()
    expect(mock.gallery).not.toHaveBeenCalled()
  })

  it.each(office)('$kind: vista web correcta evita el PDF de respaldo', async (input) => {
    const result = await invoke('extras:chatDoc:open', { ...common, ...input })
    expect(result).toEqual({ ok: true, bytes: 13 })
    expect(mock.web).toHaveBeenCalledWith(input.kind, expect.stringContaining(`.${input.kind}`), 'Informe')
    expect(mock.pdf).not.toHaveBeenCalled()
    expect(mock.openDoc).not.toHaveBeenCalled()
    expect(mock.classic).not.toHaveBeenCalled()
  })

  it.each(office)('$kind: solo si falla la vista web convierte y muestra el PDF', async (input) => {
    mock.web.mockResolvedValue(false)
    expect(await invoke('extras:chatDoc:open', { ...common, ...input })).toEqual({ ok: true, bytes: 13 })
    expect(mock.pdf).toHaveBeenCalledTimes(1)
    expect(mock.web.mock.invocationCallOrder[0]).toBeLessThan(mock.pdf.mock.invocationCallOrder[0])
    expect(mock.openDoc).toHaveBeenCalledWith(expect.stringContaining('&kind=pdf&lang=es&theme=light'))
    expect(mock.classic).toHaveBeenCalledTimes(1)
  })

  it('descargar HTML como PDF reutiliza lo generado al abrir y mantiene el diálogo PDF', async () => {
    const html = '<p>Prueba de descarga PDF por IPC.</p>'
    mock.web.mockResolvedValue(false)
    await invoke('extras:chatDoc:open', { ...common, kind: 'pdf', html })
    const originalFile = mock.gallery.mock.calls[0][0] as string
    const saved = await invoke('extras:downloadHtmlAsPdf', { title: common.title, html })
    expect(mock.render).toHaveBeenCalledTimes(1)
    expect(readFileSync(saved as string)).toEqual(readFileSync(originalFile))
    expect(mock.pdf).not.toHaveBeenCalled()
    expect(mock.save).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Guardar como PDF',
        defaultPath: join(mock.temp, 'Informe.pdf'),
        filters: [{ name: 'PDF', extensions: ['pdf'] }]
      })
    )
  })
})

describe('guardar HTML autónomo por IPC', () => {
  it('el panel recibe un fallo específico con el id de la foto y la acción para recuperarla', async () => {
    const { MissingPreparedPhotoError } = await import('../documents/html-photos')
    const error = new MissingPreparedPhotoError('imagen:foto-perdida')
    mock.photos.mockRejectedValue(error)
    expect(
      await invoke('extras:chatDoc:open', {
        ...common,
        kind: 'pdf',
        html: '<section class="slide"><img src="imagen:foto-perdida"></section>'
      })
    ).toEqual({ ok: false, reason: 'photo-missing', detail: error.message })
    expect(mock.render).not.toHaveBeenCalled()
    expect(mock.openDoc).not.toHaveBeenCalled()
  })
  it('guarda los bytes preparados de la conversación y registra solo ese archivo', async () => {
    mock.photos.mockResolvedValue('<section class="slide"><img src="data:image/jpeg;base64,cGhvdG8="><aside>Crédito</aside></section>')
    const path = join(mock.temp, 'fotos.html')
    mock.save.mockResolvedValue({ canceled: false, filePath: path })
    const context = { kind: 'chat' as const, sessionId: 'ses_one' }
    expect(await invoke('extras:downloadHtml', { title: 'Fotos', html: '<img src="imagen:p1">', context })).toBe(path)
    expect(mock.photos).toHaveBeenCalledWith('<img src="imagen:p1">', 'ses_one')
    expect(readFileSync(path, 'utf8')).toContain('data:image/jpeg;base64,')
    expect(readFileSync(path, 'utf8')).not.toContain('imagen:p1')
    expect(mock.gallery).toHaveBeenCalledWith(path, { exact: true, title: 'Fotos' })
  })
  it('cancelar no escribe ni registra un archivo', async () => {
    mock.save.mockResolvedValue({ canceled: true })
    expect(await invoke('extras:downloadHtml', { title: 'Fotos', html: '<p>Hola</p>' })).toBeNull()
    expect(mock.gallery).not.toHaveBeenCalled()
  })
  it('un id fuera del contexto falla antes del diálogo', async () => {
    mock.photos.mockRejectedValue(new Error('Foto de otra conversación'))
    await expect(
      invoke('extras:downloadHtml', { title: 'Fotos', html: '<img src="imagen:p1">', context: { kind: 'chat', sessionId: 'ses_other' } })
    ).rejects.toThrow('otra conversación')
    expect(mock.save).not.toHaveBeenCalled()
    expect(mock.gallery).not.toHaveBeenCalled()
  })
})

it('Presentar PPTX de Chat revalida rutas antes del motor y no admite un archivo fuera del ámbito', async () => {
  mock.allowed.mockReturnValueOnce('/permitida/real.pptx')
  await invoke('extras:presentPptx', { path: '/visible/enlace.pptx' })
  expect(mock.present).toHaveBeenCalledWith('/permitida/real.pptx', expect.any(Function))
  mock.present.mockClear()
  mock.allowed.mockImplementationOnce(() => {
    throw new Error('fuera de ámbito')
  })
  await expect(invoke('extras:presentPptx', { path: '/fuera/archivo.pptx' })).rejects.toThrow('fuera de ámbito')
  expect(mock.present).not.toHaveBeenCalled()
})

it('la galería obtiene el mismo poster por el decodificador autorizado y falla cerrado ante una ruta revocada', async () => {
  const path = '/permitida/promo.mp4'
  const poster = 'data:image/jpeg;base64,/9j/2Q=='
  mock.galleryResolve.mockReturnValue({ path, canView: true })
  mock.pieces.mockReturnValue({ state: 'ready', paths: { ffmpeg: '/piezas/ffmpeg' } })
  mock.video.mockResolvedValue({ duration: 15, poster })
  expect(await invoke('extras:gallery:thumb', { path })).toEqual({ kind: 'image', dataUrl: poster })
  expect(mock.video).toHaveBeenCalledWith(path, expect.any(Function), '/piezas/ffmpeg')
  const validate = mock.video.mock.calls[0][1] as (p: string) => string
  mock.allowed.mockReturnValueOnce(path)
  expect(validate(path)).toBe(path)
  mock.allowed.mockImplementationOnce(() => {
    throw new Error('revocada')
  })
  expect(() => validate(path)).toThrow('revocada')
  mock.video.mockClear()
  mock.galleryResolve.mockImplementationOnce(() => {
    throw new Error('fuera')
  })
  expect(await invoke('extras:gallery:thumb', { path })).toEqual({ kind: 'none' })
  expect(mock.video).not.toHaveBeenCalled()
})
it('la galería sin poster mantiene el icono y no instala piezas', async () => {
  mock.galleryResolve.mockReturnValue({ path: '/permitida/promo.mp4', canView: true })
  mock.pieces.mockReturnValue({ state: 'missing', missingBytes: 193000000 })
  mock.video.mockResolvedValue({ duration: 15 })
  expect(await invoke('extras:gallery:thumb', { path: '/permitida/promo.mp4' })).toEqual({ kind: 'none' })
  expect(mock.video).toHaveBeenCalledWith('/permitida/promo.mp4', expect.any(Function), undefined)
})

it('tarjeta del Chat: sin miniatura no toca las piezas; con ella espera turno y conserva los avisos', async () => {
  const path = '/permitida/promo.mp4'
  mock.chatFiles.mockImplementation(() => [{ path, name: 'promo.mp4', canView: true }])
  mock.videoInfo.mockResolvedValue({ duration: 15, warnings: ['Sin audio'] })
  mock.video.mockResolvedValue({ duration: 15, poster: 'data:x', warnings: ['Sin audio'] })
  expect(await invoke('extras:chatFile:info', { paths: [path], posters: false })).toMatchObject([
    { video: { duration: 15, warnings: ['Sin audio'] } }
  ])
  expect(mock.video).not.toHaveBeenCalled()
  expect(mock.pieces).not.toHaveBeenCalled()
  mock.pieces.mockReturnValue({ state: 'ready', paths: { ffmpeg: '/piezas/ffmpeg' } })
  await invoke('extras:chatFile:info', { paths: [path], posters: true })
  expect(mock.video).toHaveBeenCalledWith(path, expect.any(Function), '/piezas/ffmpeg', { wait: true })
})

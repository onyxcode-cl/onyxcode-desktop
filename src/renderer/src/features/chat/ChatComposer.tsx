import { PptxFileActions } from '../../components/artifacts/PptxFileActions'
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { fitTextarea, isSubmitKey, useAutosizeTextarea } from '../../lib/textarea'
import { ArrowUp, FileText, Languages, Paperclip, Presentation, Sheet, Square, X } from 'lucide-react'
import { useT } from '../../lib/i18n'
import { getDraft, useDraft } from '../../stores/drafts'
import { UnsentMessage } from '../../components/conversation/UnsentMessage'
import { isRemoteSurface, platformCaps } from '../../lib/platform'
import { openTranslatePdf } from '../translate-pdf/TranslatePdfDialog'
import { chatModelInfo } from '../translate-pdf/model-info'
import { detectTranslateIntent } from '@shared/translate-intent'
import type { TranslateIntent } from '@shared/translate-intent'
import { DOCX_MIME, XLSX_MIME, type TranslateLangCode } from '@shared/translate-pdf'
import { m } from '../../app/mobile/m'
import { mobileComposerMax } from '../../app/mobile/viewport'
import {
  attachmentBytes,
  classifyFile,
  officeCardLabel,
  toChatAttachment,
  validateFiles,
  type ChatAttachment,
  type OfficeAttachmentInfo
} from '../../lib/attachments'
import { handlePaste } from '../../lib/paste-attachments'
import { conClic } from '../../lib/latencia'
import { ComposerBar, ComposerContext, ComposerSend, COMPOSER_TEXT, COMPOSER_WIDTH } from '../../components/composer/ComposerBar'
import { ComposerPlus, type ComposerAction } from '../../components/composer/ComposerPlus'
import { VoiceDictationButton } from '../../components/VoiceDictationButton'
import { useComposerCompaction } from '../../components/conversation/CompactionComposer'
import { markFirstStepDone } from '../../stores/first-steps'
import { chatOfficeAvailable, officeEditFiles } from './office-overdrive'

const NO_ATTACHMENTS: ChatAttachment[] = []

function OfficeIcon({ family }: { family: OfficeAttachmentInfo['family'] }): ReactNode {
  const Icon = family === 'spreadsheet' ? Sheet : family === 'presentation' ? Presentation : FileText
  return <Icon size={18} className="shrink-0 text-accent" aria-hidden="true" />
}

/** Lo que la conversación pone en la caja de escritorio (el celular usa `footer`). */
export interface ChatComposerTools {
  /** Permiso vigente. */
  access?: ReactNode
  /** Modelo y esfuerzo. */
  model?: ReactNode
  /** Estado que no es el de siempre (proyecto elegido, comparación armada), sobre el texto. */
  context?: ReactNode
  /** Acciones secundarias que siguen a «Adjuntar» en el «+». */
  actions?: ComposerAction[]
  plusRef?: RefObject<HTMLButtonElement | null>
  /** Se abre el «+»: cerrar lo que esté anclado a él. */
  onPlusOpen?: () => void
}

interface Props {
  /** Devolver `false` (o rechazar) indica que no se envió: el borrador se restaura. */
  onSend: (text: string, files: ChatAttachment[]) => void | boolean | Promise<void | boolean>
  onAbort?: () => void
  busy: boolean
  disabled?: boolean
  placeholder?: string
  /** Celular: controles del pie (modelo, esfuerzo y uso). */
  footer?: ReactNode
  tools?: ChatComposerTools
  autoFocusKey?: string | null
  /**
   * Botón de adjuntar (imágenes, PDF y texto como partes `file` con URL `data:`). Sin `showAttach` no se muestra.
   * Si se pasa `onAttach` se llama en vez de abrir el selector de archivos.
   */
  showAttach?: boolean
  onAttach?: () => void
  /** Inserta texto (y, si se indica, adjuntos) en el borrador (chips de sugerencias, restauración tras un fallo). Cambiar `key` para re-aplicar. */
  insert?: { text: string; key: number; attachments?: ChatAttachment[] } | null
  /** Recordatorio de teclas al pie del «+»; `false` lo oculta. */
  hint?: ReactNode | false
  /** Compositor flotante del inicio. Escritorio: igual que en la conversación. Celular: radio 20 y sombra md, con el modelo en la misma fila; anclado, radio 16. */
  hero?: boolean
}

const MAX_HEIGHT = 280

/** Celular: tope de alto del compositor según la zona visible (se recalcula al abrirse el teclado). */
function useMobileMax(mobile: boolean): number {
  const read = (): number => mobileComposerMax(window.visualViewport?.height ?? window.innerHeight)
  const [max, setMax] = useState(() => (mobile && typeof window !== 'undefined' ? read() : MAX_HEIGHT))
  useEffect(() => {
    if (!mobile) return
    const vv = window.visualViewport
    const update = (): void => setMax(read())
    update()
    vv?.addEventListener('resize', update)
    window.addEventListener('resize', update)
    return () => {
      vv?.removeEventListener('resize', update)
      window.removeEventListener('resize', update)
    }
  }, [mobile])
  return mobile ? max : MAX_HEIGHT
}

/** Mensajes que no se enviaron cuando la caja ya tenía otra cosa. */
interface Unsent {
  id: string
  text: string
  files: ChatAttachment[]
}
const NO_UNSENT: Unsent[] = []

export function ChatComposer({
  onSend,
  onAbort,
  busy: working,
  disabled,
  placeholder,
  footer,
  tools,
  autoFocusKey,
  showAttach,
  onAttach,
  insert,
  hint,
  hero
}: Props): React.JSX.Element {
  const t = useT()
  const mobile = isRemoteSurface()
  const [focused, setFocused] = useState(false)
  const max = useMobileMax(mobile)
  // F8-B32: el borrador vive por conversación en un almacén externo; sobrevive a cambiar de modo.
  const [text, setText] = useDraft(`chat:${autoFocusKey ?? 'new'}`, '')
  const ref = useRef<HTMLTextAreaElement>(null)
  const { locked, paused, notice } = useComposerCompaction(autoFocusKey, text, ref)
  const busy = working && !paused
  const [attachments, setAttachments] = useDraft(`chat-att:${autoFocusKey ?? 'new'}`, NO_ATTACHMENTS)
  const [unsent, setUnsent] = useDraft<Unsent[]>(`chat-unsent:${autoFocusKey ?? 'new'}`, NO_UNSENT)
  const officeFiles = useMemo(() => officeEditFiles(text, attachments), [text, attachments])
  const [officeReady, setOfficeReady] = useState(false)
  const [officeBusy, setOfficeBusy] = useState(false)
  const officeLock = useRef(false)
  const hasOfficeFiles = officeFiles !== null
  useEffect(() => {
    let active = true
    setOfficeReady(false)
    if (hasOfficeFiles && !mobile)
      void chatOfficeAvailable().then((ready) => {
        if (active) setOfficeReady(ready)
      })
    return () => {
      active = false
    }
  }, [hasOfficeFiles, mobile])
  const [attachError, setAttachError] = useState<string | null>(null)
  /** Tarjeta «¿traducir este PDF sin cambiar el diseño?»: aparece al enviar un PDF con una petición de traducir. */
  const [offer, setOffer] = useState<{ intent: TranslateIntent; model: string | null } | null>(null)
  /** Nombres de documentos de oficina que main está convirtiendo a texto. */
  const [reading, setReading] = useState<string[]>([])
  const [dragging, setDragging] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    // Celular: abrir una conversación no debe levantar el teclado (el foco lo decide el toque del usuario).
    if (!mobile) ref.current?.focus()
  }, [autoFocusKey, mobile])

  useEffect(() => {
    if (!insert || locked) return
    setText(insert.text)
    if (insert.attachments) setAttachments(insert.attachments)
    requestAnimationFrame(() => {
      const el = ref.current
      if (!el) return
      el.focus()
      el.setSelectionRange(insert.text.length, insert.text.length)
    })
    // `setText` cambia con la conversación: no debe re-aplicar la sugerencia al cambiar de chat.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [insert])

  // Autoajuste de alto: al cambiar el texto y cuando cambia el ancho disponible.
  useAutosizeTextarea(ref, text, { max, manageOverflow: true, deps: [locked] })

  useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    let lastWidth = el.clientWidth
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === lastWidth) return
      lastWidth = el.clientWidth
      fitTextarea(el, max, true)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [max, locked])

  const pickFiles = onAttach ?? ((): void => fileInputRef.current?.click())
  const plusActions: ComposerAction[] = mobile
    ? []
    : [
        ...(showAttach
          ? [{ id: 'attach', label: t('chat.composer.attach'), icon: <Paperclip size={15} aria-hidden />, disabled, run: pickFiles }]
          : []),
        ...(showAttach && platformCaps().translatePdf
          ? [
              {
                id: 'translate',
                label: t('translate.pdf.open'),
                icon: <Languages size={15} aria-hidden />,
                testId: 'translate-pdf-button',
                disabled,
                run: () => openTranslatePdf()
              }
            ]
          : []),
        ...(tools?.actions ?? [])
      ]

  // Celular: tocar enviar/detener no debe quitar el foco (si no, el teclado se cierra y el pie reaparece moviendo el botón).
  const keepFocus = mobile ? (e: React.MouseEvent): void => e.preventDefault() : undefined

  // Si la persona cambia el mensaje o los adjuntos, la oferta de traducir ya no corresponde.
  useEffect(() => setOffer(null), [text, attachments])
  const canSend = !locked && !disabled && !busy && !officeBusy && (text.trim().length > 0 || attachments.length > 0)

  /** Inserta el texto dictado en la posición del cursor (o al final si no hay foco en el textarea). */
  const insertDictated = (dictated: string): void => {
    const el = ref.current
    const start = el?.selectionStart ?? text.length
    const end = el?.selectionEnd ?? text.length
    const before = text.slice(0, start)
    const needsSpace = before.length > 0 && !/\s$/.test(before)
    const insert = `${needsSpace ? ' ' : ''}${dictated}`
    const next = `${before}${insert}${text.slice(end)}`
    setText(next)
    const caret = before.length + insert.length
    requestAnimationFrame(() => {
      el?.focus()
      el?.setSelectionRange(caret, caret)
    })
  }

  const addFiles = (list: FileList | File[]): void => {
    const files = Array.from(list)
    if (files.length === 0 || disabled) return
    const { accepted, errors } = validateFiles(files, {
      count: attachments.length,
      bytes: attachments.reduce((n, a) => n + attachmentBytes(a), 0)
    })
    setAttachError(errors.length ? errors.join(' ') : null)
    if (accepted.length === 0) return
    const reads = accepted.filter((i) => classifyFile(files[i])?.kind === 'office').map((i) => files[i].name)
    if (reads.length > 0) setReading((cur) => [...cur, ...reads])
    // Cada archivo cuenta por separado: si uno no se puede leer (p. ej. un Word con contraseña) los demás se adjuntan igual.
    void Promise.allSettled(accepted.map((i) => toChatAttachment(files[i]))).then((results) => {
      const added: ChatAttachment[] = []
      const failed: string[] = []
      for (const r of results) {
        if (r.status === 'fulfilled') added.push(r.value)
        else failed.push(r.reason instanceof Error ? r.reason.message : String(r.reason))
      }
      if (reads.length > 0) setReading((cur) => cur.filter((n) => !reads.includes(n)))
      if (added.length > 0) {
        setAttachments((cur) => [...cur, ...added])
        markFirstStepDone('attach') // «Primeros pasos › Prueba adjuntar un archivo»
      }
      if (failed.length > 0) setAttachError([...errors, ...failed].join(' '))
    })
  }

  const submit = (skipOffer = false): void => {
    if (!canSend) return
    const value = text.trim()
    const files = attachments
    if (!skipOffer && !mobile && platformCaps().translatePdf) {
      const intent = detectTranslateIntent(
        value,
        files.map((f) => ({ mime: f.originalDocx ? DOCX_MIME : f.originalXlsx ? XLSX_MIME : f.mime })),
        document.documentElement.lang === 'en' ? 'en' : 'es'
      )
      if (intent) {
        setOffer({ intent, model: chatModelInfo()?.label ?? null })
        return
      }
    }
    setOffer(null)
    const enviar = conClic(() => onSend(value, files), 'chat')
    if (paused) {
      // Mantener a la vista lo que se enviará. Los setters pertenecen a la sesión que originó el envío.
      void Promise.resolve()
        .then(enviar)
        .then(
          (ok) => {
            if (ok === false) return
            setText((cur) => (cur === text ? '' : cur))
            setAttachments((cur) => (cur === files ? [] : cur))
          },
          () => undefined
        )
      return
    }
    setText('')
    setAttachments([])
    setAttachError(null)
    const restore = (): void => {
      // Entero a la caja de su conversación o, si en ella ya hay otra cosa, entero aparte: dos mensajes no se mezclan.
      const id = autoFocusKey ?? 'new'
      if (getDraft(`chat:${id}`, '').trim() || getDraft(`chat-att:${id}`, NO_ATTACHMENTS).length) {
        setUnsent((cur) => [...cur, { id: `u${Date.now()}${cur.length}`, text: value, files }])
        return
      }
      setText(value)
      setAttachments(files)
    }
    // H3: el borrador se vacía al instante pero vuelve si el envío falla.
    void Promise.resolve()
      .then(enviar)
      .then((ok) => {
        if (ok === false) restore()
      }, restore)
  }

  /** «Traducir así»: la ventana arranca sola con el PDF y el idioma de la tarjeta; el mensaje no se envía. */
  const acceptOffer = (): void => {
    if (!offer) return
    const file = attachments[offer.intent.fileIndex]
    if (!file) return
    const base64 = file.originalDocx ?? file.originalXlsx ?? file.url.slice(file.url.indexOf(',') + 1)
    openTranslatePdf({ name: file.name, base64, kind: offer.intent.kind, target: offer.intent.target })
    setOffer(null)
    setText('')
    setAttachments([])
  }

  const acceptOffice = async (): Promise<void> => {
    if (!officeFiles || !officeReady || officeLock.current || disabled || busy) return
    officeLock.current = true
    setOfficeBusy(true)
    setAttachError(null)
    try {
      const { prepareOfficeTask } = await import('../tasks/impl/chat-office')
      await prepareOfficeTask(text.trim(), officeFiles)
      // El borrador del Chat se conserva también al completar: volver atrás nunca pierde el original.
    } catch (err) {
      setAttachError(err instanceof Error ? err.message : t('chat.overdrive.unavailable'))
    } finally {
      officeLock.current = false
      setOfficeBusy(false)
    }
  }

  const width = mobile ? 'relative mx-auto w-full max-w-3xl px-3 pb-2' : `${COMPOSER_WIDTH} ${hero ? '' : 'pb-4'}`
  if (locked) return <div className={width}>{notice}</div>

  return (
    <div data-effort-scope="" className={width}>
      {notice}
      {unsent.map((m) => (
        <UnsentMessage
          key={m.id}
          text={m.text}
          attachments={m.files.length}
          boxEmpty={!text.trim() && !attachments.length && !locked}
          onEdit={() => {
            setUnsent((cur) => cur.filter((x) => x !== m))
            setText(m.text)
            setAttachments(m.files)
          }}
          onRemove={() => setUnsent((cur) => cur.filter((x) => x !== m))}
        />
      ))}
      <div
        data-composer-box={mobile ? undefined : 'chat'}
        className={
          !mobile
            ? ''
            : hero
              ? 'rounded-[20px] border border-border bg-elevated shadow-md transition-[border-color] duration-200 focus-within:border-border-strong'
              : 'min-h-[52px] rounded-2xl border border-border bg-elevated shadow-sm transition-[border-color] duration-200 focus-within:border-border-strong'
        }
        onDragOver={(e) => {
          if (!showAttach || disabled || !e.dataTransfer.types.includes('Files')) return
          e.preventDefault()
          setDragging(true)
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false)
        }}
        onDrop={(e) => {
          setDragging(false)
          if (!showAttach || disabled || e.dataTransfer.files.length === 0) return
          e.preventDefault()
          addFiles(e.dataTransfer.files)
        }}
        onMouseDown={(e) => {
          // Clic en el "marco" enfoca el textarea.
          if (e.target === e.currentTarget) {
            e.preventDefault()
            ref.current?.focus()
          }
        }}
      >
        {!mobile && tools?.context && <ComposerContext>{tools.context}</ComposerContext>}
        {officeFiles && officeReady && !offer && (
          <div data-testid="office-overdrive-offer" className="mx-2 mt-2 rounded-ctl border border-border bg-hover/60 p-3">
            <p className="text-ui text-muted">{t('chat.overdrive.note')}</p>
            <button
              type="button"
              data-testid="office-overdrive-yes"
              disabled={disabled || busy || officeBusy}
              onClick={() => void acceptOffice()}
              className="no-drag mt-2 rounded-ctl bg-accent px-3.5 py-1.5 text-ui font-medium text-accent-fg disabled:opacity-40"
            >
              {t(officeBusy ? 'chat.overdrive.preparing' : 'chat.overdrive.action')}
            </button>
          </div>
        )}
        {offer && attachments[offer.intent.fileIndex] && (
          <div
            role="group"
            aria-label={t('translate.pdf.title')}
            data-testid="translate-offer"
            className="mx-2 mt-2 rounded-ctl border border-border bg-hover/60 p-3"
          >
            <p className="flex items-start gap-2 text-ui font-medium">
              <Languages size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">
                {t('translate.pdf.offer.title', {
                  name: attachments[offer.intent.fileIndex].name,
                  lang: t(`translate.pdf.langName.${offer.intent.target as TranslateLangCode}`)
                })}
              </span>
            </p>
            {offer.model && (
              <p className="mt-1 pl-[23px] text-[12px] text-muted">{t('translate.pdf.offer.note', { model: offer.model })}</p>
            )}
            <div className="mt-2.5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => submit(true)}
                className="no-drag rounded-ctl px-3 py-1.5 text-ui text-muted hover:bg-hover"
                data-testid="translate-offer-no"
              >
                {t('translate.pdf.offer.no')}
              </button>
              <button
                type="button"
                autoFocus
                onClick={acceptOffer}
                className="no-drag rounded-ctl bg-accent px-3.5 py-1.5 text-ui font-medium text-accent-fg"
                data-testid="translate-offer-yes"
              >
                {t('translate.pdf.offer.yes')}
              </button>
            </div>
          </div>
        )}
        {showAttach && attachments.length > 0 && (
          <ul className={`flex flex-wrap gap-1.5 px-4 ${mobile ? 'pt-5' : 'pt-3'}`} aria-label={t('chat.composer.attach')}>
            {attachments.map((a) => (
              <li
                key={a.id}
                data-testid={a.office ? 'chat-office-card' : undefined}
                className={`group/att relative flex shrink-0 items-center justify-center rounded-lg border border-border bg-bg ${a.office ? (a.originalPptx ? 'min-h-14 max-w-[25rem] flex-wrap py-1' : mobile ? 'h-16 max-w-[17rem]' : 'h-14 max-w-[17rem] overflow-hidden') : mobile ? 'h-16 max-w-[9rem] min-w-16' : 'h-14 max-w-[9rem] min-w-14 overflow-hidden desk:max-w-full'}`}
              >
                {a.office ? (
                  <span className="flex min-w-0 items-center gap-2 pr-6 pl-2.5 text-left">
                    <OfficeIcon family={a.office.family} />
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate text-[11px] font-medium text-fg desk:text-meta" title={a.name}>
                        {a.name}
                      </span>
                      <span className="truncate text-[10px] text-muted desk:text-meta" title={a.office.notes.join(' ') || undefined}>
                        {officeCardLabel(a.office)}
                      </span>
                    </span>
                  </span>
                ) : a.mime.startsWith('image/') ? (
                  <img src={a.url} alt={a.name} className={`h-full object-cover ${mobile ? 'w-16 rounded-lg' : 'w-14'}`} />
                ) : (
                  <span className="flex min-w-0 flex-col items-center gap-0.5 px-2 text-[10px] desk:text-meta text-muted">
                    <FileText size={16} className="text-accent" />
                    <span className="max-w-full truncate">{a.name}</span>
                  </span>
                )}
                {a.originalPptx && <PptxFileActions source={{ kind: 'attachment', name: a.name, base64: a.originalPptx }} compact />}
                <button
                  type="button"
                  title={t('chat.attach.remove', { name: a.name })}
                  aria-label={t('chat.attach.remove', { name: a.name })}
                  onClick={() => setAttachments((cur) => cur.filter((x) => x.id !== a.id))}
                  className={
                    mobile
                      ? 'absolute -top-3.5 -right-3.5 flex h-11 w-11 items-center justify-center'
                      : 'absolute top-0.5 right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-fg/70 text-bg opacity-0 transition group-hover/att:opacity-100 focus-visible:opacity-100 desk:h-[18px] desk:w-[18px] desk:bg-fg/80'
                  }
                >
                  {mobile ? (
                    <span className="flex h-6 w-6 items-center justify-center rounded-full bg-fg text-bg shadow">
                      <X size={13} />
                    </span>
                  ) : (
                    <X size={10} />
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
        {showAttach && (
          <input
            ref={fileInputRef}
            type="file"
            multiple
            tabIndex={-1}
            aria-hidden="true"
            data-testid="chat-file-input"
            accept="image/png,image/jpeg,image/gif,image/webp,application/pdf,text/*,.md,.csv,.json,.yml,.yaml,.log,.docx,.docm,.xlsx,.xlsm,.xlsb,.xls,.pptx,.pptm,.odt,.ods,.odp,.rtf,.doc,.ppt"
            className="hidden"
            onChange={(e) => {
              if (e.target.files) addFiles(e.target.files)
              e.target.value = ''
            }}
          />
        )}
        <textarea
          ref={ref}
          data-kb-composer=""
          value={text}
          rows={1}
          disabled={disabled}
          placeholder={placeholder ?? t('chat.placeholder.message')}
          onChange={(e) => setText(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onPaste={(e) => {
            if (!showAttach || disabled) return
            // Vía estándar + respaldo de escritorio (Finder/Explorador/capturas que no llegan como File): ver lib/paste-attachments.
            handlePaste(e, {
              scope: 'any',
              addFiles,
              fallback: !mobile,
              onErrors: (msgs) => setAttachError(msgs.join(' '))
            })
          }}
          onKeyDown={(e) => {
            // M5: Esc detiene la respuesta en curso (como en Code y Tareas).
            if (e.key === 'Escape' && busy && onAbort && !e.nativeEvent.isComposing) {
              e.preventDefault()
              onAbort()
              return
            }
            if (isSubmitKey(e)) {
              e.preventDefault()
              submit()
            }
          }}
          {...(mobile ? { style: { maxHeight: max } } : {})}
          className={
            mobile
              ? 'block w-full resize-none bg-transparent px-4 text-[15px] leading-relaxed outline-none placeholder:text-subtle disabled:opacity-60 pt-3 pb-1'
              : `${COMPOSER_TEXT} max-h-[280px] placeholder:text-muted`
          }
        />
        {mobile ? (
          <div className="flex items-center gap-1 px-1.5 pb-1.5" {...m('composer-row')}>
            {showAttach && (
              <button
                type="button"
                onMouseDown={keepFocus}
                onClick={pickFiles}
                disabled={disabled}
                title={t('chat.composer.attach')}
                aria-label={t('chat.composer.attach')}
                className={`no-drag inline-flex shrink-0 items-center justify-center rounded-full text-muted transition-colors hover:bg-hover hover:text-fg active:bg-hover disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent ${hero ? 'h-9 w-9' : 'h-10 w-10'}`}
              >
                <Paperclip size={20} />
              </button>
            )}
            <VoiceDictationButton onText={insertDictated} />
            {hero && footer ? (
              <div {...m('composer-model')} className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
                {footer}
              </div>
            ) : (
              <span className="flex-1" />
            )}
            {busy ? (
              <button
                type="button"
                onMouseDown={keepFocus}
                onClick={onAbort}
                title={t('chat.composer.stop')}
                aria-label={t('chat.composer.stop')}
                className="flex shrink-0 animate-pop-in items-center justify-center rounded-full bg-fg text-bg transition hover:opacity-85 active:scale-95 h-10 w-10"
              >
                <Square size={12} fill="currentColor" />
              </button>
            ) : (
              <button
                type="button"
                onMouseDown={keepFocus}
                onClick={() => submit()}
                disabled={!canSend}
                title={t('chat.composer.sendTitle')}
                aria-label={t('chat.composer.send')}
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-[background-color,color,transform,box-shadow] duration-200 active:scale-95 ${canSend ? 'bg-accent text-accent-fg shadow-sm hover:bg-accent-hover' : 'bg-hover text-subtle'}`}
              >
                <ArrowUp size={17} strokeWidth={2.25} />
              </button>
            )}
          </div>
        ) : (
          <ComposerBar
            start={
              <>
                <ComposerPlus
                  anchor={tools?.plusRef}
                  onOpen={tools?.onPlusOpen}
                  actions={plusActions}
                  hints={
                    hint === false
                      ? undefined
                      : (hint ?? (
                          <>
                            <span>
                              <kbd className="kbd">Enter</kbd> {t('chat.composer.hintSend')}
                            </span>
                            <span>
                              <kbd className="kbd">⇧ Enter</kbd> {t('chat.composer.hintNewline')}
                            </span>
                          </>
                        ))
                  }
                />
                {tools?.access}
              </>
            }
            model={tools?.model}
            end={
              <>
                <VoiceDictationButton onText={insertDictated} size={16} className="size-7 shrink-0 justify-center" />
                <ComposerSend
                  stop={busy ? { label: t('chat.composer.stop'), onClick: () => onAbort?.() } : undefined}
                  send={
                    busy
                      ? undefined
                      : {
                          label: t('chat.composer.send'),
                          title: t('chat.composer.sendTitle'),
                          disabled: !canSend,
                          onClick: () => submit()
                        }
                  }
                />
              </>
            }
          />
        )}
        {mobile && !hero && !focused && footer && (
          <div className="flex items-center gap-1 overflow-x-auto border-t border-border px-1.5 py-1">{footer}</div>
        )}
      </div>
      {reading.length > 0 && (
        <p role="status" className="mt-2 text-center text-[12px] text-muted">
          {t('chat.attach.office.reading', { name: reading[0] })}
        </p>
      )}
      {attachError && (
        <p role="alert" className="mt-2 text-center text-[12px] text-danger">
          {attachError}
        </p>
      )}
      {dragging && (
        <p className="mt-2 text-center text-[12px] text-accent" role="status">
          {t('chat.attach.drop')}
        </p>
      )}
    </div>
  )
}

import { deferTaskChange } from './working-change'
import { PptxFileActions } from '../../../components/artifacts/PptxFileActions'
import { requestViewerOpen } from './store'
/**
 * Compositor propio de Tareas: texto controlado por el store (para rellenarlo desde
 * sugerencias/seguimientos), adjuntos copiados a la carpeta, chip de carpeta, chips de carpetas
 * adicionales, modelo y esfuerzo por tarea, y medidor de uso de la tarea activa.
 *
 * Expone un `ref` con `focus()` para que quien inserte texto desde fuera (p.ej. «Añadir al
 * chat» del navegador integrado, Lote D) pueda devolver el foco al compositor sin robárselo
 * al resto de la interfaz.
 */
import { liveShellCount } from '@shared/engine-notes'
import { sameModel } from '@shared/model-change'
import { NoAiBanner } from '../../../components/NoAiBanner'
import { useAiGate } from '../../../lib/ai-gate'
import { conClic } from '../../../lib/latencia'
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { ArrowUp, FileText, FolderPlus, Image as ImageIcon, Loader2, Paperclip, ShieldAlert, Square, X } from 'lucide-react'
import { VoiceDictationButton } from '../../../components/VoiceDictationButton'
import { useComposerCompaction } from '../../../components/conversation/CompactionComposer'
import { sandboxModelNotice } from '@shared/sandbox-providers'
import { useT } from '../../../lib/i18n'
import { isRemoteSurface, platformCaps } from '../../../lib/platform'
import { TASKS_TERMS } from '@shared/tasks-glossary'
import { ComposerBar, ComposerSend, COMPOSER_TEXT, COMPOSER_WIDTH } from '../../../components/composer/ComposerBar'
import { ComposerPlus, type ComposerAction } from '../../../components/composer/ComposerPlus'
import { ModelPicker } from '../../../components/ModelPicker'
import { EffortPicker } from '../../../components/EffortPicker'
import { UsageMeter, useUsageAction } from '../../../components/UsageMeter'
import { errorMessage } from '../../../lib/opencode'
import { isSubmitKey, useAutosizeTextarea } from '../../../lib/textarea'
import { useSessions, type MessageEntry } from '../../../stores/sessions'
import { adoptFreeModel, useAutomaticMode, useModeModel } from '../../settings/preferences'
import { handlePaste, pasteRejectedMessages } from '../../../lib/paste-attachments'
import { attachFiles, pasteFromClipboard, removeAttachment, removeElement, setElementInclude, unlinkFolder } from './actions'
import { requestDictation, type DraftRequest } from './late-attachments'
import { ElementChipRow } from '../../browser/ElementChip'
import { AutoModeChip } from './AutoModeChip'
import { hasTaskModel, currentTasksModel, currentTasksVariant, setTaskModel, setTaskVariant, useTasks, visibleFolderResume } from './store'
import { extOf } from './util'

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic'])
/** Referencia estable para "sin mensajes" (evita re-renders del selector de zustand). */
const NO_MESSAGES: MessageEntry[] = []

interface Props {
  onSend: (text: string) => void | Promise<void>
  onAbort?: () => void
  busy: boolean
  /** El mismo editor, borrador y adjuntos para la nota y la conversación. */
  compact?: boolean
  allowInstruction?: boolean
  disabled?: boolean
  placeholder?: string
  autoFocusKey?: string | null
  /** No mostrar el aviso de modelo incompatible (tarea terminada: ya no hay nada que decidir). */
  hideModelNotice?: boolean
  /** Pantalla de inicio: el texto puede crecer algo más y el margen inferior lo pone la página. */
  hero?: boolean
  /** Bloquea el selector de permisos (p. ej. mientras se prepara la carpeta). */
  accessDisabled?: boolean
}

/** Método imperativo expuesto por `TasksComposer` (ver el comentario del archivo). */
export interface TasksComposerHandle {
  focus: () => void
}

export const TasksComposer = forwardRef<TasksComposerHandle, Props>(function TasksComposer(
  { onSend, onAbort, busy: working, compact, allowInstruction, disabled, placeholder, autoFocusKey, hero, accessDisabled, hideModelNotice },
  forwardedRef
) {
  const t = useT()
  const text = useTasks((s) => s.draft)
  const attachments = useTasks((s) => s.attachments)
  const elements = useTasks((s) => s.elements)
  const folder = useTasks((s) => s.folder)
  const activeTaskId = useTasks((s) => s.activeTaskId)
  const ref = useRef<HTMLTextAreaElement>(null)
  const { locked, paused, notice } = useComposerCompaction(activeTaskId, text, ref)
  // Al reconectar no hay tarea activa ni estado del motor, pero la continuación pendiente también se puede detener.
  const resuming = useTasks((s) => !!visibleFolderResume(s))
  const busy = resuming || (working && !paused)
  const retrying = useSessions((s) => !resuming && !!activeTaskId && s.status[activeTaskId] === 'retry')
  const saving = useTasks((s) => s.restoreSaving)
  const sending = useTasks((s) => s.sending)
  const changingApproval = useTasks((s) => s.changingApproval)
  const linked = useTasks((s) => s.folderSet?.linked)
  const entries = useSessions((s) => (activeTaskId ? s.messages[activeTaskId] : undefined)) ?? NO_MESSAGES
  const shells = liveShellCount(entries)
  // Suscripción reactiva al modelo/esfuerzo de la tarea; el valor sale de las funciones del store.
  useTasks((s) => s.taskModel)
  useTasks((s) => s.taskVariant)
  useModeModel('tasks')
  const wantedModel = currentTasksModel()
  const aiGate = useAiGate(wantedModel, { strict: true, automatic: useAutomaticMode('tasks') && !hasTaskModel() })
  const model = aiGate.effective ?? wantedModel
  const variant = sameModel(model, wantedModel) ? currentTasksVariant() : undefined
  const conn = useTasks((s) => s.conn)
  const requestedFull = useTasks((s) => s.fullAccess)
  const sandboxed = conn ? conn.sandboxed && !conn.fullAccess : !requestedFull
  const providerNotice = sandboxModelNotice(sandboxed, model.providerID)
  const [attaching, setAttaching] = useState(false)
  const [noticeOpen, setNoticeOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const setText = (draft: string): void => useTasks.setState({ draft })
  /** El dictado en curso: es del borrador donde se empezó a grabar. */
  const dictation = useRef<DraftRequest | null>(null)
  const startDictation = (): void => {
    dictation.current?.end()
    dictation.current = requestDictation()
  }
  // La caja se desmonta al pasar del inicio a una tarea: lo que se está transcribiendo termina y espera en su borrador.
  const endDictation = (): void => dictation.current?.end()
  /** Inserta texto dictado en la posición del cursor — mismo patrón que Chat/Code. Si ya no se está donde se dictó, espera ahí. */
  const insertDictated = (dictated: string): void => {
    const request = dictation.current
    dictation.current = null
    if (!request?.live()) return
    if (!request.here()) {
      request.write(dictated)
      return request.end()
    }
    request.end()
    // `text` es el de cuando se dejó de grabar: mientras se transcribe pudo cambiar o enviarse.
    const text = useTasks.getState().draft
    const el = ref.current
    const pos = el?.selectionStart ?? text.length
    const needsSpace = pos > 0 && !/\s/.test(text[pos - 1])
    const insert = `${needsSpace ? ' ' : ''}${dictated}`
    const next = text.slice(0, pos) + insert + text.slice(pos)
    const np = pos + insert.length
    setText(next)
    request.written()
    requestAnimationFrame(() => {
      if (!request.here()) return
      el?.focus()
      el?.setSelectionRange(np, np)
    })
  }

  useImperativeHandle(forwardedRef, () => ({ focus: () => ref.current?.focus() }), [])

  useEffect(() => {
    ref.current?.focus()
  }, [autoFocusKey])

  useAutosizeTextarea(ref, text, { max: compact ? 76 : hero ? 320 : 240, deps: [locked, compact] })

  const blocked = aiGate.gate.blocked
  const canSend =
    !locked &&
    !disabled &&
    !changingApproval &&
    !blocked &&
    (!busy || retrying || allowInstruction) &&
    !saving &&
    !sending &&
    text.trim().length > 0

  const submit = (): void => {
    if (!canSend) return
    if (allowInstruction) ref.current?.focus({ preventScroll: true })
    void conClic(() => onSend(text.trim()), 'tasks')()
  }

  const attach = (): void => {
    setError(null)
    setAttaching(true)
    attachFiles()
      .catch((err: unknown) => {
        setError(errorMessage(err))
        return true
      })
      .then((here) => {
        setAttaching(false)
        if (here) ref.current?.focus()
      })
  }

  // La nota flotante y el celular conservan su fila de siempre; el resto usa el compositor simple.
  const simple = !compact && !isRemoteSurface()
  const usageAction = useUsageAction(entries, model)
  const attachTitle = folder ? t('tasks.comp.attach') : t('tasks.comp.pickFolder')
  const plusActions: ComposerAction[] = simple
    ? [
        {
          id: 'attach',
          label: t('code.composer.attach'),
          icon: attaching ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Paperclip size={15} aria-hidden />,
          title: attachTitle,
          disabled: !folder || attaching || changingApproval,
          run: attach
        },
        ...(usageAction ? [usageAction] : [])
      ].filter((a) => a.id !== 'attach' || platformCaps().nativeDialogs)
    : []

  const width = `${simple ? COMPOSER_WIDTH : 'mx-auto w-full max-w-3xl px-6 desk:max-w-[calc(var(--measure-prose)+48px)]'} ${hero ? '' : 'pb-4'}`
  if (locked) return <div className={width}>{notice}</div>

  return (
    <div data-effort-scope="" className={width}>
      {notice}
      <NoAiBanner
        gate={aiGate.gate}
        wanted={wantedModel}
        freeModel={aiGate.free}
        onUseFree={(m) => {
          const apply = (): void => {
            setTaskModel(m)
            adoptFreeModel(m)
          }
          if (!deferTaskChange(apply)) apply()
        }}
      />
      <div
        data-note-editor={compact ? '' : undefined}
        data-composer-box={simple ? '' : undefined}
        className={
          simple
            ? ''
            : 'rounded-2xl border border-border bg-elevated shadow-sm transition focus-within:border-border-strong desk:border-transparent desk:shadow-[var(--elev-edge),var(--shadow-md)] desk:focus-within:border-accent/40'
        }
      >
        <ElementChipRow
          elements={elements}
          className="px-3 pt-3"
          onRemove={(id) => {
            removeElement(id)
            ref.current?.focus()
          }}
          onInclude={setElementInclude}
        />
        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-1.5 px-3 pt-3">
            {attachments.map((a) => {
              const Icon = IMAGE_EXT.has(extOf(a.path)) ? ImageIcon : FileText
              return (
                <span
                  key={a.path}
                  title={a.path}
                  className="flex max-w-[220px] items-center gap-1.5 rounded-lg border border-border bg-hover px-2 py-1 text-xs"
                >
                  <Icon size={13} className="shrink-0 text-muted" />
                  <span className="truncate">{a.relPath}</span>
                  {/\.pptx$/i.test(a.path) && (
                    <PptxFileActions source={{ kind: 'tasks', path: a.path }} onView={() => requestViewerOpen(a.path)} compact />
                  )}
                  <button
                    type="button"
                    title={t('tasks.comp.removeAttachment')}
                    className="shrink-0 rounded text-subtle hover:text-fg"
                    onClick={() => removeAttachment(a.path)}
                  >
                    <X size={12} />
                  </button>
                </span>
              )
            })}
          </div>
        )}
        {linked && linked.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 px-3 pt-3" aria-label={TASKS_TERMS.linkedFolders}>
            {linked.map((f) => (
              <span
                key={f.path}
                title={`${f.path} · ${f.mode === 'ro' ? TASKS_TERMS.readOnly : TASKS_TERMS.readWrite}`}
                className="flex max-w-[260px] items-center gap-1.5 rounded-lg border border-border bg-hover px-2 py-1 text-xs"
              >
                <FolderPlus size={13} className="shrink-0 text-muted" />
                <span className="truncate">{f.name}</span>
                {f.mode === 'ro' && (
                  <span className="shrink-0 rounded bg-warning/15 px-1.5 py-px text-[11px] desk:text-meta font-medium text-warning">
                    {TASKS_TERMS.readOnly}
                  </span>
                )}
                <button
                  type="button"
                  title={t('tasks.comp.unlinkTitle', { name: f.name })}
                  aria-label={t('tasks.comp.unlinkAria', { name: f.name })}
                  className="shrink-0 rounded text-subtle hover:text-fg"
                  onClick={() => void unlinkFolder(f.path)}
                >
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
        <textarea
          ref={ref}
          data-kb-composer=""
          aria-label={compact ? placeholder : undefined}
          value={text}
          rows={1}
          disabled={disabled || changingApproval || blocked || (sending && !allowInstruction)}
          readOnly={sending && allowInstruction}
          placeholder={
            blocked
              ? t(aiGate.unavailable ? 'chat.placeholder.modelUnavailable' : 'tasks.comp.phNoAi')
              : paused
                ? t('tasks.ws.phReply')
                : (placeholder ?? t('tasks.comp.phMessage'))
          }
          onChange={(e) => setText(e.target.value)}
          onPaste={(e) => {
            // Sin carpeta no hay dónde guardar el adjunto: se deja el pegado normal (texto).
            if (!folder || disabled || blocked || sending || isRemoteSurface()) return
            handlePaste(e, {
              scope: 'any',
              // Los archivos que Chromium sí entrega también se guardan por el canal de main (que lee el portapapeles real
              // y los valida): en Tareas el adjunto es un archivo dentro de la carpeta, no bytes del renderer.
              addFiles: () => {
                void pasteFromClipboard().then(
                  (r) => {
                    if (r.rejected.length > 0) setError(pasteRejectedMessages(r.rejected).join(' '))
                  },
                  (err: unknown) => setError(errorMessage(err))
                )
              },
              readFallback: async () => {
                const r = await pasteFromClipboard()
                // El texto tampoco se pega en otra tarea.
                return { files: [], rejected: r.rejected, handled: r.added > 0 || !r.here }
              },
              onErrors: (msgs) => setError(msgs.join(' '))
            })
          }}
          onKeyDown={(e) => {
            if (isSubmitKey(e)) {
              e.preventDefault()
              submit()
            }
          }}
          className={
            simple
              ? `${COMPOSER_TEXT} placeholder:text-muted`
              : 'block w-full resize-none bg-transparent px-4 pt-3.5 pb-1 outline-none placeholder:text-subtle disabled:opacity-60 desk:leading-6 desk:placeholder:text-muted text-[15px]'
          }
        />
        {simple && (
          <ComposerBar
            start={
              <>
                <ComposerPlus actions={plusActions} />
                <AutoModeChip plain disabled={accessDisabled} />
              </>
            }
            model={
              <>
                <UsageMeter messages={entries} model={model} onlyHigh />
                <ModelPicker value={model} onChange={setTaskModel} effort={{ variant, onChange: setTaskVariant }} plain />
                <EffortPicker
                  model={model}
                  variant={variant}
                  onChange={setTaskVariant}
                  collapseClass="inline desk:@max-[24rem]:sr-only"
                  plain
                />
              </>
            }
            end={
              <>
                <VoiceDictationButton
                  onStart={startDictation}
                  onEnd={endDictation}
                  onText={insertDictated}
                  size={16}
                  className="size-7 shrink-0 justify-center"
                />
                <ComposerSend
                  sending={sending && !resuming ? t('tasks.comp.sending') : undefined}
                  stop={
                    busy && !retrying && !allowInstruction
                      ? {
                          label: t('tasks.comp.stop'),
                          title: shells > 0 ? t('engine.stop.bg', { count: shells }) : undefined,
                          onClick: () => onAbort?.()
                        }
                      : undefined
                  }
                  send={
                    busy && !retrying && !allowInstruction
                      ? undefined
                      : { label: t('tasks.comp.send'), title: t('tasks.comp.sendTitle'), disabled: !canSend, onClick: submit }
                  }
                />
              </>
            }
          />
        )}
        {!simple && (
          <div
            data-composer-tools={compact ? '' : undefined}
            className="flex items-center gap-1.5 px-2.5 pb-2.5 desk:@container desk:@max-[26rem]:[&_[data-usage-meter]]:hidden"
          >
            <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-1.5">
              {platformCaps().nativeDialogs && (
                <button
                  type="button"
                  onClick={attach}
                  data-composer-attach={compact ? '' : undefined}
                  disabled={!folder || attaching || changingApproval}
                  title={folder ? t('tasks.comp.attach') : t('tasks.comp.pickFolder')}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted transition hover:bg-hover hover:text-fg disabled:opacity-40"
                >
                  {attaching ? <Loader2 size={15} className="animate-spin" /> : <Paperclip size={15} />}
                </button>
              )}
              <VoiceDictationButton
                onStart={startDictation}
                onEnd={endDictation}
                onText={insertDictated}
                size={15}
                className="h-7 w-7 shrink-0 rounded-lg"
              />
              {/* En el inicio ya está junto al selector de carpeta. */}
              {!hero && !compact && <AutoModeChip />}
              {!compact && <ModelPicker value={model} onChange={setTaskModel} effort={{ variant, onChange: setTaskVariant }} />}
              {/* Con la fila angosta (panel derecho abierto, ventana pequeña) el esfuerzo queda en su ícono: así el botón de enviar nunca lo pisa. */}
              {!compact && (
                <EffortPicker
                  model={model}
                  variant={variant}
                  onChange={setTaskVariant}
                  collapseClass="inline desk:@max-[40rem]:sr-only"
                  chevronClass="block desk:@max-[40rem]:hidden"
                />
              )}
            </div>
            {!compact && <UsageMeter messages={entries} model={model} />}
            {sending && !resuming ? (
              <button
                type="button"
                disabled
                data-testid="composer-sending"
                title={t('tasks.comp.sending')}
                aria-label={t('tasks.comp.sending')}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-fg opacity-70"
              >
                <Loader2 size={17} className="animate-spin" />
              </button>
            ) : busy && !retrying && !allowInstruction ? (
              <button
                type="button"
                onClick={onAbort}
                title={shells > 0 ? t('engine.stop.bg', { count: shells }) : t('tasks.comp.stop')}
                aria-label={t('tasks.comp.stop')}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-fg text-bg transition hover:opacity-85"
              >
                <Square size={13} fill="currentColor" />
              </button>
            ) : (
              <button
                type="button"
                onClick={submit}
                disabled={!canSend}
                title={t('tasks.comp.sendTitle')}
                aria-label={t('tasks.comp.send')}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-fg transition hover:opacity-90 disabled:opacity-35 desk:disabled:bg-hover desk:disabled:text-muted desk:disabled:opacity-100"
              >
                <ArrowUp size={17} />
              </button>
            )}
          </div>
        )}
      </div>
      {sending && !saving && !allowInstruction && (
        <p role="status" data-testid="composer-sending-note" className="mt-1.5 flex items-center gap-1.5 text-xs text-muted">
          <Loader2 size={12} className="animate-spin" /> {requestedFull ? t('tasks.comp.sendingFull') : t('tasks.comp.sendingSandbox')}
        </p>
      )}
      {saving && (
        <p role="status" data-testid="restore-saving" className="mt-1.5 flex items-center gap-1.5 text-xs text-muted">
          <Loader2 size={12} className="animate-spin" /> {t('tasks.comp.saving')}
        </p>
      )}
      {providerNotice && !hideModelNotice && !compact && (
        <div
          role="status"
          data-testid="sandbox-provider-notice"
          className="mt-1.5 text-xs text-warning desk:mt-2.5 desk:rounded-ctl desk:bg-warning/10 desk:px-3 desk:py-2 desk:text-ui desk:text-fg desk:ring-1 desk:ring-warning/45 desk:ring-inset"
        >
          <p className="flex items-center gap-2">
            <ShieldAlert size={16} aria-hidden className="hidden shrink-0 desk:block desk:text-warning" />
            <span className="min-w-0">{t('tasks.sandboxProviderShort')}</span>
            <button
              type="button"
              aria-expanded={noticeOpen}
              onClick={() => setNoticeOpen((v) => !v)}
              className="ml-auto shrink-0 rounded px-1 underline underline-offset-2 hover:text-fg"
            >
              {noticeOpen ? t('tasks.sandboxProviderLess') : t('tasks.sandboxProviderMore')}
            </button>
          </p>
          {noticeOpen && <p className="mt-1.5 desk:pl-6">{providerNotice}</p>}
        </div>
      )}
      {error && <p className="mt-1.5 text-xs text-danger">{error}</p>}
    </div>
  )
})

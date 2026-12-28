import { MobileCodeBackgroundJobs } from './BackgroundJobsConnectors'
/**
 * Composer del modo Code:
 *  - `/` al inicio → comandos (locales: /plan, /build, /revertir, /nueva + comandos del servidor),
 *  - `@` → autocompletado de archivos del proyecto (`find.files`), enviados como partes `file`,
 *  - Enter / ⌘Enter envía · ⇧Enter nueva línea · Esc detiene · ⇧Tab alterna Plan/Build.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Command } from '@opencode-ai/sdk/v2/client'
import {
  ArrowDown,
  ArrowUp,
  AtSign,
  Camera,
  File,
  FileImage,
  Hammer,
  ListChecks,
  Loader2,
  MessageSquarePlus,
  Paperclip,
  Send,
  Slash,
  Square,
  Undo2,
  X
} from 'lucide-react'
import { t as tg } from '@shared/i18n'
import { liveShellCount } from '@shared/engine-notes'
import { sameModel } from '@shared/model-change'
import { useComposerCompaction } from '../../../components/conversation/CompactionComposer'
import { toChatAttachment } from '../../../lib/attachments'
import { conClic } from '../../../lib/latencia'
import { toCodeAttachment } from './attachments'
import { splitPath } from '../../../lib/paths'
import { isRemoteSurface, isWindowsPlatform } from '../../../lib/platform'
import { Sheet } from '../../../components/mobile/Sheet'
import { useT } from '../../../lib/i18n'
import { handlePaste } from '../../../lib/paste-attachments'
import { isImeComposing, useAutosizeTextarea } from '../../../lib/textarea'
import { VoiceDictationButton } from '../../../components/VoiceDictationButton'
import { useClient } from './client'
import { ComposerPlus, type ComposerAction } from '../../../components/composer/ComposerPlus'
import { ComposerBar, ComposerContext, ComposerSend, COMPOSER_TEXT, COMPOSER_WIDTH } from '../../../components/composer/ComposerBar'
import { useUsageAction } from '../../../components/UsageMeter'
import {
  AgentChip,
  ModelControls,
  PermissionChip,
  ProjectChip,
  useAgentAction,
  useCodeAiGate,
  folderAction,
  useCodeFolder
} from './ComposerControls'
import { subscribeComposerInbox } from './composer-inbox'
import { usePendingTerminalOutput } from './terminal-output'
import { TerminalOutputPill } from './TerminalOutputPill'
import { getDraft, setDraft, useDraft } from '../../../stores/drafts'
import { useCode } from './store'
import { isNewQueueKey, newQueueKey } from './held-queue'
import { UnsentMessage } from '../../../components/conversation/UnsentMessage'
import type { Attachment, FileAttachment } from './types'
import { ElementChipRow } from '../../browser/ElementChip'
import { addElementAttachment, isElementAttachment, type ElementAttachment, type ElementInclude } from '../../browser/element-context'
import { stopPicking } from '../../browser/pick-state'
import { CompareControls, maybeInterceptSubmit, useCompareAction, useCompareArmed } from '../../compare'
import { Kbd, MOD } from './ui'
import { validatePhoneAttachments } from './mobile-logic'
import { SheetAction } from './SheetAction'
import { CodeHelpersBoard } from './HelpersBoardConnector'
import { PptxFileActions } from '../../../components/artifacts/PptxFileActions'

/** Cola de mensajes de la sesión activa: reordenable, quitar, "Enviar ahora". */
export function QueueList({ sessionID }: { sessionID: string }): React.JSX.Element | null {
  const t = useT()
  const items = useCode((s) => s.queue[sessionID])
  const dequeue = useCode((s) => s.dequeue)
  const moveQueued = useCode((s) => s.moveQueued)
  const sendQueuedNow = useCode((s) => s.sendQueuedNow)
  const directory = useCode((s) => s.directory)
  const box = `code:${directory ?? ''}:${isNewQueueKey(sessionID) ? 'new' : sessionID}`
  const [text] = useDraft(box, '')
  const [mentions] = useDraft<string[]>(`${box}:mentions`, NO_MENTIONS)
  const [atts] = useDraft<Attachment[]>(`${box}:att`, NO_ATTACHMENTS)
  const output = usePendingTerminalOutput((s) => (directory ? s.byDir[directory] : undefined))
  if (!items || items.length === 0) return null
  // En el celular los botones de la cola miden 44 px y bajan a una segunda línea.
  const touch = isRemoteSurface()
  const qbtn = touch ? 'h-11 w-11' : 'h-5 w-5'
  return (
    <div
      className={`mx-auto mb-2 flex w-full max-w-3xl flex-col gap-1.5 desk:max-w-[calc(var(--composer-width)+48px)] ${touch ? 'px-3' : 'px-6'}`}
    >
      {items.map((m, i) =>
        m.held ? (
          <UnsentMessage
            key={m.id}
            text={m.text}
            attachments={m.attachments.length}
            lost={m.lost}
            boxEmpty={!text.trim() && !mentions.length && !atts.length && !output}
            onEdit={() => {
              dequeue(sessionID, m.id)
              setDraft(box, m.text)
              setDraft(`${box}:mentions`, m.files)
              setDraft(`${box}:att`, m.attachments)
            }}
            onRemove={() => dequeue(sessionID, m.id)}
          >
            {!m.command && (
              <button
                type="button"
                title={t('code.queue.sendNow')}
                onClick={() => void sendQueuedNow(sessionID, m.id)}
                className={`flex ${qbtn} shrink-0 items-center justify-center rounded text-accent hover:bg-accent-soft`}
              >
                <Send size={12} />
              </button>
            )}
          </UnsentMessage>
        ) : (
          <div
            key={m.id}
            className={`flex items-center gap-2 rounded-xl border border-dashed border-border bg-elevated/60 px-3 py-1.5 text-[13px] ${touch ? 'flex-wrap' : ''}`}
          >
            <span className="shrink-0 rounded bg-hover px-1.5 py-0.5 text-[10px] desk:text-meta font-medium text-subtle">
              {t('code.queue.queued')}
            </span>
            <span className={`min-w-0 flex-1 truncate text-muted ${touch ? 'basis-40' : ''}`}>{m.text}</span>
            {m.attachments.length > 0 && (
              <span className="shrink-0 text-[11px] desk:text-meta text-subtle">
                {t('code.queue.attachments', { count: m.attachments.length })}
              </span>
            )}
            <span className={touch ? 'ml-auto flex shrink-0 items-center' : 'contents'}>
              <button
                type="button"
                title={t('code.queue.up')}
                disabled={i === 0}
                onClick={() => moveQueued(sessionID, m.id, -1)}
                className={`flex ${qbtn} shrink-0 items-center justify-center rounded text-subtle hover:bg-hover hover:text-fg disabled:opacity-30`}
              >
                <ArrowUp size={12} />
              </button>
              <button
                type="button"
                title={t('code.queue.down')}
                disabled={i === items.length - 1}
                onClick={() => moveQueued(sessionID, m.id, 1)}
                className={`flex ${qbtn} shrink-0 items-center justify-center rounded text-subtle hover:bg-hover hover:text-fg disabled:opacity-30`}
              >
                <ArrowDown size={12} />
              </button>
              <button
                type="button"
                title={t('code.queue.sendNow')}
                onClick={() => void sendQueuedNow(sessionID, m.id)}
                className={`flex ${qbtn} shrink-0 items-center justify-center rounded text-accent hover:bg-accent-soft`}
              >
                <Send size={12} />
              </button>
              <button
                type="button"
                title={t('code.queue.remove')}
                onClick={() => dequeue(sessionID, m.id)}
                className={`flex ${qbtn} shrink-0 items-center justify-center rounded text-subtle hover:bg-hover hover:text-danger`}
              >
                <X size={12} />
              </button>
            </span>
          </div>
        )
      )}
    </div>
  )
}

interface MenuItem {
  id: string
  label: string
  hint?: string
  icon: React.JSX.Element
  /** Acción inmediata (comandos locales). */
  run?: () => void
  /** Texto a insertar en lugar del token. */
  insert?: string
}

interface Trigger {
  kind: '/' | '@'
  query: string
  /** Índice del carácter disparador. */
  start: number
  end: number
}

function findTrigger(text: string, caret: number): Trigger | null {
  const before = text.slice(0, caret)
  const m = /(^|\s)([@/])([^\s@]*)$/.exec(before)
  if (!m) return null
  const kind = m[2] as '/' | '@'
  const start = before.length - m[3].length - 1
  if (kind === '/' && start !== 0) return null
  return { kind, query: m[3], start, end: caret }
}

function useServerCommands(directory: string | null): Command[] {
  const client = useClient()
  const [cmds, setCmds] = useState<Command[]>([])
  useEffect(() => {
    if (!client || !directory) return
    let cancelled = false
    client.command
      .list({ directory })
      .then((res) => !cancelled && setCmds(res.data ?? []))
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [client, directory])
  return cmds
}

function useFileSearch(directory: string | null, query: string | null): { files: string[]; loading: boolean } {
  const client = useClient()
  const [files, setFiles] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    if (!client || !directory || query === null) return
    let cancelled = false
    setLoading(true)
    const t = setTimeout(() => {
      client.find
        .files({ directory, query, dirs: 'false', limit: 30 })
        .then((res) => {
          if (cancelled) return
          const base = directory.replace(/[/\\]+$/, '') + '/'
          setFiles((res.data ?? []).map((f) => (f.startsWith(base) ? f.slice(base.length) : f)).slice(0, 30))
        })
        .catch(() => !cancelled && setFiles([]))
        .finally(() => !cancelled && setLoading(false))
    }, 120)
    return () => {
      cancelled = true
      clearTimeout(t)
    }
  }, [client, directory, query])
  return { files, loading }
}

const NO_MENTIONS: string[] = []
const NO_ATTACHMENTS: Attachment[] = []
const NO_ENTRIES: never[] = []

/** Por debajo de este ancho (px) de la caja, el texto de ayuda largo no cabe en una línea: se usa el corto. */
const COMPOSER_SHORT_HINT_PX = 560

export function Composer({ busy: working, disabled }: { busy: boolean; disabled?: boolean }): React.JSX.Element {
  const t = useT()
  const [menuIndex, setMenuIndex] = useState(0)
  const [dismissed, setDismissed] = useState<number | null>(null)
  const [focused, setFocused] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const ref = useRef<HTMLTextAreaElement>(null)
  const directory = useCode((s) => s.directory)
  const activeSessionID = useCode((s) => s.activeSessionID)
  const draftKey = `code:${directory ?? ''}:${activeSessionID ?? 'new'}`
  const [text, setText] = useDraft(draftKey, '')
  const { locked, paused, notice } = useComposerCompaction(activeSessionID, text, ref)
  const busy = working && !paused
  // Caja estrecha (panel abierto, ventana pequeña): el texto de ayuda largo no cabe en una línea y se cortaba a media
  // frase; se usa el corto (el del celular).
  const [narrowBox, setNarrowBox] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setNarrowBox(el.clientWidth > 0 && el.clientWidth < COMPOSER_SHORT_HINT_PX))
    ro.observe(el)
    return () => ro.disconnect()
  }, [locked])
  const fileInputRef = useRef<HTMLInputElement>(null)
  const cameraInputRef = useRef<HTMLInputElement>(null)
  // Celular: sin atajos de teclado ni arrastrar y soltar; adjuntos con límites y solo `data:`; botones de 44 px.
  const mobile = isRemoteSurface()
  const [attachSheet, setAttachSheet] = useState(false)
  const [attachError, setAttachError] = useState<string | null>(null)
  const retrying = useCode((s) => !!s.activeSessionID && s.runState[s.activeSessionID] === 'retry')
  const shells = useCode((s) => (s.activeSessionID ? liveShellCount(s.messages[s.activeSessionID]) : 0))
  // F8-B32: texto y menciones se guardan por proyecto y sesión (sobreviven a cambiar de modo y de sesión).
  const [mentions, setMentions] = useDraft(`${draftKey}:mentions`, NO_MENTIONS)
  // R3-A: los adjuntos (imágenes pegadas) también viven en el almacén de borradores: sobreviven a cambiar de modo.
  const [attachments, setAttachments] = useDraft(`${draftKey}:att`, NO_ATTACHMENTS)
  const draftKeyRef = useRef(draftKey)
  useEffect(() => {
    draftKeyRef.current = draftKey
  }, [draftKey])
  const [caret, setCaret] = useState(0)
  // Salida de la terminal / de un comando adjunta al siguiente mensaje (pastilla con ✕).
  const termOut = usePendingTerminalOutput((s) => (directory ? s.byDir[directory] : undefined))
  const clearTermOut = usePendingTerminalOutput((s) => s.clear)
  /** Inserta una mención en el cursor desde los controles de escritorio y del celular. */
  const insertMention = (): void => {
    const el = ref.current
    const pos = el?.selectionStart ?? text.length
    const needsSpace = pos > 0 && !/\s/.test(text[pos - 1])
    const next = text.slice(0, pos) + (needsSpace ? ' @' : '@') + text.slice(pos)
    const np = pos + (needsSpace ? 2 : 1)
    setText(next)
    setCaret(np)
    requestAnimationFrame(() => {
      el?.focus()
      el?.setSelectionRange(np, np)
    })
  }

  const insertDictated = (dictated: string): void => {
    const el = ref.current
    const pos = el?.selectionStart ?? text.length
    const needsSpace = pos > 0 && !/\s/.test(text[pos - 1])
    const insert = `${needsSpace ? ' ' : ''}${dictated}`
    const next = text.slice(0, pos) + insert + text.slice(pos)
    const np = pos + insert.length
    setText(next)
    setCaret(np)
    requestAnimationFrame(() => {
      el?.focus()
      el?.setSelectionRange(np, np)
    })
  }
  const agent = useCode((s) => s.agent)
  const setAgent = useCode((s) => s.setAgent)
  const model = useCode((s) => s.model)
  const setModel = useCode((s) => s.setModel)
  const send = useCode((s) => s.submit)
  const sendNow = useCode((s) => s.sendNow)
  const runCommand = useCode((s) => s.runCommand)
  const abort = useCode((s) => s.abort)
  const revertLast = useCode((s) => s.revertLast)
  const newSession = useCode((s) => s.newSession)
  const aiGate = useCodeAiGate()
  const compareArmed = useCompareArmed('code', directory ?? null)
  const variant = useCode((s) => s.variant)
  const entries = useCode((s) => (s.activeSessionID ? s.messages[s.activeSessionID] : undefined))
  const plusRef = useRef<HTMLButtonElement>(null)
  const [comparing, setComparing] = useState(false)
  const shownModel = aiGate.effective ?? aiGate.wanted
  const agentAction = useAgentAction(agent, setAgent)
  const folder = useCodeFolder()
  const compareAction = useCompareAction(() => setComparing(true))
  const usageAction = useUsageAction(entries ?? NO_ENTRIES, shownModel)
  const sendTitle =
    compareArmed.armed && !paused
      ? tg('compare.send', { count: compareArmed.count })
      : busy && !retrying
        ? t('code.composer.queueTitle', { mod: MOD })
        : t('code.composer.sendTitle', { mod: MOD })
  const serverCommands = useServerCommands(directory)

  const addFiles = (fileList: FileList | File[]): void => {
    const list = Array.from(fileList)
    if (mobile) {
      // Mismos límites que Chat (cantidad, tamaño por tipo y total); los textos se normalizan y siempre sale una URL `data:`.
      const { accepted, errors } = validatePhoneAttachments(
        list.map((f) => ({ name: f.name, type: f.type, size: f.size })),
        attachments.filter((a): a is FileAttachment => a.kind !== 'element')
      )
      setAttachError(errors.length ? errors.join(' ') : null)
      void Promise.all(accepted.map((i) => toChatAttachment(list[i]!)))
        .then((added) => setAttachments((a) => [...a, ...added]))
        .catch((err: unknown) => setAttachError(err instanceof Error ? err.message : String(err)))
      return
    }
    void Promise.all(list.map(toCodeAttachment))
      .then((added) => setAttachments((a) => [...a, ...added]))
      .catch((err: unknown) => setAttachError(err instanceof Error ? err.message : String(err)))
  }

  const trigger = useMemo(() => {
    if (locked) return null
    const t = findTrigger(text, caret)
    if (paused && t?.kind === '/') return null
    return t && t.start !== dismissed ? t : null
  }, [text, caret, dismissed, locked, paused])
  const { files, loading: filesLoading } = useFileSearch(directory, trigger?.kind === '@' ? trigger.query : null)

  // Enfoca el composer al cambiar de sesión.
  useEffect(() => {
    if (!mobile) ref.current?.focus()
  }, [activeSessionID, mobile])

  // Bandeja del navegador integrado: "Añadir al chat" y "elemento elegido" insertan texto (y la
  // imagen, si la hay) igual que un adjunto pegado/arrastrado.
  useEffect(() => {
    if (!directory || locked) return
    return subscribeComposerInbox(directory, ({ text, attachment, element }) => {
      // El elemento elegido es un chip (no se vuelca al texto): quien escribe añade su petición.
      if (text) setText((t) => (t.trim() ? `${t}\n${text}` : text))
      if (attachment) setAttachments((a) => [...a, attachment])
      if (element) setAttachments((a) => addElementAttachment(a, element))
      requestAnimationFrame(() => {
        const el = ref.current
        if (!el) return
        el.focus()
        const end = el.value.length
        el.setSelectionRange(end, end)
        setCaret(end)
      })
    })
  }, [directory, setText, setAttachments, locked])

  useAutosizeTextarea(ref, text, { max: 260, deps: [locked] })
  const fileAtts = useMemo(() => attachments.filter((a): a is FileAttachment => a.kind !== 'element'), [attachments])
  const elementAtts = useMemo(() => attachments.filter((a): a is ElementAttachment => isElementAttachment(a)), [attachments])

  const clear = (): void => {
    setAttachError(null)
    setText('')
    setCaret(0)
    setMentions([])
    setAttachments([])
  }

  /** Lo que había en la caja al enviar. `sessions`: las conversaciones que ya existían, para reconocer la que cree este envío. */
  const snapshot = () => ({ text, mentions, attachments, output: termOut, sessions: useCode.getState().sessions })
  /**
   * El envío no salió: el mensaje vuelve ENTERO a la caja de su conversación, o ENTERO a «sin enviar» si en ella ya hay otra cosa (texto,
   * menciones, adjuntos o salida de terminal). Nunca se mezclan ni se pisan. `command`: era un comando `/…`.
   */
  const restore = (d: ReturnType<typeof snapshot>, command = false): void => {
    // Enviar desde una sesión nueva la crea ANTES de saber si el motor acepta el mensaje: si el compositor ya la mira, el texto vuelve
    // ahí. Si la persona abrió otra conversación, vuelve a la de origen y nunca a la que tiene delante.
    const now = draftKeyRef.current
    const base = `code:${directory ?? ''}:`
    const created = !activeSessionID && now.startsWith(base) && now !== draftKey && !(now.slice(base.length) in d.sessions)
    const key = created ? now : draftKey
    const terminal = usePendingTerminalOutput.getState()
    const busyBox =
      !!getDraft(key, '').trim() ||
      getDraft<string[]>(`${key}:mentions`, NO_MENTIONS).length > 0 ||
      getDraft<Attachment[]>(`${key}:att`, NO_ATTACHMENTS).length > 0 ||
      (!!directory && !!terminal.byDir[directory])
    if (busyBox) {
      const whole = d.output ? (d.text.trim() ? `${d.text.trim()}\n\n${d.output.text}` : d.output.text) : d.text.trim()
      useCode.getState().holdUnsent(created ? now.slice(base.length) : activeSessionID, directory, {
        text: whole,
        files: d.mentions.filter((m) => d.text.includes(`@${m}`)),
        attachments: d.attachments,
        ...(command ? { command: true as const } : {})
      })
      return
    }
    setDraft(key, d.text)
    setDraft(`${key}:mentions`, d.mentions)
    setDraft(`${key}:att`, d.attachments)
    if (d.output && directory) terminal.setPending(directory, d.output)
  }

  const localCommands: MenuItem[] = useMemo(
    () => [
      {
        id: 'plan',
        label: '/plan',
        hint: t('code.cmd.plan'),
        icon: <ListChecks size={14} />,
        run: () => setAgent('plan')
      },
      { id: 'build', label: '/build', hint: t('code.cmd.build'), icon: <Hammer size={14} />, run: () => setAgent('build') },
      {
        id: t('code.cmd.undoName'),
        label: `/${t('code.cmd.undoName')}`,
        hint: t('code.cmd.undo'),
        icon: <Undo2 size={14} />,
        run: () => void revertLast()
      },
      {
        id: t('code.cmd.newName'),
        label: `/${t('code.cmd.newName')}`,
        hint: t('code.cmd.new'),
        icon: <MessageSquarePlus size={14} />,
        run: () => void newSession()
      }
    ],
    [setAgent, revertLast, newSession, t]
  )

  const items: MenuItem[] = useMemo(() => {
    if (!trigger) return []
    const q = trigger.query.toLowerCase()
    if (trigger.kind === '/') {
      const local = localCommands.filter((c) => c.id.startsWith(q))
      const remote = serverCommands
        .filter((c) => c.name.toLowerCase().includes(q) && !localCommands.some((l) => l.id === c.name))
        .slice(0, 12)
        .map<MenuItem>((c) => ({
          id: `srv:${c.name}`,
          label: `/${c.name}`,
          hint: c.description ?? (c.source === 'mcp' ? 'MCP' : c.source === 'skill' ? 'Skill' : tg('code.cmd.command')),
          icon: <Slash size={14} />,
          insert: `/${c.name} `
        }))
      return [...local, ...remote]
    }
    return files.map<MenuItem>((f) => ({ id: `f:${f}`, label: f, icon: <File size={14} />, insert: `@${f} ` }))
  }, [trigger, localCommands, serverCommands, files])

  useEffect(() => setMenuIndex(0), [trigger?.kind, trigger?.query])

  const menuOpen = focused && !!trigger && (items.length > 0 || (trigger.kind === '@' && filesLoading))

  const choose = (item: MenuItem): void => {
    if (!trigger) return
    if (item.run) {
      item.run()
      clear()
      return
    }
    const insert = item.insert ?? ''
    const next = text.slice(0, trigger.start) + insert + text.slice(trigger.end)
    const pos = trigger.start + insert.length
    setText(next)
    setCaret(pos)
    if (item.id.startsWith('f:')) setMentions((m) => [...m, item.id.slice(2)])
    requestAnimationFrame(() => {
      const el = ref.current
      if (el) {
        el.focus()
        el.setSelectionRange(pos, pos)
      }
    })
  }

  const pausedCommand = paused && /^\/[^/\s]+(?:\s|$)/.test(text.trimStart())

  /** `force`: ⌘/Ctrl+Enter → interrumpe lo que esté en curso y envía de inmediato (salta la cola). */
  const submit = (force = false): void => {
    const t = text.trim()
    if ((!t && attachments.length === 0 && !termOut) || disabled || locked) return
    // Al pausar solo se permite la vía normal de envío, que conserva el borrador si falla la reanudación.
    if (paused && (force || pausedCommand)) return
    // Comandos locales escritos a mano.
    const local = /^\/(\S+)$/.exec(t)
    const lc = !busy && !paused && local && localCommands.find((c) => c.id === local[1])
    if (lc) {
      lc.run?.()
      clear()
      return
    }
    // El modelo de un paso no debe sustituir la elección de la conversación ni su esfuerzo.
    const eff = aiGate.effective
    if (!aiGate.roleModel && eff && (!model || model.providerID !== eff.providerID || model.modelID !== eff.modelID)) setModel(eff, false)
    const cmd = /^\/(\S+)\s*([\s\S]*)$/.exec(t)
    const command = !busy && !paused && cmd && serverCommands.find((c) => c.name === cmd[1])
    if (command && cmd) {
      clear()
      const draft = snapshot()
      void runCommand(command.name, cmd[2], command, activeSessionID).then((ok) => {
        if (!ok) restore(draft, true)
      })
      return
    }
    // «Comparar modelos…» armado: el envío se hace cargo la comparación (diálogo previo); el borrador se limpia al arrancar.
    if (
      !paused &&
      !/^\/\S/.test(t) &&
      maybeInterceptSubmit(t, {
        mode: 'code',
        directory: directory ?? null,
        attachments,
        // Comparar no tiene agente Planear. No hereda los permisos de ejecución durante un plan.
        permissionMode: agent === 'plan' ? 'manual' : useCode.getState().permissionMode,
        freeOnly: shownModel.freeOnly,
        onStarted: clear
      })
    ) {
      return
    }
    const used = mentions.filter((m) => text.includes(`@${m}`))
    const atts = attachments
    const outgoing = termOut ? (t ? `${t}\n\n${termOut.text}` : termOut.text) : t
    if (termOut && directory && !paused) clearTermOut(directory)
    const draft = snapshot()
    if (!paused) clear()
    // Al enviar se apaga el modo «Seleccionar elemento» (si seguía activo en el navegador de este proyecto).
    if (directory) stopPicking({ kind: 'code', directory })
    // H3: el borrador se limpia al instante, pero si el motor no acepta el envío se restaura (salvo que ya se haya escrito algo nuevo).
    const settle = (ok: boolean): void => {
      if (paused) {
        if (!ok) return
        setText((cur) => (cur === text ? '' : cur))
        setMentions((cur) => (cur === mentions ? [] : cur))
        setAttachments((cur) => (cur === atts ? [] : cur))
        if (termOut && directory && usePendingTerminalOutput.getState().byDir[directory] === termOut) clearTermOut(directory)
        return
      }
      if (!ok) restore(draft)
    }
    if (force) {
      void conClic(() => sendNow(outgoing, used, atts, activeSessionID), 'code')().then(settle, () => settle(false))
      return
    }
    void conClic(() => send(outgoing, used, atts, activeSessionID), 'code')().then(settle, () => settle(false))
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (isImeComposing(e)) return
    if (menuOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setMenuIndex((i) => (items.length ? (i + 1) % items.length : 0))
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setMenuIndex((i) => (items.length ? (i - 1 + items.length) % items.length : 0))
        return
      }
      if ((e.key === 'Enter' && !e.metaKey && !e.ctrlKey) || (e.key === 'Tab' && !e.shiftKey)) {
        const item = items[menuIndex]
        if (item) {
          e.preventDefault()
          choose(item)
          return
        }
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setDismissed(trigger?.start ?? null)
        return
      }
    }
    // En el celular Enter es salto de línea: se envía con el botón.
    if (mobile) return
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      submit(true)
      return
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      submit(false)
      return
    }
    // Esc (detener) y Shift+Tab (Plan/Build) son acciones configurables: las resuelve `keybindings/dispatch.ts`.
  }

  const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>): void => {
    // Mismo tipo que su botón de adjuntar (imágenes). Vía estándar + respaldo de escritorio: ver lib/paste-attachments.
    handlePaste(e, {
      scope: 'images',
      addFiles,
      fallback: !mobile,
      onErrors: (msgs) => setAttachError(msgs.join(' '))
    })
  }

  const onDrop = (e: React.DragEvent<HTMLDivElement>): void => {
    e.preventDefault()
    setDragOver(false)
    if (e.dataTransfer.files.length > 0) addFiles(e.dataTransfer.files)
  }

  /** Celular: tocar un botón de la barra no debe quitarle el foco al campo (si no, la barra cambia de sitio y se pierde el toque). */
  const keepFocus = (e: React.MouseEvent): void => e.preventDefault()

  const syncCaret = (): void => {
    const el = ref.current
    if (el) setCaret(el.selectionStart ?? el.value.length)
  }

  const width = mobile ? 'mx-auto w-full max-w-3xl px-3' : COMPOSER_WIDTH
  if (locked) return <div className={width}>{notice}</div>
  const plusActions: ComposerAction[] = mobile
    ? []
    : [
        {
          id: 'attach',
          label: t('code.composer.attach'),
          icon: <Paperclip size={15} aria-hidden />,
          run: () => fileInputRef.current?.click()
        },
        { id: 'mention', label: t('code.composer.mention'), icon: <AtSign size={15} aria-hidden />, shortcut: '@', run: insertMention },
        agentAction,
        ...[folderAction(folder), compareAction, usageAction].filter((a) => a !== null)
      ]
  const cannotSend = (!text.trim() && attachments.length === 0 && !termOut) || disabled || pausedCommand

  return (
    <div data-effort-scope="" className={mobile ? 'pb-2' : 'pb-4'}>
      {mobile && <MobileCodeBackgroundJobs />}
      <CodeHelpersBoard />
      {!paused && <QueueList sessionID={activeSessionID ?? newQueueKey(directory)} />}
      <div
        className={width}
        onDragOver={(e) => {
          e.preventDefault()
          setDragOver(true)
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
      >
        {notice}
        <div className="relative">
          {dragOver && (
            <div className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center rounded-[20px] border-2 border-dashed border-accent bg-accent-soft/80 text-sm font-medium text-accent">
              {t('code.composer.drop')}
            </div>
          )}
          {menuOpen && trigger && (
            <div className="absolute right-0 bottom-full left-0 z-30 mb-2 overflow-hidden rounded-xl border border-border bg-elevated shadow-xl">
              <div className="flex items-center gap-1.5 border-b border-border px-3 py-1.5 text-[11px] desk:text-meta font-medium tracking-wide text-subtle uppercase">
                {trigger.kind === '/' ? (
                  <>
                    <Slash size={11} /> {t('code.composer.commands')}
                  </>
                ) : (
                  <>
                    <AtSign size={11} /> {t('code.composer.files')}
                    {filesLoading && <Loader2 size={11} className="ml-1 animate-spin" />}
                  </>
                )}
                {!mobile && (
                  <span className="ml-auto flex items-center gap-1 normal-case">
                    <Kbd>↑↓</Kbd> <Kbd>↵</Kbd> <Kbd>{'esc'}</Kbd>
                  </span>
                )}
              </div>
              <div
                role="listbox"
                id="code-composer-menu"
                aria-label={trigger.kind === '/' ? t('code.composer.commands') : t('code.composer.files')}
                className={`overflow-y-auto py-1 ${mobile ? 'max-h-[45dvh]' : 'max-h-64'}`}
              >
                {items.length === 0 && <div className="px-3 py-2 text-sm text-subtle">{t('code.composer.searching')}</div>}
                {items.map((item, i) => {
                  const { dir, name } = item.id.startsWith('f:') ? splitPath(item.label) : { dir: '', name: item.label }
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="option"
                      id={`code-composer-opt-${i}`}
                      aria-selected={i === menuIndex}
                      onMouseEnter={() => setMenuIndex(i)}
                      onMouseDown={(e) => {
                        e.preventDefault()
                        choose(item)
                      }}
                      className={`flex w-full items-center gap-2.5 px-3 text-left text-sm ${mobile ? 'min-h-12 py-2' : 'py-1.5'} ${i === menuIndex ? 'bg-hover text-fg' : 'text-muted'}`}
                    >
                      <span className={i === menuIndex ? 'text-accent' : 'text-subtle'}>{item.icon}</span>
                      <span className={`shrink-0 ${item.id.startsWith('f:') ? 'font-mono text-[13px]' : 'font-medium'} text-fg`}>
                        {name}
                      </span>
                      {dir && <span className="min-w-0 truncate font-mono text-xs text-subtle">{dir}</span>}
                      {item.hint && <span className="min-w-0 truncate text-xs text-subtle">{item.hint}</span>}
                    </button>
                  )
                })}
              </div>
            </div>
          )}
          <div
            data-composer-box={mobile ? undefined : ''}
            className={
              mobile
                ? 'rounded-[24px] border border-border bg-elevated shadow-sm transition focus-within:border-border-strong focus-within:shadow-md'
                : ''
            }
          >
            {!mobile && (
              <ComposerContext>
                <ProjectChip folder={folder} />
                <CompareControls
                  mode="code"
                  directory={directory}
                  current={shownModel}
                  variant={sameModel(shownModel, model ?? shownModel) ? variant : null}
                  open={comparing}
                  onClose={() => setComparing(false)}
                  anchor={plusRef}
                />
              </ComposerContext>
            )}
            {termOut && (
              <TerminalOutputPill
                item={termOut}
                className={`px-4 ${mobile ? 'pt-5' : 'pt-3'}`}
                onRemove={() => {
                  if (directory) clearTermOut(directory)
                  ref.current?.focus()
                }}
              />
            )}
            <ElementChipRow
              elements={elementAtts}
              className={`px-4 ${mobile ? 'pt-5' : 'pt-3'}`}
              onRemove={(id) => {
                setAttachments((cur) => cur.filter((x) => x.id !== id))
                ref.current?.focus()
              }}
              onInclude={(id, include: ElementInclude) =>
                setAttachments((cur) => cur.map((x) => (x.id === id && isElementAttachment(x) ? { ...x, include } : x)))
              }
            />
            {fileAtts.length > 0 && (
              <div className={`flex flex-wrap gap-2 px-4 ${mobile ? 'pt-5' : 'pt-3'}`}>
                {fileAtts.map((a) => (
                  <span
                    key={a.id}
                    className={`group/att relative flex shrink-0 items-center justify-center rounded-lg border border-border bg-bg ${!mobile && /\.pptx$/i.test(a.name) ? 'min-h-14 max-w-full gap-2 px-3 py-2 pr-6' : mobile ? 'h-16 w-16' : 'h-14 w-14 overflow-hidden'}`}
                  >
                    {!a.reference && a.mime.startsWith('image/') ? (
                      <img src={a.url} alt={a.name} className={`h-full w-full object-cover ${mobile ? 'rounded-lg' : ''}`} />
                    ) : (
                      <FileImage size={18} className="text-subtle" />
                    )}
                    {!mobile && /\.pptx$/i.test(a.name) && /^data:[^,]*;base64,/.test(a.url) && (
                      <span className="min-w-0">
                        <span className="block truncate text-xs text-fg">{a.name}</span>
                        <PptxFileActions
                          source={{ kind: 'attachment', name: a.name, base64: a.url.slice(a.url.indexOf(',') + 1) }}
                          compact
                        />
                      </span>
                    )}
                    <button
                      type="button"
                      title={t('code.composer.removeAttachment', { name: a.name })}
                      aria-label={t('code.composer.removeAttachment', { name: a.name })}
                      onClick={() => setAttachments((cur) => cur.filter((x) => x.id !== a.id))}
                      className={
                        mobile
                          ? 'absolute -top-3.5 -right-3.5 flex h-11 w-11 items-center justify-center'
                          : 'absolute top-0.5 right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-fg/70 text-bg opacity-0 transition group-hover/att:opacity-100 focus-visible:opacity-100'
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
                  </span>
                ))}
              </div>
            )}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              {...(mobile ? { accept: 'image/*,application/pdf,text/*' } : {})}
              className="hidden"
              onChange={(e) => {
                if (e.target.files) addFiles(e.target.files)
                e.target.value = ''
              }}
            />
            {mobile && (
              <input
                ref={cameraInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                data-testid="code-camera-input"
                onChange={(e) => {
                  if (e.target.files) addFiles(e.target.files)
                  e.target.value = ''
                }}
              />
            )}
            <textarea
              ref={ref}
              data-code-composer=""
              data-kb-composer=""
              role="combobox"
              aria-haspopup="listbox"
              aria-autocomplete="list"
              aria-expanded={!!(menuOpen && trigger)}
              aria-controls={menuOpen && trigger ? 'code-composer-menu' : undefined}
              aria-activedescendant={menuOpen && trigger && items.length > 0 ? `code-composer-opt-${menuIndex}` : undefined}
              aria-label={t('code.composer.aria')}
              value={text}
              onChange={(e) => {
                setText(e.target.value)
                setCaret(e.target.selectionStart ?? e.target.value.length)
                setDismissed(null)
              }}
              onSelect={syncCaret}
              onKeyUp={(e) => (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') && syncCaret()}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
              onBlur={() => setFocused(false)}
              onFocus={() => setFocused(true)}
              rows={1}
              disabled={disabled}
              placeholder={
                aiGate.gate.blocked
                  ? t(aiGate.unavailable ? 'chat.placeholder.modelUnavailable' : 'code.composer.noAi')
                  : mobile || narrowBox
                    ? agent === 'plan'
                      ? t('code.m.placeholderPlan')
                      : t('code.m.placeholderBuild')
                    : agent === 'plan'
                      ? t('code.composer.placeholderPlan')
                      : t('code.composer.placeholderBuild')
              }
              className={
                mobile
                  ? 'block max-h-64 w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-[15px] leading-relaxed outline-none placeholder:text-subtle'
                  : `${COMPOSER_TEXT} max-h-64 placeholder:text-subtle`
              }
            />
            {mobile ? (
              <>
                {attachError && (
                  <div role="alert" className="mx-3 mb-1 rounded-lg bg-danger/10 px-3 py-2 text-[13px] text-danger">
                    {attachError}
                  </div>
                )}
                <div className="flex items-center gap-1 px-1.5 pb-1">
                  <button
                    type="button"
                    onMouseDown={keepFocus}
                    aria-label={t('code.composer.attach')}
                    title={t('code.composer.attach')}
                    onClick={() => setAttachSheet(true)}
                    className="flex h-9 w-9 items-center justify-center rounded-full text-muted active:bg-hover"
                  >
                    <Paperclip size={20} />
                  </button>
                  <button
                    type="button"
                    onMouseDown={keepFocus}
                    aria-label={t('code.composer.mention')}
                    title={t('code.composer.mention')}
                    onClick={insertMention}
                    className="flex h-9 w-9 items-center justify-center rounded-full text-muted active:bg-hover"
                  >
                    <AtSign size={20} />
                  </button>
                  <VoiceDictationButton onText={insertDictated} size={20} className="h-9 w-9 rounded-full" />
                  <span className="ml-auto" />
                  {busy && (
                    <button
                      type="button"
                      onMouseDown={keepFocus}
                      onClick={() => void abort(activeSessionID)}
                      aria-label={t('code.toolbar.stop')}
                      title={t('code.toolbar.stop')}
                      className="flex h-9 w-9 items-center justify-center rounded-full bg-fg text-bg active:opacity-80"
                    >
                      <Square size={14} fill="currentColor" />
                    </button>
                  )}
                  <button
                    type="button"
                    onMouseDown={keepFocus}
                    onClick={() => submit(false)}
                    disabled={cannotSend}
                    aria-label={busy && !retrying ? t('code.m.queue') : t('code.m.send')}
                    title={busy && !retrying ? t('code.m.queue') : t('code.m.send')}
                    className="flex h-9 w-9 items-center justify-center rounded-full bg-accent text-accent-fg disabled:opacity-30 active:opacity-90"
                  >
                    {busy ? <Send size={17} /> : <ArrowUp size={20} />}
                  </button>
                </div>
                {!focused && (
                  <div className="flex items-center gap-1 overflow-x-auto border-t border-border px-1.5 py-1">
                    <button
                      type="button"
                      onClick={() => setAgent(agent === 'plan' ? 'build' : 'plan')}
                      aria-label={t('code.m.toggleAgent')}
                      title={t('code.m.toggleAgent')}
                      className={`flex h-11 shrink-0 items-center gap-1.5 rounded-xl px-3 text-[13px] font-medium ${agent === 'plan' ? 'bg-accent-soft text-accent' : 'text-muted active:bg-hover'}`}
                    >
                      {agent === 'plan' ? <ListChecks size={15} /> : <Hammer size={15} />}
                      {t(agent === 'plan' ? 'code.agent.plan' : 'code.agent.build')}
                    </button>
                    <PermissionChip />
                    <span className="ml-auto" />
                    <ModelControls />
                  </div>
                )}
              </>
            ) : (
              <ComposerBar
                start={
                  <>
                    <ComposerPlus
                      anchor={plusRef}
                      onOpen={() => setComparing(false)}
                      actions={plusActions}
                      hints={
                        <>
                          <span>
                            <Kbd>/</Kbd> {t('code.composer.hintCommands')}
                          </span>
                          <span>
                            <Kbd>@</Kbd> {t('code.composer.hintFiles')}
                          </span>
                          <span>
                            <Kbd>{isWindowsPlatform() ? 'Shift+Enter' : '⇧↵'}</Kbd> {t('code.composer.hintNewline')}
                          </span>
                        </>
                      }
                    />
                    <PermissionChip />
                    {agent === 'plan' && <AgentChip agent={agent} onChange={setAgent} />}
                  </>
                }
                model={<ModelControls />}
                end={
                  <>
                    <VoiceDictationButton onText={insertDictated} size={16} className="size-7 shrink-0 justify-center" />
                    <ComposerSend
                      stop={
                        busy
                          ? {
                              label: t('code.composer.stop'),
                              title: shells > 0 ? tg('engine.stop.bg', { count: shells }) : undefined,
                              onClick: () => void abort(activeSessionID)
                            }
                          : undefined
                      }
                      // Trabajando y sin nada escrito solo queda detener; con algo escrito, la flecha lo pone en cola.
                      send={busy && cannotSend ? undefined : { label: sendTitle, disabled: cannotSend, onClick: () => submit(false) }}
                    />
                  </>
                }
              />
            )}
          </div>
        </div>
      </div>
      {mobile && (
        <Sheet open={attachSheet} onClose={() => setAttachSheet(false)} title={t('code.m.attach.title')} size="half">
          <SheetAction
            icon={<Camera size={20} />}
            label={t('code.m.attach.camera')}
            onClick={() => {
              setAttachSheet(false)
              cameraInputRef.current?.click()
            }}
          />
          <SheetAction
            icon={<Paperclip size={20} />}
            label={t('code.m.attach.file')}
            onClick={() => {
              setAttachSheet(false)
              fileInputRef.current?.click()
            }}
          />
          <p className="px-4 py-3 text-xs text-subtle">{t('code.m.attach.limits')}</p>
        </Sheet>
      )}
      {!mobile && attachError && (
        <p role="alert" className="mx-auto mt-2 max-w-3xl px-6 text-center text-meta text-danger">
          {attachError}
        </p>
      )}
    </div>
  )
}

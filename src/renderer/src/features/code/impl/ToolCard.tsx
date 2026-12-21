import { helperAgentLabel } from './child-sessions'
/**
 * Llamadas a herramientas del agente, en formato compacto:
 *  - pasos consecutivos se agrupan (`StepGroup`) con un resumen ("Leyó 3 archivos · Editó 1…"),
 *  - las ediciones se muestran como chip de archivo con +/- que se expande al diff,
 *  - bash muestra el comando y su salida plegable.
 */
import { createContext, memo, useContext, useMemo, useState, type ReactNode } from 'react'
import type { ToolPart } from '@opencode-ai/sdk/v2/client'
import { t, type MsgKey } from '@shared/i18n'
import { splitPath } from '../../../lib/paths'
import { friendlyToolError, isPlanGateText, isRejectedText, subagentBlockKind } from '../../../lib/plan-gate'
import { useLocale, useT } from '../../../lib/i18n'
import { isRemoteSurface } from '../../../lib/platform'
import { m } from '../../../app/mobile/m'
import {
  AlertCircle,
  Bot,
  Check,
  ChevronRight,
  Circle,
  CircleDot,
  Code,
  FilePen,
  FilePlus,
  FileSearch,
  FileText,
  FolderSearch,
  Globe,
  ListTodo,
  Loader2,
  RotateCw,
  Search,
  SquareTerminal,
  Wrench,
  XCircle
} from 'lucide-react'
import { parseTodos } from '../../../lib/conversation/parts'
import { DiffView, diffStats, makePatch } from './DiffView'
import { ADD_TEXT, DEL_TEXT } from './ui'

function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' ? v : undefined
}

/** Texto de metadatos del motor (no confiable): solo cadena, sin saltos de línea y con tope. */
function metaText(v: unknown): string {
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 200) : ''
}

/**
 * Búsqueda diferida de herramientas: el motor marca `mcp_call` con `metadata.lazunoxMcp = { tool, server }`, donde `tool` es el
 * nombre real (`servidor_herramienta`). Sin metadatos (versión de motor anterior o llamada rota) se usa lo que dijo el modelo.
 */
export function realMcpCall(meta: unknown, input: Record<string, unknown>): { tool: string; server: string } {
  const lz = meta && typeof meta === 'object' ? (meta as { lazunoxMcp?: unknown }).lazunoxMcp : undefined
  const o = lz && typeof lz === 'object' ? (lz as Record<string, unknown>) : {}
  return { tool: metaText(o.tool) || metaText(input.tool), server: metaText(o.server) }
}

/** Ruta relativa al proyecto si cae dentro. */
export function relPath(p: string, root: string | null): string {
  if (!p) return ''
  if (root && p.startsWith(root)) {
    const r = p.slice(root.length).replace(/^[/\\]/, '')
    return r || '.'
  }
  return p
}

interface TodoItem {
  content: string
  status: string
  priority?: string
}

export function TodoList({ todos }: { todos: TodoItem[] }): React.JSX.Element {
  return (
    <ul className="space-y-1 text-[13px]">
      {todos.map((t, i) => (
        <li key={i} className="flex items-start gap-2">
          {t.status === 'completed' ? (
            <Check size={14} className="mt-0.5 shrink-0 text-accent" />
          ) : t.status === 'in_progress' ? (
            <CircleDot size={14} className="mt-0.5 shrink-0 animate-pulse text-accent" />
          ) : t.status === 'cancelled' ? (
            <XCircle size={14} className="mt-0.5 shrink-0 text-subtle" />
          ) : (
            <Circle size={14} className="mt-0.5 shrink-0 text-subtle" />
          )}
          <span
            className={
              t.status === 'completed' || t.status === 'cancelled'
                ? 'text-muted line-through decoration-subtle'
                : t.status === 'in_progress'
                  ? 'font-medium text-fg'
                  : 'text-fg'
            }
          >
            {t.content}
          </span>
        </li>
      ))}
    </ul>
  )
}

function Output({ text, max = 'max-h-72' }: { text: string; max?: string }): React.JSX.Element | null {
  if (!text) return null
  const cap = isRemoteSurface() ? 'max-h-[40dvh]' : max
  return <pre className={`${cap} overflow-auto bg-code px-3 py-2 font-mono text-xs whitespace-pre-wrap break-all text-fg`}>{text}</pre>
}

// ---------------------------------------------------------------------------
// Clasificación
// ---------------------------------------------------------------------------

import { toolKind, summarizeSteps, type ToolKind } from '@shared/conversation-work'
import { isBackgroundShell } from '@shared/engine-notes'
export { toolKind, summarizeSteps, type ToolKind }

function plural(n: number, key: MsgKey): string {
  return t(key, { count: n })
}

// ---------------------------------------------------------------------------
// Filas
// ---------------------------------------------------------------------------

type Status = ToolPart['state']['status']

/** Ids de pasos con error que la IA corrigió volviendo a llamar a la misma herramienta (`lib/conversation/recovered.ts`). */
export const RecoveredErrorsContext = createContext<ReadonlySet<string>>(new Set())
/** Dentro de la fila de ESE paso: ¿es un error corregido? (Lo fija `ToolRow`; `Row` y `StatusMark` solo lo leen.) */
const RecoveredRowContext = createContext(false)

function StatusMark({ status }: { status: Status }): React.JSX.Element | null {
  const recovered = useContext(RecoveredRowContext)
  if (status === 'completed') return null
  if (status === 'error' && recovered)
    return (
      <span data-testid="tool-recovered" title={t('toolRecuperado.title')} className="inline-flex">
        <RotateCw size={13} aria-hidden className="text-subtle" />
        <span className="sr-only">{t('toolRecuperado.title')}</span>
      </span>
    )
  if (status === 'error') return <AlertCircle size={13} className="text-danger" />
  return <Loader2 size={13} className="animate-spin text-muted desk:text-accent" />
}

interface RowProps {
  icon: ReactNode
  verb: string
  detail?: ReactNode
  extra?: ReactNode
  status: Status
  /** Abierto por defecto (se puede sobrescribir haciendo clic). */
  autoOpen?: boolean
  children?: ReactNode
}

function Row({ icon, verb, detail, extra, status, autoOpen = false, children }: RowProps): React.JSX.Element {
  const [userOpen, setUserOpen] = useState<boolean | null>(null)
  const open = userOpen ?? autoOpen
  const expandable = !!children
  const mobile = isRemoteSurface()
  const recovered = useContext(RecoveredRowContext)
  return (
    <div {...m('meta')} className="text-[13px]">
      <button
        type="button"
        onClick={() => expandable && setUserOpen(!open)}
        aria-expanded={expandable ? open : undefined}
        className={`group/row flex w-full min-w-0 items-center gap-2 desk:min-h-7 ${mobile ? 'min-h-11 rounded-lg px-1.5 py-2 active:bg-hover' : 'rounded-md px-1.5 py-1'} text-left text-muted ${expandable ? 'hover:bg-hover hover:text-fg' : 'cursor-default'}`}
      >
        <span className={`shrink-0 ${status === 'error' && !recovered ? 'text-danger' : 'text-subtle group-hover/row:text-muted'}`}>
          {icon}
        </span>
        <span className="shrink-0 text-fg/90 desk:font-medium">{verb}</span>
        {detail && <span className="min-w-0 truncate">{detail}</span>}
        <span className="ml-auto flex shrink-0 items-center gap-2 pl-2">
          {extra}
          <StatusMark status={status} />
          {expandable && (
            <ChevronRight
              size={13}
              className={`text-subtle transition-transform ${open ? 'rotate-90' : mobile ? '' : 'opacity-0 group-hover/row:opacity-100'} desk:group-focus-visible/row:opacity-100`}
            />
          )}
        </span>
      </button>
      {open && children && (
        <div className={`mt-1 mb-1.5 ${mobile ? 'ml-0' : 'ml-6'} overflow-hidden rounded-lg border border-border bg-elevated desk:bg-code`}>
          {children}
        </div>
      )}
    </div>
  )
}

export function DiffStats({ additions, deletions }: { additions: number; deletions: number }): React.JSX.Element | null {
  if (!additions && !deletions) return null
  return (
    <span className="font-mono text-[11px] desk:text-meta tabular-nums">
      <span className={ADD_TEXT}>+{additions}</span> <span className={DEL_TEXT}>-{deletions}</span>
    </span>
  )
}

function editInfo(part: ToolPart, root: string | null): { file: string; patch: string; exists: boolean } {
  const { state } = part
  const input = state.input ?? {}
  const meta = ('metadata' in state && state.metadata) || {}
  const tool = part.tool
  const file = relPath(str(input.filePath) || str(input.path), root) || ('title' in state ? (state.title ?? '') : '')
  let patch = str(meta.diff)
  if (!patch && tool === 'edit' && (str(input.oldString) || str(input.newString))) {
    patch = makePatch(file, str(input.oldString), str(input.newString))
  }
  if (!patch && tool === 'write' && str(input.content)) patch = makePatch(file, '', str(input.content))
  if (!patch && (tool === 'patch' || tool === 'apply_patch')) patch = str(input.patchText) || str(input.patch)
  // El motor marca `metadata.exists` cuando `write` sobrescribe un archivo que ya estaba.
  return { file, patch, exists: meta.exists === true }
}

/** Chip de archivo editado con +/- que se expande al diff. */
export function EditChip({ part, root }: { part: ToolPart; root: string | null }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const t = useT()
  const info = useMemo(() => editInfo(part, root), [part, root])
  const { file, exists } = info
  // Negada (regla deny), rechazada o fallida: no se hizo nada, nunca «Editó».
  const rejected = part.state.status === 'error'
  // Lo que no se aplicó no enseña un diff (+/−) como si hubiera cambiado el archivo: solo el motivo.
  const patch = rejected ? '' : info.patch
  // Mientras espera tu permiso (o se aplica) aún no cambió nada: «Quiere editar»; «Editó» solo cuando ya se aplicó (U5).
  const waiting = part.state.status === 'pending' || part.state.status === 'running'
  const label = rejected
    ? t('code.tool.notDone')
    : waiting
      ? t(part.tool === 'write' && !exists ? 'code.tool.wantsCreate' : 'code.tool.wantsEdit')
      : part.tool === 'write'
        ? t('code.tool.created')
        : t('code.tool.edited')
  const stats = useMemo(() => (patch ? diffStats(patch) : { additions: 0, deletions: 0 }), [patch])
  const { dir, name } = splitPath(file)
  const status = part.state.status
  const error = status === 'error' ? friendlyToolError(part.state.error, true) : ''
  const Icon = part.tool === 'write' ? FilePlus : FilePen
  const mobile = isRemoteSurface()
  return (
    <div {...m('meta')} className="text-[13px]">
      <div className={`flex items-center gap-2 px-1.5 ${mobile ? 'min-h-11 py-1' : 'py-1'}`}>
        <Icon size={14} className={status === 'error' ? 'shrink-0 text-danger' : 'shrink-0 text-subtle'} />
        <span className="shrink-0 text-fg/90">{label}</span>
        {file && (
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            disabled={!patch && !error}
            aria-expanded={open}
            title={file}
            className={`flex min-w-0 items-center gap-2 rounded-md border px-2 ${mobile ? 'py-1.5 active:bg-hover' : 'py-0.5'} transition ${open ? 'border-border-strong bg-hover' : 'border-border bg-elevated hover:border-border-strong hover:bg-hover'} disabled:cursor-default`}
          >
            <span className="min-w-0 truncate font-mono text-xs">
              <span className="text-fg">{name || file}</span>
              {dir && <span className="ml-1.5 text-subtle">{dir}</span>}
            </span>
            <DiffStats {...stats} />
            {(patch || error) && (
              <ChevronRight size={12} className={`shrink-0 text-subtle transition-transform ${open ? 'rotate-90' : ''}`} />
            )}
          </button>
        )}
        <span className="ml-auto shrink-0">
          <StatusMark status={status} />
        </span>
      </div>
      {open && (
        <div className={`mt-1 mb-1.5 ${mobile ? 'ml-0' : 'ml-6'} overflow-hidden rounded-lg border border-border bg-elevated`}>
          {patch && <DiffView patch={patch} path={file} hideFileHeaders className={mobile ? 'max-h-[50dvh]' : 'max-h-96'} />}
          {error && <div className="px-3 py-2 font-mono text-xs whitespace-pre-wrap text-danger">{error}</div>}
        </div>
      )}
    </div>
  )
}

interface InnerCall {
  tool: string
  status: string
  input: string
}

/** Entrada de una llamada interna en una línea: lo más reconocible (comando, ruta, URL, búsqueda) o el JSON compacto, recortado. */
export function summarizeCallInput(input: unknown): string {
  if (input == null) return ''
  if (typeof input === 'string') return input.replace(/\s+/g, ' ').trim().slice(0, 120)
  if (typeof input !== 'object') return String(input)
  const o = input as Record<string, unknown>
  for (const k of ['command', 'filePath', 'path', 'url', 'query', 'pattern', 'description']) {
    if (typeof o[k] === 'string' && o[k]) return (o[k] as string).replace(/\s+/g, ' ').trim().slice(0, 120)
  }
  let json = ''
  try {
    json = JSON.stringify(o) ?? ''
  } catch {
    json = ''
  }
  return json === '{}' ? '' : json.length > 120 ? `${json.slice(0, 117)}...` : json
}

/** Las llamadas que hizo el código del modo código (`metadata.toolCalls`), ya normalizadas; lo que no tiene forma se descarta. */
export function innerCalls(meta: unknown): InnerCall[] {
  const raw = meta && typeof meta === 'object' ? (meta as { toolCalls?: unknown }).toolCalls : undefined
  if (!Array.isArray(raw)) return []
  const out: InnerCall[] = []
  for (const c of raw) {
    if (!c || typeof c !== 'object') continue
    const o = c as Record<string, unknown>
    if (typeof o.tool !== 'string' || !o.tool) continue
    out.push({ tool: o.tool, status: str(o.status) || 'pending', input: summarizeCallInput(o.input) })
  }
  return out
}

const CALL_STATUS_KEY: Record<string, MsgKey> = {
  running: 'code.tool.execute.running',
  completed: 'code.tool.execute.completed',
  error: 'code.tool.execute.error',
  pending: 'code.tool.execute.pending'
}

/** Tarjeta del modo código: el código que escribió el agente llama a otras herramientas; cada llamada pide permiso por su cuenta. */
function ExecuteRow({ part, errorBlock, output }: { part: ToolPart; errorBlock: ReactNode; output: string }): React.JSX.Element {
  const t = useT()
  const state = part.state
  const meta = ('metadata' in state && state.metadata) || {}
  const calls = innerCalls(meta)
  const running = state.status === 'running' || state.status === 'pending'
  return (
    <Row
      icon={<Code size={14} />}
      verb={t('code.tool.execute')}
      detail={<span className="text-xs">{t('code.tool.execute.calls', { count: calls.length })}</span>}
      status={state.status}
      autoOpen={running}
    >
      <p className="px-3 pt-2 text-xs text-muted">{t('code.tool.execute.perm')}</p>
      {calls.length === 0 ? (
        <p className="px-3 py-2 text-xs text-subtle">{t('code.tool.execute.empty')}</p>
      ) : (
        <ul aria-label={t('code.tool.execute.list')} className="flex flex-col gap-1 px-3 py-2 text-xs">
          {calls.map((c, i) => (
            <li key={i} className="flex items-baseline gap-2">
              <span className="shrink-0 font-mono text-fg">{c.tool}</span>
              <span className={`shrink-0 ${c.status === 'error' ? 'text-danger' : 'text-muted'}`}>
                {t(CALL_STATUS_KEY[c.status] ?? 'code.tool.execute.pending')}
              </span>
              {c.input && (
                <span className="min-w-0 truncate font-mono text-subtle" title={c.input}>
                  {c.input}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {errorBlock}
      {output && <Output text={output} max="max-h-60" />}
    </Row>
  )
}

// Memoizada (F7-B44): `part` conserva su referencia en el store mientras no cambia.
export const ToolRow = memo(function ToolRow({ part, root }: { part: ToolPart; root: string | null }): React.JSX.Element {
  const recovered = useContext(RecoveredErrorsContext).has(part.id)
  return (
    <RecoveredRowContext.Provider value={recovered && part.state.status === 'error'}>
      <ToolRowBody part={part} root={root} />
    </RecoveredRowContext.Provider>
  )
})

function ToolRowBody({ part, root }: { part: ToolPart; root: string | null }): React.JSX.Element {
  const t = useT()
  const { state } = part
  const input = state.input ?? {}
  const meta = ('metadata' in state && state.metadata) || {}
  const output = state.status === 'completed' ? state.output : ''
  const error = state.status === 'error' ? friendlyToolError(state.error, true) : ''
  const gated = state.status === 'error' && isPlanGateText(state.error)
  const errorBlock = error ? (
    <div className={`px-3 py-2 text-xs whitespace-pre-wrap ${gated ? 'text-muted' : 'font-mono text-danger'}`}>{error}</div>
  ) : null
  const running = state.status === 'running' || state.status === 'pending'
  const tool = part.tool
  const kind = toolKind(tool)

  // Modo código (herramienta `execute`): lista legible de las llamadas internas.
  if (tool === 'execute') return <ExecuteRow part={part} errorBlock={errorBlock} output={output} />

  switch (kind) {
    case 'edit':
      return <EditChip part={part} root={root} />
    case 'bash': {
      const command = str(input.command)
      const live = str(meta.output) || output
      const exit = num(meta.exit)
      const desc = str(input.description)
      return (
        <Row
          icon={<SquareTerminal size={14} />}
          verb={
            running
              ? t('code.tool.running')
              : state.status === 'error' && isRejectedText(state.error)
                ? t('code.tool.notRun')
                : t('code.tool.ran')
          }
          detail={
            <span className="rounded bg-code px-1.5 py-0.5 font-mono text-xs text-fg" title={desc || command}>
              {command.split('\n')[0]}
            </span>
          }
          status={state.status}
          autoOpen={running && !!live}
          extra={
            isBackgroundShell(part) ? (
              <span
                data-testid="shell-background"
                title={t('engine.bg.title')}
                className="rounded bg-accent/10 px-1.5 text-[11px] desk:text-meta font-medium text-accent"
              >
                {t('engine.bg.running')}
              </span>
            ) : exit !== undefined && exit !== 0 ? (
              <span className="rounded bg-danger/10 px-1.5 text-[11px] desk:text-meta font-medium text-danger">
                {'exit '}
                {exit}
              </span>
            ) : desc ? (
              <span className="hidden max-w-56 truncate text-xs text-subtle md:inline">{desc}</span>
            ) : null
          }
        >
          <pre className="bg-code px-3 pt-2 font-mono text-xs whitespace-pre-wrap text-muted">
            <span className="text-accent select-none">$ </span>
            {command}
          </pre>
          <Output text={live} />
          {errorBlock}
        </Row>
      )
    }
    case 'read': {
      const file = relPath(str(input.filePath), root)
      const offset = num(input.offset)
      const limit = num(input.limit)
      return (
        <Row
          icon={<FileText size={14} />}
          verb={running ? t('code.tool.reading') : t('code.tool.read')}
          detail={
            <span className="font-mono text-xs">
              {file}
              {offset !== undefined && (
                <span className="text-subtle">
                  {' '}
                  {t('code.tool.fromLine', { offset })}
                  {limit ? t('code.tool.lines', { limit }) : ''}
                </span>
              )}
            </span>
          }
          status={state.status}
        >
          {error ? errorBlock : output ? <Output text={output} max="max-h-60" /> : null}
        </Row>
      )
    }
    case 'search': {
      const pattern = str(input.pattern) || str(input.query)
      const where = relPath(str(input.path), root)
      const count = num(meta.matches) ?? num(meta.count)
      const verb =
        tool === 'grep' || tool === 'codesearch'
          ? t('code.tool.searched')
          : tool === 'glob'
            ? t('code.tool.searchedFiles')
            : t('code.tool.listed')
      return (
        <Row
          icon={tool === 'grep' || tool === 'codesearch' ? <FileSearch size={14} /> : <FolderSearch size={14} />}
          verb={verb}
          detail={
            <span className="font-mono text-xs">
              {pattern || where}
              {pattern && where && where !== '.' && <span className="text-subtle"> {t('code.tool.inPath', { where })}</span>}
              {str(input.include) && <span className="text-subtle"> ({str(input.include)})</span>}
            </span>
          }
          extra={count !== undefined ? <span className="text-xs text-subtle">{plural(count, 'code.n.result')}</span> : null}
          status={state.status}
        >
          {error ? errorBlock : output ? <Output text={output} max="max-h-60" /> : null}
        </Row>
      )
    }
    case 'todo': {
      const fromInput = parseTodos(input.todos) ?? []
      const todos = fromInput.length ? fromInput : (parseTodos(meta.todos) ?? [])
      const done = todos.filter((todo) => todo.status === 'completed').length
      return (
        <Row
          icon={<ListTodo size={14} />}
          verb={t('code.tool.todoUpdated')}
          detail={
            todos.length ? (
              <span className="text-xs text-subtle">{t('code.tool.todosDone', { done, total: todos.length })}</span>
            ) : undefined
          }
          status={state.status}
        >
          {todos.length > 0 ? (
            <div className="px-3 py-2">
              <TodoList todos={todos} />
            </div>
          ) : (
            errorBlock
          )}
        </Row>
      )
    }
    case 'web':
      return (
        <Row
          icon={<Globe size={14} />}
          verb={tool === 'webfetch' ? t('code.tool.opened') : t('code.tool.searchedWeb')}
          detail={<span className="font-mono text-xs">{str(input.url) || str(input.query)}</span>}
          status={state.status}
        >
          {error ? errorBlock : output ? <Output text={output} max="max-h-60" /> : null}
        </Row>
      )
    case 'task':
      return (
        <Row
          icon={<Bot size={14} />}
          verb={helperAgentLabel(str(input.subagent_type), t)}
          detail={<span className="text-xs">{str(input.description)}</span>}
          status={state.status}
        >
          {str(input.prompt) && <div className="px-3 py-2 text-xs whitespace-pre-wrap text-muted">{str(input.prompt)}</div>}
          {error ? (
            <>
              {subagentBlockKind(state.status === 'error' ? state.error : '') && (
                <div className="px-3 py-2 text-xs whitespace-pre-wrap text-fg/90">
                  {t(`code.tool.subagentBlocked.${subagentBlockKind(state.status === 'error' ? state.error : '')}` as MsgKey)}
                </div>
              )}
              {errorBlock}
            </>
          ) : (
            <Output text={output} max="max-h-60" />
          )}
        </Row>
      )
    default: {
      if (tool === 'question' || tool === 'browser_new_page') {
        const question = tool === 'question'
        return (
          <Row
            icon={question ? <CircleDot size={14} /> : <Globe size={14} />}
            verb={t(question ? (running ? 'code.tool.asking' : 'code.tool.asked') : 'code.tool.browserPage')}
            detail={question ? undefined : str(input.url)}
            status={state.status}
          >
            {question ? (
              Array.isArray(input.questions) &&
              input.questions.map((q, i) => (
                <div key={i} className="px-3 py-2 text-xs">
                  {str(q?.question)}
                </div>
              ))
            ) : (
              <Output text={output} />
            )}
            {errorBlock}
          </Row>
        )
      }
      // Búsqueda diferida de herramientas de conectores (`tool_search` busca, `mcp_call` ejecuta la herramienta real).
      if (tool === 'tool_search') {
        const query = str(input.query)
        return (
          <Row
            icon={<Search size={14} />}
            verb={running ? t('code.tool.toolSearchRunning') : t('code.tool.toolSearch')}
            detail={query ? <span className="text-xs">{query}</span> : undefined}
            status={state.status}
          >
            <Output text={output} />
            {errorBlock}
          </Row>
        )
      }
      if (tool === 'mcp_call') {
        const real = realMcpCall(meta, input)
        const args = input.arguments
        return (
          <Row
            icon={<Wrench size={14} />}
            verb={real.tool || tool}
            detail={real.server ? <span className="text-xs">{t('code.tool.mcpCallServer', { server: real.server })}</span> : undefined}
            status={state.status}
          >
            <pre
              aria-label={t('code.tool.mcpCallArgs')}
              className={`${isRemoteSurface() ? 'max-h-[40dvh]' : 'max-h-48'} overflow-auto px-3 py-2 font-mono text-xs whitespace-pre-wrap text-muted`}
            >
              {JSON.stringify(args ?? {}, null, 2)}
            </pre>
            <Output text={output} />
            {errorBlock}
          </Row>
        )
      }
      const title = ('title' in state && state.title) || str(input.description) || str(input.filePath) || str(input.path)
      // Herramientas propias del motor: nombre en llano en vez del identificador técnico.
      const friendly =
        (tool === 'shell_wait' && input.terminate === true) || tool === 'bgshell_stop'
          ? t(state.status === 'completed' ? 'code.tool.stopShell' : 'code.tool.stoppingShell')
          : tool === 'shell_wait'
            ? t('code.tool.waitShell')
            : tool === 'bgshell_start'
              ? t('code.tool.backgroundStart')
              : tool === 'execute_wait'
                ? t('code.tool.waitScript')
                : tool
      return (
        <Row
          icon={<Wrench size={14} />}
          verb={friendly}
          detail={title ? <span className="text-xs">{title}</span> : undefined}
          status={state.status}
        >
          <pre
            className={`${isRemoteSurface() ? 'max-h-[40dvh]' : 'max-h-48'} overflow-auto px-3 py-2 font-mono text-xs whitespace-pre-wrap text-muted`}
          >
            {JSON.stringify(input, null, 2)}
          </pre>
          <Output text={output} />
          {errorBlock}
        </Row>
      )
    }
  }
}

// ---------------------------------------------------------------------------
// Grupo de pasos
// ---------------------------------------------------------------------------

interface StepGroupProps {
  parts: ToolPart[]
  root: string | null
  /** El grupo es lo último que está haciendo el agente ahora mismo. */
  live: boolean
  /** Hay algún permiso pendiente ligado a estas llamadas (fuerza abierto). */
  hasPending: boolean
  /** Contenido a mostrar después de una llamada concreta (p. ej. su tarjeta de permiso). */
  after?: (part: ToolPart) => ReactNode
  /** Modo de lectura «Detallado»: el grupo sale siempre expandido. */
  forceOpen?: boolean
}

export function StepGroup({ parts, root, live, hasPending, after, forceOpen }: StepGroupProps): React.JSX.Element {
  const [userOpen, setUserOpen] = useState<boolean | null>(null)
  const locale = useLocale()
  // `locale` fuerza recalcular el resumen (texto traducido) al cambiar de idioma.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const summary = useMemo(() => summarizeSteps(parts), [parts, locale])
  const anyRunning = parts.some((p) => p.state.status === 'running' || p.state.status === 'pending')
  const errors = parts.filter((p) => p.state.status === 'error').length
  const edits = parts.filter((p) => toolKind(p.tool) === 'edit')
  const collapsible = parts.length >= 3
  const open = !collapsible || hasPending || !!forceOpen || (userOpen ?? live)

  const rows = (list: ToolPart[]): React.JSX.Element[] =>
    list.map((p) => (
      <div key={p.id}>
        <ToolRow part={p} root={root} />
        {after?.(p)}
      </div>
    ))

  if (!collapsible) return <div className="-mx-1.5 flex flex-col">{rows(parts)}</div>

  return (
    <div className="-mx-1.5">
      <button
        type="button"
        onClick={() => setUserOpen(!open)}
        aria-expanded={open}
        {...m('meta')}
        className={`group/steps flex w-full items-center gap-2 rounded-md px-1.5 ${isRemoteSurface() ? 'min-h-11 py-2 active:bg-hover' : 'py-1'} text-left text-[13px] text-muted hover:bg-hover hover:text-fg`}
      >
        {anyRunning ? (
          <Loader2 size={14} className="shrink-0 animate-spin text-accent" />
        ) : (
          <ChevronRight size={14} className={`shrink-0 text-subtle transition-transform ${open ? 'rotate-90' : ''}`} />
        )}
        <span className="shrink-0 font-medium text-fg/90">{plural(parts.length, 'code.n.step')}</span>
        <span className="min-w-0 truncate">{summary}</span>
        {errors > 0 && (
          <span className="ml-auto shrink-0 rounded bg-danger/10 px-1.5 text-[11px] desk:text-meta font-medium text-danger">
            {plural(errors, 'code.n.error')}
          </span>
        )}
      </button>
      {open ? (
        <div className="ml-[13px] border-l border-border pl-2">{rows(parts)}</div>
      ) : (
        edits.length > 0 && (
          <div className="ml-[13px] border-l border-border pl-2">
            {edits.map((p) => (
              <EditChip key={p.id} part={p} root={root} />
            ))}
          </div>
        )
      )}
    </div>
  )
}

/** Avance de una tarea en curso, calculado SOLO del turno actual (desde el último mensaje del usuario): qué hace el agente, el plan y los contadores reales. */
import type { Todo, ToolPart } from '@opencode-ai/sdk/v2/client'
import type { MessageEntry } from '../../../lib/session-reducer'
import { planTurnStart, todoResult } from '../../../lib/conversation/parts'
import { plainBash } from './plain-bash'
import { stepKind } from './tool-look'

/** Qué está haciendo el agente ahora, en palabras de la tarjeta (null = ninguna herramienta en curso). */
export type WorkActivity = 'read' | 'write' | 'verify' | 'web' | 'other'
/** Fases sin plan: se derivan de lo que ya se ejecutó, nunca de un porcentaje. */
export type WorkPhase = 'gather' | 'create' | 'review'

export interface WorkStep {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
}

export interface WorkProgress {
  /** Herramienta que corre ahora mismo (null = el agente está pensando). */
  tool: ToolPart | null
  /** Pasos del plan completados y total (total 0 = no hay plan en pasos). */
  done: number
  total: number
  /** Cuándo empezó este turno (ms; null si no se sabe). */
  startedAt: number | null
  /** Pasos del plan del turno (sin los cancelados) e índice del que está en curso (-1 = ninguno). */
  steps: WorkStep[]
  currentIdx: number
  /** Avance parcial del paso en curso (0 a MAX_PARTIAL): solo herramientas completadas desde el último plan. */
  partial: number
  /** Acciones (herramientas, sin contar el plan) del turno. */
  toolCount: number
  activity: WorkActivity | null
  /** Archivo o nombre asociado a la actividad (vacío si no se sabe). */
  target: string
  phase: WorkPhase
}

/** Tope del avance parcial de un paso: solo el modelo lo completa de verdad al marcarlo «completed». */
export const MAX_PARTIAL = 0.8

/** Entradas del turno actual: desde el último mensaje del usuario (si no hay ninguno, todas). */
export function turnEntries(entries: MessageEntry[]): MessageEntry[] {
  const start = planTurnStart(entries)
  return start > 0 ? entries.slice(start) : entries
}

/** El evento del servidor solo prevalece sobre el plan que ya se veía cuando llegó. */
export interface TodoUpdate {
  userID: string
  /** El motor identificó el pedido. El respaldo de sesión no puede trasladarlo a otro. */
  scoped: boolean
  after: string | undefined
  todos: Todo[]
}

function latestPlan(turn: MessageEntry[]) {
  for (let i = turn.length - 1; i >= 0; i--) {
    const parts = turn[i]!.parts
    for (let j = parts.length - 1; j >= 0; j--) {
      const p = parts[j]!
      if (p.type !== 'tool' || p.tool !== 'todowrite') continue
      const todos = todoResult(p.state)
      if (todos) return { id: p.id, todos }
    }
  }
  return null
}

export function todoUpdate(entries: MessageEntry[], todos: Todo[], scoped = false): TodoUpdate | undefined {
  const turn = turnEntries(entries)
  const user = turn[0]?.info
  if (user?.role !== 'user') return
  return { userID: user.id, scoped, after: latestPlan(turn)?.id, todos }
}

/** null permite recurrir al respaldo antiguo. [] oculta una lista retirada o de otro pedido conocido. */
export function turnTodos(entries: MessageEntry[], update?: TodoUpdate, saved: Todo[] | null = null): Todo[] | null {
  const turn = turnEntries(entries)
  const plan = latestPlan(turn)
  if (update && turn[0]?.info.id === update.userID && update.after === plan?.id) return update.todos
  if (plan) return plan.todos
  if (update?.scoped && turn[0]?.info.role === 'user' && turn[0].info.id !== update.userID) return []
  // En frío el respaldo solo conoce la sesión. Si el único plan del historial era de otro pedido, no lo trasladamos.
  if (saved?.length && turn.length < entries.length && latestPlan(entries)) return []
  return saved
}

/** Curva decreciente: cada herramienta aporta menos que la anterior y nunca pasa del tope. */
export function partialProgress(completedTools: number): number {
  return MAX_PARTIAL * (1 - Math.exp(-Math.max(0, completedTools) / 4))
}

const str = (input: Record<string, unknown>, ...keys: string[]): string => {
  for (const k of keys) {
    const v = input[k]
    if (typeof v === 'string' && v) return v
  }
  return ''
}
const base = (p: string): string => p.split(/[\\/]/).filter(Boolean).pop() ?? ''
const DOC_RE = /([\w.-]+\.(?:xlsx|docx|pptx|pdf|csv|md|txt|html))/gi

/** Actividad de una herramienta: leer / escribir / verificar / web / otra. */
export function toolActivity(p: ToolPart): { activity: WorkActivity; target: string } {
  const input = p.state.input ?? {}
  const kind = stepKind(p.tool)
  if (kind === 'web') return { activity: 'web', target: '' }
  if (kind === 'read') return { activity: 'read', target: base(str(input, 'filePath', 'path')) }
  if (kind === 'create') return { activity: 'write', target: base(str(input, 'filePath', 'path')) }
  if (kind === 'terminal') {
    const cmd = str(input, 'command')
    const id = plainBash(cmd)
    if (id === 'check' || id === 'render') return { activity: 'verify', target: '' }
    if (id === 'excel' || id === 'word' || id === 'ppt' || id === 'pdf') {
      const found = cmd.match(DOC_RE)
      return { activity: 'write', target: found ? (found[found.length - 1] ?? '') : '' }
    }
    if (id === 'look') return { activity: 'read', target: '' }
  }
  return { activity: 'other', target: '' }
}

export function workProgress(allEntries: MessageEntry[], update?: TodoUpdate): WorkProgress {
  const entries = turnEntries(allEntries)
  let tool: ToolPart | null = null
  const steps: WorkStep[] = (turnTodos(entries, update) ?? [])
    .filter((t) => t.status !== 'cancelled')
    .map((t) => ({ content: t.content, status: t.status === 'completed' || t.status === 'in_progress' ? t.status : 'pending' }))
  let startedAt: number | null = null
  let toolCount = 0
  let sinceTodo = 0
  let wrote = false
  let verified = false
  for (const e of entries) {
    if (startedAt === null && e.info.role === 'user') startedAt = e.info.time.created
    for (const p of e.parts) {
      if (p.type !== 'tool') continue
      if (p.tool === 'todowrite') {
        if (p.state.status === 'completed') sinceTodo = 0
        continue
      }
      toolCount++
      const running = p.state.status === 'running' || p.state.status === 'pending'
      if (running) tool = p
      else if (p.state.status === 'completed') sinceTodo++
      const a = toolActivity(p).activity
      if (a === 'write') wrote = true
      else if (wrote && (a === 'verify' || a === 'read')) verified = true
    }
  }
  const done = steps.filter((s) => s.status === 'completed').length
  const currentIdx = steps.findIndex((s) => s.status === 'in_progress')
  const act = tool ? toolActivity(tool) : null
  return {
    tool,
    done,
    total: steps.length,
    startedAt,
    steps,
    currentIdx,
    partial: currentIdx >= 0 ? partialProgress(sinceTodo) : 0,
    toolCount,
    activity: act ? (act.activity === 'read' && wrote ? 'verify' : act.activity) : null,
    target: act && !(act.activity === 'read' && wrote) ? act.target : '',
    phase: verified ? 'review' : wrote ? 'create' : 'gather'
  }
}

/** «1:05» / «0:08» para el reloj del turno. */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

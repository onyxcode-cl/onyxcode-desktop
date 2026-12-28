/** Descripciones y respuestas compartidas por las tarjetas de permisos de escritorio y del celular. */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { PermissionRequest } from '@opencode-ai/sdk/v2/client'
import { FileEdit, FolderInput, Globe, PlugZap, Repeat, ShieldAlert, Terminal, Trash2, type LucideIcon } from 'lucide-react'
import { permissionCommandPolicy } from '@shared/auto-review'
import { t } from '@shared/i18n'
import { needsDeleteGrant } from '@shared/tasks-delete-command'
import { useT } from '../../../lib/i18n'
import { errorMessage } from '../../../lib/opencode'
import { isRemoteSurface } from '../../../lib/platform'
import type { MessageEntry } from '../../../lib/session-reducer'
import { useSessions } from '../../../stores/sessions'
import { replyPermission, replyPermissionAlways } from './actions'
import { cw } from '../bridge'
import { computerToolInfo, computerToolKind } from './computer-tools'
import { metadataJson, parseMcpPermission, showAlways } from './conversation-logic'
import { sdkDir } from './conn-paths'
import { useTaskSubagentOfRequest } from './subagent-of-request'
import { useTasks } from './store'
import { knownTaskRoot } from './permission-cycle'
import { baseName, rememberablePatterns, stripGlob } from './util'

type Reply = 'once' | 'always' | 'reject'

interface Described {
  icon: LucideIcon
  title: string
  /** Qué hará exactamente (frase, redactada por nosotros, no por el modelo). */
  effect: string
  /** Detalle literal (comando, ruta, URL…) tal como lo ejecutará el agente. Se muestra primero. */
  detail: string
  /** Descripción libre generada por el modelo (p. ej. el "description" de un comando bash). No verificada. */
  aiDescription?: string
  /** Diferencia (diff unificado) que producirá una edición: se muestra con colores en lugar de texto plano. */
  diff?: string
  /** Ruta del archivo que se edita (resaltado de sintaxis del diff). */
  file?: string
  /** Bloques literales adicionales (etiqueta + texto), p. ej. los patrones de una herramienta MCP. */
  sections?: Array<{ label: string; text: string }>
  /** `folder`: otra carpeta (tarjeta propia, sin botones rápidos). */
  kind?: 'folder'
  danger: boolean
}

function meta(p: PermissionRequest, ...keys: string[]): string {
  for (const key of keys) {
    const v = p.metadata[key]
    if (typeof v === 'string' && v) return v
  }
  return ''
}

/** Los argumentos de la herramienta que dispara la petición. El motor pide permiso de una herramienta MCP con `metadata: {}`, así que se leen de la propia llamada en la conversación (`tool.callID`). */
export function toolInputOf(request: PermissionRequest, entries: MessageEntry[] | undefined): Record<string, unknown> | null {
  const callID = request.tool?.callID
  if (!callID || !entries) return null
  for (let i = entries.length - 1; i >= 0; i--) {
    for (const part of entries[i].parts) {
      const p = part as { type?: string; callID?: string; state?: { input?: unknown } }
      if (p.type === 'tool' && p.callID === callID) {
        const input = p.state?.input
        return input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : null
      }
    }
  }
  return null
}

export function useToolInput(request: PermissionRequest): Record<string, unknown> | null {
  const entries = useSessions((s) => s.messages[request.sessionID])
  return useMemo(() => toolInputOf(request, entries), [request, entries])
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

const DELETE_RE = /(^|[;&|]\s*)(rm|rmdir|unlink|trash|srm)\b|\s-delete\b/

/** Traduce la solicitud de permiso a lenguaje claro. */
export function describePermission(
  p: PermissionRequest,
  mcpServers: string[] = [],
  showPath: (path: string) => string = (x) => x,
  input: Record<string, unknown> | null = null
): Described {
  const patterns = p.patterns.join(', ')
  switch (p.permission) {
    case 'bash': {
      const cmd = meta(p, 'command') || patterns
      const desc = meta(p, 'description')
      if (DELETE_RE.test(cmd)) {
        return {
          icon: Trash2,
          title: t('tasksComputer.perm.deleteTitle'),
          effect: t('tasksComputer.perm.deleteEffect'),
          detail: cmd,
          aiDescription: desc || undefined,
          danger: true
        }
      }
      return {
        icon: Terminal,
        title: t('tasksComputer.perm.bashTitle'),
        effect: t('tasksComputer.perm.bashEffect'),
        detail: cmd,
        aiDescription: desc || undefined,
        danger: false
      }
    }
    case 'edit': {
      const file = meta(p, 'filepath', 'filePath', 'path') || patterns
      return {
        icon: FileEdit,
        title: file ? t('tasksComputer.perm.editTitle', { file: baseName(file) }) : t('tasksComputer.perm.editTitleNone'),
        effect: t('tasksComputer.perm.editEffect'),
        detail: showPath(file),
        diff: meta(p, 'diff') || undefined,
        file: file || undefined,
        danger: false
      }
    }
    case 'external_directory': {
      const dir = meta(p, 'parentDir', 'filepath', 'filePath', 'path')
      // W3: sin metadatos, los patrones son globs del sandbox (`/win/c/…/*`): el `/*` impide traducirlos, así que se quita ANTES de mostrar
      // (en Windows sale `C:\…`, no la ruta interna de WSL). Solo para mostrar; no autoriza nada.
      const fromPatterns = p.patterns
        .map((x) => showPath(stripGlob(x)))
        .filter(Boolean)
        .join(', ')
      const detail = dir ? showPath(dir) : fromPatterns || p.patterns.join(', ') || '/'
      return {
        icon: FolderInput,
        title: t('tasksComputer.perm.folderTitle'),
        effect: t('tasksComputer.perm.folderEffect'),
        detail,
        kind: 'folder',
        danger: true
      }
    }
    case 'webfetch':
    case 'websearch':
      return {
        icon: Globe,
        title: t('tasksComputer.perm.webTitle'),
        effect: t('tasksComputer.perm.webEffect'),
        detail: meta(p, 'url', 'query') || patterns,
        danger: false
      }
    case 'equipo_ejecutar': {
      // Nivel 2: un comando que corre en el equipo, FUERA del aislamiento. Se muestra completo y nunca ofrece «siempre» (`danger`).
      const cmd = str(input?.comando) || meta(p, 'comando') || patterns
      return {
        icon: Terminal,
        title: t('tasksComputer.perm.hostTitle'),
        effect: t('tasksComputer.perm.hostEffect'),
        detail: cmd,
        aiDescription: str(input?.motivo) || meta(p, 'motivo') || undefined,
        danger: true
      }
    }
    case 'equipo_detener':
      return {
        icon: Terminal,
        title: t('tasksComputer.perm.hostStopTitle'),
        effect: t('tasksComputer.perm.hostStopEffect'),
        detail: (typeof input?.pid === 'number' ? String(input.pid) : '') || meta(p, 'pid') || patterns,
        danger: false
      }
    case 'doom_loop':
      return {
        icon: Repeat,
        title: t('tasksComputer.perm.loopTitle'),
        effect: t('tasksComputer.perm.loopEffect'),
        detail: patterns,
        danger: false
      }
    default: {
      const kind = computerToolKind(p.permission)
      if (kind) {
        return {
          icon: computerToolInfo(kind).icon,
          title: t('tasksComputer.perm.macTitle', { action: computerToolInfo(kind).label.toLowerCase() }),
          effect: t('tasksComputer.perm.macEffect'),
          detail: patterns,
          danger: true
        }
      }
      const mcp = parseMcpPermission(p.permission, mcpServers)
      if (mcp) {
        const json = input && Object.keys(input).length > 0 ? JSON.stringify(input, null, 2) : metadataJson(p.metadata)
        return {
          icon: PlugZap,
          title: t('tasksComputer.perm.mcpTitle', { tool: mcp.tool, server: mcp.server }),
          effect: t('tasksComputer.perm.mcpEffect'),
          detail: json || patterns,
          sections: json && patterns ? [{ label: t('tasksComputer.perm.patterns'), text: p.patterns.join('\n') }] : undefined,
          danger: false
        }
      }
      return {
        icon: ShieldAlert,
        title: t('tasksComputer.perm.genericTitle', { permission: p.permission }),
        effect: t('tasksComputer.perm.genericEffect'),
        detail: patterns || JSON.stringify(p.metadata),
        danger: false
      }
    }
  }
}

/** Título de la solicitud; si la pide un ayudante (subagente) lo dice: «Ayudante «X»: …». */
export function useRequestTitle(request: PermissionRequest, title: string): string {
  const t = useT()
  const sub = useTaskSubagentOfRequest(request.sessionID)
  if (!sub.child) return title
  const label = sub.name ? t('tasks.perm.subagentTitle', { name: sub.name, title }) : t('tasks.perm.subagentTitleAnon', { title })
  return sub.model ? `${label} · ${t('helpers.model', { model: sub.model })}` : label
}

/** Nombres de los conectores MCP del usuario (una sola consulta): sirven para separar «servidor_herramienta». */
let mcpNamesPromise: Promise<string[]> | null = null
export function useMcpServers(): string[] {
  const [names, setNames] = useState<string[]>([])
  useEffect(() => {
    let alive = true
    mcpNamesPromise ??= cw('tasks:mcp:list')
      .then((l) => l.map((m) => m.name))
      .catch(() => {
        mcpNamesPromise = null
        return []
      })
    void mcpNamesPromise.then((n) => alive && setNames(n))
    return () => {
      alive = false
    }
  }, [])
  return names
}

export function useReply(request: PermissionRequest): {
  busy: boolean
  error: string | null
  answer: (r: Reply) => void
  reject: (message: string) => void
} {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Doble envío: guardia SÍNCRONA (useState se actualiza en el siguiente render, llega tarde).
  const busyRef = useRef(false)
  const answer = (reply: Reply, message?: string): void => {
    if (busyRef.current) return
    if (isRemoteSurface()) {
      // La sesión o conexión pudo cambiar desde que se dibujó la tarjeta o la barra rápida.
      const { client, conn, permissions, folder } = useTasks.getState()
      if (!client || !conn || conn.folder !== folder || permissions[request.id] !== request) return
      if (reply !== 'reject' && !knownTaskRoot(request.sessionID, conn)) {
        setError(t('tasks.list.loading'))
        return
      }
    }
    busyRef.current = true
    setBusy(true)
    setError(null)
    // «Siempre» además guarda la regla en main para que valga al reabrir la carpeta.
    const call = reply === 'always' ? replyPermissionAlways(request) : replyPermission(request.id, reply, message)
    // Un cierre o una respuesta sin efecto también pueden resolver la promesa sin desmontar la tarjeta.
    void call
      .catch((err: unknown) => setError(errorMessage(err)))
      .finally(() => {
        busyRef.current = false
        setBusy(false)
      })
  }
  const reject = (message: string): void => answer('reject', message.trim() || undefined)
  return { busy, error, answer, reject }
}

export function usePermissionCommandPolicy(request: PermissionRequest): ReturnType<typeof permissionCommandPolicy> {
  const folder = useTasks((s) => s.folder)
  const input = useToolInput(request)
  return permissionCommandPolicy(request, folder ? sdkDir(folder) : undefined, input)
}

/** ¿Se ofrece «Siempre»? Oculto con la política `disableAlwaysAllow` o si nada de la petición se puede recordar. */
export function useCanAlways(request: PermissionRequest, danger: boolean): boolean {
  const disable = useTasks((s) => s.policy?.disableAlwaysAllow === true)
  // Un ayudante (subagente) nunca ofrece «Siempre»: la regla se guardaría para la carpeta y ampliaría lo que la persona permitió.
  const { child } = useTaskSubagentOfRequest(request.sessionID)
  // I5: el celular nunca ofrece «no volver a preguntar» (la política remota lo rechaza; lo decide la persona en el Mac).
  const policy = usePermissionCommandPolicy(request)
  if (isRemoteSurface() || child || policy.alwaysAsk) return false
  return showAlways({ danger, disableAlwaysAllow: disable, rememberableCount: rememberablePatterns(request).length })
}

export function alwaysHint(p: PermissionRequest): string {
  const list = rememberablePatterns(p)
  return list.length > 0 ? t('tasksComputer.perm.alwaysHint', { list: list.join(', ') }) : t('tasksComputer.perm.alwaysHintNone')
}

/** El permiso del motor no puede suplir el permiso de la carpeta. Mientras carga, tampoco se ofrece «una vez». */
export function useDeleteGrantCommand(request: PermissionRequest): string | null {
  const conn = useTasks((s) => s.conn)
  const allowed = useTasks((s) => s.deleteGrant)
  const input = useToolInput(request)
  if (!conn || conn.fullAccess || allowed === true || request.permission !== 'bash') return null
  const command = meta(request, 'command') || str(input?.command) || request.patterns.join('\n')
  return needsDeleteGrant(command) ? command : null
}

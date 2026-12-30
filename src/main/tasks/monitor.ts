/**
 * Monitor de Tareas en main: fuente del estado "de fondo" de TODAS las carpetas.
 *
 * El renderer solo mantiene un stream SSE de la carpeta que mira, así que no sabe qué pasa en las
 * demás. El monitor sondea cada ~3 s cada servidor vivo (`session.status`, `permission.list`,
 * `question.list` + caché de `session.get` para `parentID` y título) y con eso:
 *  - emite `activity` (tareas raíz en curso o pendientes + servidores) cuando algo cambia;
 *  - notifica por tipo (terminó / pide permiso / pregunta / error) en servidores que el renderer
 *    NO está mirando;
 *  - avisa si hay trabajo en curso (mantener el Mac despierto);
 *  - marca `quietSince` en una tarea en curso que lleva `stallWarnMinutes` sin avance (texto nuevo o herramientas):
 *    SOLO informa para que la interfaz avise; no detiene ni cancela nada;
 *  - detiene servidores ociosos (dos sondeos seguidos sin nada en curso, sin estar mirados y tras
 *    `idleStopMinutes`) y hace hueco cuando se alcanza `maxServers` (nunca mata trabajo en curso);
 *  - auto-archiva tareas viejas (cada hora por servidor; nunca fijadas ni en curso/en espera).
 *
 * INDEPENDIENTE de Electron: todo lo externo entra por `MonitorDeps` (probado contra un servidor
 * HTTP falso). El servidor de OpenCode se consulta con `fetch` y `?directory=<carpeta>`.
 */
import type { TasksActivitySnapshot, TasksPrefs, TasksTaskActivity, TasksTaskActivityState, TasksTaskMeta } from '@shared/ipc-tasks'
// Solo el TIPO (se borra al compilar): el monitor sigue sin depender de Electron en tiempo de
// ejecución aunque `auto-approver.ts` sí lo haga.
import type { AutoServer } from './auto-approver'

/** Petición de `GET /permission` tal como la entrega OpenCode, ya validada mínimamente. */
export interface RawPerm {
  id: string
  sessionID: string
  permission: string
  patterns?: string[]
  metadata?: Record<string, unknown>
  tool?: { messageID: string; callID: string }
}

/** Servidor vivo tal como lo entrega `TasksManager.liveServers()`. */
export interface MonitorServer {
  folder: string
  /** Carpeta tal como la ve OpenCode (`?directory=`); ausente = la misma `folder` (macOS). En Windows es la ruta dentro de la distro. */
  directory?: string
  fullAccess: boolean
  baseUrl: string
  authorization: string
  startedAt: number
  lastStartCallAt: number
}

export type MonitorNotifyKind = 'done' | 'approval' | 'question' | 'error'

export interface MonitorNotifyEvent {
  kind: MonitorNotifyKind
  /** Sesión raíz de la tarea. */
  sessionId: string
  folder: string
  fullAccess: boolean
  title: string
}

/** Estado de la ventana principal: sin ventana, visible pero sin foco, o con foco. */
export type MonitorWindowState = 'none' | 'visible' | 'focused'

export interface MonitorDeps {
  servers: () => MonitorServer[]
  stop: (folder: string, fullAccess: boolean) => Promise<void>
  /** Exime del apagado por inactividad a un servidor en espera (no del límite de capacidad). */
  keepWarm?: (folder: string, fullAccess: boolean) => boolean
  prefs: { get(): TasksPrefs }
  tasks: { list(): TasksTaskMeta[] }
  /** Ya filtrada por `prefs.notify` y por "lo estás mirando". El ajuste global lo aplica quien la implementa. */
  notify: (ev: MonitorNotifyEvent) => void
  /** Se llama tras archivar una tarea (p.ej. revocar su plan aprobado). */
  onArchived?: (sessionId: string) => void
  /** Se llama una vez al confirmar el fin de una tarea raíz, antes del apagado por inactividad. */
  onTurnEnded?: (turn: { folder: string; fullAccess: boolean; sessionId: string; since: number }) => void | Promise<void>
  /** Recibe la instantánea cuando cambia. */
  onActivity?: (snap: TasksActivitySnapshot) => void
  /**
   * Lote C, Modo auto: recibe la lista CRUDA de `GET /permission` de cada servidor en cada sondeo
   * (antes de resolver raíces). Devuelve las peticiones resueltas sin intervención de la persona.
   */
  permissionEpoch?: () => number | undefined
  onPermissions?: (server: AutoServer, perms: RawPerm[], epoch?: number) => void | Promise<ReadonlySet<string>>

  /** true si hay alguna sesión en curso o pendiente en algún servidor (cambia → mantener despierto). */
  onBusyChange?: (anyBusy: boolean) => void
  /** Estado de la ventana (por defecto 'focused'). */
  windowState?: () => MonitorWindowState
  /** Normaliza rutas para comparar carpetas (p.ej. realpath). Por defecto quita `/` finales. */
  normalizeFolder?: (folder: string) => string
  now?: () => number
  pollMs?: number
  fetch?: typeof fetch
  requestTimeoutMs?: number
  log?: (...args: unknown[]) => void
}

interface SessionInfo {
  parentID?: string
  title: string
  fetchedAt: number
}

interface RootEntry {
  title: string
  state: TasksTaskActivityState
  since: number
  /** Sondeos seguidos en que la raíz no aparece (se da por terminada a los 2). */
  missing: number
  routine: boolean
  /** Huella del último mensaje de las sesiones en curso de esta raíz (cambia cuando hay avance). */
  sig: string
  /** Último momento en que cambió la huella (o el estado). */
  progressAt: number
}

interface ServerState {
  key: string
  folder: string
  /** Carpeta que entiende OpenCode (ver `MonitorServer.directory`). */
  directory: string
  fullAccess: boolean
  baseUrl: string
  authorization: string
  startedAt: number
  lastStartCallAt: number
  /** Ya hubo al menos un sondeo. */
  polled: boolean
  /** El último sondeo respondió completo y bien. */
  ok: boolean
  busy: number
  pending: number
  idleSince: number | null
  idlePolls: number
  roots: Map<string, RootEntry>
  notifiedPerms: Set<string>
  notifiedQuestions: Set<string>
  info: Map<string, SessionInfo>
  lastArchiveAt: number
  archiving: boolean
  stopping: boolean
  inflight: Promise<void> | null
}

const DEFAULT_POLL_MS = 3000
const DEFAULT_TIMEOUT_MS = 4000
const ROUTINE_PREFIX = '⏰ '
const TITLE_REFRESH_MS = 30_000
const INFO_CACHE_MAX = 600
const ARCHIVE_EVERY_MS = 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
const FINISH_AFTER_MISSES = 2
const IDLE_POLLS_TO_STOP = 2
const MAX_PARENT_DEPTH = 6

function serverKey(folder: string, fullAccess: boolean): string {
  return fullAccess ? `${folder}\u0000full` : folder
}

function sameServer(st: ServerState, live: MonitorServer): boolean {
  return (
    st.startedAt === live.startedAt &&
    st.baseUrl === live.baseUrl &&
    st.authorization === live.authorization &&
    st.directory === (live.directory ?? live.folder)
  )
}

interface ReqOk<T> {
  ok: true
  data: T
}
interface ReqFail {
  ok: false
  status: number
}

export class TasksMonitor {
  private readonly states = new Map<string, ServerState>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private running = false
  private viewing: { folder: string; fullAccess?: boolean } | null = null
  private lastSignature = ''
  private lastBusy: boolean | null = null
  private polling: Promise<void> | null = null
  private readonly background = new Set<Promise<void>>()

  constructor(private readonly deps: MonitorDeps) {}

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now()
  }

  private norm(folder: string): string {
    if (this.deps.normalizeFolder) {
      try {
        return this.deps.normalizeFolder(folder)
      } catch {
        // caer al valor por defecto
      }
    }
    return folder.length > 1 ? folder.replace(/\/+$/, '') : folder
  }

  // ───────────────────────────── ciclo de vida ─────────────────────────────

  start(): void {
    if (this.running) return
    this.running = true
    this.schedule()
  }

  stop(): void {
    this.running = false
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private schedule(): void {
    if (!this.running) return
    this.timer = setTimeout(() => {
      void this.poll()
        .catch((err) => this.deps.log?.('[monitor] sondeo:', err))
        .finally(() => this.schedule())
    }, this.deps.pollMs ?? DEFAULT_POLL_MS)
    this.timer.unref?.()
  }

  /** Espera a las tareas de fondo pendientes (archivado y avisos). Útil en pruebas y al apagar. */
  async settle(): Promise<void> {
    while (this.background.size > 0) await Promise.allSettled([...this.background])
  }

  // ───────────────────────────── consulta ─────────────────────────────

  /** La ventana avisa qué carpeta/modo está mirando (null = ninguna). */
  setViewing(folder: string | null, fullAccess?: boolean): void {
    this.viewing = folder ? { folder: this.norm(folder), fullAccess } : null
  }

  private isViewed(st: ServerState): boolean {
    const v = this.viewing
    if (!v) return false
    if ((this.deps.windowState?.() ?? 'focused') === 'none') return false
    if (v.fullAccess !== undefined && v.fullAccess !== st.fullAccess) return false
    return this.norm(st.folder) === v.folder
  }

  /** ¿Suprimir la notificación? Solo si lo miras Y la ventana tiene el foco. */
  private isWatchedNow(st: ServerState): boolean {
    return this.isViewed(st) && (this.deps.windowState?.() ?? 'focused') === 'focused'
  }

  /** Hay alguna sesión en curso, esperando permiso o pregunta en algún servidor vivo. */
  anyBusy(): boolean {
    for (const st of this.states.values()) if (st.busy > 0 || st.pending > 0) return true
    return false
  }

  /** Nº de tareas (raíces) en curso, esperando permiso o pregunta en todos los servidores vivos (diálogo de salir). */
  busyRootCount(): number {
    let n = 0
    for (const st of this.states.values()) {
      let roots = 0
      for (const r of st.roots.values()) if (r.missing === 0) roots++
      n += Math.max(roots, st.busy > 0 || st.pending > 0 ? 1 : 0)
    }
    return n
  }

  /** Hay trabajo (o algo pendiente) en algún servidor de Control total. */
  anyBusyFullAccess(): boolean {
    for (const st of this.states.values()) if (st.fullAccess && (st.busy > 0 || st.pending > 0)) return true
    return false
  }

  /** Algún servidor de esa carpeta (sandbox o Control total) tiene una sesión en curso o pendiente. */
  isFolderBusy(folder: string): boolean {
    const f = this.norm(folder)
    for (const st of this.states.values()) {
      if (this.norm(st.folder) === f && (st.busy > 0 || st.pending > 0)) return true
    }
    return false
  }

  /** El servidor no tiene nada en curso según el último sondeo (false si aún no se sondeó o falló). */
  isIdle(folder: string, fullAccess: boolean): boolean {
    const st = this.states.get(serverKey(this.norm(folder), fullAccess)) ?? this.states.get(serverKey(folder, fullAccess))
    return !!st && st.polled && this.idleNow(st)
  }

  snapshot(): TasksActivitySnapshot {
    const tasks: TasksTaskActivity[] = []
    const servers: TasksActivitySnapshot['servers'] = []
    for (const st of this.states.values()) {
      servers.push({
        folder: st.folder,
        fullAccess: st.fullAccess,
        idleSince: st.busy === 0 && st.pending === 0 && st.polled ? st.idleSince : null
      })
      for (const [sessionId, r] of st.roots) {
        if (r.missing > 0 || r.routine) continue
        const quiet = this.quietMs(r)
        tasks.push({
          sessionId,
          folder: st.folder,
          fullAccess: st.fullAccess,
          title: r.title,
          state: r.state,
          since: r.since,
          ...(quiet !== null ? { quietSince: r.progressAt } : {})
        })
      }
    }
    tasks.sort((a, b) => a.since - b.since)
    return { at: this.now(), tasks, servers }
  }

  /** Tiempo sin avance de una raíz en curso si supera el umbral de aviso; null si no toca avisar. */
  private quietMs(r: RootEntry): number | null {
    const minutes = this.deps.prefs.get().stallWarnMinutes
    if (!(minutes > 0) || r.state !== 'running' || r.routine) return null
    const quiet = this.now() - r.progressAt
    return quiet >= minutes * 60_000 ? quiet : null
  }

  /** Huella del avance de una sesión: id del último mensaje, nº de partes y tamaño de la última parte. '' si no se pudo leer. */
  private async fingerprint(st: ServerState, sessionId: string): Promise<string> {
    const r = await this.req<Array<{ info?: { id?: string; time?: { completed?: number } }; parts?: unknown[] }>>(
      st,
      'GET',
      `/session/${encodeURIComponent(sessionId)}/message?limit=2`
    )
    if (!r.ok || !Array.isArray(r.data) || r.data.length === 0) return ''
    const last = r.data[r.data.length - 1]
    const parts = Array.isArray(last?.parts) ? last.parts : []
    let tail = 0
    try {
      tail = parts.length > 0 ? JSON.stringify(parts[parts.length - 1]).length : 0
    } catch {
      // sin tamaño
    }
    return `${sessionId}|${last?.info?.id ?? ''}|${last?.info?.time?.completed ?? ''}|${parts.length}|${tail}`
  }

  // ───────────────────────────── HTTP ─────────────────────────────

  private async req<T>(st: ServerState, method: string, path: string, body?: unknown): Promise<ReqOk<T> | ReqFail> {
    const f = this.deps.fetch ?? fetch
    const sep = path.includes('?') ? '&' : '?'
    const url = `${st.baseUrl.replace(/\/+$/, '')}${path}${sep}directory=${encodeURIComponent(st.directory)}`
    try {
      const res = await f(url, {
        method,
        headers: {
          Authorization: st.authorization,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.deps.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS)
      })
      if (!res.ok) return { ok: false, status: res.status }
      const text = await res.text()
      return { ok: true, data: (text ? JSON.parse(text) : null) as T }
    } catch (err) {
      this.deps.log?.(`[monitor] ${method} ${path}:`, err instanceof Error ? err.message : err)
      return { ok: false, status: 0 }
    }
  }

  // ───────────────────────────── caché de sesiones ─────────────────────────────

  private async getInfo(st: ServerState, id: string): Promise<SessionInfo | null> {
    const now = this.now()
    const cached = st.info.get(id)
    // Un hijo nunca cambia de padre; una raíz puede cambiar de título (se refresca de vez en cuando).
    if (cached && (cached.parentID || now - cached.fetchedAt < TITLE_REFRESH_MS)) return cached
    const r = await this.req<{ parentID?: string; title?: string }>(st, 'GET', `/session/${encodeURIComponent(id)}`)
    if (r.ok && r.data && typeof r.data === 'object') {
      const info: SessionInfo = {
        parentID: typeof r.data.parentID === 'string' && r.data.parentID ? r.data.parentID : undefined,
        title: typeof r.data.title === 'string' ? r.data.title : '',
        fetchedAt: now
      }
      if (st.info.size >= INFO_CACHE_MAX) st.info.clear()
      st.info.set(id, info)
      return info
    }
    if (!r.ok && r.status === 404) {
      // La sesión ya no existe: se trata como raíz sin título.
      const info: SessionInfo = { title: '', fetchedAt: now }
      st.info.set(id, info)
      return info
    }
    return cached ?? null
  }

  private async resolveRoot(st: ServerState, id: string): Promise<{ id: string; title: string; routine: boolean } | null> {
    let cur = id
    for (let depth = 0; depth < MAX_PARENT_DEPTH; depth++) {
      const info = await this.getInfo(st, cur)
      if (!info) return null
      if (!info.parentID) return { id: cur, title: info.title, routine: info.title.startsWith(ROUTINE_PREFIX) }
      cur = info.parentID
    }
    return null
  }

  // ───────────────────────────── sondeo ─────────────────────────────

  /** Un ciclo de sondeo de todos los servidores vivos. Público para pruebas. */
  poll(): Promise<void> {
    if (this.polling) return this.polling
    const p = this.pollAll().finally(() => {
      if (this.polling === p) this.polling = null
    })
    this.polling = p
    return p
  }

  private syncStates(): ServerState[] {
    const live = this.deps.servers()
    const seen = new Set<string>()
    const out: ServerState[] = []
    for (const s of live) {
      const key = serverKey(s.folder, s.fullAccess)
      seen.add(key)
      let st = this.states.get(key)
      // Un reemplazo puede conservar carpeta y marca de tiempo, pero nunca hereda el sondeo anterior.
      if (st && !sameServer(st, s)) {
        this.states.delete(key)
        st = undefined
      }
      if (!st) {
        st = {
          key,
          folder: s.folder,
          directory: s.directory ?? s.folder,
          fullAccess: s.fullAccess,
          baseUrl: s.baseUrl,
          authorization: s.authorization,
          startedAt: s.startedAt,
          lastStartCallAt: s.lastStartCallAt,
          polled: false,
          ok: false,
          busy: 0,
          pending: 0,
          idleSince: null,
          idlePolls: 0,
          roots: new Map(),
          notifiedPerms: new Set(),
          notifiedQuestions: new Set(),
          info: new Map(),
          lastArchiveAt: 0,
          archiving: false,
          stopping: false,
          inflight: null
        }
        this.states.set(key, st)
      }
      if (st.lastStartCallAt !== s.lastStartCallAt) {
        st.lastStartCallAt = s.lastStartCallAt
        st.ok = false
        st.idlePolls = 0
      }
      out.push(st)
    }
    for (const key of [...this.states.keys()]) if (!seen.has(key)) this.states.delete(key)
    return out
  }

  private async pollAll(): Promise<void> {
    const sts = this.syncStates()
    await Promise.all(sts.map((st) => this.refresh(st).catch((err) => this.deps.log?.('[monitor] servidor:', err))))
    const now = this.now()
    const prefs = this.deps.prefs.get()
    for (const st of sts) {
      this.maybeStopIdle(st, prefs, now)
      this.maybeArchive(st, prefs, now)
    }
    this.publish()
  }

  /** Sondea un servidor evitando solapes (el gancho de límite también lo usa). */
  private refresh(st: ServerState): Promise<void> {
    if (st.inflight) return st.inflight
    const p = this.pollServer(st).finally(() => {
      if (st.inflight === p) st.inflight = null
    })
    st.inflight = p
    return p
  }

  private async pollServer(st: ServerState): Promise<void> {
    const lastUse = st.lastStartCallAt
    // Si la persona interrumpe una tarea mientras llega la lista, esta pertenece al turno anterior.
    const permissionEpoch = this.deps.permissionEpoch?.()
    const [status, perms, questions] = await Promise.all([
      this.req<Record<string, { type?: string }>>(st, 'GET', '/session/status'),
      this.req<
        Array<{ id?: string; sessionID?: string; permission?: string; patterns?: unknown; metadata?: unknown; tool?: RawPerm['tool'] }>
      >(st, 'GET', '/permission'),
      this.req<Array<{ id?: string; sessionID?: string }>>(st, 'GET', '/question')
    ])
    if (
      !status.ok ||
      !perms.ok ||
      !questions.ok ||
      !status.data ||
      typeof status.data !== 'object' ||
      Array.isArray(status.data) ||
      Object.values(status.data).some((s) => typeof s?.type !== 'string') ||
      !Array.isArray(perms.data) ||
      !Array.isArray(questions.data) ||
      lastUse !== st.lastStartCallAt ||
      !this.current(st)
    ) {
      // Sin datos fiables: no se cuenta como ocioso ni se da nada por terminado.
      st.ok = false
      st.idlePolls = 0
      return
    }
    const now = this.now()
    const busyIds = Object.entries(status.data)
      .filter(([, s]) => s.type !== 'idle')
      .map(([id]) => id)
    const permList: RawPerm[] = perms.data
      .filter(
        (p): p is { id: string; sessionID: string; permission: string; patterns?: unknown; metadata?: unknown; tool?: RawPerm['tool'] } =>
          typeof p?.id === 'string' && typeof p?.sessionID === 'string' && typeof p?.permission === 'string'
      )
      .map((p) => ({
        id: p.id,
        sessionID: p.sessionID,
        permission: p.permission,
        // Igual que la vía rápida: el aprobador valida el enlace; uno incompleto no es un bash sin enlace.
        tool: p.tool,
        patterns: Array.isArray(p.patterns) ? p.patterns.filter((x): x is string => typeof x === 'string') : undefined,
        metadata:
          p.metadata && typeof p.metadata === 'object' && !Array.isArray(p.metadata) ? (p.metadata as Record<string, unknown>) : undefined
      }))
    const questionList = questions.data.filter(
      (q): q is { id: string; sessionID: string } => typeof q?.id === 'string' && typeof q?.sessionID === 'string'
    )
    // Una fila incompleta no puede convertir una espera en el fin de un turno.
    if (permList.length !== perms.data.length || questionList.length !== questions.data.length) {
      st.ok = false
      st.idlePolls = 0
      return
    }

    // La revisión va en paralelo al sondeo. En Windows también las respuestas necesitan la ruta de la distro.
    let auto: Promise<ReadonlySet<string>> | undefined
    if (this.deps.onPermissions && permList.length) {
      try {
        const result = this.deps.onPermissions(
          { folder: st.folder, directory: st.directory, fullAccess: st.fullAccess, baseUrl: st.baseUrl, authorization: st.authorization },
          permList,
          permissionEpoch
        )
        if (result)
          auto = result.catch((err) => {
            this.deps.log?.('[monitor] onPermissions:', err)
            return new Set<string>()
          })
      } catch (err) {
        this.deps.log?.('[monitor] onPermissions:', err)
      }
    }

    st.ok = true
    st.polled = true
    st.busy = busyIds.length
    st.pending = permList.length + questionList.length
    if (st.busy === 0 && st.pending === 0) {
      st.idlePolls += 1
      if (st.idleSince === null) st.idleSince = now
    } else {
      st.idlePolls = 0
      st.idleSince = null
    }

    // Raíces con actividad: waiting > question > running (los hijos se agregan a su raíz).
    const current = new Map<string, { title: string; routine: boolean; state: TasksTaskActivityState }>()
    const rank: Record<TasksTaskActivityState, number> = { running: 0, question: 1, waiting: 2 }
    let complete = true
    const add = async (sessionID: string, state: TasksTaskActivityState): Promise<string | null> => {
      const root = await this.resolveRoot(st, sessionID)
      if (!root) {
        complete = false
        return null
      }
      const prev = current.get(root.id)
      if (!prev || rank[state] > rank[prev.state]) current.set(root.id, { title: root.title, routine: root.routine, state })
      else prev.title = root.title
      return root.id
    }
    const busyByRoot = new Map<string, string[]>()
    for (const id of busyIds) {
      const root = await add(id, 'running')
      if (root) busyByRoot.set(root, [...(busyByRoot.get(root) ?? []), id])
    }
    const permRoots = new Map<string, string>()
    for (const p of permList) {
      const root = await add(p.sessionID, 'waiting')
      if (root) permRoots.set(p.id, root)
    }
    const questionRoots = new Map<string, string>()
    for (const q of questionList) {
      const root = await add(q.sessionID, 'question')
      if (root) questionRoots.set(q.id, root)
    }
    // Sin poder resolver alguna sesión no se toca lo ya conocido: se reintenta en el siguiente sondeo.
    if (!complete) return

    // Permisos y preguntas nuevas: una notificación por tarea y tipo.
    const notify = (kind: MonitorNotifyKind, rootId: string, title: string): void =>
      this.emitNotify(st, { kind, sessionId: rootId, folder: st.folder, fullAccess: st.fullAccess, title })
    const newPerms = [...permRoots].filter(([id]) => !st.notifiedPerms.has(id))
    const newQuestionRoots = new Set<string>()
    for (const [id, root] of questionRoots) if (!st.notifiedQuestions.has(id)) newQuestionRoots.add(root)
    st.notifiedPerms = new Set(permRoots.keys())
    st.notifiedQuestions = new Set(questionRoots.keys())
    // No pedir a la persona que vuelva para algo que ya resolvió Automático. Si falla o no aplica,
    // avisar solo si aún queda pendiente en ese mismo servidor. Las preguntas no esperan al revisor.
    const notifyApprovals = (handled?: ReadonlySet<string>): void => {
      if (this.states.get(st.key) !== st) return
      const roots = new Set<string>()
      for (const [id, root] of newPerms) if (!handled?.has(id) && st.notifiedPerms.has(id)) roots.add(root)
      for (const rootId of roots) {
        const c = current.get(rootId)
        if (c && !c.routine) notify('approval', rootId, c.title)
      }
    }
    if (auto && newPerms.length) {
      const pending = auto.then(notifyApprovals)
      this.background.add(pending)
      void pending.finally(() => this.background.delete(pending))
    } else notifyApprovals()
    for (const rootId of newQuestionRoots) {
      const c = current.get(rootId)
      if (c && !c.routine) notify('question', rootId, c.title)
    }

    // Huella de avance de las tareas en curso (solo si el aviso de inactividad está activo).
    const sigs = new Map<string, string>()
    if (this.deps.prefs.get().stallWarnMinutes > 0) {
      await Promise.all(
        [...current].map(async ([rootId, c]) => {
          if (c.state !== 'running' || c.routine) return
          const ids = busyByRoot.get(rootId) ?? [rootId]
          const parts = await Promise.all(ids.sort().map((id) => this.fingerprint(st, id)))
          // Si alguna lectura falla se conserva la huella anterior (no cuenta como avance).
          if (parts.every((p) => p !== '')) sigs.set(rootId, parts.join(';'))
        })
      )
    }

    // Altas y cambios de estado.
    for (const [rootId, c] of current) {
      const prev = st.roots.get(rootId)
      const sameState = !!prev && prev.state === c.state
      const sig = sigs.get(rootId) ?? (sameState ? prev.sig : '')
      st.roots.set(rootId, {
        title: c.title,
        state: c.state,
        routine: c.routine,
        since: sameState ? prev.since : now,
        missing: 0,
        sig,
        progressAt: sameState && sig === prev.sig ? prev.progressAt : now
      })
    }
    // Bajas: a la segunda ausencia seguida se da por terminada (evita falsos "terminó" entre turnos).
    for (const [rootId, r] of [...st.roots]) {
      if (current.has(rootId)) continue
      r.missing += 1
      if (r.missing < FINISH_AFTER_MISSES) continue
      st.roots.delete(rootId)
      if (!r.routine) {
        try {
          const finished = this.deps.onTurnEnded?.({ folder: st.folder, fullAccess: st.fullAccess, sessionId: rootId, since: r.since })
          if (finished) void Promise.resolve(finished).catch((err) => this.deps.log?.('[monitor] onTurnEnded:', err))
        } catch (err) {
          this.deps.log?.('[monitor] onTurnEnded:', err)
        }
        await this.finishRoot(st, rootId, r.title)
      }
    }
  }

  /** Tarea terminada: distingue error y aborto (sin aviso) del fin normal. */
  private async finishRoot(st: ServerState, rootId: string, title: string): Promise<void> {
    const prefs = this.deps.prefs.get()
    if (this.isWatchedNow(st) || !prefs.notify.enabled || (!prefs.notify.done && !prefs.notify.error)) return
    let kind: MonitorNotifyKind = 'done'
    const r = await this.req<Array<{ info?: { role?: string; error?: { name?: string } } }>>(
      st,
      'GET',
      `/session/${encodeURIComponent(rootId)}/message?limit=4`
    )
    if (r.ok && Array.isArray(r.data)) {
      const lastAssistant = [...r.data].reverse().find((m) => m?.info?.role === 'assistant')
      const err = lastAssistant?.info?.error
      if (err) {
        // El usuario paró la tarea: no hace falta avisarle.
        if (err.name === 'MessageAbortedError') return
        kind = 'error'
      }
    }
    this.emitNotify(st, { kind, sessionId: rootId, folder: st.folder, fullAccess: st.fullAccess, title })
  }

  private emitNotify(st: ServerState, ev: MonitorNotifyEvent): void {
    const np = this.deps.prefs.get().notify
    if (!np.enabled || !np[ev.kind]) return
    if (this.isWatchedNow(st)) return
    try {
      this.deps.notify(ev)
    } catch (err) {
      this.deps.log?.('[monitor] notify:', err)
    }
  }

  private publish(): void {
    const snap = this.snapshot()
    const sig = JSON.stringify([
      snap.tasks.map((t) => [t.sessionId, t.state, t.title, t.since, t.folder, t.fullAccess, t.quietSince ?? null]),
      snap.servers.map((s) => [s.folder, s.fullAccess, s.idleSince])
    ])
    if (sig !== this.lastSignature) {
      this.lastSignature = sig
      try {
        this.deps.onActivity?.(snap)
      } catch (err) {
        this.deps.log?.('[monitor] onActivity:', err)
      }
    }
    const busy = this.anyBusy()
    if (busy !== this.lastBusy) {
      this.lastBusy = busy
      try {
        this.deps.onBusyChange?.(busy)
      } catch (err) {
        this.deps.log?.('[monitor] onBusyChange:', err)
      }
    }
  }

  // ───────────────────────────── parada por inactividad y límite ─────────────────────────────

  /** Durante las peticiones puede cambiar el proceso o alguien volver a usar la misma carpeta. */
  private current(st: ServerState): boolean {
    if (st.stopping || this.states.get(st.key) !== st) return false
    const live = this.deps.servers().find((s) => serverKey(s.folder, s.fullAccess) === st.key)
    return !!live && sameServer(st, live) && st.lastStartCallAt === live.lastStartCallAt
  }

  private idleNow(st: ServerState): boolean {
    return st.ok && !st.inflight && !st.busy && !st.pending && this.current(st)
  }

  private maybeStopIdle(st: ServerState, prefs: TasksPrefs, now: number): void {
    const minutes = prefs.idleStopMinutes
    if (minutes <= 0 || st.stopping) return
    if (st.idlePolls < IDLE_POLLS_TO_STOP) return
    if (this.isViewed(st) || this.deps.keepWarm?.(st.folder, st.fullAccess)) return
    const since = Math.max(st.idleSince ?? now, st.lastStartCallAt)
    if (now - since < minutes * 60_000 || !this.idleNow(st)) return
    this.stopServer(st, 'inactividad')
  }

  private stopServer(st: ServerState, why: string): Promise<void> {
    st.stopping = true
    this.deps.log?.(`[monitor] deteniendo ${st.folder}${st.fullAccess ? ' (control total)' : ''}: ${why}`)
    // La llamada a `stop` ocurre síncrona; el resultado se espera aparte.
    const p = (async () => {
      try {
        await this.deps.stop(st.folder, st.fullAccess)
        if (this.states.get(st.key) === st) this.states.delete(st.key)
      } finally {
        st.stopping = false
      }
    })()
    const tracked = p.catch((err) => this.deps.log?.('[monitor] stop:', err))
    this.background.add(tracked)
    void tracked.finally(() => this.background.delete(tracked))
    return p
  }

  /**
   * Gancho de `manager.setBeforeSpawn`: si ya hay `maxServers` vivos, detiene el ocioso menos
   * usado (comprobándolo con un sondeo fresco). Nunca detiene uno con trabajo en curso, en espera
   * o que el renderer esté mirando: si no hay ninguno, deja arrancar y se excede el límite.
   */
  async ensureCapacity(folder: string, fullAccess: boolean): Promise<void> {
    const target = serverKey(folder, fullAccess)
    for (let guard = 0; guard < 24; guard++) {
      const max = this.deps.prefs.get().maxServers
      const live = this.deps.servers().filter((s) => serverKey(s.folder, s.fullAccess) !== target)
      if (live.length < max) return
      const sts = this.syncStates()
      const byKey = new Map(sts.map((s) => [s.key, s]))
      const ordered = live
        .map((s) => ({ s, st: byKey.get(serverKey(s.folder, s.fullAccess)) }))
        .filter((x): x is { s: MonitorServer; st: ServerState } => !!x.st && !x.st.stopping)
        .sort((a, b) => Math.max(a.s.lastStartCallAt, a.s.startedAt) - Math.max(b.s.lastStartCallAt, b.s.startedAt))
      let stopped = false
      for (const { st } of ordered) {
        if (this.isViewed(st)) continue
        await this.refresh(st).catch(() => undefined)
        if (this.isViewed(st) || !this.idleNow(st)) continue
        try {
          await this.stopServer(st, 'límite de servidores')
          stopped = true
        } catch (err) {
          this.deps.log?.('[monitor] no se pudo detener para hacer hueco:', err)
        }
        break
      }
      if (!stopped) return
    }
  }

  // ───────────────────────────── auto-archivo ─────────────────────────────

  private maybeArchive(st: ServerState, prefs: TasksPrefs, now: number): void {
    if (prefs.autoArchiveDays <= 0 || st.archiving || st.stopping || !st.ok) return
    if (st.lastArchiveAt && now - st.lastArchiveAt < ARCHIVE_EVERY_MS) return
    st.lastArchiveAt = now
    st.archiving = true
    const tracked = this.archiveOld(st, prefs.autoArchiveDays, now)
      .catch((err) => this.deps.log?.('[monitor] auto-archivo:', err))
      .finally(() => {
        st.archiving = false
      })
    this.background.add(tracked)
    void tracked.finally(() => this.background.delete(tracked))
  }

  private async archiveOld(st: ServerState, days: number, now: number): Promise<void> {
    const list = await this.req<
      Array<{
        id?: string
        parentID?: string
        title?: string
        metadata?: { unarchivedAt?: number }
        time?: { created?: number; updated?: number; archived?: number }
      }>
    >(st, 'GET', '/session?roots=true&limit=5000')
    if (!list.ok || !Array.isArray(list.data)) return
    const cutoff = now - days * DAY_MS
    const pinned = new Set(
      this.deps.tasks
        .list()
        .filter((t) => t.pinned)
        .map((t) => t.sessionId)
    )
    for (const s of list.data) {
      if (!s || typeof s.id !== 'string' || s.parentID) continue
      const archived = s.time?.archived
      // Restaurada por el respaldo `metadata.unarchivedAt`: cuenta como no archivada.
      const isArchived = typeof archived === 'number' && archived > 0 && !((s.metadata?.unarchivedAt ?? 0) > archived)
      if (isArchived) continue
      const updated = s.time?.updated ?? s.time?.created
      if (typeof updated !== 'number' || !(updated < cutoff)) continue
      if (typeof s.title === 'string' && s.title.startsWith(ROUTINE_PREFIX)) continue
      if (pinned.has(s.id)) continue
      // Nunca una tarea en curso o esperando (en este momento, no solo en el sondeo anterior).
      if (st.roots.has(s.id)) continue
      const r = await this.req(st, 'PATCH', `/session/${encodeURIComponent(s.id)}`, { time: { archived: this.now() } })
      if (!r.ok) continue
      try {
        this.deps.onArchived?.(s.id)
      } catch (err) {
        this.deps.log?.('[monitor] onArchived:', err)
      }
    }
  }
}

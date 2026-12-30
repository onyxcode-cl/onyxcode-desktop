/** Máximo de ejecuciones perdidas contadas por intervalo de revisión. */
export const MISSED_RUNS_COUNT_CAP = 500

/**
 * Contrato IPC tipado de Tareas + Rutinas (tareas programadas).
 *
 * Expuesto en el renderer como `window.api.tasks` (ver src/preload/tasks-api.ts).
 * Todas las respuestas vienen envueltas en `IpcResult<T>` (nunca lanzan por el puente).
 */
import type { EngineJobsResult, EngineJobResumeResult } from './engine-jobs'
import type { PasteRejected } from './paste-files'
import type { DoctorReport } from './doctor'
import type { CraftInstallResult, CraftUiSnapshot } from './craft'
import type { RuntimesInstallResult, RuntimesSnapshot } from './runtimes'
import type { VideoInstallResult, VideoSnapshot, VideoImageProvider, VideoImageSearchStatus } from './video'
import type { PreflightId, PreflightReport, WslInstallResult } from './preflight'
import type { DocKind } from './doc-kind'
import type { IpcResult } from './ipc'
import type { PendingLearnedState } from './learned-pending'
import type { ModelRef } from './types'
import type { ApprovalMode } from './approval-mode'

export type { PendingLearnedItem, PendingLearnedState } from './learned-pending'
export type { DocKind } from './doc-kind'

// ───────────────────────────── Tareas ─────────────────────────────

/** Prefijo del error de `tasks:start {fullAccess:true}` sin `tasks:grantFullAccess` previo. */
export const FULL_ACCESS_NOT_GRANTED = 'FULL_ACCESS_NOT_GRANTED'

/** Carpeta autorizada por el usuario para Tareas. */
/** Estado de Control total de este equipo (sin carpeta: una sola decisión del usuario, revocable en Ajustes). */
export interface TasksFullAccessState {
  /** Fecha (epoch ms) del consentimiento explícito de este equipo, o null si no se ha dado (o la política lo impide). */
  consentAt: number | null
  /** Carpeta de trabajo por defecto: la última usada en Control total o, si no, la carpeta personal. */
  workspace: string
  /** Carpeta personal del usuario (para mostrarla como «~»). */
  home: string
  /** La política de la organización desactiva Control total. */
  disabled: boolean
}

/** Entrada del índice de chats del modo unificado (solo metadatos; el contenido vive en el servidor de cada carpeta). */
export interface ChatIndexEntry {
  /** Carpeta (ruta real) donde vive el chat. */
  folder: string
  sessionId: string
  title: string
  /** Última actividad (epoch ms). */
  updatedAt: number
}

/** Alta o actualización de una entrada del índice (la envía la interfaz cuando ve la sesión). */
export type ChatIndexUpsert = ChatIndexEntry

export interface TasksFolder {
  path: string
  name: string
  approvedAt: number
  lastUsedAt?: number
  /** Main lo rellena en `listFolders`: la carpeta tiene concedido el Control total del Mac. */
  fullAccess?: boolean
  /**
   * Main lo rellena en `listFolders` SOLO con el modo unificado encendido: true si es la carpeta de un chat creada por
   * `tasks:chatFolder:create` en esta instalación (registro en disco + realpath dentro de `~/Lazunox/Chats`). Ausente = no.
   * La interfaz decide con esto, nunca por la forma del nombre.
   */
  chat?: boolean
}

/** Solo categorías y fecha: nunca rutas, comandos, pid ni texto del registro. Ámbito: lanzamiento de la carpeta. */
export type SandboxDenialKind = 'delete' | 'write' | 'read' | 'network' | 'git-hooks' | 'other'
export interface SandboxDenial {
  kind: SandboxDenialKind
  at: number
  /** Solo si el permiso existente de la carpeta puede resolver esta denegación. */
  canAllowDelete: boolean
}

export type TasksServerState = 'starting' | 'ready' | 'stopped' | 'error'

/** Estado del `opencode serve` dedicado (y sandboxeado) de una carpeta. */
export interface TasksServerInfo {
  denials?: SandboxDenial[]
  denialMonitorUnavailable?: boolean
  folder: string
  state: TasksServerState
  sandboxed: boolean
  /** Servidor de acceso completo (sin sandbox + control del computador). */
  fullAccess?: boolean
  error?: string
  version?: string
}

/** Estado del entorno aislado de Tareas. En Windows lo es de la distro propia (WSL2): se instala una vez y luego es `ready`. */
export type TasksSandboxState =
  'ready' | 'needsSetup' | 'needsWsl' | 'needsWsl2' | 'needsVirtualization' | 'policyDisabled' | 'unsupported' | 'broken'

/** Instalación (o reparación) del entorno en curso o fallida. */
export interface TasksSandboxSetup {
  running: boolean
  /** 0–100. */
  pct: number
  /** Fase técnica (`download`, `import`, `install`…): la interfaz la traduce, nunca la muestra cruda. */
  phase: string
  /** Código del fallo (`offline`, `no-space`, `bad-hash`…) si la última instalación falló; ausente si no. */
  error?: string
}

/**
 * Qué aislamiento hay y en qué estado está. `backend: 'wsl'` con `state: 'unsupported'` y `detail` (`flag`, `build`,
 * `provider`, `report`, `backend`) significa «esta versión aún no ofrece Tareas en Windows» (puertas de seguridad cerradas).
 */
export interface TasksSandboxStatus {
  backend: 'seatbelt' | 'wsl' | 'none'
  state: TasksSandboxState
  detail?: string
  setup: TasksSandboxSetup | null
}

/** Datos para que el renderer cree un cliente SDK contra el servidor de la carpeta. */
export interface TasksConnection {
  folder: string
  /**
   * Carpeta tal como la ve OpenCode: la que va en `?directory=` y en `session.directory`. En macOS es `folder`; en Windows es
   * la ruta dentro de la distro (`/win/c/…`). La interfaz conserva `folder` como identidad. Ausente = `folder`.
   */
  directory?: string
  /** Mapa de rutas entre `folder` y `directory` (para MOSTRAR rutas; traducir no autoriza). Ausente = identidad. */
  pathMap?: import('./tasks-path-map').PathMapWire
  baseUrl: string
  /** Valor completo del header Authorization (Basic …). */
  authorization: string
  sandboxed: boolean
  version?: string
  /** true = servidor SIN sandbox con el agente `computer` y el MCP de control del Mac. */
  fullAccess: boolean
  /** Estado del control del computador (solo relevante si fullAccess). */
  computerUse: ComputerUseInfo
}

// ───────────────────────────── Computer use: concesión por app ─────────────────────────────

/** Nivel concedido a una app. */
export type AppTier = 'view' | 'click' | 'full'

/** Orden de los niveles (mayor = más poder). */
export const APP_TIER_RANK: Record<AppTier, number> = { view: 0, click: 1, full: 2 }

/** Máximo de dos niveles (`null`/`undefined` = sin concesión). Devuelve `null` si ninguno tiene nivel. */
export function maxTier(a: AppTier | null | undefined, b: AppTier | null | undefined): AppTier | null {
  if (!a) return b ?? null
  if (!b) return a
  return APP_TIER_RANK[a] >= APP_TIER_RANK[b] ? a : b
}

/** Etiqueta en español de cada nivel. */
export const TIER_LABEL_ES: Record<AppTier, string> = { view: 'Solo ver', click: 'Ver y clic', full: 'Control total' }

export interface AppGrant {
  bundleId: string
  name: string
  tier: AppTier
  grantedAt: number
}

export interface GrantsSnapshot {
  grants: AppGrant[]
  denied: string[]
  /** Nombre legible de las apps denegadas (si se conoce); las antiguas no lo tienen. */
  deniedNames?: Record<string, string>
}

/** Decisión del usuario sobre una app pedida por `request_access`. */
export type AccessDecision = AppTier | 'deny'

/**
 * Tarjeta «¿Ejecutar este comando fuera del aislamiento?» (herramienta `equipo` de las Tareas). La pide y la decide main: el comando es el
 * REAL y completo, el que se ejecutará si la persona dice «Permitir esta vez». Cada comando pregunta; no hay «siempre».
 */
export interface HostExecApprovalRequest {
  id: string
  /** Carpeta de la tarea (donde corre el comando). */
  folder: string
  command: string
  /** Motivo que dio el agente. */
  reason: string
  /** Se deja corriendo en segundo plano (un servidor). */
  background: boolean
  /** Segundos máximos de espera del comando (si no va en segundo plano). */
  timeoutS: number
  createdAt: number
  /** Pasada esta hora, main lo deniega solo. */
  expiresAt: number
}

export type HostExecDecision = 'allow' | 'deny'

/**
 * Tarjeta «¿Usar esta herramienta del conector?» para los conectores de la persona marcados «preguntar cada herramienta» en una Tarea
 * aislada. La pide y la decide main (el proxy MCP retiene la llamada hasta la respuesta); los argumentos son los REALES que se enviarán.
 */
export interface ConnectorApprovalRequest {
  id: string
  /** Carpeta de la tarea. */
  folder: string
  /** Nombre del conector. */
  server: string
  tool: string
  /** Argumentos en JSON con sangría; los caracteres invisibles se muestran como `\u{XXXX}`. */
  args: string
  createdAt: number
  expiresAt: number
}

/** `task` = permitir esa herramienta exacta mientras dure esta tarea (memoria de main; nunca «siempre»). */
export type ConnectorDecision = 'allow' | 'task' | 'deny'

export interface AccessRequestApp {
  bundleId: string
  name: string
  /** Nivel que DECLARA el agente (`levels` de `request_access`). Ausente = legado → 'click'. */
  requested?: AppTier
  /** Nivel ya concedido antes de esta tarjeta (`null` = ninguno). Lo rellena main. */
  current?: AppTier | null
  /** La app está en la lista de denegadas. Lo rellena main. */
  denied?: boolean
  /** La app YA estaba abierta con ventanas de la persona (puede haber trabajo sin guardar): el agente trabaja en una ventana o documento nuevo. Lo detecta el MCP. */
  alreadyOpen?: boolean
  /** Icono real de la app: data URL PNG pequeño (`data:image/png;base64,…`, ≤ 24 KB). Lo rellena main; ausente = se muestra el nombre. Nunca viaja al celular. */
  icon?: string
}

/**
 * Preselección de la tarjeta para una app: el nivel que pide el agente (por defecto 'click') y
 * nunca por debajo de lo ya concedido. «Control total» NUNCA se preselecciona por lo que pida el agente: si la app no lo
 * tiene ya concedido se preselecciona 'click' y la persona debe elegir «Control total» a propósito (un clic o un atajo
 * no pueden darlo). Si la app estaba denegada, se preselecciona lo pedido (con la misma regla).
 */
export function defaultAccessDecision(app: AccessRequestApp): AccessDecision {
  const asked = app.requested ?? 'click'
  const requested: AppTier = asked === 'full' && app.current !== 'full' ? 'click' : asked
  if (app.denied) return requested
  return maxTier(app.current, requested) ?? 'click'
}

/** Tarjeta "¿Permitir que el agente use X?" pendiente de respuesta del usuario. */
export interface AccessRequest {
  id: string
  /** Puede ser `[]` SOLO si hay `plan` (plan sin apps: terminal, archivos o web). */
  apps: AccessRequestApp[]
  reason?: string
  /**
   * Plan de pasos (flujo Plan → Aprobar → Ejecutar): presente cuando `request_access` se llama AL
   * PRINCIPIO de una tarea con la lista completa de apps que el agente espera usar. Ausente cuando
   * es una petición de acceso a una app extra descubierta a mitad de tarea (el plan ya está
   * aprobado, solo hace falta el permiso nuevo).
   */
  plan?: string[]
  /** Sesión (tarea) de OpenCode que pidió la tarjeta (la inyecta el plugin `lazunox-plan-gate`). */
  sessionId?: string
  /** Nombres de app que el agente pidió y no se encontraron instaladas. */
  unresolved?: string[]
  /**
   * Lote C: `'takeover'` = el agente trabajaba en segundo plano y pide tomar el ratón y el
   * teclado (`request_full_control`); `apps` trae solo la app implicada. Ausente/`'access'` =
   * tarjeta normal de `request_access`.
   */
  kind?: 'access' | 'takeover'
}

/** Quién/por qué bloquea una app: 'fixed' = lista de seguridad de Lazunox; 'user' = «Bloqueadas por ti»; 'session' = «No» solo en esta tarea. */
export type BlockedAppKind = 'fixed' | 'user' | 'session'

/** Apps bloqueadas de una petición `request_access` (evento `computer:blockedApps`). */
export interface BlockedAppsEvent {
  sessionId?: string
  apps: Array<{ bundleId: string; name: string; kind: BlockedAppKind }>
}

/** Estado de la aprobación del plan de una sesión (tarea) de Control total. */
export interface PlanApprovalState {
  sessionId: string
  approved: boolean
}

// ───────────────────────────── Computer use ─────────────────────────────

export interface ComputerUseInfo {
  /** true si el helper nativo existe y el MCP quedó configurado en el servidor. */
  available: boolean
  accessibility: boolean
  screenRecording: boolean
  /** Motivo si no está disponible o faltan permisos. */
  reason?: string
}

export interface ComputerScreen {
  width: number
  height: number
  scale: number
}

export type MacRepairResult = 'reset' | 'partial' | 'cancelled' | 'ready' | 'unavailable' | 'failed' | 'busy'

export interface ComputerStatus {
  helperOk: boolean
  accessibility: boolean
  screenRecording: boolean
  screens: ComputerScreen[]
  /**
   * Solo en Windows (sin TCC: consentimiento propio de la app). Allí `accessibility` y `screenRecording` valen lo mismo que
   * `win.consent`, para que lo que mira solo esos dos campos siga siendo cierto. Ausente en macOS.
   */
  win?: ComputerWinStatus
  /** Solo macOS: la app corre translocada (abierta desde un .dmg o Descargas) o desde un volumen; los permisos no se guardan bien ahí. */
  location?: 'translocated' | 'volume'
  /** Solo macOS. Los valores efectivos los comprueba el ayudante. Solo se envía el contraste si Electron discrepa. */
  macClient?: { accessibility: boolean; screenRecording: boolean }
  /** Solo macOS. El paquete no admite reparación en esta ubicación. No incluye la ruta ni impide pedir permisos. */
  macRepairUnavailable?: true
  /** Solo macOS. La firma ad hoc cambia con el contenido de la app y los permisos anteriores pueden dejar de ser válidos. */
  adhoc?: boolean
}

/** «Estado en este PC» (Windows): lo que Ajustes muestra y lo que decide si Control del PC puede arrancar. */
export interface ComputerWinStatus {
  /** Consentimiento de la app vigente (versión actual, no revocado). */
  consent: boolean
  consentVersion: number
  /** Había un consentimiento de otra versión: la tarjeta debe pedirlo de nuevo explicándolo. */
  consentStale: boolean
  /** Sesión interactiva y sin escritorio seguro (UAC, bloqueo). `null` = no se pudo saber (sin helper). */
  interactive: boolean | null
  /** Lazunox (o su helper) corre con permisos de administrador: Control del PC queda no disponible. `null` = no se sabe. */
  elevated: boolean | null
  /** Escalado del monitor principal en % (96 ppp = 100). `null` = no se sabe. */
  dpiPercent: number | null
  monitors: number | null
}

/** Acciones de la tarjeta de consentimiento (Windows). El armado (casilla + 600 ms) lo exige `main`, no el renderer. */
export type ComputerWinConsentAction = 'show' | 'check' | 'uncheck' | 'confirm' | 'revoke'

export interface ComputerWinConsentResult {
  consent: boolean
  version: number
  stale: boolean
  /** ¿Puede pulsarse «Activar» ahora? Casilla marcada y pasados 600 ms desde `show`. */
  armed: boolean
  /** Solo en `confirm`: si se concedió. */
  granted?: boolean
}

/** Una línea del registro auditable (Windows). Nunca lleva el texto tecleado, capturas ni valores de la interfaz. */
export interface ComputerAuditRow {
  at: string
  session: string
  tool: string
  appKey: string | null
  appName: string | null
  tier: 'view' | 'click' | 'full' | null
  x: number | null
  y: number | null
  textLen: number | null
  keyCombo: string | null
  outcome: 'ok' | 'denied' | 'error' | 'stopped' | 'rate-limited'
  reason: string | null
}

/** Acción ejecutada por el agente (para el overlay de actividad). Coordenadas en puntos de pantalla. */
export interface ComputerActionEvent {
  tool: string
  x?: number
  y?: number
  text?: string
  at: number
  /**
   * `start` = se emite ANTES de mover el ratón (el overlay marca el destino mientras el cursor
   * viaja); `end` = la acción terminó (onda del clic, destello de la captura). Sin fase = legado.
   */
  phase?: 'start' | 'end'
  /** Solo en `end`: false si la acción falló. */
  ok?: boolean
  /** Origen de un arrastre (puntos de pantalla). */
  fromX?: number
  fromY?: number
  /** Captura automática tras una acción (el overlay solo destella, sin etiqueta). */
  auto?: boolean
}

/**
 * Estado del kill-switch del control del Mac. La fuente de verdad vive en memoria del proceso
 * principal (el MCP la consulta por el canal lateral autenticado antes de cada acción).
 */
export interface ComputerKillState {
  /** true = parado: toda acción del MCP se rechaza hasta `computer:resume` (acción explícita del usuario). */
  stopped: boolean
  stoppedAt: number | null
  /** false si el atajo global ⌘⇧Esc no se pudo registrar (otra app lo usa). */
  shortcutRegistered: boolean
  shortcut: string
  /** Solo en el aviso de una parada: la tarea aislada que se detuvo. Sin él, la parada es global. */
  requestedBy?: string
}

/** Mensajes del proceso principal al overlay de control (`src/renderer/overlay`). */
export type ComputerOverlayMessage =
  | {
      type: 'action'
      /** Coordenadas ya en píxeles CSS del overlay (pantalla principal). */
      action: ComputerActionEvent
      /** Posición del cursor (px CSS del overlay) al empezar la acción. */
      cursor?: { x: number; y: number }
      /** Duración estimada del movimiento del cursor hasta el destino (ms; 0 = instantáneo). */
      moveMs?: number
      /** true si x/y son la posición del cursor (acciones sin coordenadas: teclear, teclas…). */
      atCursor?: boolean
    }
  | { type: 'show'; label?: string; promptWaiting?: boolean; shortcutRegistered?: boolean }
  | { type: 'hide' }
  | { type: 'stopped' }
  /** Pregunta o permiso del motor que se responde en el chat, sin tarjeta de acceso. */
  | { type: 'promptWaiting'; waiting: boolean }
  /** Pausa por `request_access`. Con `collapsed`, la tarjeta se responde en el chat y la barra sigue indicando la espera. */
  | { type: 'waiting'; request: AccessRequest; collapsed?: boolean }
  /** Se resolvió (o se canceló) la tarjeta pendiente: la píldora vuelve al estado normal. */
  | { type: 'waitingCleared' }

/** Archivo de la carpeta creado/modificado durante una tarea. */
export interface TasksDeliverable {
  path: string
  relPath: string
  size: number
  mtime: number
  /** Carpeta vinculada de la que procede (ausente = carpeta principal de la tarea). */
  root?: string
}

/** Revisión de calidad de un Word/Excel/PowerPoint entregado (la lista ✔/✘ de `documentos_crear`), hecha sobre el archivo tal como está AHORA. */
export interface TasksFileReview {
  /** `ok` = todo ✔; `issues` = hay ✘; `unavailable` = no es Office, es muy grande o no se pudo abrir (la tarjeta dice «Sin revisar»). */
  status: 'ok' | 'issues' | 'unavailable'
  items: Array<{ ok: boolean; text: string; note?: boolean }>
}

/** Vista previa de un archivo de la carpeta (entregables). */
export interface TasksFilePreview {
  video?: import('./ipc-extras').VideoFilePreview
  path: string
  size: number
  /** text = contenido UTF-8 (md, csv, txt…); image = data URL; unsupported = sin vista previa. */
  kind: 'text' | 'image' | 'unsupported'
  content?: string
  dataUrl?: string
  /** true si el texto se recortó a `maxBytes`. */
  truncated?: boolean
}

// ───────────────────────────── Proyecto (por carpeta) y memoria ─────────────────────────────

/** "Proyecto" de Tareas: nombre + instrucciones propias de la carpeta. */
export interface TasksProject {
  folder: string
  name: string
  instructions: string
  createdAt: number
  updatedAt: number
  /** Enlaces de referencia del proyecto (http/https, máx. 50). */
  links?: string[]
  /** false = el agente no lee ni escribe la memoria del proyecto (por defecto activada). */
  memoryEnabled?: boolean
}

/** Contenido de `.lazunox/memoria.md` dentro de la carpeta (notas que el agente guarda entre tareas). */
export interface TasksMemory {
  content: string
  exists: boolean
  updatedAt: number | null
}

// ───────────────────────────── Memoria aprendida (propuesta/aprobada) ─────────────────────────────

export type LearnedMemoryScope = 'usuario' | 'proyecto'
export type LearnedMemoryType = 'preferencia' | 'convencion' | 'decision' | 'solucion'

/** Un hecho ya guardado (aprobado), con su id para poder borrarlo. */
export interface LearnedMemoryEntry {
  id: string
  tipo: LearnedMemoryType
  texto: string
  porque?: string
  fecha: string
}

/** Lo que devuelve `tasks:learn:get`/`accept`/`remove`/`clear`: ambos alcances a la vez. */
export interface LearnedMemoryBundle {
  usuario: LearnedMemoryEntry[]
  proyecto: LearnedMemoryEntry[]
}

/** Una propuesta ya elegida por el usuario en la tarjeta (editable antes de enviarla a `tasks:learn:accept`). */
export interface LearnedMemoryProposal {
  alcance: LearnedMemoryScope
  tipo: LearnedMemoryType
  texto: string
  porque?: string
}

/** Por qué `tasks:skill:accept` no escribió nada (revalidado en `main`: nunca confía en el renderer). */
/** Resultado de editar una entrada de memoria desde la pantalla «Memoria». */
export type LearnedMemoryUpdateResult =
  { ok: true; bundle: LearnedMemoryBundle } | { ok: false; reason: 'no-encontrado' | 'invalido' | 'secreto' | 'duplicado' }

export type LearnedSkillReject = 'nombre-invalido' | 'campo-faltante' | 'demasiado-largo' | 'secreto' | 'ya-existe'
export type LearnedSkillResult = { ok: true; path: string } | { ok: false; reason: LearnedSkillReject }

/** Por qué `tasks:learn:pending:acceptMemory/acceptSkill` no hizo nada: el ítem ya no está, o la carpeta ya no se puede validar. */
export type PendingLearnedReject = 'no-encontrado' | 'carpeta-no-aprobada'
export type PendingAcceptMemoryResult =
  { ok: true; savedCount: number; bundle: LearnedMemoryBundle } | { ok: false; reason: PendingLearnedReject }
export type PendingAcceptSkillResult = LearnedSkillResult | { ok: false; reason: PendingLearnedReject }

// ───────────────────────────── Visor de documentos ─────────────────────────────

/** Por qué `tasks:viewer:open` no abrió nada: no se reconoce el formato, o pesa más que el tope de ese tipo. */
export type ViewerOpenReject = 'unsupported' | 'too-large' | 'load-failed'
export type ViewerOpenResult = { ok: true; token: string; kind: DocKind; mode: 'web' | 'classic' } | { ok: false; reason: ViewerOpenReject }
export interface ViewerRect {
  x: number
  y: number
  width: number
  height: number
}
export type ViewerEventType = 'escape' | 'crashed' | 'loaded' | 'error'

// ───────────────────────────── Red de Tareas (egress) ─────────────────────────────

/** Interruptores de la lista blanca por defecto (npm, PyPI y búsqueda web del agente). */
export type NetworkToggleKey = 'npmEnabled' | 'pypiEnabled' | 'webSearchEnabled'

export interface NetworkHostException {
  host: string
  internal: boolean
  ports: number[]
}

/** Estado de la lista blanca de red de los servidores Tareas sandboxeados. */
export interface NetworkPolicyState {
  /** Host del proveedor de modelos: siempre permitido, no editable. */
  providerHost: string
  npmEnabled: boolean
  pypiEnabled: boolean
  /** Búsqueda web del agente (herramienta `websearch`): permite `webSearchHosts`. */
  webSearchEnabled: boolean
  /** Hosts que abre el interruptor de búsqueda web (informativo, no editable). */
  webSearchHosts: string[]
  /** Hosts añadidos por el usuario ("Permitir siempre" o desde Ajustes). */
  custom: string[]
  exceptions?: NetworkHostException[]
  /** Hosts marcados "Mantener bloqueado" (informativo). */
  blocked: string[]
}

/** Intento de red bloqueado por el proxy de egress de un servidor sandboxeado. */
export interface NetworkBlockedEvent {
  folder: string
  host: string
  port: number
  at: number
  kind: 'connect' | 'http'
}

// ───────────────────────────── Mantener el Mac despierto ─────────────────────────────

export interface KeepAwakeState {
  /** Ajuste del usuario (persistido). */
  enabled: boolean
  /** true si el bloqueo de suspensión está activo ahora mismo. */
  active: boolean
}

// ───────────────────────────── Rutinas ─────────────────────────────

export type RoutineMode = 'chat' | 'tasks' | 'code'

/** Cada ejecución empieza una tarea nueva ('fresh') o continúa la misma ('continue'). */
export type RoutineSessionMode = 'fresh' | 'continue'
/** Qué hacer si una ejecución desatendida pide un permiso fuera de la lista blanca. */
export type RoutineOnAsk = 'reject' | 'wait'
/** Regla de la lista blanca de una rutina: `pattern` admite `*` y `?`. */
export interface RoutineAllowRule {
  permission: string
  pattern: string
}

/** Programación: presets simples o cron de 5 campos. `time` = "HH:MM" (24h, hora local). */
export type RoutineSchedule =
  | { kind: 'daily'; time: string }
  /** day: 0 = domingo … 6 = sábado. */
  | { kind: 'weekly'; day: number; time: string }
  | { kind: 'interval'; hours: number }
  | { kind: 'cron'; expr: string }
  /** Disparador por archivo: cuando aparece (o cambia) un archivo en `folder`. No usa reloj. */
  | RoutineFileSchedule

/** Disparador por archivo (no recursivo). Los archivos ocultos, temporales y los que la propia rutina genera se ignoran. */
export interface RoutineFileSchedule {
  kind: 'file'
  /** Carpeta vigilada (absoluta, elegida por la persona). */
  folder: string
  /** Filtros de nombre (`*` y `?`), p. ej. `*.pdf`. Vacío = cualquier archivo. */
  patterns: string[]
  /** `create` = solo archivos nuevos; `both` = nuevos o modificados. */
  on: 'create' | 'both'
  /** Segundos sin cambios para dar un archivo por terminado de copiar (1–120). */
  settleSec: number
  /** Tope de ejecuciones por hora (1–60). */
  maxPerHour: number
}

/** Qué hacer con la ejecución perdida de una rutina por reloj (app cerrada o equipo dormido). */
export type RoutineOnMissed = 'ask' | 'run' | 'skip'

export type RoutineTrigger = 'schedule' | 'manual' | 'catchup' | 'file'
export type RoutineRunStatus = 'running' | 'success' | 'error'

export interface RoutineRunRecord {
  id: string
  routineId: string
  routineName: string
  trigger: RoutineTrigger
  status: RoutineRunStatus
  startedAt: number
  finishedAt?: number
  sessionId?: string
  /** Directorio de la sesión OpenCode (para abrirla desde Chat/Code/Tareas). */
  directory?: string
  /** Resumen (texto final del asistente, truncado). */
  summary?: string
  error?: string
  /** Permisos rechazados durante la ejecución desatendida (para mostrarlos en el historial). */
  rejected?: Array<{ permission: string; patterns: string[] }>
  /** Permisos aprobados automáticamente por la lista blanca de la rutina. */
  approved?: Array<{ permission: string; patterns: string[] }>
  /** Hosts que el proxy de red bloqueó durante la ejecución. */
  blockedHosts?: string[]
  /** true = la ejecución está esperando la aprobación del usuario (`onAsk: 'wait'`). */
  waiting?: boolean
  /** Disparo por archivo: nombres (relativos a la carpeta vigilada) que la activaron. Son DATOS, no instrucciones. */
  triggerFiles?: string[]
  /** Archivos que dejó la ejecución (relativos a la carpeta de la rutina), si se conocen. */
  files?: string[]
}

/** Elemento de la bandeja «Resultados por revisar». */
export interface RoutineInboxItem {
  id: string
  /** `result` = una ejecución terminada; `missed` = ejecución perdida que espera decisión. */
  kind: 'result' | 'missed'
  routineId: string
  routineName: string
  status: 'pending' | 'approved' | 'dismissed'
  createdAt: number
  resolvedAt?: number
  /** `result`: id de la ejecución. */
  runId?: string
  runStatus?: RoutineRunStatus
  trigger?: RoutineTrigger
  summary?: string
  error?: string
  files?: string[]
  triggerFiles?: string[]
  sessionId?: string
  directory?: string
  rejectedCount?: number
  /** `missed`: momento (epoch ms) de la ejecución perdida más reciente y cuántas hubo (sin acumularlas). */
  dueAt?: number
  missedCount?: number
}

export type RoutineInboxAction = 'approve' | 'dismiss' | 'run' | 'skip'
export interface ScheduledRoutine {
  id: string
  name: string
  prompt: string
  mode: RoutineMode
  /** Ausente en rutinas anteriores: solo sus reglas expresas y la política original del agente. */
  approvalMode?: ApprovalMode
  /** Obligatorio para `tasks` y `code`. */
  folder?: string | null
  model: ModelRef
  schedule: RoutineSchedule
  enabled: boolean
  createdAt: number
  updatedAt: number
  lastRun?: number
  lastResult?: RoutineRunRecord
  /** Calculado por main (no persistido). */
  nextRun?: number | null
  /** Calculado por main: true si hay una ejecución en curso. */
  running?: boolean
  /** Id de la tarea de Tareas/Code desde la que se creó ("Programar esta tarea"), si aplica. */
  originSessionId?: string | null
  /** Empezar de cero en cada ejecución (por defecto) o continuar la misma tarea. */
  sessionMode?: RoutineSessionMode
  /** Qué hacer si la ejecución pide un permiso que no está en la lista blanca. */
  onAsk?: RoutineOnAsk
  /** Lista blanca "Permitir sin preguntar" (permiso + patrón). */
  allow?: RoutineAllowRule[]
  /** Sitios extra permitidos solo mientras dura la ejecución. */
  allowHosts?: string[]
  /** La rutina se ejecuta en Control total del Mac (solo modo tasks). */
  fullAccess?: boolean
  /** Momento del consentimiento explícito del usuario para Control total (epoch ms). */
  fullAccessConsentAt?: number | null
  /** Sesión de la última ejecución (para `sessionMode: 'continue'`). Lo rellena main. */
  lastSessionId?: string | null
  /** Ejecución perdida por reloj: preguntar (por defecto), ejecutar sola u omitir. */
  onMissed?: RoutineOnMissed
  /** Hasta cuándo ya se decidió sobre ejecuciones perdidas (epoch ms). Lo rellena main. */
  missedHandledAt?: number
  /** Calculado por main: estado del vigilante del disparador por archivo. */
  fileWatch?: { state: 'watching' | 'lost' | 'off'; firedLastHour: number; capped: boolean }
}

/** Datos editables al crear/actualizar (sin `id` = crear). */
export interface RoutineInput {
  id?: string
  name: string
  prompt: string
  mode: RoutineMode
  approvalMode?: ApprovalMode
  folder?: string | null
  model: ModelRef
  schedule: RoutineSchedule
  enabled: boolean
  originSessionId?: string | null
  sessionMode?: RoutineSessionMode
  onAsk?: RoutineOnAsk
  allow?: RoutineAllowRule[]
  allowHosts?: string[]
  fullAccess?: boolean
  fullAccessConsentAt?: number | null
  onMissed?: RoutineOnMissed
}

export interface SchedulePreview {
  valid: boolean
  error?: string
  /** Cron equivalente (para presets diario/semanal) o null para intervalos. */
  cron: string | null
  /** Próximas ejecuciones (epoch ms). */
  next: number[]
  /** Descripción legible en español. */
  label: string
}

// ───────────────────────────── Lote B: carpetas ─────────────────────────────

/** Modo de acceso a una carpeta adicional: lectura y escritura, o solo lectura. */
export type FolderAccessMode = 'rw' | 'ro'

/** Carpeta adicional vinculada a un espacio de Tareas (servidor de la carpeta principal). */
export interface LinkedFolder {
  path: string
  name: string
  mode: FolderAccessMode
  addedAt: number
}

/** Carpeta de confianza: disponible para todas las tareas sin volver a preguntar. */
export interface TrustedFolder {
  path: string
  name: string
  mode: FolderAccessMode
  addedAt: number
}

/** Conjunto de carpetas de un espacio de Tareas. */
export interface TasksFolderSet {
  primary: string
  /** Vinculadas a este espacio (servidor de `primary`). */
  linked: LinkedFolder[]
  /** De confianza: todas las tareas, sin preguntar. */
  trusted: TrustedFolder[]
  /** false = el servidor sandbox en marcha arrancó con otro conjunto (falta reiniciar). */
  applied: boolean
}

/** Resultado de comprobar si una carpeta se puede autorizar/vincular. */
export interface FolderCheck {
  ok: boolean
  normalized: string
  /** Motivo accionable en español cuando `ok` es false. */
  reason?: string
}

/** Contenido de `AGENTS.md` en la raíz de la carpeta. */
export interface TasksAgentsMd {
  path: string
  content: string
  exists: boolean
}

// ───────────────────────────── Lote B: tareas y actividad ─────────────────────────────

/** Metadatos de una tarea de Tareas que main persiste (fijada, grupo, título). */
export interface TasksTaskMeta {
  sessionId: string
  folder: string
  fullAccess: boolean
  title: string
  pinned?: boolean
  group?: string | null
  updatedAt: number
}

export type TasksTaskActivityState = 'running' | 'waiting' | 'question'

/** Tarea raíz en curso o pendiente de respuesta, en cualquier carpeta. */
export interface TasksTaskActivity {
  sessionId: string
  folder: string
  fullAccess: boolean
  title: string
  state: TasksTaskActivityState
  since: number
  /**
   * Momento del último avance observado, solo si la tarea lleva `stallWarnMinutes` o más en curso sin
   * ninguno (ni texto nuevo ni herramientas): aviso NO destructivo, no detiene nada.
   */
  quietSince?: number
}

/** Instantánea del monitor de main: tareas activas y servidores vivos. */
export interface TasksActivitySnapshot {
  at: number
  /** Solo tareas raíz (las hijas se agregan a su raíz). */
  tasks: TasksTaskActivity[]
  servers: Array<{ folder: string; fullAccess: boolean; idleSince: number | null }>
}

// ───────────────────────────── Lote B: preferencias ─────────────────────────────

/** Qué eventos de tareas en segundo plano generan notificación. */
export interface TasksNotifyPrefs {
  /** Interruptor general: avisar (notificación del sistema) cuando una tarea termina o necesita tu atención. */
  enabled: boolean
  done: boolean
  approval: boolean
  question: boolean
  error: boolean
}

export interface TasksPrefs {
  /** Días sin actividad para archivar tareas (0 = nunca). */
  autoArchiveDays: number
  /** Minutos sin tareas para detener un servidor (0 = nunca). */
  idleStopMinutes: number
  /** Minutos sin avance de una tarea en curso para avisar «Sin actividad desde hace N min» (0 = no avisar). Solo avisa. */
  stallWarnMinutes: number
  /** Máximo de servidores Tareas vivos a la vez. */
  maxServers: number
  /** Avisos de Seatbelt (macOS); se pueden apagar sin relanzar la tarea. */
  sandboxDenialNotices: boolean
  notify: TasksNotifyPrefs
}

export const DEFAULT_TASKS_PREFS: TasksPrefs = {
  autoArchiveDays: 0,
  idleStopMinutes: 15,
  stallWarnMinutes: 5,
  maxServers: 4,
  sandboxDenialNotices: true,
  notify: { enabled: true, done: true, approval: true, question: true, error: true }
}

// ───────────────────────────── Lote B: almacenamiento ─────────────────────────────

// ── Puntos de restauración (copia propia de la app, válida para cualquier carpeta) ──
export interface TasksRestorePoint {
  id: string
  sessionId: string
  folder: string
  createdAt: number
  label: string
  /** Archivos incluidos en la instantánea. */
  files: number
  /** Bytes copiados (suma de tamaños de los archivos incluidos). */
  bytes: number
  status: 'ok' | 'skipped'
  /** Motivo cuando `status` es `skipped`. */
  reason?: string
  /** Control total sobre la carpeta personal: no hay punto por carpeta a propósito (no es un fallo, no se avisa en cada turno). */
  wholeHome?: boolean
  /** Archivos que existían pero no se pudieron guardar (solo en la nube o ilegibles; los de más de 50 MB no cuentan). */
  notCopied?: number
}

export interface TasksRestoreChange {
  /** Ruta relativa a la carpeta. */
  path: string
  status: 'added' | 'modified' | 'deleted'
  additions: number
  deletions: number
  /** No se puede mostrar la diferencia (binario o demasiado grande). */
  binary: boolean
  /** Se puede deshacer (los archivos de más de 50 MB no se guardan). */
  restorable: boolean
  /** Por qué no es restaurable (con `restorable:false`). */
  reason?: 'large' | 'cloud' | 'unreadable'
  /** Diff unificado (solo texto). */
  patch?: string
}

export interface TasksStorageEntry {
  /** Clave del directorio `tasks-sandbox/<key>`. */
  key: string
  /** Carpeta de Tareas asociada (null si ya no se conoce). */
  folder: string | null
  bytes: number
  cacheBytes: number
  /** true = su servidor está vivo (no se puede limpiar). */
  running: boolean
}

/**
 * Una sesión de Overdrive para «Ajustes › Uso» (F8-B198): solo cifras. Sin título, mensajes, rutas ni carpeta; el id es opaco.
 * Misma forma que lee la agregación de uso del renderer.
 */
export interface TasksUsageSession {
  id: string
  parentID?: string
  model?: { id: string; providerID: string }
  cost?: number
  tokens: { input: number; output: number; reasoning: number; cache: { read: number; write: number } }
  /** Última actividad (epoch ms). */
  updated: number
}

/** Resumen de uso de las carpetas aprobadas de Tareas (`tasks:usage:summary`). */
export interface TasksUsageSummary {
  /** `false`: en esta plataforma las tareas viven donde la app no puede leer su uso (Windows, dentro de WSL). */
  supported: boolean
  /** Carpetas cuyo registro se leyó. */
  folders: number
  /** Carpetas con registro que no se pudo leer (archivo dañado o de otra versión del motor). */
  unreadable: number
  sessions: TasksUsageSession[]
  /** Se llegó al tope de lectura: puede haber tareas más antiguas sin contar. */
  capped: boolean
}

export interface TasksStorageReport {
  entries: TasksStorageEntry[]
  screenshotsBytes: number
  /** Espacio de los puntos de restauración (`userData/restore-points`). */
  restorePointsBytes: number
  totalBytes: number
  at: number
}

// ───────────────────────────── Lote B: permisos recordados, MCP y política ─────────────────────────────

/** Permiso "siempre permitir" recordado para una carpeta. */
export interface TasksPermissionRule {
  id: string
  folder: string
  permission: string
  pattern: string
  createdAt: number
  /**
   * Guardada desde una Tarea AISLADA: solo vale dentro de la jaula. NO se aplica cuando esa carpeta se abre en Control total (ahí `bash`
   * corre fuera de la jaula). Ausente = guardada en Control total (o antes de la 1.8.19): vale en los dos modos, como siempre.
   */
  isolatedOnly?: boolean
}

/** Servidor MCP del usuario y cómo se expone en Tareas. */
export interface TasksMcpInfo {
  name: string
  type: 'local' | 'remote'
  enabled: boolean
  /** Disponible en Tareas. */
  tasks: boolean
  /** Preguntar en cada uso de sus herramientas. */
  askEachTool: boolean
  /** Hosts remotos que se suman a la red de Tareas. */
  hosts: string[]
  /** Usa OAuth: no disponible en el sandbox. */
  oauth: boolean
  /** Servidor local con variables de entorno secretas: no entra en el sandbox (F8-B79, quedarían legibles con `ps eww`). */
  localSecrets?: boolean
  /** Definido fuera de la app (config global de OpenCode): Overdrive también puede usarlo, con su interruptor. */
  external?: boolean
}

/** Política gestionada por la organización (`managed.json`), solo lectura. */
export interface ManagedPolicy {
  /** Ruta del archivo del que se leyó. */
  source: string
  disableFullAccess?: boolean
  allowedFolderRoots?: string[]
  disableCustomHosts?: boolean
  extraAllowedHosts?: string[]
  disableAlwaysAllow?: boolean
  disableRoutines?: boolean
  maxAutoArchiveDays?: number
  /** Lote C: apaga el Modo auto (aprobación automática de bajo riesgo) para toda la organización. */
  disableAutoMode?: boolean
  /** Apaga el navegador integrado del agente para toda la organización (originado en el Lote C). */
  disableBrowser?: boolean
  /** Apaga Tareas en Windows (WSL2) para toda la organización; fail-closed como el resto. Sin efecto en macOS. */
  disableWslTasks?: boolean
  /** Modo unificado: apaga el control de apps desde el chat aislado (puente de apps) para toda la organización. No afecta a `disableFullAccess`. Fail-closed. */
  disableComputerUse?: boolean
  /** Apaga la herramienta `equipo_ejecutar` (comandos aprobados que corren fuera del aislamiento de las Tareas) para toda la organización. Fail-closed. */
  disableHostCommands?: boolean
}

// ───────────────────────────── Lote C: preferencias de computer use ─────────────────────────────

/** Cómo controla el agente las apps del Mac: en segundo plano (AX, sin mover el ratón) o con el ratón y el teclado. */
export type ComputerControlMode = 'background' | 'full'

/** Preferencias persistidas de computer use (`userData/computer-prefs.json`). */
export interface ComputerPrefs {
  mode: ComputerControlMode
  /** Oculta las demás apps mientras el agente controla la pantalla. */
  hideOtherApps: boolean
  /** Vuelve a mostrarlas al terminar (Detener, fin de la sesión de control). */
  unhideOnFinish: boolean
}

/** Decisión del usuario (2026-09-28): por defecto "En segundo plano" y ocultar otras apps. */
export const DEFAULT_COMPUTER_PREFS: ComputerPrefs = { mode: 'background', hideOtherApps: true, unhideOnFinish: true }

// ───────────────────────────── Lote C: Teach mode y grabar una skill ─────────────────────────────

/** Paso de Teach mode: el agente señala un elemento y explica qué haría, sin hacer clic. */
export interface TeachStep {
  id: string
  sessionId?: string
  text: string
  title?: string
  step?: number
  total?: number
  /** Punto de pantalla (puntos), si el paso señala un elemento concreto. */
  x?: number
  y?: number
}

/** Estado de la grabación de una skill en curso (o inactiva). */
export interface SkillRecordingState {
  active: boolean
  id: string | null
  startedAt: number | null
  steps: number
  mic: 'off' | 'recording' | 'denied'
  maxSeconds: number
}

/** Un evento registrado por `cu-helper record` (`events.jsonl`). */
export interface RecordedStep {
  t: number
  type: 'click' | 'key' | 'text' | 'app' | 'scroll' | 'warning'
  app?: { name: string; bundleId: string }
  element?: { role?: string; subrole?: string; title?: string; description?: string }
  x?: number
  y?: number
  button?: 'left' | 'right'
  keys?: string
  text?: string
  /** Ruta de la captura asociada a este paso (relativa al directorio de la grabación). */
  shot?: string
}

/** Grabación completa de una skill (eventos + capturas + transcripción, ya leída del disco). */
export interface SkillRecording {
  id: string
  dir: string
  startedAt: number
  durationMs: number
  steps: RecordedStep[]
  shots: string[]
  mic: 'off' | 'recorded' | 'denied'
  transcript: string | null
  transcriptError?: string
}

/** Mensajes de main a la ventana `assist` (guía, marca temporal y grabación). */
export type AssistMessage =
  | { type: 'point'; x: number; y: number }
  | { type: 'teach'; step: TeachStep }
  | { type: 'teachClear' }
  | { type: 'recording'; state: SkillRecordingState }
  | { type: 'hide' }

// ───────────────────────────── Lote C: Modo auto ─────────────────────────────

/** Regla del clasificador que aprobó (o hubiera aprobado) algo automáticamente. */
export type AutoRuleId = 'mcp-readonly' | 'bash-readonly' | 'computer-view'

/** Ajustes persistidos del Modo auto (`userData/tasks-auto.json`). */
export interface AutoModeSettings {
  enabled: boolean
  folders: string[]
  tasks: string[]
  /** Elección explícita por conversación; prevalece sobre la carpeta. */
  taskModes?: Record<string, boolean>
  viewApps: string[]
}

/** Entrada del registro de aprobaciones automáticas. */
export interface AutoApprovalRecord {
  id: string
  at: number
  folder: string | null
  sessionId: string | null
  kind: 'permission' | 'access'
  permission: string
  patterns: string[]
  rule: AutoRuleId
  summary: string
  revocable: boolean
  revokedAt?: number
}

/** Estado completo del Modo auto para Ajustes. */
export interface AutoModeState {
  settings: AutoModeSettings
  log: AutoApprovalRecord[]
  policyDisabled: boolean
}

// ───────────────────────────── Navegador integrado: sitios permitidos ─────────────────────────────

/** Sitio (eTLD+1) con "Permitir siempre" para el navegador integrado (el «navegador propio» del Lote C ya no existe). */
export interface BrowserSite {
  site: string
  addedAt: number
}

// ───────────────────────────── Contrato ─────────────────────────────

export interface TasksInvokeContract {
  'tasks:pickFolder': { req: void; res: string | null }
  'tasks:listFolders': { req: void; res: TasksFolder[] }
  /** Autoriza una carpeta (tras confirmar en la UI). Rechaza carpetas peligrosas (/, ~, /System…). */
  'tasks:approveFolder': { req: { folder: string }; res: TasksFolder }
  /** Modo unificado (ola 2): crea y aprueba una carpeta de trabajo propia del chat (`~/Lazunox/Chats/<id>`) cuando la persona no elige carpeta. */
  'tasks:chatFolder:create': { req: void; res: TasksFolder }
  /** Modo unificado (ola 2b): índice de chats que guarda main (título y fecha por chat y carpeta) para listar el historial sin arrancar servidores. */
  'tasks:chatIndex:list': { req: void; res: ChatIndexEntry[] }
  'tasks:chatIndex:upsert': { req: ChatIndexUpsert; res: void }
  'tasks:chatIndex:remove': { req: { folder: string; sessionId?: string }; res: void }
  'tasks:removeFolder': { req: { folder: string }; res: void }
  /**
   * Arranca (o reutiliza) el servidor de una carpeta autorizada. Por defecto sandboxeado;
   * `fullAccess: true` ⇒ servidor aparte SIN sandbox, con el agente `computer` y el MCP de control del Mac.
   */
  'tasks:start': { req: { folder: string; fullAccess?: boolean }; res: TasksConnection }
  /**
   * Pone al día la copia del catálogo que leen los motores aislados. `false`: no se pudo confirmar, un envío con «Solo gratis» no debe salir.
   */
  'tasks:catalog:confirm': { req: void; res: boolean }
  /** Trabajos del servidor ya vivo de esta carpeta y modo. main decide la conexión y la ruta SDK. */
  'tasks:jobs:list': { req: { folder: string; fullAccess?: boolean; sessionID: string }; res: EngineJobsResult }
  'tasks:jobs:stop': { req: { folder: string; fullAccess?: boolean; sessionID: string; jobId: string }; res: { ok: boolean } }
  'tasks:jobs:resume': { req: { folder: string; fullAccess?: boolean; sessionID: string; jobId: string }; res: EngineJobResumeResult }
  /** Registra en main el consentimiento de acceso total (requerido por `tasks:start {fullAccess}`). */
  'tasks:grantFullAccess': { req: { folder: string }; res: void }
  /** Retira la concesión antigua de acceso total de esa carpeta y detiene ese servidor (no toca el consentimiento del equipo). */
  'tasks:revokeFullAccess': { req: { folder: string }; res: void }
  /** Estado de Control total de este equipo: consentimiento (una vez por equipo), carpeta de trabajo por defecto y bloqueo por política. */
  'tasks:fullAccess:state': { req: void; res: TasksFullAccessState }
  /** Registra el consentimiento de Control total del equipo (tras el diálogo explícito). Conserva la fecha original. */
  'tasks:fullAccess:consent': { req: void; res: TasksFullAccessState }
  /** Retira TODO el Control total (consentimiento del equipo y concesiones por carpeta) y detiene sus servidores. */
  'tasks:fullAccess:revokeAll': { req: void; res: TasksFullAccessState }
  /** Archivos modificados en la carpeta desde `since` (epoch ms). */
  'tasks:deliverables': { req: { folder: string; since: number }; res: TasksDeliverable[] }
  /** Muestra el archivo/carpeta en Finder. */
  'tasks:reveal': { req: { path: string }; res: void }
  /**
   * Abre el archivo con la app por defecto. Rechaza ejecutables/lanzadores (.app, .command,
   * .sh, .pkg… o con bit de ejecución): para esos solo `tasks:reveal`.
   */
  'tasks:openPath': { req: { path: string }; res: void }
  /** Solo escritorio: valida originales Office y crea una carpeta propia NUEVA; no arranca ni envía una tarea. */
  'tasks:chatOffice:prepare': {
    req: { files: import('./attach-office').OfficeExtractRequest[] }
    res: { folder: TasksFolder; files: TasksDeliverable[] }
  }
  /**
   * Abre un diálogo nativo para elegir archivos y los COPIA a la carpeta autorizada
   * (sin sobrescribir: añade " (2)"…). Devuelve los archivos copiados ([] si se cancela).
   */
  'tasks:importFiles': { req: { folder: string }; res: TasksDeliverable[] }
  /** Bytes de un archivo arrastrado, hasta 25 MiB; destino autorizado y escritura sin sobrescribir. Solo escritorio. */
  'tasks:attachDroppedFile': { req: { folder: string; name: string; base64: string }; res: TasksDeliverable }
  /**
   * Pegar en el compositor de Tareas: main lee el portapapeles del sistema (archivos copiados o imagen), valida
   * (regulares, sin ejecutables, topes) y los GUARDA en la carpeta autorizada sin sobrescribir. Solo escritorio.
   */
  'tasks:pasteFromClipboard': { req: { folder: string }; res: { files: TasksDeliverable[]; rejected: PasteRejected[] } }
  /** Lee un archivo de una carpeta autorizada para previsualizarlo (texto recortado / imagen). */
  /** `posters` (solo MP4): como en `extras:chatFile:info`. */
  'tasks:previewFile': { req: { path: string; maxBytes?: number; posters?: boolean }; res: TasksFilePreview }
  /** Revisa la calidad de un Word/Excel/PowerPoint de una carpeta autorizada (sin tocarlo): alimenta el indicador de la tarjeta del archivo. */
  'tasks:reviewFile': { req: { path: string }; res: TasksFileReview }

  /** Proyecto (nombre + instrucciones) de una carpeta autorizada. */
  'tasks:project:get': { req: { folder: string }; res: TasksProject }
  'tasks:project:save': {
    req: { folder: string; name?: string; instructions?: string; links?: string[]; memoryEnabled?: boolean }
    res: TasksProject
  }
  /** Memoria del proyecto: `.lazunox/memoria.md` dentro de la carpeta (notas que el agente escribía sin aprobación; se conserva por compatibilidad). */
  'tasks:memory:get': { req: { folder: string }; res: TasksMemory }
  'tasks:memory:save': { req: { folder: string; content: string }; res: TasksMemory }
  'tasks:memory:delete': { req: { folder: string }; res: TasksMemory }

  /**
   * Memoria APRENDIDA (decisión del dueño, 2026-10-07): el agente PROPONE, el usuario aprueba desde una
   * tarjeta, y solo entonces `main` la guarda en `userData/memoria/` (nunca dentro de la carpeta). `folder`
   * es opcional: sin él solo se ve/toca la memoria global; con él, también la de ese proyecto.
   */
  'tasks:learn:get': { req: { folder?: string }; res: LearnedMemoryBundle }
  'tasks:learn:accept': { req: { folder?: string; proposals: LearnedMemoryProposal[] }; res: LearnedMemoryBundle }
  'tasks:learn:remove': { req: { alcance: LearnedMemoryScope; folder?: string; id: string }; res: LearnedMemoryBundle }
  'tasks:learn:clear': { req: { alcance: LearnedMemoryScope; folder?: string }; res: LearnedMemoryBundle }
  // Memoria de Chat y Code (pantalla «Memoria»): `folder` es la carpeta de un proyecto de Code (sin exigir que sea una carpeta de Tareas).
  'tasks:mem:get': { req: { folder?: string }; res: LearnedMemoryBundle }
  'tasks:mem:accept': { req: { folder?: string; proposals: LearnedMemoryProposal[] }; res: LearnedMemoryBundle }
  'tasks:mem:update': {
    req: { alcance: LearnedMemoryScope; folder?: string; id: string; tipo?: LearnedMemoryType; texto?: string }
    res: LearnedMemoryUpdateResult
  }
  'tasks:mem:remove': { req: { alcance: LearnedMemoryScope; folder?: string; id: string }; res: LearnedMemoryBundle }
  'tasks:mem:clear': { req: { alcance: LearnedMemoryScope; folder?: string }; res: LearnedMemoryBundle }
  'tasks:mem:forgetAll': { req: void; res: void }
  // Instrucciones del proyecto de Code: el AGENTS.md de la carpeta (el motor lo lee por su cuenta).
  'tasks:instr:get': { req: { folder: string }; res: TasksAgentsMd }
  'tasks:instr:save': { req: { folder: string; content: string }; res: TasksAgentsMd }

  /**
   * Skill APRENDIDA (decisión del dueño, 2026-10-07): el agente propone con un bloque ```lazunox-skill```,
   * el usuario aprueba desde una tarjeta, y solo entonces `main` escribe `.opencode/skills/<name>/SKILL.md`
   * dentro de la carpeta (OpenCode la descubre ahí). Nunca sobrescribe: si el nombre ya existe, se rechaza.
   */
  'tasks:skill:accept': { req: { folder: string; name: string; description: string; body: string }; res: LearnedSkillResult }
  /** Nombres de skills de esta carpeta que ya pasaron por la tarjeta (propias o marcadas «Conservar»). */
  'tasks:skill:approved': { req: { folder: string }; res: string[] }
  /** «Conservar»: aprueba una skill que apareció en `.opencode/skills/` sin pasar por la tarjeta. */
  'tasks:skill:trust': { req: { folder: string; name: string }; res: string[] }
  /** Borra `<folder>/.opencode/skills/<name>/` entera (la propuso el agente o apareció sin revisar). */
  'tasks:skill:remove': { req: { folder: string; name: string }; res: string[] }

  /**
   * Cola de memoria/skills que una RUTINA propuso en una ejecución desatendida (decisión del dueño,
   * 2026-10-07): nadie estaba mirando para aprobar en el momento, así que queda pendiente de revisión.
   * Vive aparte de `tasks:learn:*`/`tasks:skill:*` (esos son para tareas interactivas, con alguien delante).
   */
  'tasks:learn:pending:list': { req: void; res: PendingLearnedState }
  'tasks:learn:pending:acceptMemory': { req: { id: string; proposals: LearnedMemoryProposal[] }; res: PendingAcceptMemoryResult }
  'tasks:learn:pending:acceptSkill': { req: { id: string; name: string; description: string; body: string }; res: PendingAcceptSkillResult }
  'tasks:learn:pending:discard': { req: { id: string }; res: PendingLearnedState }
  'tasks:learn:pending:discardAll': { req: void; res: PendingLearnedState }
  /** "Entendido" sobre el aviso de descartados por tope: vuelve el contador a 0. */
  'tasks:learn:pending:ackDropped': { req: void; res: PendingLearnedState }

  /**
   * Visor de documentos dentro de Tareas (Fase 0 del plan del visor, decisión del dueño,
   * 2026-10-07): PDF/Word/Excel/PowerPoint se muestran en una vista nativa aislada (su propio
   * esquema y sesión, `src/main/viewer/`), nunca en la ventana principal. `open` revalida la
   * carpeta, detecta el tipo por bytes mágicos y emite un token de un solo uso; `attach` sincroniza
   * el hueco del panel «Documento» con la vista nativa (mismo patrón que `browser:attach`).
   */
  'tasks:viewer:open': { req: { path: string; lang: 'es' | 'en'; theme: 'light' | 'dark'; openingId: string }; res: ViewerOpenResult }
  'tasks:presentPptx': { req: { path: string }; res: void }
  'tasks:viewer:attach': { req: { rect: ViewerRect; visible: boolean }; res: boolean }
  'tasks:viewer:close': { req: { openingId: string; reason?: 'timeout' | 'error' }; res: void }

  /** Lista blanca de red efectiva para los servidores Tareas sandboxeados (egress proxy). */
  'tasks:network:state': { req: void; res: NetworkPolicyState }
  /** Interruptores "PyPI"/"npm"/"búsqueda web" de la lista blanca por defecto. */
  'tasks:network:setToggle': { req: { key: NetworkToggleKey; value: boolean }; res: NetworkPolicyState }
  /** "Permitir siempre" / "Mantener bloqueado" / quitar decisión para un host (persistido). */
  'tasks:network:setHost': { req: { host: string; decision: 'allow' | 'block' | 'unset' }; res: NetworkPolicyState }
  /** "Permitir esta vez" tras una tarjeta de bloqueo: solo para los servidores ya arrancados de esa carpeta. */
  'tasks:network:setException': { req: NetworkHostException; res: NetworkPolicyState }
  'tasks:network:allowOnce': { req: { folder: string; host: string }; res: void }

  /** "Permitir borrar" concedido para esta tarea (Seatbelt: `file-write-unlink` en la carpeta). */
  'tasks:deleteGrant:get': { req: { folder: string }; res: boolean }
  /** Concede/retira "Permitir borrar" (reinicia el servidor sandboxeado si estaba en marcha). */
  'tasks:deleteGrant:set': { req: { folder: string; allowed: boolean }; res: boolean }

  'routines:list': { req: void; res: ScheduledRoutine[] }
  'routines:save': { req: RoutineInput; res: ScheduledRoutine }
  'routines:delete': { req: { id: string }; res: void }
  'routines:toggle': { req: { id: string; enabled: boolean }; res: ScheduledRoutine }
  /** "Ejecutar ahora": responde en cuanto la ejecución arranca. */
  'routines:runNow': { req: { id: string }; res: RoutineRunRecord }
  'routines:history': { req: { id?: string; limit?: number }; res: RoutineRunRecord[] }
  'routines:preview': { req: { schedule: RoutineSchedule }; res: SchedulePreview }
  'routines:inbox:list': { req: void; res: RoutineInboxItem[] }
  'routines:inbox:resolve': { req: { id: string; action: RoutineInboxAction }; res: RoutineInboxItem[] }

  /** Estado del helper nativo y permisos de macOS. */
  'computer:status': { req: void; res: ComputerStatus }
  /** Lanza los prompts de macOS y abre Ajustes › Privacidad (Accesibilidad / Grabación de pantalla). */
  'computer:requestPermissions': { req: void; res: void }
  /** Solo la app instalada en macOS. Main calcula el alcance y exige confirmación nativa. Nunca concede permisos. */
  'computer:repairPermissions': { req: void; res: MacRepairResult }
  /** La interfaz esperó ~90 s y siguen faltando permisos: main lo anota en el registro de problemas (con lo que dice el helper). */
  'computer:reportPermsStall': { req: void; res: void }
  /** Guía de un clic para permisos que no se conceden solos: abre el panel, muestra Lazunox.app en Finder y copia su ruta. */
  'computer:guideAppAccess': { req: { pane: 'screen' | 'allFiles' }; res: { path: string | null } }
  /**
   * Windows: la tarjeta de consentimiento (sustituye a los permisos TCC). `show` abre/rearma, `check`/`uncheck` la casilla
   * «Entiendo», `confirm` concede (solo si está armada), `revoke` lo retira y detiene el control. En macOS: PLATFORM_UNSUPPORTED.
   */
  'computer:winConsent': { req: { action: ComputerWinConsentAction }; res: ComputerWinConsentResult }
  /** Windows: las últimas entradas del registro auditable, la más reciente primero. En macOS: PLATFORM_UNSUPPORTED. */
  'computer:auditLog': { req: void; res: ComputerAuditRow[] }
  /**
   * Kill-switch (lo ejecuta el proceso principal, desde cualquier vista): marca el estado parado,
   * aborta toda sesión en curso de los servidores de acceso total, mata los `cu-helper` en vuelo y
   * avisa al renderer y al overlay.
   */
  'computer:stop': { req: void; res: void }
  /**
   * «Detener» de un chat aislado (modo unificado): si ESA sesión usó o espera el control de apps (concesiones, tarjeta pendiente o plan
   * aprobado) hace el mismo Detener global que `computer:stop` y devuelve `stopped: true`; si no, no toca nada (`stopped: false`) para no
   * mostrar «control detenido» en un chat que nunca usó apps. A diferencia de `computer:stop`, los turnos de las conversaciones que no se
   * detienen conservan su origen (`TurnOrigins.stopControl`).
   */
  'computer:stopSession': { req: { sessionId: string }; res: { stopped: boolean } }
  /** "Reanudar control": acción explícita del usuario; quita la parada. */
  'computer:resume': { req: void; res: void }
  /** Estado actual del kill-switch (y del atajo global). */
  'computer:state': { req: void; res: ComputerKillState }
  /**
   * Sesión de control activa (p.ej. al empezar una tarea de acceso completo): muestra el overlay
   * y la píldora "La IA controla tu Mac" y no los oculta por inactividad hasta `active: false`.
   * `label` = texto opcional para la píldora. `sessionId` = sesión (tarea raíz) de OpenCode ocupada,
   * para relacionar la aprobación del plan con la tarea.
   */
  'computer:session': {
    req: { active: boolean; label?: string; sessionId?: string; folder?: string; isolated?: boolean; sessionIds?: string[] }
    res: void
  }
  /** Lista de apps concedidas (con nivel) y denegadas, para la pantalla de permisos. */
  'computer:grants': { req: void; res: GrantsSnapshot }
  /** Concede (o cambia el nivel de) una app manualmente desde Ajustes. */
  'computer:setGrant': { req: { bundleId: string; name: string; tier: AppTier }; res: GrantsSnapshot }
  /** Quita la concesión de una app (vuelve a "sin decidir": se pedirá de nuevo). */
  'computer:revokeGrant': { req: { bundleId: string }; res: GrantsSnapshot }
  /** Añade una app a la lista de denegadas (nunca se le pedirá acceso; toda acción se rechaza). */
  'computer:denyApp': { req: { bundleId: string; name: string }; res: GrantsSnapshot }
  /** Quita una app de la lista de denegadas. */
  'computer:undenyApp': { req: { bundleId: string }; res: GrantsSnapshot }
  /**
   * Respuesta del usuario a una tarjeta `computer:accessRequest` pendiente (herramienta
   * `request_access`). `feedback` = el usuario pidió cambios ("Editar") en vez de aprobar: no se
   * concede nada (aunque `decisions` traiga algo, se ignora) y el texto vuelve al agente en el
   * resultado de la herramienta para que replantee el plan.
   * `approvePlan` = aprueba el plan de la tarjeta aunque no se conceda ninguna app (plan sin apps).
   * `cancel` = Esc, ✕ o "Cancelar": no toca ninguna concesión ni aprueba nada (`decisions` puede ser `[]`).
   */
  /** Respuesta a una tarjeta de `equipo` (`tasks:hostExec:approval`). Una id desconocida o ya resuelta no hace nada. */
  'tasks:hostExec:respond': { req: { id: string; decision: HostExecDecision }; res: void }
  /** Tarjetas de `equipo` pendientes (para repintarlas al abrir la ventana). */
  'tasks:hostExec:pending': { req: void; res: HostExecApprovalRequest[] }
  /** Respuesta a una tarjeta de conector (`tasks:connector:approval`). */
  'tasks:connector:respond': { req: { id: string; decision: ConnectorDecision }; res: void }
  'tasks:connector:pending': { req: void; res: ConnectorApprovalRequest[] }
  'computer:respondAccess': {
    req: {
      id: string
      decisions: Array<{ bundleId: string; name: string; decision: AccessDecision }>
      feedback?: string
      approvePlan?: boolean
      cancel?: boolean
      /** 'session' (por defecto): lo aprobado vale solo esta sesión; 'always': permanente (Ajustes). */
      scope?: 'session' | 'always'
      /** «Denegar» además bloquea para siempre; sin esto, solo esta sesión. */
      alsoBlock?: boolean
    }
    res: void
  }
  /**
   * Revoca la aprobación del plan de una sesión (botón "Revocar", o al archivar/borrar la tarea):
   * la siguiente acción del agente en esa tarea vuelve a pedir un plan.
   */
  'computer:revokePlan': { req: { sessionId: string }; res: void }
  /** Ids de las sesiones con el plan aprobado ahora mismo (para pintar "Plan aprobado" al cargar). */
  'computer:approvedPlans': { req: void; res: string[] }
  /**
   * "Editar en Lazunox" desde la píldora: trae la ventana principal al frente (acción EXPLÍCITA del
   * usuario, la única que activa Lazunox fuera de que él lo pida) para escribir el feedback de una
   * tarjeta `request_access` con más espacio que la píldora.
   */
  'computer:showMainWindow': { req: void; res: void }
  /** Solo en la ventana principal. «check» confirma que el turno todavía controla el equipo sin mover la ventana. */
  'computer:chatLayout': { req: { sessionId: string; layout: 'note' | 'chat' | 'flip' | 'check'; height?: number }; res: boolean }
  /** El renderer indica qué tarea raíz espera una respuesta humana durante el control de pantalla. */
  'computer:promptVisible': { req: { visible: boolean; sessionId?: string }; res: void }

  /** Estado actual (ajuste + si el bloqueo está activo). */
  'tasks:keepAwakeState': { req: void; res: KeepAwakeState }
  /** Cambia el ajuste "Mantener el Mac despierto mientras corren tareas" (persistido). */
  'tasks:keepAwakeSetting': { req: { enabled: boolean }; res: KeepAwakeState }
  /**
   * El renderer avisa si hay o no tareas en curso (running/waiting) en cualquier carpeta de
   * Tareas; main activa/desactiva el `powerSaveBlocker` según el ajuste.
   */
  'tasks:keepAwakeActive': { req: { active: boolean }; res: KeepAwakeState }

  // ── Lote B: carpetas ──
  /** Conjunto de carpetas (principal, vinculadas y de confianza) de un espacio. */
  'tasks:folders:get': { req: { folder: string }; res: TasksFolderSet }
  /** El nivel de acceso de la Ficha cambió: relanza el servidor aislado de la carpeta si está ocioso. */
  'tasks:access:apply': { req: { folder: string }; res: 'restarted' | 'later' | 'none' }
  /** Comprueba si una carpeta se puede autorizar/vincular (con motivo accionable si no). */
  'tasks:folders:check': { req: { path: string }; res: FolderCheck }
  /** Vincula una carpeta adicional; `restart` (por defecto true) reinicia el sandbox solo si está en marcha. */
  'tasks:folders:link': {
    req: { folder: string; path: string; mode: FolderAccessMode; trust?: boolean; restart?: boolean }
    res: TasksFolderSet & { restarted: boolean }
  }
  'tasks:folders:unlink': {
    req: { folder: string; path: string; restart?: boolean }
    res: TasksFolderSet & { restarted: boolean }
  }
  'tasks:trusted:list': { req: void; res: TrustedFolder[] }
  'tasks:trusted:set': { req: { path: string; mode: FolderAccessMode }; res: TrustedFolder[] }
  'tasks:trusted:remove': { req: { path: string }; res: TrustedFolder[] }
  /** Política gestionada por la organización (null = sin política). */
  'tasks:policy': { req: void; res: ManagedPolicy | null }

  /** Presentaciones con diseño premium (ArtCraft, opcional, bajo demanda): el botón de Ajustes ES el consentimiento. */
  'craft:status': { req: void; res: CraftUiSnapshot }
  'craft:install': { req: void; res: CraftInstallResult }
  'craft:cancel': { req: void; res: void }
  'craft:remove': { req: void; res: void }

  /**
   * Node.js y uv de la app (F8-B195), para los conectores locales: se descargan bajo demanda de las releases oficiales con huella fijada
   * (la preparación inicial o el botón «Instalar lo necesario» ES el consentimiento). Clase X en el celular.
   */
  'runtimes:status': { req: void; res: RuntimesSnapshot }
  'runtimes:install': { req: void; res: RuntimesInstallResult }
  'runtimes:cancel': { req: void; res: void }
  'runtimes:remove': { req: void; res: void }
  'video:imageSearchStatus': { req: void; res: VideoImageSearchStatus }
  'video:imageSearchSave': { req: { provider: VideoImageProvider; key?: string }; res: { ok: boolean } }
  'video:status': { req: void; res: VideoSnapshot }
  'video:install': { req: void; res: VideoInstallResult }
  'video:cancel': { req: void; res: void }
  'video:remove': { req: void; res: void }

  /** Revisión de arranque («Preparando Lazunox»): agrega motor, ArtCraft, permisos, ayudante, entorno aislado y disco. Solo mira, sin red. */
  'preflight:run': { req: void; res: PreflightReport }
  'preflight:wsl': { req: void; res: WslInstallResult }
  'preflight:wsl:restart': { req: void; res: { ok: boolean } }
  /** Una instalación de la pantalla falló: se anota en el registro de problemas y vuelve el detalle redactado para «Copiar detalle». */
  'preflight:fail': { req: { id: PreflightId; code?: string; message?: string }; res: { detail: string } }
  /** «Confiar en la firma» (solo macOS): `cancelled` = la persona canceló el aviso de macOS (no es un error). */
  'preflight:trust': { req: void; res: { ok: boolean; error?: 'cancelled' | 'failed' | 'unavailable'; message?: string } }
  'preflight:trust:remove': { req: void; res: { ok: boolean; error?: 'cancelled' | 'failed' | 'unavailable'; message?: string } }

  /** «Doctor»: revisa permisos, herramientas internas y componentes opcionales y devuelve qué funciona y qué falta (solo mira). */
  'doctor:run': { req: void; res: DoctorReport }
  /**
   * Estado del entorno aislado (Windows: distro por instalar, instalando, lista, rota…). Solo lectura. `force` salta la caché de
   * 5 s de main (botón «Volver a comprobar»); sin él se usa la caché.
   */
  'tasks:sandbox:status': { req: { force?: boolean } | undefined; res: TasksSandboxStatus }
  /** Instala o repara el entorno aislado (solo Windows, solo si hace falta). El avance llega por `tasks:sandbox:progress`. */
  'tasks:sandbox:setup': { req: void; res: TasksSandboxStatus }
  /** Cancela la instalación en curso (efectiva hasta justo antes de importar la distro). */
  'tasks:sandbox:cancel': { req: void; res: TasksSandboxStatus }
  // ── Lote B: actividad, tareas, preferencias y almacenamiento ──
  /** Instantánea actual de tareas activas y servidores (también llega por el evento `tasks:activity`). */
  'tasks:activity': { req: void; res: TasksActivitySnapshot }
  /** El renderer avisa qué servidor está mirando (para no notificar lo que el usuario ya ve). */
  'tasks:viewing': { req: { folder: string | null; fullAccess?: boolean }; res: void }
  'tasks:tasks:list': { req: void; res: TasksTaskMeta[] }
  'tasks:tasks:setMeta': {
    req: { sessionId: string; folder: string; fullAccess: boolean; title?: string; pinned?: boolean; group?: string | null }
    res: TasksTaskMeta
  }
  'tasks:tasks:forget': { req: { sessionId: string }; res: void }
  'tasks:prefs:get': { req: void; res: TasksPrefs }
  'tasks:prefs:set': {
    req: {
      autoArchiveDays?: number
      idleStopMinutes?: number
      stallWarnMinutes?: number
      maxServers?: number
      sandboxDenialNotices?: boolean
      notify?: Partial<TasksNotifyPrefs>
    }
    res: TasksPrefs
  }
  'tasks:storage:report': { req: void; res: TasksStorageReport }
  /** Uso (tokens y costo por sesión) de las tareas de las carpetas aprobadas, leído de sus registros aislados. Solo la ventana principal (clase X en el celular). */
  'tasks:usage:summary': { req: void; res: TasksUsageSummary }
  /** Limpia la caché (`cache`) o todo el directorio, incluido el historial (`all`), de un servidor parado. */
  'tasks:storage:clean': { req: { key: string; scope: 'cache' | 'all' }; res: TasksStorageReport }
  'tasks:storage:cleanScreenshots': { req: void; res: TasksStorageReport }
  /** Borra todos los puntos de restauración (las tareas dejan de poder deshacer sus cambios). */
  'tasks:storage:cleanRestorePoints': { req: void; res: TasksStorageReport }

  // ── Puntos de restauración ──
  'tasks:restore:create': { req: { folder: string; sessionId: string; label: string }; res: TasksRestorePoint }
  'tasks:restore:list': { req: { folder: string; sessionId: string }; res: TasksRestorePoint[] }
  'tasks:restore:changes': { req: { folder: string; pointId: string }; res: { changes: TasksRestoreChange[]; truncated: boolean } }
  'tasks:restore:apply': {
    req: { folder: string; pointId: string; paths?: string[] }
    res: { restored: number; trashed: number; undoPointId: string; failed: Array<{ path: string; reason: string }> }
  }
  /** Borra los puntos de una tarea (al eliminarla). */
  'tasks:restore:forget': { req: { sessionId: string }; res: void }

  // ── Lote B: proyecto, MCP y permisos recordados ──
  'tasks:agentsMd:get': { req: { folder: string }; res: TasksAgentsMd }
  'tasks:agentsMd:save': { req: { folder: string; content: string }; res: TasksAgentsMd }
  'tasks:mcp:list': { req: void; res: TasksMcpInfo[] }
  'tasks:mcp:set': { req: { name: string; tasks?: boolean; askEachTool?: boolean }; res: TasksMcpInfo[] }
  'tasks:rules:list': { req: { folder?: string }; res: TasksPermissionRule[] }
  'tasks:rules:add': { req: { folder: string; permission: string; patterns: string[] }; res: TasksPermissionRule[] }
  'tasks:rules:remove': { req: { id: string }; res: TasksPermissionRule[] }

  // ── Lote B: archivos ──
  /** Comprime archivos en un zip (diálogo de guardado). Devuelve la ruta o null si se cancela. */
  'tasks:zip': { req: { paths: string[]; suggestedName?: string }; res: string | null }
  /** Vista rápida de macOS (QuickLook) del archivo. */
  'tasks:quickLook': { req: { path: string }; res: void }
  /** Guarda una transcripción en Markdown (diálogo de guardado). Devuelve la ruta o null si se cancela. */
  'tasks:exportMarkdown': { req: { suggestedName: string; content: string }; res: string | null }
  /** Convierte un `.html`/`.htm` entregable a PDF (sin red) y devuelve el nuevo entregable. */
  'tasks:htmlToPdf': { req: { path: string }; res: TasksDeliverable }

  // ── Lote C: preferencias de computer use ──
  'computer:prefs:get': { req: void; res: ComputerPrefs }
  'computer:prefs:set': { req: Partial<ComputerPrefs>; res: ComputerPrefs }
  /** Respuesta de la ventana `assist` a un paso de Teach mode. */
  'computer:teachRespond': { req: { id: string; action: 'next' | 'exit' }; res: void }
  'computer:record:start': { req: { mic: boolean }; res: SkillRecordingState }
  /** Termina (o descarta) la grabación en curso. Solo la ventana `assist` puede invocarlo. */
  'computer:record:stop': { req: { discard?: boolean }; res: SkillRecording | null }
  /**
   * Copia las capturas de una grabación a la carpeta de la tarea y devuelve el prompt (en
   * español) para que el agente proponga generalizarla a una skill.
   */
  'computer:record:prepare': { req: { id: string; folder: string; includeTyped: boolean }; res: { prompt: string; relDir: string } }

  // ── Lote C: Modo auto (los handlers los registra C3) ──
  'tasks:auto:state': { req: void; res: AutoModeState }
  'tasks:auto:set': {
    req: {
      enabled?: boolean
      folder?: { path: string; on: boolean }
      task?: { sessionId: string; on: boolean }
      viewApps?: string[]
    }
    res: AutoModeState
  }
  'tasks:auto:revoke': { req: { id: string }; res: AutoModeState }
  'tasks:auto:clearLog': { req: void; res: AutoModeState }
  /** El renderer pide considerar una petición de acceso a apps a mitad de tarea (vía rápida). */
  /** `note`: motivo del revisor por IA cuando ya se llegó al tope de bloqueos y la tarjeta queda para la persona (V29). */
  'tasks:auto:consider': { req: { folder: string; fullAccess: boolean; requestId: string }; res: { auto: boolean; note?: string } }
  /** Interrumpe la revisión de la tarea. El siguiente envío aceptado solo reabre las revisiones futuras. */
  'tasks:auto:turn': { req: { folder: string; fullAccess: boolean; sessionId: string; stopped: boolean }; res: void }
  /** V29: la persona aprobó una petición de esta tarea; se corta la racha de bloqueos seguidos del revisor. */
  'tasks:auto:personApproved': { req: { sessionId: string }; res: void }
}

export interface TasksEventContract {
  'tasks:server': TasksServerInfo
  'routines:changed': ScheduledRoutine[]
  'routines:run': RoutineRunRecord
  'routines:inbox': RoutineInboxItem[]
  'computer:action': ComputerActionEvent
  /** Estado del acompañamiento local. No concede permisos ni llega al teléfono. */
  'computer:chatStatus': { state: 'active' | 'waiting' | 'idle'; sessionId?: string; expand?: true }
  /** Tarjeta de aprobación de un comando de `equipo` (fuera del aislamiento), pedida por main. */
  'tasks:hostExec:approval': HostExecApprovalRequest
  /** La tarjeta de `equipo` con ese id ya se resolvió (respuesta, tiempo agotado o tarea terminada). */
  'tasks:hostExec:approvalDone': { id: string }
  /** Tarjeta de aprobación de una herramienta de un conector de la persona, pedida por main. */
  'tasks:connector:approval': ConnectorApprovalRequest
  'tasks:connector:approvalDone': { id: string }
  /** Se detuvo el control (atajo global Cmd+Shift+Escape o computer:stop). */
  'computer:stopped': { at: number }
  /** Solo para la ventana principal. Turnos aislados que estaban controlando la pantalla al detenerla. */
  'computer:isolatedStopped': { at: number; sessionIds: string[] }
  /** Cambio del kill-switch (parada, reanudación o fallo al registrar el atajo global). */
  'computer:killState': ComputerKillState
  /** Solo para las ventanas del overlay de control (no se difunde al resto). */
  'computer:overlay': ComputerOverlayMessage
  /** Tarjeta "¿Permitir que el agente use X?" (herramienta MCP `request_access`). */
  'computer:accessRequest': AccessRequest
  /** La tarjeta `request_access` con ese id ya se resolvió (en cualquier vista): las demás deben cerrarla. */
  'computer:accessResolved': { id: string }
  /** Cambió la aprobación del plan de una sesión (aprobado o revocado). */
  'computer:planState': PlanApprovalState
  /** El agente pidió apps bloqueadas (sin tarjeta): el hilo avisa quién las bloqueó, por qué y qué hacer. */
  'computer:blockedApps': BlockedAppsEvent
  /** El proxy de egress de un servidor sandboxeado bloqueó una conexión (host fuera de lista blanca). */
  'tasks:networkBlocked': NetworkBlockedEvent
  /** Lote B: instantánea de actividad (tareas activas y servidores) del monitor de main. */
  'tasks:activity': TasksActivitySnapshot
  /** Avance de la instalación del entorno aislado y su estado final. */
  'preflight:updated': PreflightReport
  'tasks:sandbox:progress': TasksSandboxStatus

  // ── Lote C ──
  /** Solo para la ventana `assist` (Teach mode y píldora de grabación). */
  'computer:assist': AssistMessage
  'computer:recordDone': SkillRecording
  /** El Modo auto aprobó algo automáticamente (para el aviso "Aprobado por el modo auto: …"). */
  'tasks:auto:approved': AutoApprovalRecord
  /** Cambió la cola de pendientes de Rutinas (se encoló algo nuevo, o el dueño aceptó/descartó). Nunca al celular. */
  'tasks:learn:pending:changed': PendingLearnedState
  /** Aviso de la vista nativa del visor (Escape, se cayó el proceso, terminó de cargar, falló la carga). */
  'tasks:viewer:event': { type: ViewerEventType; openingId: string }
}

export type TasksInvokeChannel = keyof TasksInvokeContract
export type TasksEventChannel = keyof TasksEventContract
export type TasksRequest<C extends TasksInvokeChannel> = TasksInvokeContract[C]['req']
export type TasksResponse<C extends TasksInvokeChannel> = TasksInvokeContract[C]['res']

export const TASKS_INVOKE_CHANNELS = [
  'tasks:pickFolder',
  'tasks:listFolders',
  'tasks:approveFolder',
  'tasks:chatFolder:create',
  'tasks:chatIndex:list',
  'tasks:chatIndex:upsert',
  'tasks:chatIndex:remove',
  'tasks:removeFolder',
  'tasks:start',
  'tasks:catalog:confirm',
  'tasks:jobs:list',
  'tasks:jobs:stop',
  'tasks:jobs:resume',
  'tasks:grantFullAccess',
  'tasks:revokeFullAccess',
  'tasks:fullAccess:state',
  'tasks:fullAccess:consent',
  'tasks:fullAccess:revokeAll',
  'tasks:deliverables',
  'tasks:reveal',
  'tasks:openPath',
  'tasks:chatOffice:prepare',
  'tasks:importFiles',
  'tasks:attachDroppedFile',
  'tasks:pasteFromClipboard',
  'tasks:previewFile',
  'tasks:reviewFile',
  'tasks:project:get',
  'tasks:project:save',
  'tasks:memory:get',
  'tasks:memory:save',
  'tasks:memory:delete',
  'tasks:learn:get',
  'tasks:learn:accept',
  'tasks:learn:remove',
  'tasks:learn:clear',
  'tasks:mem:get',
  'tasks:mem:accept',
  'tasks:mem:update',
  'tasks:mem:remove',
  'tasks:mem:clear',
  'tasks:mem:forgetAll',
  'tasks:instr:get',
  'tasks:instr:save',
  'tasks:skill:accept',
  'tasks:skill:approved',
  'tasks:skill:trust',
  'tasks:skill:remove',
  'tasks:learn:pending:list',
  'tasks:learn:pending:acceptMemory',
  'tasks:learn:pending:acceptSkill',
  'tasks:learn:pending:discard',
  'tasks:learn:pending:discardAll',
  'tasks:learn:pending:ackDropped',
  'tasks:viewer:open',
  'tasks:presentPptx',
  'tasks:viewer:attach',
  'tasks:viewer:close',
  'tasks:network:state',
  'tasks:network:setToggle',
  'tasks:network:setHost',
  'tasks:network:setException',
  'tasks:network:allowOnce',
  'tasks:deleteGrant:get',
  'tasks:deleteGrant:set',
  'routines:list',
  'routines:save',
  'routines:delete',
  'routines:toggle',
  'routines:runNow',
  'routines:history',
  'routines:preview',
  'routines:inbox:list',
  'routines:inbox:resolve',
  'computer:status',
  'computer:requestPermissions',
  'computer:repairPermissions',
  'computer:reportPermsStall',
  'computer:guideAppAccess',
  'computer:winConsent',
  'computer:auditLog',
  'computer:stop',
  'computer:stopSession',
  'computer:resume',
  'computer:state',
  'computer:session',
  'computer:grants',
  'computer:setGrant',
  'computer:revokeGrant',
  'computer:denyApp',
  'computer:undenyApp',
  'computer:respondAccess',
  'tasks:hostExec:respond',
  'tasks:hostExec:pending',
  'tasks:connector:respond',
  'tasks:connector:pending',
  'computer:revokePlan',
  'computer:approvedPlans',
  'computer:showMainWindow',
  'computer:chatLayout',
  'computer:promptVisible',
  'tasks:keepAwakeState',
  'tasks:keepAwakeSetting',
  'tasks:keepAwakeActive',
  'tasks:folders:get',
  'tasks:access:apply',
  'tasks:folders:check',
  'tasks:folders:link',
  'tasks:folders:unlink',
  'tasks:trusted:list',
  'tasks:trusted:set',
  'tasks:trusted:remove',
  'tasks:policy',
  'craft:status',
  'craft:install',
  'craft:cancel',
  'craft:remove',
  'runtimes:status',
  'runtimes:install',
  'runtimes:cancel',
  'runtimes:remove',
  'video:imageSearchStatus',
  'video:imageSearchSave',
  'video:status',
  'video:install',
  'video:cancel',
  'video:remove',
  'preflight:run',
  'preflight:wsl',
  'preflight:wsl:restart',
  'preflight:fail',
  'preflight:trust',
  'preflight:trust:remove',
  'doctor:run',
  'tasks:sandbox:status',
  'tasks:sandbox:setup',
  'tasks:sandbox:cancel',
  'tasks:activity',
  'tasks:viewing',
  'tasks:tasks:list',
  'tasks:tasks:setMeta',
  'tasks:tasks:forget',
  'tasks:prefs:get',
  'tasks:prefs:set',
  'tasks:storage:report',
  'tasks:usage:summary',
  'tasks:storage:clean',
  'tasks:storage:cleanScreenshots',
  'tasks:storage:cleanRestorePoints',
  'tasks:restore:create',
  'tasks:restore:list',
  'tasks:restore:changes',
  'tasks:restore:apply',
  'tasks:restore:forget',
  'tasks:agentsMd:get',
  'tasks:agentsMd:save',
  'tasks:mcp:list',
  'tasks:mcp:set',
  'tasks:rules:list',
  'tasks:rules:add',
  'tasks:rules:remove',
  'tasks:zip',
  'tasks:quickLook',
  'tasks:exportMarkdown',
  'tasks:htmlToPdf',
  'computer:prefs:get',
  'computer:prefs:set',
  'computer:teachRespond',
  'computer:record:start',
  'computer:record:stop',
  'computer:record:prepare',
  'tasks:auto:state',
  'tasks:auto:set',
  'tasks:auto:revoke',
  'tasks:auto:clearLog',
  'tasks:auto:consider',
  'tasks:auto:turn',
  'tasks:auto:personApproved'
] as const satisfies readonly TasksInvokeChannel[]

export const TASKS_EVENT_CHANNELS = [
  'tasks:server',
  'routines:changed',
  'routines:run',
  'routines:inbox',
  'computer:action',
  'computer:chatStatus',
  'computer:stopped',
  'computer:isolatedStopped',
  'computer:killState',
  'computer:overlay',
  'computer:accessRequest',
  'computer:accessResolved',
  'tasks:hostExec:approval',
  'tasks:hostExec:approvalDone',
  'tasks:connector:approval',
  'tasks:connector:approvalDone',
  'computer:planState',
  'computer:blockedApps',
  'tasks:networkBlocked',
  'tasks:activity',
  'preflight:updated',
  'tasks:sandbox:progress',
  'computer:assist',
  'computer:recordDone',
  'tasks:auto:approved',
  'tasks:learn:pending:changed',
  'tasks:viewer:event'
] as const satisfies readonly TasksEventChannel[]

type Missing<All extends string, Listed extends string> = Exclude<All, Listed>
const _inv: Missing<TasksInvokeChannel, (typeof TASKS_INVOKE_CHANNELS)[number]> extends never ? true : never = true
const _evt: Missing<TasksEventChannel, (typeof TASKS_EVENT_CHANNELS)[number]> extends never ? true : never = true
void _inv
void _evt

/** API expuesta en `window.api.tasks`. */
export interface TasksApi {
  invoke<C extends TasksInvokeChannel>(
    channel: C,
    ...args: TasksRequest<C> extends void ? [] : [req: TasksRequest<C>]
  ): Promise<IpcResult<TasksResponse<C>>>
  on<C extends TasksEventChannel>(channel: C, listener: (payload: TasksEventContract[C]) => void): () => void
}

export const WEEKDAYS_ES = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'] as const

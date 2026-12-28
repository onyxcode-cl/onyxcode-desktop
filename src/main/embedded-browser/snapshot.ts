/**
 * `take_snapshot` (Lote D, B.6): convierte `Accessibility.getFullAXTree` en una representación de
 * texto con `uid`s (`s<seq>_<n>`) que las demás herramientas (`click`, `fill`…) resuelven a un
 * `backendDOMNodeId` de CDP.
 *
 * Un `uid` es la identidad de UN nodo: se conserva entre instantáneas mientras ese nodo siga en la
 * página y no se reutiliza nunca para otro (ni al reordenar, ni al recargar, ni en otra pestaña).
 * El documento se distingue por su `loaderId`, no por la URL: una recarga conserva la URL pero
 * cambia los nodos, y un proceso de render nuevo puede repetir los mismos `backendDOMNodeId`.
 *
 * Tope de 1500 nodos y 60 KB de texto (B.6): por encima se da prioridad a lo que está en pantalla,
 * se completa con el principio de la página y se avisa en el propio texto.
 */

const MAX_NODES = 1500
const MAX_BYTES = 60_000
/** Uids recordados por pestaña. Al pasarse caducan los que llevan más tiempo sin mostrarse. */
const MAX_UIDS = 6000

interface AXValue {
  type?: string
  value?: unknown
}

/** Forma de un nodo de `Accessibility.getFullAXTree` (subconjunto que usamos). */
export interface AXNode {
  nodeId: string
  parentId?: string
  ignored?: boolean
  role?: AXValue
  name?: AXValue
  value?: AXValue
  description?: AXValue
  properties?: Array<{ name: string; value?: AXValue }>
  childIds?: string[]
  backendDOMNodeId?: number
}

export interface UidInfo {
  backendNodeId: number
  /** Nombre accesible que se le mostró al agente (también para la guarda de acciones sensibles, B.6 punto 6). */
  name: string
  role: string
  /** `loaderId` del documento al que pertenece el nodo. */
  documentId: string
}

interface TabSnapshotState {
  seq: number
  documentId: string
  /** Siguiente número de uid: solo crece. */
  next: number
  uidToInfo: Map<string, UidInfo>
  nodeToUid: Map<number, string>
}

/** Estado por pestaña. Vive en memoria del proceso. */
const tabStates = new Map<string, TabSnapshotState>()
/** Global y sin reinicios: si volviera a 0 al olvidar una pestaña, un uid viejo valdría para un nodo de la página nueva. */
let nextSeq = 0

/** Al cerrar una pestaña o soltarla, libera su estado (evita crecer sin límite). */
export function forgetTabSnapshot(tabId: string): void {
  tabStates.delete(tabId)
}

function stateFor(tabId: string, documentId: string): TabSnapshotState {
  const cur = tabStates.get(tabId)
  if (cur && cur.documentId === documentId) return cur
  const next: TabSnapshotState = { seq: nextSeq++, documentId, next: 0, uidToInfo: new Map(), nodeToUid: new Map() }
  tabStates.set(tabId, next)
  return next
}

/** Info de un `uid` de esa pestaña, o null si caducó/no existe. */
export function infoForUid(tabId: string, uid: string): UidInfo | null {
  return tabStates.get(tabId)?.uidToInfo.get(uid) ?? null
}

export interface SnapshotResult {
  text: string
  truncated: boolean
  nodeCount: number
}

export interface SnapshotOptions {
  verbose?: boolean
  /** Nodos en pantalla (`backendDOMNodeId`). Solo se pide si la página no cabe entera. */
  visibleNodes?: () => Promise<Set<number>>
}

/** Estados que cambian lo que haría una acción sobre el control: se muestran siempre. El resto, solo con `verbose`. */
const STATE_FLAGS = new Set(['disabled', 'checked', 'pressed', 'selected', 'expanded'])
const VERBOSE_FLAGS = new Set(['focused', 'required', 'invalid'])
/** De estos también importa el «no»: sin él no se distingue «desmarcado» de «no se sabe». */
const SHOW_FALSE = new Set(['checked', 'pressed', 'expanded'])

/** Chromium da unos estados como booleano y otros (tristate/token) como texto: "true", "false", "mixed". */
function flagText(prop: { name: string; value?: AXValue }, verbose: boolean): string | null {
  if (!STATE_FLAGS.has(prop.name) && !(verbose && VERBOSE_FLAGS.has(prop.name))) return null
  const v = String(prop.value?.value ?? '')
  if (v === 'true') return prop.name
  if (v === 'mixed') return `${prop.name}=mixed`
  return v === 'false' && SHOW_FALSE.has(prop.name) ? `${prop.name}=false` : null
}

const CONTROL_ROLES =
  /^(button|link|textbox|searchbox|combobox|listbox|option|checkbox|radio|switch|slider|spinbutton|tab|menuitem\w*|treeitem|gridcell)$/i

function textOf(v?: AXValue): string {
  return v && v.value !== undefined && v.value !== null ? String(v.value) : ''
}

/** Una línea posible de la instantánea, en orden de documento. */
interface Entry {
  node: AXNode
  parent: number
  role: string
  name: string
  line: string
  bytes: number
}

function flatten(nodes: AXNode[], uidBytes: number, verbose: boolean): Entry[] {
  const byId = new Map(nodes.map((n) => [n.nodeId, n] as const))
  const children = new Set(nodes.flatMap((n) => n.childIds ?? []))
  const entries: Entry[] = []
  const seen = new Set<string>()
  const visit = (node: AXNode, parent: number, depth: number): void => {
    if (seen.has(node.nodeId)) return
    seen.add(node.nodeId)
    let self = parent
    if (!node.ignored) {
      const role = textOf(node.role) || 'generic'
      const name = textOf(node.name)
      const value = textOf(node.value)
      let line = `${'  '.repeat(depth)}- ${role}`
      if (name) line += ` "${name}"`
      if (value) line += ` value="${value}"`
      const flags = (node.properties ?? []).map((p) => flagText(p, verbose)).filter(Boolean)
      if (flags.length) line += ` (${flags.join(', ')})`
      self = entries.length
      entries.push({ node, parent, role, name, line, bytes: Buffer.byteLength(`${line}\n`, 'utf8') + uidBytes })
    }
    for (const cid of node.childIds ?? []) {
      const c = byId.get(cid)
      if (c) visit(c, self, node.ignored ? depth : depth + 1)
    }
  }
  for (const n of nodes) if (!children.has(n.nodeId)) visit(n, -1, 0)
  return entries
}

const NOTICE_VISIBLE =
  '… (árbol truncado: la página no cabe entera. Se incluye lo que está ahora en pantalla y el principio de la página; «…» marca lo omitido. Para ver otra parte, usa scroll y pide otra instantánea)'
const NOTICE_TOP =
  '… (árbol truncado: la página no cabe entera y solo se incluye el principio; puede faltar lo que está en pantalla. Usa get_page_text o take_screenshot para ver el resto)'
const GAP = '…'
const GAP_BYTES = Buffer.byteLength(`${GAP}\n`, 'utf8')

/**
 * Construye el texto de la instantánea y actualiza los `uid`s de esta pestaña. `documentId` es el
 * `loaderId` del documento del que salió `nodes`.
 */
export async function buildSnapshot(
  tabId: string,
  documentId: string,
  nodes: AXNode[],
  opts: SnapshotOptions = {}
): Promise<SnapshotResult> {
  const state = stateFor(tabId, documentId)
  // Los uids se reparten al final, solo a lo que se muestra: aquí se reserva su longitud máxima.
  const uidBytes = ` [uid=s${state.seq}_${state.next + MAX_NODES}]`.length
  const entries = flatten(nodes, uidBytes, opts.verbose === true)

  const chosen = new Set<number>()
  let bytes = 0
  const add = (i: number, extra = 0): boolean => {
    if (chosen.has(i)) return true
    if (chosen.size >= MAX_NODES || bytes + entries[i].bytes + extra > MAX_BYTES) return false
    chosen.add(i)
    bytes += entries[i].bytes + extra
    return true
  }
  const addFromTop = (): boolean => entries.every((_, i) => add(i))

  const truncated = !addFromTop()
  let notice = ''
  if (truncated) {
    const visible = (await opts.visibleNodes?.().catch(() => null)) ?? new Set<number>()
    const onScreen = [...entries.keys()].filter((i) => visible.has(entries[i].node.backendDOMNodeId ?? -1))
    notice = onScreen.length ? NOTICE_VISIBLE : NOTICE_TOP
    chosen.clear()
    bytes = Buffer.byteLength(notice, 'utf8')
    const isControl = (i: number): boolean => CONTROL_ROLES.test(entries[i].role)
    // Primero los controles en pantalla (con sus contenedores, para que se entienda dónde están), luego el resto de lo visible.
    for (const i of [...onScreen.filter(isControl), ...onScreen.filter((i) => !isControl(i))]) {
      const path = [i]
      for (let p = entries[i].parent; p >= 0 && !chosen.has(p); p = entries[p].parent) path.unshift(p)
      for (const p of path) add(p, GAP_BYTES)
    }
    addFromTop()
  }

  // Caducan los uids de nodos que ya no están. Los que siguen pero no caben en el texto conservan el suyo.
  const alive = new Set(entries.map((e) => e.node.backendDOMNodeId))
  for (const [uid, info] of state.uidToInfo) {
    if (alive.has(info.backendNodeId)) continue
    state.uidToInfo.delete(uid)
    state.nodeToUid.delete(info.backendNodeId)
  }

  const lines: string[] = []
  let previous = -1
  for (const i of [...chosen].sort((a, b) => a - b)) {
    const { node, line, name, role } = entries[i]
    if (i !== previous + 1) lines.push(GAP)
    previous = i
    const id = node.backendDOMNodeId
    if (typeof id !== 'number') {
      lines.push(line)
      continue
    }
    const uid = state.nodeToUid.get(id) ?? `s${state.seq}_${state.next++}`
    // Se reinserta para que quede entre los más recientes.
    state.uidToInfo.delete(uid)
    state.uidToInfo.set(uid, { backendNodeId: id, name, role, documentId })
    state.nodeToUid.set(id, uid)
    lines.push(`${line} [uid=${uid}]`)
  }
  for (const [uid, info] of state.uidToInfo) {
    if (state.uidToInfo.size <= MAX_UIDS) break
    state.uidToInfo.delete(uid)
    state.nodeToUid.delete(info.backendNodeId)
  }
  if (notice) lines.push(notice)
  return { text: lines.join('\n'), truncated, nodeCount: chosen.size }
}

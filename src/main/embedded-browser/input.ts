/**
 * Guardas y primitivas de entrada del agente (Lote D, B.6 puntos 4-6): resolver el punto de clic,
 * comprobar clickjacking, resaltar antes de pulsar, y rechazar campos/acciones sensibles.
 * Todo pasa por `ALLOWED_CDP` (D1, `api.ts`); nada aquí llama a un método fuera de esa lista.
 */
import type { CdpSession } from './api'
import { assertStillPlanned, planAction, releasePlan, type ActionPlan } from './activation'
import { isolatedWorldId } from './cdp'
import { parseKeyCombo } from './keys'
import { sleep } from '../util/async'
import type { AXNode, UidInfo } from './snapshot'

export interface Point {
  x: number
  y: number
}

const STALE_MESSAGE =
  'La página cambió y ese elemento ya no existe (aunque haya otro igual en su lugar): no se actuó. Pide take_snapshot de nuevo.'

/** `loaderId` del documento actual: cambia al navegar y al recargar, no con `pushState` ni con el ancla. */
export async function currentDocumentId(cdp: CdpSession): Promise<string> {
  const tree = await cdp.send<{ frameTree?: { frame?: { loaderId?: string } } }>('Page.getFrameTree')
  return tree?.frameTree?.frame?.loaderId ?? ''
}

/** Un proceso de render nuevo puede repetir `backendNodeId`: el id solo vale dentro del documento donde se tomó. */
export async function assertSameDocument(cdp: CdpSession, target: UidInfo): Promise<void> {
  if ((await currentDocumentId(cdp)) !== target.documentId) throw new Error(STALE_MESSAGE)
}

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim()

/**
 * Lee el nodo en el árbol de accesibilidad ACTUAL y exige que siga siendo lo que se le mostró al agente (y, si la hubo, lo que
 * confirmó el usuario): mismo nodo y mismo nombre. Muchas páginas reciclan el nodo y le cambian el contenido.
 * Se usa el árbol y no JavaScript porque es la misma fuente que la instantánea y la página no puede falsearla aparte.
 */
async function assertSameTarget(cdp: CdpSession, target: UidInfo, opts: { allowDisabled?: boolean } = {}): Promise<AXNode[]> {
  const { nodes } = await cdp.send<{ nodes: AXNode[] }>('Accessibility.getFullAXTree')
  const node = nodes.find((n) => n.backendDOMNodeId === target.backendNodeId && !n.ignored)
  if (!node) throw new Error(STALE_MESSAGE)
  const name = squash(String(node.name?.value ?? ''))
  if (name !== squash(target.name)) {
    throw new Error(
      `El elemento cambió: era "${target.name.slice(0, 80)}" y ahora es "${name.slice(0, 80)}". No se actuó. Pide take_snapshot de nuevo.`
    )
  }
  if (opts.allowDisabled) return nodes
  const byId = new Map(nodes.map((n) => [n.nodeId, n] as const))
  const has = (n: AXNode, prop: string): boolean => !!n.properties?.some((p) => p.name === prop && p.value?.value === true)
  // Sube hasta el control que contiene al nodo: pulsar el texto de un botón desactivado es pulsar el botón. Chromium ya resuelve aquí
  // `disabled`, `<fieldset disabled>` (con su excepción de `<legend>`) y `aria-disabled` propio o heredado.
  for (let n: AXNode | undefined = node; n; n = byId.get(n.parentId ?? '')) {
    if (has(n, 'disabled')) throw new Error(`"${target.name || target.role}" está desactivado en la página: no se hace clic.`)
    if (has(n, 'focusable')) return nodes
  }
  return nodes
}

interface Measure extends Point {
  /** Cuánto puede moverse sin que el punto se salga del elemento. */
  margin: number
}

/** `DOM.scrollIntoViewIfNeeded` + `DOM.getContentQuads` → centro del primer cuadrilátero visible. */
async function measure(cdp: CdpSession, target: UidInfo): Promise<Measure> {
  await assertSameDocument(cdp, target)
  const { backendNodeId } = target
  let quad: number[] | undefined
  try {
    await cdp.send('DOM.scrollIntoViewIfNeeded', { backendNodeId })
    quad = (await cdp.send<{ quads: number[][] }>('DOM.getContentQuads', { backendNodeId }))?.quads?.[0]
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (/detached|no node|not find node/i.test(msg)) throw new Error(STALE_MESSAGE)
    if (!/layout object|compute content quads/i.test(msg)) throw err
  }
  if (!quad || quad.length < 8) {
    throw new Error('El elemento no es visible (sin geometría): puede estar oculto, con display:none o fuera de la página.')
  }
  const xs = [quad[0], quad[2], quad[4], quad[6]]
  const ys = [quad[1], quad[3], quad[5], quad[7]]
  const side = Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys))
  return { x: xs.reduce((a, b) => a + b, 0) / 4, y: ys.reduce((a, b) => a + b, 0) / 4, margin: Math.max(2, side / 4) }
}

export async function resolveClickPoint(cdp: CdpSession, target: UidInfo): Promise<Point> {
  const { x, y } = await measure(cdp, target)
  return { x, y }
}

const movedOut = (a: Measure, b: Measure): boolean => Math.hypot(a.x - b.x, a.y - b.y) > b.margin

const SETTLE_TRIES = 12
const SETTLE_MS = 50

/** Ejecuta `fn` con `this` = el nodo, en el mundo aislado (la página no puede alterar lo que ve). */
async function callOnNode<T>(cdp: CdpSession, backendNodeId: number, fn: string): Promise<T | undefined> {
  const executionContextId = await isolatedWorldId(cdp)
  const { object } = await cdp.send<{ object: { objectId: string } }>('DOM.resolveNode', { backendNodeId, executionContextId })
  try {
    const res = await cdp.send<{ result?: { value?: T } }>('Runtime.callFunctionOn', {
      objectId: object.objectId,
      functionDeclaration: fn,
      returnByValue: true,
      awaitPromise: true
    })
    return res?.result?.value
  } finally {
    await cdp.send('Runtime.releaseObject', { objectId: object.objectId }).catch(() => undefined)
  }
}

/**
 * Lo máximo que se aparta el nodo de su sitio durante `SETTLE_MS`. Se muestrea dentro de la página: dos medidas sueltas por CDP
 * pueden coincidir por azar en un elemento que salta entre posiciones fijas y darlo por quieto.
 */
const MAX_SHIFT = `async function () {
  const box = this.nodeType === 1 ? this : document.createRange()
  if (box !== this) box.selectNode(this)
  const first = box.getBoundingClientRect(), start = performance.now()
  let shift = 0
  while (performance.now() - start < ${SETTLE_MS}) {
    await new Promise((done) => setTimeout(done, 4))
    const now = box.getBoundingClientRect()
    shift = Math.max(shift, Math.hypot(now.left - first.left, now.top - first.top))
  }
  return shift
}`

/**
 * Punto recién medido en el que se puede actuar: se vuelve a medir hasta que el elemento deja de moverse (con tope) y lo ÚLTIMO
 * que se comprueba, justo antes de devolverlo, es qué hay de verdad debajo.
 */
async function settlePoint(cdp: CdpSession, target: UidInfo): Promise<Measure & { hit: number }> {
  let previous = await measure(cdp, target)
  for (let i = 0; i < SETTLE_TRIES; i++) {
    const shift = (await callOnNode<number>(cdp, target.backendNodeId, MAX_SHIFT).catch(() => undefined)) ?? Infinity
    const current = await measure(cdp, target) // si el nodo desapareció mientras tanto, es aquí donde se dice
    if (shift <= current.margin && !movedOut(previous, current)) {
      return { ...current, hit: await assertNotObscured(cdp, target.backendNodeId, current) }
    }
    previous = current
  }
  throw new Error('El elemento no deja de moverse: no se actuó. Espera a que la página se estabilice y pide take_snapshot de nuevo.')
}

interface DescribedNode {
  backendNodeId?: number
  nodeName?: string
  attributes?: string[]
  children?: DescribedNode[]
  shadowRoots?: DescribedNode[]
  contentDocument?: DescribedNode
}

async function collectBackendIds(cdp: CdpSession, backendNodeId: number): Promise<Set<number>> {
  const ids = new Set<number>()
  const res = await cdp.send<{ node: DescribedNode }>('DOM.describeNode', { backendNodeId, depth: -1, pierce: false })
  const walk = (n: DescribedNode | undefined): void => {
    if (!n) return
    if (typeof n.backendNodeId === 'number') ids.add(n.backendNodeId)
    for (const c of n.children ?? []) walk(c)
    for (const c of n.shadowRoots ?? []) walk(c)
    if (n.contentDocument) walk(n.contentDocument)
  }
  walk(res?.node)
  return ids
}

/**
 * `DOM.getNodeForLocation`: el nodo bajo `point` debe ser `backendNodeId` o un descendiente suyo.
 * Si no, hay algo tapando el objetivo (protección contra clickjacking, B.6 punto 4). Devuelve el nodo que hay en el punto.
 */
export async function assertNotObscured(cdp: CdpSession, backendNodeId: number, point: Point): Promise<number> {
  // `includeUserAgentShadowDOM:false`: si no, Chrome puede devolver un nodo interno del shadow DOM
  // nativo de un `<input>`/`<select>` (su "editing element") que `describeNode` no expone como
  // descendiente accesible del host, y el clic se rechaza por un falso positivo de clickjacking.
  // Este método cuenta desde el origen del DOCUMENTO, no de la ventana: sin sumar el desplazamiento, en una página con scroll se
  // comprobaba otro sitio distinto del que se pulsa.
  const { cssLayoutViewport: view } = await cdp.send<{
    cssLayoutViewport: { pageX: number; pageY: number; clientWidth: number; clientHeight: number }
  }>('Page.getLayoutMetrics')
  if (point.x < 0 || point.y < 0 || point.x >= view.clientWidth || point.y >= view.clientHeight) {
    throw new Error('El centro del elemento queda fuera de la ventana visible: no se actuó.')
  }
  const hit = await cdp.send<{ backendNodeId?: number }>('DOM.getNodeForLocation', {
    x: Math.round(point.x + view.pageX),
    y: Math.round(point.y + view.pageY),
    includeUserAgentShadowDOM: false
  })
  if (typeof hit?.backendNodeId !== 'number') {
    throw new Error('No se pudo comprobar qué elemento hay en ese punto: no se hace clic.')
  }
  if (hit.backendNodeId === backendNodeId) return backendNodeId
  const allowed = await collectBackendIds(cdp, backendNodeId)
  if (allowed.has(hit.backendNodeId)) return hit.backendNodeId
  throw new Error('Otro elemento tapa el objetivo (protección contra clickjacking): no se hace clic.')
}

/** `Overlay.highlightNode` 400 ms antes de pulsar, para que el usuario vea qué se va a pulsar. */
async function highlightBriefly(cdp: CdpSession, backendNodeId: number): Promise<void> {
  await cdp.send('Overlay.enable').catch(() => undefined)
  await cdp
    .send('Overlay.highlightNode', {
      backendNodeId,
      highlightConfig: {
        contentColor: { r: 111, g: 168, b: 220, a: 0.35 },
        borderColor: { r: 53, g: 116, b: 240, a: 0.9 },
        showInfo: false
      }
    })
    .catch(() => undefined)
  await sleep(400)
  await cdp.send('Overlay.hideHighlight').catch(() => undefined)
}

/**
 * Envía una entrada sin quedarse esperando si abre un diálogo de la página: Chromium no contesta hasta que alguien lo responda, y antes
 * la herramienta decía «tiempo agotado» como si no hubiera hecho nada.
 */
async function sendInput(cdp: CdpSession, method: 'Input.dispatchMouseEvent' | 'Input.dispatchKeyEvent', params: object): Promise<void> {
  let done = false
  const sent = cdp.send(method, params).finally(() => (done = true))
  sent.catch(() => undefined)
  while (!done && !cdp.dialog()) await Promise.race([sent, sleep(50)])
  if (done) await sent
}

/** Qué activaría un clic en ese elemento, según lo que hay de verdad en el punto (que puede ser un botón dentro de él). */
export async function planClick(cdp: CdpSession, target: UidInfo): Promise<ActionPlan> {
  await assertSameDocument(cdp, target)
  const nodes = await assertSameTarget(cdp, target)
  const hit = await assertNotObscured(cdp, target.backendNodeId, await measure(cdp, target))
  return planAction(cdp, { kind: 'click', backendNodeId: hit }, { nodes, targetName: target.name })
}

/**
 * Clic (o doble clic) con las guardas del punto 4 de B.6: scroll, geometría, clickjacking, resalte, eventos confiables.
 * Durante el resalte la página sigue viva, así que después se comprueba TODO otra vez y se pulsa en el punto nuevo.
 * `plan` es lo que se calculó (y confirmó, si era sensible) antes: si ya no coincide, no se pulsa.
 */
export async function performClick(cdp: CdpSession, target: UidInfo, plan: ActionPlan, opts: { dblClick?: boolean } = {}): Promise<Point> {
  await highlightBriefly(cdp, target.backendNodeId)
  const nodes = await assertSameTarget(cdp, target)
  const point = await settlePoint(cdp, target)
  await assertStillPlanned(cdp, plan, { kind: 'click', backendNodeId: point.hit }, { nodes })
  const press = async (p: Point, clickCount: number): Promise<void> => {
    await sendInput(cdp, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount })
    await sendInput(cdp, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount })
  }
  await press(point, 1)
  // Una confirmación permite UNA activación: en una acción sensible no hay segundo clic.
  if (opts.dblClick && !plan.sensitive && !cdp.dialog()) {
    // El primer clic puede haber cambiado la página: el segundo no se manda a ciegas ni persigue al elemento si se movió.
    try {
      await sleep(SETTLE_MS) // lo justo para que la página reaccione al primero
      const nodesNow = await assertSameTarget(cdp, target)
      const again = await measure(cdp, target)
      if (movedOut(point, again)) throw new Error('el elemento se movió.')
      const hit = await assertNotObscured(cdp, target.backendNodeId, again)
      await assertStillPlanned(cdp, plan, { kind: 'click', backendNodeId: hit }, { nodes: nodesNow })
      await press(again, 2)
    } catch (err) {
      throw new Error(`Se hizo el primer clic, pero no el segundo del doble clic: ${err instanceof Error ? err.message : err}`)
    }
  }
  return point
}

/** `hover`: mismas comprobaciones, sin clic ni resalte. Un control desactivado sí se puede señalar (suele explicar por qué lo está). */
export async function performHover(cdp: CdpSession, target: UidInfo): Promise<Point> {
  await assertSameTarget(cdp, target, { allowDisabled: true })
  const point = await settlePoint(cdp, target)
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y })
  return point
}

/**
 * Se ejecuta en el mundo aislado con `this` = el objetivo de `fill`. Comprueba QUÉ campo tiene el foco de verdad y selecciona su
 * contenido. Seleccionar desde aquí y no con el teclado evita el atajo (⌘A no selecciona en Windows y, enviado por CDP, tampoco en
 * macOS: el texto se añadía al anterior).
 */
const PREPARE_FILL = `function () {
  const target = this.nodeType === 3 ? this.parentElement : this
  let field = target.getRootNode().activeElement
  while (field && field.shadowRoot && field.shadowRoot.activeElement) field = field.shadowRoot.activeElement
  if (!field) return { problem: 'focus' }
  const inside = (n, box) => { for (; n; n = n.parentNode || n.host) if (n === box) return true; return false }
  const FIELDS = 'input,textarea,[contenteditable]:not([contenteditable="false"])'
  const label = target.closest ? target.closest('label') : null
  const own = field === target || (label && label.control === field) || (field.isContentEditable && inside(target, field)) ||
    (inside(field, target) && target.querySelectorAll(FIELDS).length <= 1)
  if (!own) return { problem: 'focus' }
  const typed = /^(text|search|email|url|tel|number|password)$/
  const editable = field.isContentEditable || ((field.localName === 'textarea' || (field.localName === 'input' && typed.test(field.type))) &&
    !field.readOnly && !field.disabled)
  if (!editable) return { problem: 'readonly' }
  if (field.select) field.select()
  else field.ownerDocument.execCommand('selectAll')
  return { type: field.type || '', autocomplete: (field.getAttribute('autocomplete') || '').toLowerCase() }
}`

/** `fill`: clic para enfocar (con las mismas guardas), comprobar que el foco está en ESE campo, seleccionar todo y remplazar. */
export async function fillField(cdp: CdpSession, target: UidInfo, value: string): Promise<void> {
  const plan = await planClick(cdp, target)
  if (plan.sensitive) {
    await releasePlan(cdp, plan)
    throw new Error(`Enfocar ese campo activaría "${plan.sensitive.slice(0, 80)}": no se escribió nada. Usa click, que pide confirmación.`)
  }
  await performClick(cdp, target, plan)
  if (cdp.dialog())
    throw new Error('Al enfocar el campo se abrió un diálogo de la página: no se escribió nada. Respóndelo con handle_dialog.')
  await cdp.send('DOM.focus', { backendNodeId: target.backendNodeId }).catch(() => undefined)
  await assertSameDocument(cdp, target)
  const field = (await callOnNode<{ problem?: string; type?: string; autocomplete?: string }>(cdp, target.backendNodeId, PREPARE_FILL)) ?? {
    problem: 'focus'
  }
  if (field.problem === 'focus') throw new Error('El foco no quedó en ese campo (la página lo movió o lo sustituyó): no se escribió nada.')
  if (field.problem)
    throw new Error('Ese elemento no admite texto escrito (solo lectura, desactivado o de otro tipo): no se escribió nada.')
  // Se mira otra vez: el clic puede haber cambiado el tipo del campo.
  if (isSensitiveField({ tag: '', type: field.type, autocomplete: field.autocomplete })) throw new Error(SENSITIVE_FIELD_MESSAGE)
  await cdp.send('Input.insertText', { text: value })
}

/** Atributos relevantes de un nodo (para las guardas de campos sensibles). */
export interface ElementAttrs {
  tag: string
  type?: string
  autocomplete?: string
}

export async function describeAttrs(cdp: CdpSession, backendNodeId: number): Promise<ElementAttrs> {
  const res = await cdp.send<{ node: DescribedNode }>('DOM.describeNode', { backendNodeId })
  const node = res?.node
  const flat = node?.attributes ?? []
  const attrs: Record<string, string> = {}
  for (let i = 0; i < flat.length; i += 2) {
    const k = flat[i]?.toLowerCase()
    if (k) attrs[k] = flat[i + 1] ?? ''
  }
  return {
    tag: String(node?.nodeName ?? '').toLowerCase(),
    type: attrs.type?.toLowerCase(),
    autocomplete: attrs.autocomplete?.toLowerCase()
  }
}

/** `type=password` o `autocomplete` de tarjeta/OTP/contraseña (B.6 punto 5). */
export function isSensitiveField(attrs: ElementAttrs): boolean {
  if (attrs.type === 'password') return true
  const tokens = (attrs.autocomplete ?? '').split(/\s+/).filter(Boolean)
  return tokens.some((t) => t.startsWith('cc-') || t === 'one-time-code' || t === 'current-password' || t === 'new-password')
}

export const SENSITIVE_FIELD_MESSAGE =
  'Ese campo es sensible (contraseña, tarjeta o código de un solo uso). El agente nunca lo rellena: pide al usuario que lo escriba él mismo.'

/** Centro del viewport actual (para `scroll` sin `uid`). */
export async function viewportCenter(cdp: CdpSession): Promise<Point> {
  const metrics = await cdp.send<{ visualViewport?: { clientWidth?: number; clientHeight?: number } }>('Page.getLayoutMetrics')
  const w = metrics?.visualViewport?.clientWidth ?? 800
  const h = metrics?.visualViewport?.clientHeight ?? 600
  return { x: w / 2, y: h / 2 }
}

export async function dispatchWheel(cdp: CdpSession, point: Point, deltaX: number, deltaY: number): Promise<void> {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: point.x, y: point.y, deltaX, deltaY })
}

/** Lee el elemento con foco, también dentro de shadow DOM y marcos del mismo origen (solo introspección: tag/type/autocomplete). */
export async function focusedElementAttrs(cdp: CdpSession): Promise<ElementAttrs | null> {
  const contextId = await cdp.isolatedContext()
  const res = await cdp.send<{ result?: { value?: ElementAttrs | null } }>('Runtime.evaluate', {
    contextId,
    expression:
      '(() => { let e = document.activeElement; for (;;) { let i = e && e.shadowRoot && e.shadowRoot.activeElement; ' +
      'try { if (!i && e && e.contentDocument) i = e.contentDocument.activeElement } catch (_) {} if (!i) break; e = i } ' +
      'if (!e || e === e.ownerDocument.body) return null; return { tag: e.tagName.toLowerCase(), type: (e.getAttribute("type")||"").toLowerCase(), ' +
      'autocomplete: (e.getAttribute("autocomplete")||"").toLowerCase() } })()',
    returnByValue: true
  })
  return res?.result?.value ?? null
}

export async function dispatchKeyCombo(cdp: CdpSession, combo: string): Promise<void> {
  const parsed = parseKeyCombo(combo)
  await sendInput(cdp, 'Input.dispatchKeyEvent', parsed.down)
  await sendInput(cdp, 'Input.dispatchKeyEvent', parsed.up)
}

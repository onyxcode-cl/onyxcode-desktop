/**
 * Qué nodos están ahora en pantalla, como `backendNodeId` (para `take_snapshot` cuando la página no cabe entera).
 *
 * CDP no da la geometría en el árbol de accesibilidad y preguntarla nodo a nodo costaría miles de llamadas. Aquí UNA evaluación
 * en el mundo aislado elige los bloques más grandes que caben en pantalla, y por cada bloque se pide su subárbol entero: tres
 * llamadas por bloque, con tope de bloques.
 */
import type { CdpSession } from './api'
import { isolatedWorldId } from './cdp'

const MAX_BLOCKS = 300
const MAX_SCANNED = 200_000

const FIND_BLOCKS = `(() => {
  const found = [], stack = [document.documentElement]
  for (let n = 0; stack.length && n < ${MAX_SCANNED}; n++) {
    const el = stack.pop()
    const r = el.getBoundingClientRect()
    const onScreen = r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth
    const kids = [...(el.shadowRoot ? el.shadowRoot.children : []), ...el.children]
    // Un bloque más alto que la pantalla, o con scroll propio, traería también lo que no se ve: se baja a sus hijos. Lo que no
    // está en pantalla también se recorre, porque sus hijos pueden sobresalir.
    if (onScreen && (!kids.length || (r.height <= innerHeight && el.scrollHeight <= innerHeight))) found.push(el)
    else for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i])
  }
  const CONTROL = 'a,button,input,select,textarea,summary,[role],[tabindex],[contenteditable]'
  const hasControl = (el) => el.matches(CONTROL) || !!el.querySelector(CONTROL)
  return found.length <= ${MAX_BLOCKS} ? found
    : [...found.filter(hasControl), ...found.filter((el) => !hasControl(el))].slice(0, ${MAX_BLOCKS})
})()`

interface DomNode {
  backendNodeId?: number
  children?: DomNode[]
  shadowRoots?: DomNode[]
}

export async function visibleNodeIds(cdp: CdpSession): Promise<Set<number>> {
  const ids = new Set<number>()
  const contextId = await isolatedWorldId(cdp)
  const list = await cdp.send<{ result?: { objectId?: string; description?: string } }>('Runtime.evaluate', {
    contextId,
    expression: FIND_BLOCKS
  })
  const listId = list?.result?.objectId
  if (!listId) return ids
  const collect = (n: DomNode | undefined): void => {
    if (!n) return
    if (typeof n.backendNodeId === 'number') ids.add(n.backendNodeId)
    for (const c of [...(n.children ?? []), ...(n.shadowRoots ?? [])]) collect(c)
  }
  const block = async (i: number): Promise<void> => {
    const item = await cdp.send<{ result?: { objectId?: string } }>('Runtime.callFunctionOn', {
      objectId: listId,
      functionDeclaration: 'function (i) { return this[i] }',
      arguments: [{ value: i }]
    })
    const objectId = item?.result?.objectId
    if (!objectId) return
    try {
      collect((await cdp.send<{ node?: DomNode }>('DOM.describeNode', { objectId, depth: -1, pierce: true }))?.node)
    } finally {
      await cdp.send('Runtime.releaseObject', { objectId }).catch(() => undefined)
    }
  }
  try {
    const count = Number(/\((\d+)\)/.exec(list.result?.description ?? '')?.[1] ?? 0)
    await Promise.all(Array.from({ length: Math.min(count, MAX_BLOCKS) }, (_, i) => block(i).catch(() => undefined)))
  } finally {
    await cdp.send('Runtime.releaseObject', { objectId: listId }).catch(() => undefined)
  }
  return ids
}

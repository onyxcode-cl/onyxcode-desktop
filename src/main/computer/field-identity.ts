/** UI Automation puede reordenar los hijos al dar foco. La ruta solo sirve para la lectura en que se obtuvo. */
interface Control {
  ref: string
  role: string
  automationId?: string
  title?: string
  description?: string
  enabled: boolean
  secure?: boolean
  subrole?: string
}

export interface EditIdentity {
  windowRef: string
  windowTitle: string
  windowId?: string
  parent: string
  automationId: string
  title?: string
  description?: string
}

function eligible(node: Control): boolean {
  return node.role === 'Edit' && node.enabled !== false && !node.secure && node.subrole !== 'AXSecureTextField'
}

/** Solo se usa después de una escritura. Nunca proporciona un destino para la acción. */
export function findWrittenEdit<T extends Control>(tree: { nodes: T[]; truncated: boolean }, expected: EditIdentity): T | undefined {
  if (tree.truncated !== false) return
  const roots = tree.nodes.filter((node) => /^w\d+$/.test(node.ref) && node.title === expected.windowTitle)
  if (roots.length !== 1) return
  const root = roots[0]
  if (root.role !== 'Window' || root.ref !== expected.windowRef || root.automationId !== expected.windowId) return
  const candidates = tree.nodes.filter((node) => node.ref.startsWith(root.ref + '.') && node.automationId === expected.automationId)
  if (candidates.length !== 1) return
  const found = candidates[0]
  if (!eligible(found) || found.title !== expected.title || found.description !== expected.description) return
  if (!/^w\d+(?:\.\d+)+$/.test(found.ref) || found.ref.slice(0, found.ref.lastIndexOf('.')) !== expected.parent) return
  if (tree.nodes.some((node) => node !== found && node.ref === found.ref)) return
  return found
}

/** undefined conserva el camino de AX sin AutomationId. null indica que el identificador es ambiguo. */
export function identifyEdit<T extends Control>(tree: { nodes: T[]; truncated: boolean }, node: T): EditIdentity | undefined | null {
  if (!eligible(node) || typeof node.automationId !== 'string' || !node.automationId.trim()) return
  if (node.automationId.length > 512) return null
  const windowRef = node.ref.split('.')[0]
  const root = tree.nodes.find((item) => item.ref === windowRef)
  if (!root?.title?.trim()) return null
  const identity: EditIdentity = {
    windowRef,
    windowId: root.automationId,
    windowTitle: root.title,
    parent: node.ref.slice(0, node.ref.lastIndexOf('.')),
    automationId: node.automationId,
    title: node.title,
    description: node.description
  }
  return findWrittenEdit(tree, identity) === node ? identity : null
}

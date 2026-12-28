/**
 * Lo que la persona escribe la acompaña al pasar a otra tarea. Lo que se pidió en una y llega tarde (un dictado, un archivo) no: es de esa
 * tarea. Mientras hay algo así, su caja se queda en ella y la otra tiene la suya, hasta que se vacía o se envía.
 */
import type { TasksDeliverable } from '@shared/ipc-tasks'
import type { ElementAttachment } from '../../browser/element-context'

/** Lo que hay sin enviar en el compositor. */
export interface TaskBox {
  draft: string
  attachments: TasksDeliverable[]
  elements: ElementAttachment[]
}
/** La parte del almacén de Overdrive que se usa aquí. */
interface Tasks extends TaskBox {
  boxes: Record<string, TaskBox>
  folder: string | null
  fullAccess: boolean
  activeTaskId: string | null
  folderResume: { taskId: string } | null
  /** Lo que espera en el otro modo de esta carpeta. */
  returnTask: (TaskBox & Pick<Tasks, 'folder' | 'fullAccess' | 'activeTaskId'>) | null
}

const EMPTY: TaskBox = { draft: '', attachments: [], elements: [] }

/** De quién es la caja que está delante: de una tarea, o de la nueva de esa carpeta y modo. */
export const boxOwner = (now: Pick<Tasks, 'activeTaskId' | 'folderResume' | 'folder' | 'fullAccess'>): string =>
  now.activeTaskId ?? now.folderResume?.taskId ?? newBoxOwner(now)

export const newBoxOwner = ({ folder, fullAccess }: Pick<Tasks, 'folder' | 'fullAccess'>): string => `${fullAccess}:${folder}`

/** Lo que esperaba y, detrás, lo que haya ahora. */
export const joinBoxes = (box: TaskBox, now: TaskBox): TaskBox => ({
  draft: [box.draft, now.draft].filter(Boolean).join('\n\n'),
  attachments: [...box.attachments, ...now.attachments],
  elements: [...box.elements, ...now.elements]
})

/** La caja que está delante se queda en su tarea. Vacía y sin nada pendiente deja de tener una propia. */
export function stashBox(now: Tasks, pending: boolean): TaskBox & Pick<Tasks, 'boxes'> {
  const owner = boxOwner(now)
  const { [owner]: own = EMPTY, ...boxes } = now.boxes
  const box = joinBoxes(own, now)
  if (pending || box.draft || box.attachments.length || box.elements.length) boxes[owner] = box
  return { ...EMPTY, boxes }
}

/** Se llega a `owner`: sale lo que esperaba en él desde un cambio de modo y, si tiene caja propia, lo de ella. La caja la conserva. */
export function enterBox(now: Tasks, owner: string): Partial<Tasks> {
  const own = now.boxes[owner]
  const waiting = now.returnTask && waitingOwner(now.returnTask) === owner ? now.returnTask : null
  return {
    ...(own || waiting ? joinBoxes(waiting ?? EMPTY, joinBoxes(own ?? EMPTY, now)) : {}),
    ...(own ? { boxes: { ...now.boxes, [owner]: EMPTY } } : {}),
    ...(waiting ? { returnTask: null } : {})
  }
}

const waitingOwner = (waiting: NonNullable<Tasks['returnTask']>): string => waiting.activeTaskId ?? newBoxOwner(waiting)

/** Ya no se vuelve con el selector de modo: lo que esperaba en el otro se queda en su tarea. */
export function shelveWaiting({ boxes, returnTask }: Pick<Tasks, 'boxes' | 'returnTask'>): Pick<Tasks, 'boxes' | 'returnTask'> {
  if (!returnTask || !(returnTask.draft || returnTask.attachments.length || returnTask.elements.length)) return { boxes, returnTask: null }
  const { draft, attachments, elements } = returnTask
  const owner = waitingOwner(returnTask)
  return { returnTask: null, boxes: { ...boxes, [owner]: joinBoxes({ draft, attachments, elements }, boxes[owner] ?? EMPTY) } }
}

/** Una tarea nueva cambia de nombre: al tener carpeta o al crearse. Con `to` null su caja deja de ser propia. */
export function moveBox({ boxes }: Pick<Tasks, 'boxes'>, from: string, to: string | null): Pick<Tasks, 'boxes'> {
  const { [from]: own, ...rest } = boxes
  if (!own) return { boxes }
  return { boxes: to ? { ...rest, [to]: own } : rest }
}

/** Lo que acaba de llegar tarde es de la tarea que está delante: desde ahora tiene caja propia. */
export const keepBox = (now: Tasks): Partial<Tasks> => ({ boxes: { [boxOwner(now)]: EMPTY, ...now.boxes } })

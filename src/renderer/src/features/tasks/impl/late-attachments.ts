/**
 * Elegir, pegar o soltar archivos y transcribir un dictado tarda, y mientras tanto la persona puede irse a otra tarea, carpeta o modo. Lo que llega es del borrador
 * donde se pidió: si ya no está delante, espera a que vuelva y nunca se añade al que haya en su lugar.
 */
import type { TasksDeliverable } from '@shared/ipc-tasks'
import { boxOwner, enterBox, joinBoxes, keepBox, moveBox, newBoxOwner, shelveWaiting, stashBox } from './boxes'
import { currentTrip, sinceNow } from './navigation'
import { useTasks } from './store'

/** Un borrador. `taskId` null es el de una tarea nueva, que aún no existe en el motor. */
interface Seat {
  folder: string | null
  fullAccess: boolean
  taskId: string | null
}

interface Request {
  seat: Seat
  /** Lo que ya llegó y aún no está en su borrador. */
  files: TasksDeliverable[]
  text: string
  dictated: boolean
  /** Ya no llegará nada más. */
  ended: boolean
  /** ¿Sigue la persona donde lo pidió, sin haber ido a otro sitio? */
  stayed: () => boolean
}

const requests = new Set<Request>()

function seatNow(): Seat {
  const { folder, fullAccess, activeTaskId, folderResume } = useTasks.getState()
  // Al reiniciarse el motor la tarea no está activa por un momento, pero sigue siendo la suya.
  return { folder, fullAccess, taskId: activeTaskId ?? folderResume?.taskId ?? null }
}

function inFront({ folder, fullAccess, taskId }: Seat): boolean {
  const now = seatNow()
  // Sin tarea activa mientras se conecta aún no se sabe si será una nueva u otra que se está abriendo.
  return now.folder === folder && now.fullAccess === fullAccess && now.taskId === taskId && (taskId !== null || !currentTrip())
}

function add(files: TasksDeliverable[]): void {
  useTasks.setState((s) => {
    const seen = new Set(s.attachments.map((a) => a.path))
    return { attachments: [...s.attachments, ...files.filter((f) => !seen.has(f.path))] }
  })
}

/** Lo que llega después de que la persona haya ido a otro sitio, aunque ya haya vuelto, no la acompaña a otra tarea. */
function keep(r: Request): void {
  if (!r.stayed()) useTasks.setState(keepBox)
}

/** Lo que está delante se queda en su tarea. */
export function setAside(): void {
  const pending = [...requests].some((r) => inFront(r.seat))
  useTasks.setState((s) => stashBox(s, pending))
}

/** La persona va a `to`. Si aquí o allí hay una caja propia, o algo por llegar, lo que no envió se queda en su tarea. Si no, va con ella. */
export function leaveBox(to: string): void {
  const now = useTasks.getState()
  const owner = boxOwner(now)
  // ¿Falta por llegar algo que se pidió aquí?
  const pending = [...requests].some((r) => inFront(r.seat))
  const there = now.boxes[to]
  // Quien se quedó sin carpeta dejó allí los archivos y se llevó el texto: al volver van juntos.
  const comesBack = owner === newBoxOwner({ folder: null, fullAccess: false }) && !there?.draft && !newTaskPending(to)
  if (owner !== to && (pending || now.boxes[owner] || (there && !comesBack))) useTasks.setState(stashBox(now, pending))
}

/**
 * La persona pierde el acceso a donde está y sigue en una tarea nueva: en `to`, aislada, o sin carpeta. Lo de una tarea se queda en ella.
 * Una nueva no tiene a dónde volver, así que va con la persona, salvo que allí ya espere otra: entonces se queda en su sitio y sale esa.
 * Sin su carpeta no puede usar los archivos: esperan en ella.
 */
export function loseAccess(to: string | null): void {
  // Lo que esperaba en el otro modo de esta carpeta ya no vuelve con el selector: espera en su tarea.
  useTasks.setState(shelveWaiting)
  const from = useTasks.getState()
  const owner = boxOwner(from)
  const next = { folder: to, fullAccess: false }
  const there = newBoxOwner(next)
  if (owner !== newBoxOwner(from)) return leaveBox(there)
  if (newTaskWaits(to)) return setAside()
  if (boxStays()) setAside()
  for (const r of requests) if (r.seat.taskId === null && inFront(r.seat) && (to || r.dictated)) r.seat = { ...next, taskId: null }
  useTasks.setState(({ attachments, elements, boxes: { [owner]: own, ...boxes } }) => {
    if (own) boxes[there] = to ? own : { draft: own.draft, attachments: [], elements: [] }
    const files = own ?? { attachments, elements }
    if (!to && files.attachments.length + files.elements.length)
      boxes[owner] = { draft: '', attachments: files.attachments, elements: files.elements }
    return { boxes }
  })
}

/** ¿Hay algo sin enviar, o por llegar, en la tarea nueva de esta carpeta (entorno aislado) mientras se está en otro sitio? */
export function newTaskWaits(folder: string | null): boolean {
  const box = useTasks.getState().boxes[newBoxOwner({ folder, fullAccess: false })]
  if (box && (box.draft || box.attachments.length || box.elements.length)) return true
  return [...requests].some((r) => r.seat.taskId === null && r.seat.folder === folder && !r.seat.fullAccess)
}

/** ¿Falta por llegar algo a la tarea nueva de `owner`? */
const newTaskPending = (owner: string): boolean => [...requests].some((r) => r.seat.taskId === null && newBoxOwner(r.seat) === owner)

/** ¿Lo que está delante tiene caja propia, o algo por llegar? */
export function boxStays(): boolean {
  const now = useTasks.getState()
  return !!now.boxes[boxOwner(now)] || [...requests].some((r) => inFront(r.seat))
}

let unwatch: (() => void) | null = null
let waiting: Promise<void> | null = null

/** Entrega lo que esperaba a un borrador que vuelve a estar delante, y deja de vigilar cuando no queda nada. */
function settle(): void {
  for (const r of [...requests]) {
    if ((!r.files.length && !r.text) || !inFront(r.seat)) continue
    const { files, text } = r
    r.files = []
    r.text = ''
    if (r.ended) requests.delete(r)
    // Primero sale lo que esperaba en la caja: esto va detrás.
    useTasks.setState((s) => enterBox(s, boxOwner(s)))
    add(files)
    keep(r)
    if (text) useTasks.setState((s) => ({ draft: s.draft + (s.draft && !/\s$/.test(s.draft) ? ' ' : '') + text }))
  }
  const left = [...requests].some((r) => r.files.length || r.text)
  if (!left) {
    unwatch?.()
    unwatch = null
    return
  }
  unwatch ??= useTasks.subscribe(settle)
  const trip = currentTrip()
  if (!trip || trip === waiting) return
  waiting = trip
  // Después de quien esperaba esa conexión, que es quien pone delante su tarea.
  const after = (): void => void setTimeout(settle)
  trip.then(after, after)
}

export interface DraftRequest {
  here: () => boolean
  /** No se ha cancelado ni terminado. */
  live: () => boolean
  deliver: (files: TasksDeliverable[]) => void
  /** Texto para el final del borrador. */
  write: (text: string) => void
  /** El texto acaba de entrar en la caja sin pasar por `write`. */
  written: () => void
  end: () => void
}

/** Anota para qué borrador se piden archivos o un dictado. Se llama antes de esperar a main y se cierra siempre con `end`. */
export const requestAttachments = (): DraftRequest => request(false)
export const requestDictation = (): DraftRequest => request(true)

/** Se cierra Overdrive: los dictados que aún no han llegado se cancelan. */
export function cancelDictations(): void {
  for (const r of requests) if (r.dictated && !r.text) requests.delete(r)
}

function request(dictated: boolean): DraftRequest {
  const request: Request = { seat: seatNow(), files: [], text: '', dictated, ended: false, stayed: sinceNow() }
  requests.add(request)
  return {
    here: () => inFront(request.seat),
    live: () => requests.has(request),
    deliver: (files) => {
      request.files.push(...files)
      settle()
    },
    write: (text) => {
      request.text = text
      settle()
    },
    written: () => keep(request),
    end: () => {
      request.ended = true
      if (!request.files.length && !request.text) requests.delete(request)
    }
  }
}

/**
 * El borrador de una tarea nueva cambia de sitio con la persona: al enviarlo pasa a ser el de la tarea creada, y al cambiar de modo va con
 * ella. Devuelve cómo mover lo que se había pedido hasta ahora para él; lo que se pida después ya es de otro.
 */
export function newDraftRequests(): (to: Partial<Seat>) => void {
  const { folder, fullAccess } = useTasks.getState()
  const mine = [...requests].filter((r) => r.seat.taskId === null && r.seat.folder === folder && r.seat.fullAccess === fullAccess)
  return (to) => {
    for (const r of mine) r.seat = { ...r.seat, ...to }
    if (mine.length) settle()
  }
}

/**
 * La tarea nueva que está delante cambia de modo o recibe la carpeta de trabajo de Control total. Lo que no envió se guarda en su caja y
 * va con ella, igual que lo que falta por llegar. Devuelve cómo llevarla: si main no lo permite, vuelve.
 */
export function moveNewTask(): (to: Pick<Seat, 'folder' | 'fullAccess'>) => void {
  const moveRequests = newDraftRequests()
  let at = newBoxOwner(useTasks.getState())
  useTasks.setState((s) => stashBox(s, true))
  return ({ folder, fullAccess }) => {
    const to = newBoxOwner({ folder, fullAccess })
    useTasks.setState(({ boxes: { [at]: own, ...boxes } }) =>
      own ? { boxes: { ...boxes, [to]: boxes[to] ? joinBoxes(boxes[to], own) : own } } : {}
    )
    at = to
    moveRequests({ folder, fullAccess })
  }
}

/** La tarea nueva que está delante recibe carpeta propia: es la misma, con su caja y lo que se pidió para ella. */
export function giveFolder(folder: string): void {
  const moveRequests = newDraftRequests()
  useTasks.setState((s) => moveBox(s, newBoxOwner(s), newBoxOwner({ folder, fullAccess: false })))
  moveRequests({ folder, fullAccess: false })
}

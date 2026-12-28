/**
 * Bandeja en disco de los avisos de `bgshell` (F8-B518): un aviso se guarda ANTES de decidir nada con él y sale solo cuando ya está
 * entregado (o no tiene a quién llegar). Así no se pierde si la app o el motor se cierran entre medias, ni se entrega dos veces.
 *
 * Archivos junto a `events.jsonl`, dentro de su carpeta privada:
 *  - `.pendientes`: una línea por hecho, `{"recibido": clave, "dato": …}`, `{"entregado": clave}` o `{"dudoso": sesión, "trabajos": […],
 *    "motivo": …}`. Solo se añade; se resume cuando crece mucho.
 *  - `.previos`, `.previos.1`…: el `events.jsonl` de procesos anteriores. `prepareShellBgDirs` lo aparta cambiándole el nombre, porque sus
 *    últimos avisos pueden no haberse leído todavía.
 *  - `.conservados`: líneas de esos archivos que no se entregan (de una versión anterior de la app, o dañadas).
 *
 * VERSIÓN ANTERIOR. Que falte la bandeja no dice nada: puede ser la primera vez, o que no se pudo crear, o que se borró. Lo que dice si un
 * aviso viejo se puede retomar es el propio aviso (`EVENT_FORMAT`, en `background-shell/types.ts`). Los de antes no lo llevan: aquella versión ya los atendió, y repetirlos
 * despertaría conversaciones terminadas. Los que lo llevan se retoman aunque falte la bandeja; si ya se entregaron, lo reconoce la conversación.
 *
 * FALLOS DEL DISCO. Solo «no existe» significa vacío. Con cualquier otro error al leer no se escribe, resume, vacía ni renombra encima de
 * nada: se vuelve a intentar. Lo que no se pudo escribir queda en memoria y se reintenta, y mientras tanto `events.jsonl` no se vacía, así que
 * el aviso sigue en disco. Una línea dañada o a medio escribir se salta y se conserva tal cual.
 *
 * La regla (guardar primero, y lo no entregado se vuelve a intentar al arrancar) es la de OpenCode v2.6.7 (`session/inbox.ts` y
 * `session/doorbell.ts`, MIT); allí vive en la base del motor. El código es propio.
 */
import { closeSync, constants, fsyncSync, lstatSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs'

/** Claves ya entregadas que se recuerdan (las más recientes). */
const MAX_DONE = 2000
/** Trabajos con una duda anotada. */
const MAX_DOUBTS = 500
/** Líneas en disco antes de resumir el archivo. */
const MAX_LINES = 5000
/** Archivos apartados a la vez. Con todos ocupados, `events.jsonl` se queda donde está. */
const MAX_PREVIOUS = 10
const RENAME_TRIES = 3
const NOFOLLOW = constants.O_NOFOLLOW ?? 0

export const inboxFileFor = (eventsFile: string): string => `${eventsFile}.pendientes`
const previousFilesFor = (eventsFile: string): string[] =>
  Array.from({ length: MAX_PREVIOUS }, (_, i) => `${eventsFile}.previos${i ? `.${i}` : ''}`)

const isMissing = (e: unknown): boolean => (e as NodeJS.ErrnoException | null)?.code === 'ENOENT'

/** Contenido del archivo, o `null` si no existe. Cualquier otro error se lanza: no es lo mismo que estar vacío. */
export function readIfExists(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch (e) {
    if (isMissing(e)) return null
    throw e
  }
}

/** ¿Es seguro que no existe? Ante un error, no. */
function surelyMissing(path: string): boolean {
  try {
    lstatSync(path)
    return false
  } catch (e) {
    return isMissing(e)
  }
}

function writeSynced(path: string, text: string, flags: number): void {
  const fd = openSync(path, flags | NOFOLLOW, 0o600)
  try {
    const data = Buffer.from(text, 'utf8')
    for (let at = 0; at < data.length;) at += writeSync(fd, data, at)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

/** Reemplaza el archivo entero o no lo toca: un cierre a mitad deja el anterior. Lanza si no pudo. */
export function writeWhole(path: string, text: string): void {
  const tmp = `${path}.tmp`
  rmSync(tmp, { force: true })
  writeSynced(tmp, text, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL)
  for (let left = RENAME_TRIES; left > 0; left--) {
    try {
      renameSync(tmp, path)
      return
    } catch (e) {
      // En Windows falla si otro programa (un antivirus, p. ej.) tiene abierto el destino en ese instante.
      if (left === 1) throw e
    }
  }
}

/**
 * Deja `events.jsonl` listo para un motor nuevo sin perder lo que el anterior dejó escrito. No lee nada ni lanza: si no se puede apartar, se
 * queda como está y el despertador lo relee entero (lo ya entregado se reconoce por su clave). Nunca lo vacía.
 */
export function setAsidePrevious(eventsFile: string): void {
  notSetAside.add(eventsFile)
  try {
    if (lstatSync(eventsFile).size !== 0) {
      const free = previousFilesFor(eventsFile).find(surelyMissing)
      if (!free) return
      renameSync(eventsFile, free)
    }
    notSetAside.delete(eventsFile)
  } catch {
    /* se queda como está */
  }
}

/** Archivos de avisos que no se pudieron apartar: lo que ya tenían es de un proceso anterior. */
const notSetAside = new Set<string>()
export const keptInPlace = (eventsFile: string): boolean => notSetAside.has(eventsFile)

/** Guarda líneas que no se van a entregar, antes de borrar el archivo del que salen. Lanza si no pudo. */
export function keepLines(eventsFile: string, lines: readonly string[]): void {
  const text = lines.map((l) => l + '\n').join('')
  writeSynced(`${eventsFile}.conservados`, text, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND)
}

/** Líneas de cada archivo apartado que se pudo leer. Los que fallan siguen en su sitio para el próximo intento. */
export function previousLines(eventsFile: string): { path: string; lines: string[] }[] {
  return previousFilesFor(eventsFile).flatMap((path) => {
    try {
      const text = readIfExists(path)
      return text === null ? [] : [{ path, lines: text.split('\n').filter(Boolean) }]
    } catch {
      return []
    }
  })
}

/** Borra un archivo apartado cuyos avisos ya están en la bandeja. Si no se puede, sus avisos se reconocen por su clave. */
export function forgetPrevious(path: string): void {
  try {
    rmSync(path, { force: true })
  } catch {
    /* se intentará otra vez */
  }
}

/**
 * Por qué no se puede afirmar que el turno de un trabajo siga en pie, con un motor que no lo registra:
 *  - `borrado`: se borraron mensajes de esa conversación (Editar, Reintentar) después de lanzarlo, y con ellos pudo irse una detención.
 *  - `hueco`: durante un rato no se vieron los cambios de la conversación.
 */
export type Doubt = 'borrado' | 'hueco'

export class NoticeInbox {
  private readonly waiting = new Map<string, unknown>()
  private readonly done = new Set<string>()
  /** `sesión trabajo` → duda. La sesión es `*` en un hueco: afecta a todas. */
  private readonly doubts = new Map<string, Doubt>()
  /** Líneas ilegibles. Se conservan al resumir. */
  private readonly damaged: string[] = []
  /** Líneas que aún no están en disco. */
  private unsaved: string[] = []
  private opened = false
  /** Se intentó crear el archivo y no consta que quedara en disco. */
  private creating = false
  /** Puede haber una línea a medias al final: lo siguiente empieza en otra. */
  private torn = false
  private lines = 0
  private compactAt = MAX_LINES
  private lastError = ''

  constructor(
    private readonly path: string,
    private readonly onError: (err: unknown) => void
  ) {}

  /** Lee la bandeja, o la crea. `false` si no se pudo: no cambia nada y hay que volver a llamar. */
  open(): boolean {
    if (this.opened) return true
    try {
      const text = readIfExists(this.path)
      this.creating ||= text === null
      if (this.creating) writeSynced(this.path, '', constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND)
      this.creating = false
      // A partir de aquí nada falla: lo leído se aplica una sola vez.
      const all = (text ?? '').split('\n').filter(Boolean)
      // Lo anotado en memoria mientras no se podía leer va después de lo que ya había.
      for (const line of [...all, ...this.unsaved]) this.replay(line)
      this.lines = all.length
      this.torn = !!text && !text.endsWith('\n')
      this.opened = true
    } catch (e) {
      this.report(e)
    }
    if (this.opened) this.flush()
    return this.opened
  }

  /** ¿Está en disco todo lo que se le ha dado? Mientras no, no se puede vaciar ni borrar el archivo del que salió. */
  get saved(): boolean {
    return this.opened && this.unsaved.length === 0
  }

  /** Avisos recibidos y sin entregar, del más viejo al más nuevo. */
  pending(): unknown[] {
    return [...this.waiting.values()]
  }

  wasDelivered(key: string): boolean {
    return this.done.has(key)
  }

  receive(items: readonly { key: string; data: unknown }[]): void {
    this.record(
      items
        .filter((it) => !this.done.has(it.key) && !this.waiting.has(it.key))
        .map((it) => JSON.stringify({ recibido: it.key, dato: it.data }))
    )
  }

  delivered(keys: readonly string[]): void {
    this.record(keys.filter((k) => !this.done.has(k)).map((key) => JSON.stringify({ entregado: key })))
  }

  doubt(kind: Doubt, sessionID: string, jobs: readonly string[]): void {
    const fresh = jobs.filter((job) => this.doubts.get(`${sessionID} ${job}`) !== kind)
    if (fresh.length > 0) this.record([JSON.stringify({ dudoso: sessionID, trabajos: fresh, motivo: kind })])
  }

  /** La duda más fuerte sobre un trabajo en cualquiera de estas sesiones. */
  doubtOf(job: string, sessions: readonly string[]): Doubt | null {
    const found = [...sessions, '*'].flatMap((s) => this.doubts.get(`${s} ${job}`) ?? [])
    return found.includes('borrado') ? 'borrado' : (found[0] ?? null)
  }

  /** Vuelve a intentar lo que no se pudo escribir. */
  flush(): void {
    if (!this.opened) return
    try {
      if (this.unsaved.length > 0) {
        // Repetir una línea ya escrita no cambia nada, así que tras un fallo se escriben todas otra vez.
        const text = (this.torn ? '\n' : '') + this.unsaved.map((l) => l + '\n').join('')
        this.torn = true
        writeSynced(this.path, text, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND)
        this.torn = false
        this.lines += this.unsaved.length
        this.unsaved = []
      }
      if (this.lines > this.compactAt) this.compact()
      this.lastError = ''
    } catch (e) {
      this.report(e)
    }
  }

  private record(lines: string[]): void {
    if (lines.length === 0) return
    for (const line of lines) this.replay(line)
    this.unsaved.push(...lines)
    this.flush()
  }

  private replay(line: string): void {
    let raw: unknown
    try {
      raw = JSON.parse(line)
    } catch {
      this.damaged.push(line)
      return
    }
    if (typeof raw !== 'object' || raw === null) return
    const r = raw as Record<string, unknown>
    if (typeof r.entregado === 'string') {
      this.waiting.delete(r.entregado)
      this.done.add(r.entregado)
    }
    if (typeof r.dudoso === 'string' && Array.isArray(r.trabajos) && (r.motivo === 'borrado' || r.motivo === 'hueco'))
      for (const job of r.trabajos) this.doubts.set(`${r.dudoso} ${String(job)}`, r.motivo)
    if (typeof r.recibido === 'string' && !this.done.has(r.recibido)) this.waiting.set(r.recibido, r.dato)
  }

  /** Reescribe el archivo solo con lo que hace falta. Si falla, el de antes sigue entero y se intenta más adelante. */
  private compact(): void {
    for (const key of [...this.done].slice(0, -MAX_DONE)) this.done.delete(key)
    for (const key of [...this.doubts.keys()].slice(0, -MAX_DOUBTS)) this.doubts.delete(key)
    const lines = [
      ...this.damaged,
      ...[...this.doubts].map(([key, motivo]) => {
        const at = key.lastIndexOf(' ')
        return JSON.stringify({ dudoso: key.slice(0, at), trabajos: [key.slice(at + 1)], motivo })
      }),
      ...[...this.done].map((key) => JSON.stringify({ entregado: key })),
      ...[...this.waiting].map(([key, data]) => JSON.stringify({ recibido: key, dato: data }))
    ]
    this.compactAt = this.lines + MAX_LINES
    writeWhole(this.path, lines.map((l) => l + '\n').join(''))
    this.lines = lines.length
    this.compactAt = lines.length + MAX_LINES
  }

  /** Un fallo que se repite en cada intento se comunica una vez. */
  private report(e: unknown): void {
    const text = e instanceof Error ? e.message : String(e)
    if (text === this.lastError) return
    this.lastError = text
    this.onError(e)
  }
}

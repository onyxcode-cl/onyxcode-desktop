import { randomBytes } from 'node:crypto'

/**
 * Estado volátil de la ejecución. Se conserva entre turnos y compactaciones
 * mientras el MCP siga vivo. No guarda argumentos, nombres de apps, texto,
 * imágenes ni referencias a controles. El cursor evita reenvíos, NO da permisos.
 */
export interface BatchProgress {
  total: number
  attempted: number
  returned: number
  lastInput: number
  lastObservation: number
  observation: 'texto' | 'cambio visual' | 'escritura' | null
  uncertainWrite: number
  confirmedWrite?: true
  confirmedFieldId?: string
  complete: boolean
}

interface Entry {
  cursor: string
  touched: number
  guarded: boolean
  observed?: boolean
  consulted?: true
  batches: number
  last?: BatchProgress
}

type Step = { tool?: unknown; args?: unknown }

export class BatchJournal {
  private readonly entries = new Map<string, Entry>()

  constructor(
    private readonly now = Date.now,
    private readonly limit = 128,
    private readonly lifetime = 8 * 60 * 60 * 1000
  ) {}

  private get(session: string, isolated: boolean): Entry {
    if (!session || session.length > 256) throw new Error('La continuidad de lotes necesita una sesión válida.')
    const key = (isolated ? 'apps:' : 'control:') + session
    const at = this.now()
    const existing = this.entries.get(key)
    const entry = existing && at - existing.touched < this.lifetime && at >= existing.touched ? existing : undefined
    const item = entry ?? { cursor: randomBytes(8).toString('hex'), touched: at, guarded: false, batches: 0 }
    this.entries.delete(key)
    if (this.entries.size >= this.limit) this.entries.delete(this.entries.keys().next().value!)
    item.touched = at
    this.entries.set(key, item)
    return item
  }

  status(session: string, isolated: boolean): string {
    const e = this.get(session, isolated)
    const last = e.last
    const lines = [`Lotes registrados: ${e.batches}. Próximo cursor: ${e.cursor}`]
    if (!last) {
      e.consulted = true
      return lines.concat(this.recovery(isolated)).join('\n')
    }
    lines.push(
      `Último lote: ${last.complete ? 'completo' : 'interrumpido'}. Pasos que devolvieron respuesta: ${last.returned} de ${last.total}.`
    )
    if (last.lastInput) lines.push(`Última acción entregada: paso ${last.lastInput}. La entrega no garantiza el resultado.`)
    if (last.lastObservation) lines.push(`Última observación: paso ${last.lastObservation} (${last.observation}).`)
    if (last.uncertainWrite)
      lines.push(`Escritura sin comprobar en el paso ${last.uncertainWrite}. No vuelvas a escribir ni envíes hasta comprobar el campo.`)
    if (last.attempted > last.returned) lines.push(`Paso ${last.attempted} sin resultado seguro. Verifica su efecto antes de continuar.`)
    if (last.attempted < last.total) lines.push(`Pendiente sin intentar desde el paso ${last.attempted + 1}.`)
    lines.push('No repitas el lote. Contrasta con tus tareas y vuelve a observar antes de decidir.')
    return lines.join('\n')
  }

  private recovery(isolated: boolean): string {
    const tool = isolated ? 'app_screenshot con fresh:true' : 'screenshot'
    return `Sin historial vigente. Toma una nueva ${tool} si aún no lo hiciste en esta conexión. Comprueba qué falta y usa el cursor vigente solo para pasos pendientes. No repitas el lote.`
  }

  /** Solo cuenta una captura explícita que ha devuelto imagen en esta sesión y modo. */
  observed(session: string | undefined, isolated: boolean): void {
    if (!session || session.length > 256) return
    const e = this.get(session, isolated)
    e.observed = true
  }

  /** Las llamadas de una sesión se serializan en el MCP. Consumir antes de la primera acción
   * impide que una respuesta perdida provoque el reenvío incluso si el ayudante falla. */
  begin(session: string | undefined, isolated: boolean, cursor: unknown, steps: Step[]): BatchProgress | undefined {
    if (!session && cursor === undefined) return
    if (!session) throw new Error('No se puede usar cursor sin sesión.')
    const e = this.get(session, isolated)
    // Un cursor anterior sin historial local puede proceder de un proceso reiniciado.
    // Pedir status o quitar el cursor no demuestra que se haya vuelto a mirar la pantalla.
    if (cursor !== undefined && cursor !== e.cursor && !e.last) {
      e.guarded = true
      e.observed = false
    }
    if (!e.last && !e.observed && (e.consulted || e.guarded || cursor !== undefined))
      throw new Error(
        'No se ejecutó ningún paso. Consulta computer_batch({status:true}) si necesitas un cursor nuevo. ' + this.recovery(isolated)
      )
    if ((e.guarded || cursor !== undefined) && cursor !== e.cursor) {
      throw new Error(
        'Cursor ausente, usado o caducado. No se ejecutó ningún paso. Consulta computer_batch({status:true}) y verifica qué falta. No repitas el lote.'
      )
    }
    e.guarded ||= cursor !== undefined
    e.cursor = randomBytes(8).toString('hex')
    e.batches++
    e.last = {
      total: steps.length,
      attempted: 0,
      returned: 0,
      lastInput: 0,
      lastObservation: 0,
      observation: null,
      uncertainWrite: 0,
      complete: false
    }
    return e.last
  }
}

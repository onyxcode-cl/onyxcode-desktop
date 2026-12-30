/**
 * Confirmación al salir con tareas en curso (F8-B32, H6). Lógica pura (sin `electron`) para poder probarla:
 * `index.ts` la usa desde `before-quit`.
 *
 * No se pregunta cuando la salida NO la pide el usuario: el actualizador reinicia la app (`isUpdating`) y el
 * cierre de sesión / apagado del sistema (`systemShutdown`); un diálogo ahí bloquearía la actualización o el
 * apagado del Mac. Ver `needsQuitConfirmation`.
 */
export interface QuitContext {
  /** Tareas en curso (monitor de Tareas). */
  busyCount: number
  /** `isUpdating()`: el actualizador está sustituyendo la app y la cierra él mismo. */
  updating: boolean
  /** El sistema se apaga o cierra sesión. */
  systemShutdown: boolean
}

/** ¿Hay que preguntar antes de salir? Devuelve el nº de tareas a mencionar (0 = salir sin preguntar). */
export function needsQuitConfirmation(c: QuitContext): number {
  if (c.updating || c.systemShutdown) return 0
  return c.busyCount > 0 ? c.busyCount : 0
}

interface QuitActions {
  context: () => QuitContext
  confirm: (count: number) => Promise<boolean>
  cancel: () => void
  cleanup: () => Promise<void>
  quit: () => void
  report: (error: unknown) => void
}

/** El primer intento se aplaza. Solo dejamos pasar la salida definitiva, una vez terminada la limpieza. */
export function createQuitGuard(actions: QuitActions): (event: { preventDefault(): void }) => void {
  let phase: 'open' | 'asking' | 'closing' | 'done' = 'open'
  const close = async (): Promise<void> => {
    phase = 'closing'
    try {
      await actions.cleanup()
    } catch (error) {
      actions.report(error)
    } finally {
      phase = 'done'
      actions.quit()
    }
  }
  const ask = async (count: number): Promise<void> => {
    phase = 'asking'
    let accepted = false
    try {
      accepted = await actions.confirm(count)
    } catch (error) {
      actions.report(error)
    }
    // La actualización o el apagado pudo tomar el relevo durante el diálogo.
    if (phase !== 'asking') return
    if (accepted) return close()
    phase = 'open'
    actions.cancel()
  }
  return (event) => {
    if (phase === 'done') return
    event.preventDefault()
    if (phase === 'closing') return
    const context = actions.context()
    if (phase === 'asking' && !context.systemShutdown && !context.updating) return
    const busy = needsQuitConfirmation(context)
    if (busy > 0) void ask(busy)
    else void close()
  }
}

import type { EventEmitter } from 'node:events'

const guarded = new WeakSet<EventEmitter>()

/**
 * Si se cierra el lector de la consola, write puede fallar después de que console.error haya vuelto.
 * Se instala solo en las dos salidas de diagnóstico del proceso principal, nunca en IPC ni en el motor.
 */
export function guardConsolePipe(stream: EventEmitter | undefined, onDisconnect: () => void): void {
  if (!stream || guarded.has(stream)) return
  guarded.add(stream)
  let reported = false
  // Primero, para contar también los manejadores de un solo uso antes de que se retiren.
  stream.prependListener('error', (err: NodeJS.ErrnoException) => {
    if (err?.code === 'EPIPE' && (err.syscall === 'write' || err.syscall === 'writev')) {
      if (!reported) {
        reported = true
        onDisconnect()
      }
      return
    }
    // Mantener el comportamiento normal de Node si nadie más atiende este error.
    if (stream.listenerCount('error') === 1) throw err
  })
}

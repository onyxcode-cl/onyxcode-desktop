/**
 * Banderas de plataforma para las pruebas. Úsalas con `describe.skipIf(!macOnly)` / `it.skipIf(!posixOnly)`
 * SOLO para lo que no existe en Windows (Seatbelt, el helper del Mac, swap.sh y las .app) o para
 * fixtures que son scripts `#!/bin/sh`/permisos POSIX; cada salto lleva un comentario con el motivo.
 */
export const isWin = process.platform === 'win32'
/** macOS: Tareas (Seatbelt), restore-points de Tareas, actualizador (swap.sh). */
export const macOnly = process.platform === 'darwin'
/** Linux/macOS: scripts sh, permisos 0600/0700, grupos de procesos, symlinks sin privilegios. */
export const posixOnly = process.platform !== 'win32'
export const winOnly = isWin

/** Solo para la creación de un enlace simbólico de archivo en su propia prueba. Las carpetas admiten junction. */
export function enlaceDeArchivo(crear: () => void, omitir: (motivo: string) => never): void {
  try {
    crear()
  } catch (error) {
    const e = error as NodeJS.ErrnoException
    if (isWin && e?.code === 'EPERM' && e.syscall === 'symlink') {
      omitir('Windows denegó crear un enlace simbólico de archivo en el directorio temporal (EPERM)')
    }
    throw error
  }
}

/** Estado del modo unificado. Consultarlo no requiere cargar las acciones de Tareas. */
import { create } from 'zustand'

interface UnifiedState {
  on: boolean
  loaded: boolean
  /** El usuario eligió «Automático» antes de tener carpeta: se aplica a la carpeta del chat al crearla. */
  wantAuto: boolean
  lastAuto: boolean
  /** Ruta REAL que devolvió `tasks:chatFolder:create` en esta sesión (la carpeta automática del chat actual). */
  chatFolder: string | null
}

export const useUnified = create<UnifiedState>(() => ({
  on: false,
  loaded: false,
  wantAuto: false,
  lastAuto: readLastAuto(),
  chatFolder: null
}))

function readLastAuto(): boolean {
  try {
    return localStorage.getItem('tasks.lastAuto') === 'true'
  } catch {
    return false
  }
}

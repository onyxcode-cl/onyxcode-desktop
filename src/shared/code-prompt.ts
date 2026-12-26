/**
 * Prompt de sistema extra de Code (módulo PURO: sin imports de Electron ni de Node). Lleva las instrucciones
 * personalizadas de la persona, la memoria aprendida ya aprobada (de usuario y del proyecto) y la invitación a
 * proponer más. El marco de seguridad vive en `personal-context.ts`.
 */
import { buildPersonalContext, memoryProposalInvite } from './personal-context'

export interface CodePromptInput {
  /** «Memoria» (Ajustes), compartida con Tareas. `false` apaga la memoria para TODO Code (las instrucciones siguen). */
  learningEnabled?: boolean
  /** Instrucciones personalizadas globales (Ajustes > Instrucciones). */
  instructions?: string | null
  /** Memoria aprendida GLOBAL ya aprobada (texto corto, sin metadatos: `formatForPrompt(...)`). */
  learnedUser?: string | null
  /** Memoria aprendida del PROYECTO abierto, ya aprobada. */
  learnedProject?: string | null
  /** Nombre de la carpeta del proyecto (solo rotula el bloque). */
  projectName?: string | null
}

/** Siempre devuelve texto (al menos el aviso de memoria encendida/apagada). */
export function buildCodeSystemPrompt(i: CodePromptInput): string {
  const on = i.learningEnabled !== false
  const ctx = buildPersonalContext({
    instructions: i.instructions,
    memoryUser: on ? i.learnedUser : null,
    memoryProject: on ? i.learnedProject : null,
    projectName: i.projectName
  })
  const parts: string[] = [
    'Si el trabajo tiene 3 o más pasos, publica primero el plan con `todowrite` antes de ejecutar el trabajo. ' +
      'Agrupa solo llamadas independientes. Si la primera acción es independiente del plan, ponla detrás de él en el mismo mensaje. ' +
      'Espera las aprobaciones necesarias. Al retomar, conserva la lista vigente. ' +
      'Si cambia el alcance, añade, reordena o marca `cancelled` con motivo. ' +
      'Actualiza el plan junto con la primera acción pendiente si son independientes. ' +
      'Antes de marcar `completed`, comprueba el resultado y revísalo. Si falla, deja el paso abierto. ' +
      'Nunca lo cierres en el mismo mensaje que la acción o la comprobación de la que depende. ' +
      'Si se repite cualquier fallo, cambia de mecanismo dentro de los permisos concedidos.'
  ]
  if (ctx) parts.push(ctx)
  parts.push(
    on
      ? memoryProposalInvite(true)
      : 'El aprendizaje automático está desactivado: no propongas memoria nueva (no termines el turno con un bloque lazunox-memoria).'
  )
  return parts.join('\n\n---\n\n')
}

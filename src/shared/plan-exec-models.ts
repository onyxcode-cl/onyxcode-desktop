/**
 * «Planear con un modelo y ejecutar con otro» en Code (D2). Lógica pura, sin Electron ni React.
 *
 * Dos ajustes opcionales (Ajustes › Modelos): «Modelo para planear» y «Modelo para ejecutar». Vacíos = se usa el modelo de la
 * conversación (comportamiento de siempre). Con alguno definido, el modelo sale por mensaje según el agente: `plan` usa el de
 * planear y `build` el de ejecutar. La persona puede cambiarlo en la conversación (`override`) sin tocar los ajustes.
 * Esta función solo resuelve la preferencia. La disponibilidad y el coste de un posible reemplazo se comprueban al enviar.
 */
import { modelChoice, type ModelRef } from './types'

export type PlanExecRole = 'plan' | 'exec'

/** Ajustes guardados (`extras.json › planExecModels`). Falta la clave = sin modelo propio para ese paso. */
export type PlanExecModels = Partial<Record<PlanExecRole, ModelRef>>

export function roleOfAgent(agent: 'build' | 'plan'): PlanExecRole {
  return agent === 'plan' ? 'plan' : 'exec'
}

export interface RoleChoice {
  /** Modelo elegido para el mensaje. */
  model: ModelRef
  role: PlanExecRole
  /** `role` = el de planear/ejecutar de los ajustes; `override` = el cambiado en la conversación; `conversation` = el de la conversación. */
  source: 'role' | 'override' | 'conversation'
}

export function chooseRoleModel(args: {
  agent: 'build' | 'plan'
  config: PlanExecModels | null | undefined
  /** Cambios hechos en la conversación (memoria, no se guardan en los ajustes). */
  override?: PlanExecModels | null
  conversation: ModelRef
}): RoleChoice {
  const role = roleOfAgent(args.agent)
  const fromOverride = args.override?.[role]
  const wanted = fromOverride ?? args.config?.[role] ?? null
  if (!wanted || args.conversation.freeOnly) return { model: args.conversation, role, source: 'conversation' }
  return { model: wanted, role, source: fromOverride ? 'override' : 'role' }
}

/** ¿Hay un modelo propio para este paso (ajustes o cambio en la conversación)? Si no, el selector sigue siendo el de la conversación. */
export function roleHasOwnModel(
  agent: 'build' | 'plan',
  config: PlanExecModels | null | undefined,
  override?: PlanExecModels | null
): boolean {
  const role = roleOfAgent(agent)
  return !!(override?.[role] ?? config?.[role])
}

/** Copia de `PlanExecModels` con un paso cambiado (`null` = quitar). */
export function withRoleModel(cur: PlanExecModels | null | undefined, role: PlanExecRole, value: ModelRef | null): PlanExecModels {
  const next: PlanExecModels = { ...(cur ?? {}) }
  if (value) next[role] = modelChoice(value)
  else delete next[role]
  return next
}

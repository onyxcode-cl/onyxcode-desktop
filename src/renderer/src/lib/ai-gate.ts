import { useEffect, useMemo, useRef } from 'react'
import {
  aiAvailability,
  firstFreeModel,
  isChoiceUnavailable,
  isFactoryDefault,
  resolveModel,
  sendGate,
  type AiAvailability,
  type SendGate
} from '@shared/ai-availability'
import type { ModelRef } from '@shared/types'
import { useProviders } from '../stores/providers'
import { useSettings } from '../stores/settings'
import { useServer } from '../stores/server'

export interface AiGate {
  /** Modelo que se usará de verdad (`null` = ninguno válido). No se persiste. */
  effective: ModelRef | null
  gate: SendGate
  avail: AiAvailability
  /** Modelo gratuito que ofrece «Probar un modelo gratuito» (o `null`). */
  free: ModelRef | null
  /** El modelo elegido falta y no hay una sustitución permitida. */
  unavailable: boolean
}

export interface AiGateOptions {
  /**
   * La elección del usuario manda: si falta, se marca «no disponible» y se bloquea el envío en vez de cambiarla por otro modelo, también con
   * una lista parcial. Solo se sustituyen el predeterminado de fábrica y, en un paso, su modelo por el gratuito de la conversación.
   */
  strict?: boolean
  /** Solo el inicio sin una elección de modo, global ni de conversación permite resolver el valor de fábrica. */
  automatic?: boolean
  /** Si se eligió un modelo para el paso actual, el de la conversación solo lo reemplaza con coste cero. */
  conversation?: ModelRef
}

/** Hook: dispara la carga de proveedores y resuelve el modelo efectivo y si se puede enviar. */
export function useAiGate(wanted: ModelRef, opts: AiGateOptions = {}): AiGate {
  const client = useServer((s) => s.client)
  const providers = useProviders((s) => s.providers)
  const defaults = useProviders((s) => s.defaults)
  const loaded = useProviders((s) => s.loaded)
  const load = useProviders((s) => s.load)

  useEffect(() => {
    if (client) void load(client)
  }, [client, load])

  const { providerID, modelID, freeOnly } = wanted
  const strict = opts.strict === true
  const conversation = opts.conversation
  const automatic = opts.automatic === true
  const restored = useSettings((s) => s.settings.defaultModelChosen === false)
  const result = useMemo(
    () =>
      computeAiGate(
        { providerID, modelID, ...(freeOnly ? { freeOnly } : {}) },
        loaded ? providers : null,
        defaults,
        strict,
        conversation,
        automatic,
        restored
      ),
    [providerID, modelID, freeOnly, providers, defaults, loaded, strict, conversation, automatic, restored]
  )

  // La lista pudo quedar vieja (cargada antes de conectar la IA o de que el servidor trajera sus modelos): antes de dar el
  // modelo por no disponible se recarga una vez cada vez que deja de estarlo.
  const reloaded = useRef('')
  useEffect(() => {
    if (!result.unavailable) reloaded.current = ''
    if (!client || !result.unavailable) return
    const key = `${providerID}/${modelID}`
    if (reloaded.current === key) return
    reloaded.current = key
    void load(client, true)
  }, [client, load, result.unavailable, providerID, modelID])

  return result
}

function computeAiGate(
  wanted: ModelRef,
  providers: Parameters<typeof aiAvailability>[0],
  defaults: Record<string, string>,
  strict = false,
  conversation?: ModelRef,
  allowFactory = false,
  restored = false
): AiGate {
  const avail = aiAvailability(providers)
  const choice = conversation?.freeOnly ? conversation : wanted
  const missing = isChoiceUnavailable(choice, providers, strict && !allowFactory)
  const automatic = allowFactory && !conversation && !wanted.freeOnly && isFactoryDefault(wanted)
  const resolved = resolveModel(wanted, providers, defaults, conversation, automatic && restored)
  // `resolveModel` devuelve la misma referencia si respeta la elección o pasa a la conversación. Cualquier otra es un sustituto.
  const kept = resolved === wanted || resolved === conversation
  const replaced = strict && !!resolved && !kept && !automatic
  const effective = replaced ? null : resolved
  const unavailable = !effective && ((restored && automatic) || missing || replaced || (avail === 'ready' && !!conversation))
  return { effective, gate: sendGate(avail, effective, unavailable, providers), avail, free: firstFreeModel(providers), unavailable }
}

/** Igual que `useAiGate` pero no reactivo: para acciones (enviar) que leen el estado actual. */
export function currentAiGate(wanted: ModelRef, opts: AiGateOptions = {}): AiGate {
  const { providers, defaults, loaded } = useProviders.getState()
  return computeAiGate(
    wanted,
    loaded ? providers : null,
    defaults,
    opts.strict === true,
    opts.conversation,
    opts.automatic === true,
    opts.automatic === true && useSettings.getState().settings.defaultModelChosen === false
  )
}

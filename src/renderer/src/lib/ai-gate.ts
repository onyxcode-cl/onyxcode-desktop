import { useEffect, useMemo, useRef } from 'react'
import {
  aiAvailability,
  firstFreeModel,
  isChoiceUnavailable,
  resolveModel,
  sendGate,
  type AiAvailability,
  type SendGate
} from '@shared/ai-availability'
import type { ModelRef } from '@shared/types'
import { useProviders } from '../stores/providers'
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
  /** La elección del usuario manda: si falta, se marca «no disponible» y se bloquea el envío en vez de cambiarla por otro modelo. */
  strict?: boolean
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
  const result = useMemo(
    () =>
      computeAiGate({ providerID, modelID, ...(freeOnly ? { freeOnly } : {}) }, loaded ? providers : null, defaults, strict, conversation),
    [providerID, modelID, freeOnly, providers, defaults, loaded, strict, conversation]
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
  conversation?: ModelRef
): AiGate {
  const avail = aiAvailability(providers)
  const missing = isChoiceUnavailable(conversation?.freeOnly ? conversation : wanted, providers)
  const effective = strict && missing ? null : resolveModel(wanted, providers, defaults, conversation)
  const unavailable = !effective && (missing || (avail === 'ready' && !!conversation))
  return { effective, gate: sendGate(avail, effective, unavailable, providers), avail, free: firstFreeModel(providers), unavailable }
}

/** Igual que `useAiGate` pero no reactivo: para acciones (enviar) que leen el estado actual. */
export function currentAiGate(wanted: ModelRef, opts: AiGateOptions = {}): AiGate {
  const { providers, defaults, loaded } = useProviders.getState()
  return computeAiGate(wanted, loaded ? providers : null, defaults, opts.strict === true, opts.conversation)
}

import type { AgentPartInput, FilePartInput, SubtaskPartInput, TextPartInput } from '@opencode-ai/sdk/v2/client'
import { admitsFreeOnly, type ProviderLike } from './ai-availability'
import { t } from './i18n'
import { AUTO_VARIANT_KEY } from './model-change'
import type { ModelRef } from './types'

interface CatalogClient {
  config: {
    providers(params: { directory?: string }): Promise<{ data?: { providers: ProviderLike[] }; error?: unknown }>
  }
}

/**
 * ¿El motor de destino declara coste cero (todas las tarifas) para este modelo? Si la tarifa caducó, él la renueva o detiene el envío. `null` si el catálogo no se
 * pudo leer o está mal formado: tampoco confirma la tarifa.
 */
export async function catalogFreeCheck(client: CatalogClient, directory: string | undefined, model: ModelRef): Promise<boolean | null> {
  try {
    const { data, error } = await client.config.providers({ directory })
    if (error || !data) return null
    // El modelo ni siquiera está en el catálogo del motor de destino: no hay precio que verificar.
    if (!data.providers.some((p) => p.id === model.providerID && Object.hasOwn(p.models, model.modelID))) return null
    return admitsFreeOnly(data.providers, model)
  } catch {
    return null
  }
}

/** Usar el catálogo del motor de destino. Puede ser distinto al de la ventana, en especial en tareas aisladas. */
export async function verifyFreeRequest(client: CatalogClient, directory: string | undefined, model: ModelRef): Promise<void> {
  if (!model.freeOnly) return
  if ((await catalogFreeCheck(client, directory, model)) === true) return
  throw new Error(t('errors.freePrice'))
}

/**
 * Un comando o una compactación no llevan partes de texto propias donde poner la marca: la elección viaja en el cuerpo. El SDK fijado no
 * conoce el campo; un motor anterior lo ignora y queda la comprobación previa al envío.
 */
export const FREE_ONLY_BODY = { $body_freeOnly: true } as const

/**
 * El mismo campo al compactar. Sin él, el motor aplica el límite del último pedido de la conversación. `false` lo levanta: solo cuando la
 * persona eligió ese modelo sin el límite y todavía no lo ha usado (`chosenWithoutLimit`).
 */
export function compactLimit(model: Partial<ModelRef> | null | undefined, explicit: boolean): boolean | undefined {
  return model?.freeOnly ? true : explicit ? false : undefined
}
/** `compactLimit` para `session.summarize` del SDK. */
export function compactLimitBody(model: Partial<ModelRef> | null | undefined, explicit: boolean): { $body_freeOnly?: boolean } {
  const freeOnly = compactLimit(model, explicit)
  return freeOnly === undefined ? {} : { $body_freeOnly: freeOnly }
}

interface LimitMessage {
  info: { id: string; role: string }
  parts: readonly { type: string; synthetic?: boolean; metadata?: unknown }[]
}

/**
 * Último mensaje que decide el límite para el motor: el de la persona, o uno del motor o de la app con la marca. No cuentan una continuación,
 * un aviso ni una compactación sin ella.
 */
export function lastLimitMessage(messages: readonly LimitMessage[] | undefined): string | null {
  const decides = ({ info, parts }: LimitMessage): boolean =>
    info.role === 'user' &&
    (parts.length === 0 ||
      parts.some(
        (p) =>
          (p.type !== 'compaction' && (p.type !== 'text' || !p.synthetic)) ||
          (p.metadata as Record<string, unknown> | undefined)?.lazunox_free_only === true
      ))
  return messages?.findLast(decides)?.info.id ?? null
}

type PromptPart = TextPartInput | FilePartInput | AgentPartInput | SubtaskPartInput

/**
 * El motor guarda los metadatos con el turno. No se insertan instrucciones en el texto del usuario. `autoVariant`: el esfuerzo lo puso la
 * app solo para este turno (`videoEffort`); sin la marca, al reabrir parecería una elección de la persona (`modelSelection`).
 */
export function freeRequestParts(model: Partial<ModelRef> | null | undefined, parts: PromptPart[], autoVariant = false): PromptPart[] {
  if (!model?.freeOnly && !autoVariant) return parts
  const index = parts.findIndex((part) => part.type === 'text')
  const marker = { ...(model?.freeOnly ? { lazunox_free_only: true } : {}), ...(autoVariant ? { [AUTO_VARIANT_KEY]: true } : {}) }
  if (index < 0) return [...parts, { type: 'text', text: '', synthetic: true, ignored: true, metadata: marker }]
  return parts.map((part, i) => (i === index && part.type === 'text' ? { ...part, metadata: { ...part.metadata, ...marker } } : part))
}

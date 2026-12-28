import { verifyFreeRequest } from '@shared/free-request'
import { t } from '@shared/i18n'
import type { TasksConnection } from '@shared/ipc-tasks'
import type { ModelRef } from '@shared/types'
import { cw } from '../bridge'

/**
 * «Solo gratis» en Overdrive, justo antes de enviar o compactar. El motor aislado decide con una COPIA del catálogo: primero main la pone al
 * día y lo confirma, y solo entonces se pregunta la tarifa. Si no se puede confirmar, no se envía. Sin el límite no hace nada.
 */
export async function verifyTaskFree(
  connection: Pick<TasksConnection, 'sandboxed'> | null | undefined,
  client: Parameters<typeof verifyFreeRequest>[0],
  directory: string | undefined,
  model: ModelRef
): Promise<void> {
  if (!model.freeOnly) return
  // Sin aislamiento, el motor lee el catálogo original.
  if (connection?.sandboxed !== false && (await cw('tasks:catalog:confirm').catch(() => false)) !== true)
    throw new Error(t('errors.freePrice'))
  await verifyFreeRequest(client, directory, model)
}

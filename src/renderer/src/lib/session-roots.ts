import { t } from '@shared/i18n'
import { errorMessage, type OpencodeClient } from './opencode'
import { readPending } from './pending-reads'

/** Solo se limita la consulta. Una respuesta que llegue después del plazo nunca puede modificar el almacén. */
export async function readSessionRoots(client: OpencodeClient, directory: string, limit: number) {
  const res = await readPending((signal) => client.session.list({ directory, roots: true, limit }, { signal }))
  if (res === null) throw new Error(t('common.error.sessionsTimeout'))
  if (res?.error != null) throw new Error(errorMessage(res.error))
  const list = res?.data
  if (!Array.isArray(list) || list.some((session) => typeof session?.id !== 'string' || !session.id))
    throw new Error(t('common.error.sessionsInvalid'))
  return list
}

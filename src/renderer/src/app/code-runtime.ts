import { ensureCodeSubscription, useCode } from '../features/code/impl/store'
import { openProjectTrusted } from '../features/code/impl/trust'

export { ensureCodeSubscription }

export async function openCodeTarget({ directory, id }: { directory?: string; id: string }): Promise<void> {
  const code = useCode.getState()
  if (directory && code.directory !== directory && !(await openProjectTrusted(directory))) return
  await useCode.getState().selectSession(id)
}

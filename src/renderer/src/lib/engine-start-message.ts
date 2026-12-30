import type { t } from '@shared/i18n'
import { isMacPlatform } from './platform'

// Solo las dos causas de waitForHealth. Las líneas siguientes son trazas del proceso.
const startup =
  /^opencode (serve|\(tareas\)) (?:(no respondió en \d+(?:\.\d+)?s)|terminó durante el arranque \(code=(?:-?\d+|null)\))(; (?:reintentando|retrying)…)?$/

export function engineStartMessage(raw: string | null | undefined, translate: typeof t): string | null {
  if (!raw) return null
  const match = startup.exec(raw.split('\n', 1)[0].trimEnd())
  if (!match) return null
  const [, label, timeout, retrying] = match
  if (label === '(tareas)') {
    if (isMacPlatform() && raw.includes('getcwd: cannot access parent directories: Operation not permitted')) {
      return translate('code.folderAccess.title')
    }
    return translate(timeout ? 'tasks.act.serverNotReady' : 'tasks.ws.serverStopped')
  }
  if (retrying) return translate('merr.engine.retrying', { reason: translate('models.connect.notReady').replace(/\.$/, '') })
  return translate(timeout ? 'chat.server.notReady' : 'merr.engine.stoppedAtStart')
}

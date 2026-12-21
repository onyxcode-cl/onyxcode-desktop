import { t } from '@shared/i18n'
import { errorMessage, requireCode } from './client'
import { useCode } from './store'
import { openProjectTrusted } from './trust'

/** Abre el diálogo nativo y, si se elige, abre el proyecto (tras confirmar confianza). */
export async function pickAndOpenFolder(): Promise<void> {
  const { directory, setGlobalError } = useCode.getState()
  try {
    const dir = await requireCode().dialog.openFolder({ title: t('code.picker.dialogTitle'), defaultPath: directory ?? undefined })
    // Carpeta recién elegida: queda abierta con un chat nuevo listo para empezar a trabajar.
    if (dir) await openProjectTrusted(dir, { fresh: true })
  } catch (err) {
    setGlobalError(errorMessage(err))
  }
}

/** Acción "nueva sesión" para el botón principal de la barra lateral. */
export function newCodeSession(): void {
  const { directory, newSession } = useCode.getState()
  if (directory) void newSession()
  else void pickAndOpenFolder()
}

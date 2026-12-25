import { useEffect } from 'react'
import { onOpencodeEvent, useServer } from '../stores/server'
import { routeEventToSessions } from '../stores/eventRouter'
import { reportProviderError } from '../lib/provider-error-report'
import { useSettings } from '../stores/settings'
import { initExtrasPrefs } from '../features/settings/preferences'
import { newChat, openChatSession } from '../features/chat/actions'
import { subscribeQuickPrompts } from './quickPrompts'
import { ensureCodeSubscription, openCodeTarget } from './code-runtime'
import { openTasksTarget } from './tasks-runtime'
import { initAttentionBadge } from '../lib/attention'
import { call } from '../lib/api'
import { useSidebarGlass, useTheme } from './useTheme'
import { watchCatalog } from './catalog-watch'
import { useUi } from '../stores/ui'
import { platformCaps } from '../lib/platform'

/**
 * Todo lo que la aplicación necesita en marcha, sea cual sea la estructura de pantalla (escritorio o celular): tema, ajustes,
 * servidor, enrutado de eventos, suscripción de Code, entrada rápida, insignia y notificaciones. Sin atajos de teclado.
 */
export function useAppRuntime(): void {
  useTheme()
  useSidebarGlass()

  useEffect(() => {
    const offSettings = useSettings.getState().init()
    const offServer = useServer.getState().init()
    // Eventos de OpenCode → store genérico de sesiones (Chat/Tareas), filtrados por directorio del sobre (6.5).
    const offEvents = onOpencodeEvent((event, dir) => {
      reportProviderError(event)
      routeEventToSessions(event, dir)
    })
    return () => {
      offEvents()
      offServer()
      offSettings()
    }
  }, [])

  // Precios y disponibilidad del selector al día con los que usa el motor.
  useEffect(() => watchCatalog(), [])

  // Confirma al proceso principal que la interfaz pintó (marcador de arranque del actualizador).
  useEffect(() => {
    const t = window.setTimeout(() => void call('app:bootConfirm').catch(() => undefined), 300)
    return () => window.clearTimeout(t)
  }, [])

  // Code suscrito a nivel de App (D3): avisos, cola y badge siguen vivos fuera de la vista Code.
  // Ref-count de ensureCodeSubscription: CodeWorkspace/CodeSidebar suman su propia referencia sin duplicar.
  useEffect(() => ensureCodeSubscription(), [])

  // Quick Entry, bandeja del sistema y preferencias extra.
  useEffect(() => {
    const offPrefs = initExtrasPrefs()
    const x = window.api.extras
    const offQuick = subscribeQuickPrompts(x)
    const offNew = x.onNewConversation(() => {
      useUi.getState().openSettings(false)
      useUi.getState().setMode('chat')
      newChat()
    })
    const offOpenSettings = x.onOpenSettings(() => useUi.getState().openSettings(true))
    return () => {
      offPrefs()
      offQuick()
      offNew()
      offOpenSettings()
    }
  }, [])

  // Badge combinado del Dock (Code + Tareas: sesiones/tareas esperando o sin ver).
  useEffect(() => initAttentionBadge(), [])

  // Clic en una notificación nativa (o "abrir" desde el Dock): cambia de modo y selecciona.
  useEffect(() => {
    return window.api.on('app:openTarget', (target) => {
      useUi.getState().openSettings(false)
      if (target.mode === 'chat') {
        useUi.getState().setMode('chat')
        void openChatSession(target.id)
      } else if (target.mode === 'code') {
        useUi.getState().setMode('code')
        void openCodeTarget(target)
      } else if (platformCaps().tasks) {
        useUi.getState().setMode('tasks')
        void openTasksTarget(target)
      }
    })
  }, [])
}

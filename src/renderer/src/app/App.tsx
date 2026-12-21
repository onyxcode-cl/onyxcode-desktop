import { useEffect } from 'react'
import { ConfirmDialogHost } from '../components/ConfirmDialog'
import { ExportConversationHost } from '../components/ExportConversation'
import { TranslatePdfHost } from '../features/translate-pdf/TranslatePdfDialog'
import { LiveAnnouncer } from '../components/LiveAnnouncer'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { FirstRunGate } from '../features/onboarding'
import { SettingsView } from '../features/settings'
import { PersonalizacionView } from '../features/personalizacion'
import { NARROW_WINDOW_PX, selectListCollapsed, useUi } from '../stores/ui'
import { E2EFault } from './E2EFault'
import { CommandPalette } from './CommandPalette'
import { MODES_BY_ID } from './modes'
import { EngineNotice } from './EngineNotice'
import { QuickEntryNotice } from './QuickEntryNotice'
import { RemoteConfirmHost } from './RemoteConfirmHost'
import { HostExecApprovalHost } from './HostExecApprovalHost'
import { ConnectorApprovalHost } from './ConnectorApprovalHost'
import { RemotePairHost } from './RemotePairHost'
import { UpdateNotice } from './UpdateNotice'
import { ServerBanner } from './ServerBanner'
import { Sidebar } from './Sidebar'
import { useT } from '../lib/i18n'
import { useWindowControls } from '../lib/window-controls'
import { useAppRuntime } from './useAppRuntime'
import { useKeybindings } from '../keybindings/dispatch'

/** Escritorio (Mac y Windows): barra lateral + vista del modo. */
export function App(): React.JSX.Element {
  const mode = useUi((s) => s.mode)
  const settingsOpen = useUi((s) => s.settingsOpen)
  const personalizationOpen = useUi((s) => s.personalizationOpen)
  const listCollapsed = useUi(selectListCollapsed)
  const narrow = useUi((s) => s.narrow)
  const t = useT()
  useAppRuntime()
  // Ventana angosta: la lista de la barra se pliega sola a riel (umbral `NARROW_WINDOW_PX`; ver `Sidebar.tsx`).
  useEffect(() => {
    const mq = window.matchMedia?.(`(max-width: ${NARROW_WINDOW_PX - 1}px)`)
    if (!mq) return
    const sync = (): void => useUi.getState().setNarrow(mq.matches)
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])
  const controls = useWindowControls()
  // Atajos configurables (⌘\ barra lateral, ⌘, ajustes, ⌘K / ⌘⇧P paleta, ⌘N nuevo, ⌃Tab cambia de modo, Plan/Build, paneles de Code…):
  // un único manejador resuelve el atajo efectivo de cada acción (registro central en `keybindings/`; se cambian en Ajustes › Atajos).
  useKeybindings()

  const View = MODES_BY_ID[mode].View
  // La lista empuja al contenido solo si es visible, está en flujo (no superpuesta por ventana angosta) y el modo tiene una.
  const listInFlow = !!MODES_BY_ID[mode].SidebarContent && !listCollapsed && !narrow

  return (
    <div
      data-app-root=""
      className="flex h-full bg-bg"
      style={
        controls.left
          ? ({
              '--mac-controls-width': `${controls.left}px`,
              '--mac-controls-height': `${controls.top}px`
            } as React.CSSProperties)
          : undefined
      }
    >
      <ConfirmDialogHost />
      <LiveAnnouncer />
      <ExportConversationHost />
      <TranslatePdfHost />
      <RemotePairHost />
      <RemoteConfirmHost />
      <HostExecApprovalHost />
      <ConnectorApprovalHost />
      <ErrorBoundary label={t('app.boundary.onboarding')}>
        <FirstRunGate />
      </ErrorBoundary>
      <ErrorBoundary label={t('app.boundary.palette')}>
        <CommandPalette />
      </ErrorBoundary>
      <ErrorBoundary label={t('app.boundary.sidebar')}>
        <Sidebar showLabel={t('app.sidebar.show', { hint: '' })} />
      </ErrorBoundary>
      {/* En Mac el riel siempre cubre el espacio de los tres controles, incluso con la lista plegada. */}
      <main
        data-app-main=""
        data-rail-only={!listInFlow ? '' : undefined}
        className="relative flex min-w-0 flex-1 flex-col"
        // Lista superpuesta (ventana angosta): pulsar el contenido la cierra.
        onMouseDownCapture={narrow && !listCollapsed ? () => useUi.getState().toggleSidebar() : undefined}
        style={
          {
            // Reserva derecha para los controles de ventana de Windows (0 en macOS y Linux).
            '--controls-inset': `${controls.right}px`,
            // Alto de la banda de título bajo los controles de Windows (48 px): los paneles del borde derecho dejan ese hueco libre arriba.
            '--controls-band': `${controls.band}px`
          } as React.CSSProperties
        }
      >
        <ErrorBoundary label={t('app.boundary.server')}>
          <div data-testid="app-notices" className="shrink-0">
            <ServerBanner />
            <EngineNotice />
            <QuickEntryNotice />
            <UpdateNotice />
          </div>
        </ErrorBoundary>
        <div className="min-h-0 flex-1">
          {settingsOpen ? (
            <div key="settings" className="h-full animate-fade-in">
              <ErrorBoundary label={t('settings.title')}>
                <SettingsView />
              </ErrorBoundary>
            </div>
          ) : personalizationOpen ? (
            <div key="personalizacion" className="h-full animate-fade-in">
              <ErrorBoundary label={t('pers.title')}>
                <PersonalizacionView />
              </ErrorBoundary>
            </div>
          ) : (
            <div key={mode} className="h-full animate-fade-in">
              <ErrorBoundary key={mode} label={MODES_BY_ID[mode].label}>
                {import.meta.env.DEV && <E2EFault mode={mode} />}
                <View />
              </ErrorBoundary>
            </div>
          )}
        </div>
      </main>
    </div>
  )
}

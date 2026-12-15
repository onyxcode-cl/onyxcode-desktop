import type { IpcRenderer } from 'electron'
import { makeBridge } from './bridge'
import {
  IPC_EXTRAS_EVENT_CHANNELS,
  IPC_EXTRAS_INVOKE_CHANNELS,
  type ArtifactPayload,
  type ExtrasApi,
  type IpcExtrasEventChannel,
  type IpcExtrasInvokeChannel,
  type QuickPromptEvent
} from '@shared/ipc-extras'

/** Construye `window.api.extras`. Uso en preload/index.ts: `extras: buildExtrasApi(ipcRenderer)`. */
export function buildExtrasApi(ipcRenderer: IpcRenderer): ExtrasApi {
  const bridge = makeBridge<IpcExtrasInvokeChannel, IpcExtrasEventChannel>(ipcRenderer, {
    invoke: IPC_EXTRAS_INVOKE_CHANNELS,
    events: IPC_EXTRAS_EVENT_CHANNELS
  })
  const invoke = bridge.invokeUnwrap
  const on = bridge.on

  const quickListeners = new Set<(event: QuickPromptEvent) => void>()
  const quickEvents: Array<QuickPromptEvent | null> = []
  let offQuickEvent: (() => void) | undefined
  let drainingQuick = false

  async function drainQuick(): Promise<void> {
    if (drainingQuick) return
    drainingQuick = true
    try {
      while (quickListeners.size && quickEvents.length) {
        const event = quickEvents[0]
        if (event === null) {
          // La lectura puede terminar durante un desmontaje. Guardar el resultado hasta que vuelva un listener.
          const pending = (await invoke('extras:takePendingPrompt').catch(() => null)) as QuickPromptEvent | null
          if (pending) quickEvents.unshift(pending)
          else quickEvents.shift()
        } else {
          quickEvents.shift()
          // Los eventos con payload directo son usados por E2E. Pasan por el mismo orden de entrega.
          for (const listener of quickListeners) {
            try {
              listener(event)
            } catch {
              // Un callback fallido no bloquea el resto de los prompts.
            }
          }
        }
      }
    } finally {
      drainingQuick = false
    }
  }

  function enqueueQuick(event: QuickPromptEvent | null): void {
    quickEvents.push(event)
    void drainQuick()
  }

  return {
    invoke: invoke as ExtrasApi['invoke'],
    on: on as ExtrasApi['on'],
    openArtifact: (payload: ArtifactPayload) => invoke('extras:openArtifact', payload) as Promise<void>,
    downloadHtml: (payload: ArtifactPayload) => invoke('extras:downloadHtml', payload) as Promise<string | null>,
    downloadHtmlAsPdf: (payload: ArtifactPayload) => invoke('extras:downloadHtmlAsPdf', payload) as Promise<string | null>,
    downloadSlidesAsPptx: (payload: ArtifactPayload) => invoke('extras:downloadSlidesAsPptx', payload) as Promise<string | null>,
    presentSlides: (payload: ArtifactPayload) => invoke('extras:presentSlides', payload) as Promise<void>,
    transcribeAudio: (samples: Float32Array) => invoke('extras:transcribeAudio', { samples }) as Promise<string>,
    onQuickPrompt: (listener) => {
      // Cada montaje pide lo que pudo llegar antes de poder escuchar el aviso del proceso principal.
      quickListeners.add(listener)
      offQuickEvent ??= on('extras:quick-prompt', (event) => enqueueQuick(event as QuickPromptEvent | null))
      enqueueQuick(null)
      return () => {
        quickListeners.delete(listener)
        if (quickListeners.size === 0) {
          offQuickEvent?.()
          offQuickEvent = undefined
        }
      }
    },
    onNewConversation: (listener: () => void) => on('extras:new-conversation', () => listener()),
    onOpenSettings: (listener: () => void) => on('extras:open-settings', () => listener())
  }
}

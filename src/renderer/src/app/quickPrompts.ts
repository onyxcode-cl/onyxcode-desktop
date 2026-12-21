import { t } from '@shared/i18n'
import type { ExtrasApi, QuickPromptEvent } from '@shared/ipc-extras'
import { newChat, sendChatMessage } from '../features/chat/actions'
import { useExtrasPrefs } from '../features/settings/preferences'
import { useQuickNotice } from '../lib/quick-notice'
import { getDraft, setDraft } from '../stores/drafts'
import { useServer } from '../stores/server'
import { useSettings } from '../stores/settings'
import { useUi } from '../stores/ui'

const pending: QuickPromptEvent[] = []
let subscribers = 0
let sending = false
let stopListening: (() => void) | undefined

async function sendQuickPrompt(text: string): Promise<void> {
  const ui = useUi.getState()
  ui.openSettings(false)
  ui.setMode('chat')
  useQuickNotice.getState().dismiss()
  try {
    newChat()
    if (!(await sendChatMessage(text))) throw new Error(t('chat.server.notReady'))
  } catch (err) {
    // El envío siempre parte del compositor de Chat nuevo. Una selección posterior no cambia dónde recuperar el texto.
    const draft = getDraft('chat:new', '')
    setDraft('chat:new', draft ? `${draft}\n\n${text}` : text)
    useQuickNotice.getState().show(err)
  }
}

function sendNextQuickPrompt(): void {
  if (!subscribers || sending || !pending.length) return
  const { client, connection } = useServer.getState()
  if (!client || !connection || !useSettings.getState().loaded || !useExtrasPrefs.getState().loaded) return
  const event = pending.shift()!
  sending = true
  void sendQuickPrompt(event.text).finally(() => {
    sending = false
    sendNextQuickPrompt()
  })
}

/** Mantiene el orden de Entrada rápida aunque cambie la pantalla que monta el runtime. */
export function subscribeQuickPrompts(extras: Pick<ExtrasApi, 'onQuickPrompt'>): () => void {
  subscribers++
  if (subscribers === 1) {
    const offServer = useServer.subscribe(sendNextQuickPrompt)
    const offSettings = useSettings.subscribe(sendNextQuickPrompt)
    const offExtras = useExtrasPrefs.subscribe(sendNextQuickPrompt)
    const offQuick = extras.onQuickPrompt((event) => {
      pending.push(event)
      sendNextQuickPrompt()
    })
    stopListening = () => {
      offQuick()
      offExtras()
      offSettings()
      offServer()
    }
    sendNextQuickPrompt()
  }
  return () => {
    if (--subscribers === 0) {
      stopListening?.()
      stopListening = undefined
    }
  }
}

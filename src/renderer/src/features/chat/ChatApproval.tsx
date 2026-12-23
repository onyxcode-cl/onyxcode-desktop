import { ApprovalModeChip } from '../../components/ApprovalModeChip'
import { useT } from '../../lib/i18n'
import { useSessions } from '../../stores/sessions'
import { shownChatApproval } from '@shared/chat-approvals'
import { answerChatApproval, chatApprovalRoot, selectChatApproval, useChatApprovals } from './approvals'

export function ChatApprovalChip({ id, disabled }: { id: string | null; disabled: boolean }): React.JSX.Element {
  const t = useT()
  const draft = useChatApprovals((s) => s.draft)
  const rules = useSessions((s) => (id ? s.sessions[id]?.permission : undefined))
  const saving = useChatApprovals((s) => s.saving)
  return (
    <ApprovalModeChip
      scope="chat"
      value={id ? shownChatApproval(rules) : draft}
      disabled={disabled || !!saving}
      testId="chat-permission-chip"
      onSelect={(mode) =>
        void selectChatApproval(id, mode).catch(() => {
          if (id) useSessions.getState().setError(id, t('code.mode.chat.failed'))
        })
      }
    />
  )
}

export function ChatApprovalRequest({ id }: { id: string }): React.JSX.Element | null {
  const t = useT()
  const p = useChatApprovals((s) => Object.values(s.pending).find((r) => chatApprovalRoot(r.sessionID) === id))
  const tool = useSessions((s) =>
    p?.tool
      ? s.messages[p.sessionID]
          ?.find((m) => m.info.id === p.tool?.messageID)
          ?.parts.find((part) => part.type === 'tool' && part.callID === p.tool?.callID)
      : undefined
  )
  if (!p) return null
  const input = tool?.type === 'tool' && tool.tool === p.permission ? tool.state.input : undefined
  const detail = input?.consulta ?? input?.query ?? input?.url
  const label =
    p.permission === 'video_musica_buscar'
      ? t('code.mode.chat.music')
      : p.permission === 'chat_fotos_imagenes_buscar'
        ? t('code.mode.chat.photos')
        : t('code.mode.chat.request')
  return (
    <section role="group" aria-label={label} className="mb-2 rounded-xl border border-border bg-elevated p-3 text-sm">
      <p className="font-medium">{label}</p>
      {p.sessionID !== id && <p className="text-xs text-muted">{t('code.mode.chat.helper')}</p>}
      <p dir="auto" className="max-h-28 overflow-auto text-muted [overflow-wrap:anywhere]">
        {p.patterns.filter((x) => x !== '*').join(' · ') || (typeof detail === 'string' ? detail : '')}
      </p>
      <div className="mt-2 flex justify-end gap-2">
        <button type="button" className="rounded-lg px-3 py-1 hover:bg-hover" onClick={() => void answerChatApproval(p, 'reject')}>
          {t('code.perm.reject')}
        </button>
        <button type="button" className="rounded-lg bg-accent px-3 py-1 text-accent-fg" onClick={() => void answerChatApproval(p, 'once')}>
          {t('code.perm.once')}
        </button>
      </div>
    </section>
  )
}

// app:setAttention informa al Dock del proceso nativo; el puente del celular descarta ese canal.
export function initAttentionBadge(): () => void {
  return () => undefined
}

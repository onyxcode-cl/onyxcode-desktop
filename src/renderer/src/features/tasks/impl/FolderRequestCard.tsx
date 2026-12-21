/**
 * Tarjeta «El agente quiere trabajar en otra carpeta» (permiso `external_directory`). Muestra la ruta
 * literal que pide el agente, deja elegir una carpeta más amplia (ancestros), el modo (lectura y
 * escritura o solo lectura), el motivo que declara el agente (texto del modelo, no verificado) y una
 * casilla para dejarla como carpeta de confianza. Responde con `answerFolderRequest`.
 */
import { useEffect, useId, useMemo, useState } from 'react'
import { FolderInput, Loader2, ShieldAlert } from 'lucide-react'
import type { PermissionRequest } from '@opencode-ai/sdk/v2/client'
import type { FolderAccessMode } from '@shared/ipc-tasks'
import { t as tr } from '@shared/i18n'
import { TASKS_TERMS } from '@shared/tasks-glossary'
import { Button } from '../../../components/Button'
import { useT } from '../../../lib/i18n'
import { errorMessage } from '../../../lib/opencode'
import { useSessions } from '../../../stores/sessions'
import { answerFolderRequest } from './actions'
import { cw } from '../bridge'
import { commandWrites, folderRequestView } from './conversation-logic'
import { rootTaskId, useTasks } from './store'
import { useShowPath } from './conn-paths'
import { lastAssistantText } from './transcript'
import { folderRequestPaths } from './util'

function folderModes(t: ReturnType<typeof useT>): Array<{ mode: FolderAccessMode; label: string; hint: string }> {
  return [
    { mode: 'ro', label: TASKS_TERMS.readOnly, hint: t('tasksComputer.folder.roHint') },
    { mode: 'rw', label: TASKS_TERMS.readWrite, hint: t('tasksComputer.folder.rwHint') }
  ]
}

function hiddenNote(text: string): boolean {
  return /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁠-⁤﻿]/.test(text)
}

export function FolderRequestCard({ request }: { request: PermissionRequest }): React.JSX.Element {
  const t = useT()
  const MODES = folderModes(t)
  const conn = useTasks((s) => s.conn)
  const showPath = useShowPath() // solo para MOSTRAR; a main siempre va la ruta tal cual
  const policy = useTasks((s) => s.policy)
  const fullAccess = conn?.fullAccess === true
  const taskId = useMemo(() => rootTaskId(request.sessionID), [request.sessionID])
  // Mensajes de la sesión que pide (puede ser una subtarea) o, si no hay, los de la tarea.
  const entries = useSessions((s) => {
    const own = s.messages[request.sessionID]
    return own && own.length > 0 ? own : s.messages[taskId]
  })
  const paths = useMemo(() => folderRequestPaths(request), [request])
  const view = useMemo(() => folderRequestView(request, paths, entries ? lastAssistantText(entries) : ''), [request, paths, entries])

  const [selected, setSelected] = useState(view.candidates[0] ?? '')
  // Un comando claramente de escritura (mkdir, cp, redirecciones…) parte en «Lectura y escritura»; lo demás, en «Solo lectura».
  const [mode, setMode] = useState<FolderAccessMode>(() => (commandWrites(view.command) ? 'rw' : 'ro'))
  const [trust, setTrust] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [reason, setReason] = useState<string | null>(null)
  const uid = useId()

  // En sandbox se comprueba de antemano si main aceptaría la carpeta elegida (rutas prohibidas).
  useEffect(() => {
    setReason(null)
    if (fullAccess || !selected) return
    let cancelled = false
    cw('tasks:folders:check', { path: selected })
      .then((chk) => {
        if (!cancelled && !chk.ok) setReason(chk.reason ?? tr('tasksComputer.folder.cannotAdd'))
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [selected, fullAccess])

  const canTrust = !policy?.disableAlwaysAllow
  const showMode = !fullAccess || (trust && canTrust)
  const noPath = !selected
  // Sandbox y la carpeta elegida no es válida (main la rechaza): no hay forma de concederla, solo de seguir sin ella.
  const impossible = !fullAccess && !!reason
  const widened = !!selected && selected !== view.requested

  const respond = async (kind: 'deny' | 'later' | 'stay' | 'allow'): Promise<void> => {
    setBusy(true)
    setError(null)
    const before = useTasks.getState().error
    try {
      if (kind === 'allow') {
        await answerFolderRequest(request, { kind, path: selected, mode, trust: trust && canTrust })
      } else {
        await answerFolderRequest(request, { kind })
      }
      // `answerFolderRequest` deja sus fallos en el estado de Tareas: se muestran aquí, junto a la tarjeta.
      const after = useTasks.getState().error
      if (after && after !== before) setError(after)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      id={`perm-${request.id}`}
      tabIndex={-1}
      className="rounded-xl border border-warning/40 bg-warning/5 p-3.5 outline-none desk:rounded-card"
    >
      <div className="flex items-start gap-3 desk:gap-3.5">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-warning/15 text-warning desk:h-9 desk:w-9 desk:rounded-[10px]">
          <FolderInput size={16} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold desk:text-title-sm">{t('tasksComputer.perm.folderTitle')}</p>
          <p className="mt-0.5 text-xs text-muted">
            {fullAccess ? t('tasksComputer.folder.outsideFull') : t('tasksComputer.folder.outsideSandbox')}
          </p>

          <p className="mt-2.5 text-[11px] desk:text-meta font-medium text-subtle">{t('tasksComputer.folder.requested')}</p>
          <pre className="mt-1 max-h-24 overflow-auto rounded-md border border-border bg-code px-2.5 py-1.5 font-mono text-xs whitespace-pre-wrap">
            {view.requested ? showPath(view.requested) : t('tasksComputer.folder.unknown')}
          </pre>
          {view.requested && hiddenNote(view.requested) && (
            <p className="mt-1.5 flex items-start gap-1.5 text-xs text-danger">
              <ShieldAlert size={13} className="mt-0.5 shrink-0" />
              {t('tasksComputer.folder.hiddenPath')}
            </p>
          )}
          {view.command && (
            <>
              <p className="mt-2 text-[11px] desk:text-meta font-medium text-subtle">{t('tasksComputer.folder.command')}</p>
              <pre className="mt-1 max-h-24 overflow-auto rounded-md border border-border bg-code px-2.5 py-1.5 font-mono text-xs whitespace-pre-wrap">
                {view.command}
              </pre>
              {hiddenNote(view.command) && (
                <p className="mt-1.5 flex items-start gap-1.5 text-xs text-danger">
                  <ShieldAlert size={13} className="mt-0.5 shrink-0" />
                  {t('tasksComputer.folder.hiddenCommand')}
                </p>
              )}
            </>
          )}

          <div className="mt-2.5 rounded-md border border-border/70 bg-hover/40 px-2.5 py-1.5">
            <p className="text-[11px] desk:text-meta font-medium text-subtle">{t('tasksComputer.folder.motive')}</p>
            <p className="mt-0.5 text-xs text-muted">{view.motive || t('tasksComputer.folder.noMotive')}</p>
          </div>

          {view.candidates.length > 1 && (
            <fieldset className="mt-3 min-w-0">
              <legend className="text-[11px] desk:text-meta font-medium text-subtle">{t('tasksComputer.folder.pick')}</legend>
              <div role="radiogroup" className="mt-1 space-y-1">
                {view.candidates.map((c, i) => (
                  <label
                    key={c}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-xs hover:bg-hover has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent"
                  >
                    <input
                      type="radio"
                      name={`${uid}-path`}
                      checked={selected === c}
                      onChange={() => setSelected(c)}
                      disabled={busy}
                      className="accent-[var(--accent)]"
                    />
                    <span className="min-w-0 flex-1 truncate font-mono" title={showPath(c)}>
                      {showPath(c)}
                    </span>
                    {i === 0 && (
                      <span className="shrink-0 text-[11px] desk:text-meta text-subtle">{t('tasksComputer.folder.theRequested')}</span>
                    )}
                  </label>
                ))}
              </div>
              {widened && <p className="mt-1 text-[11px] desk:text-meta text-warning">{t('tasksComputer.folder.widened')}</p>}
            </fieldset>
          )}

          {showMode && (
            <fieldset className="mt-3 min-w-0">
              <legend className="text-[11px] desk:text-meta font-medium text-subtle">{t('tasksComputer.access.aria')}</legend>
              <div role="radiogroup" className="mt-1 flex flex-wrap gap-1.5">
                {MODES.map((m) => (
                  <label
                    key={m.mode}
                    title={m.hint}
                    className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1 text-xs has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent ${
                      mode === m.mode ? 'border-accent/50 bg-accent-soft text-accent' : 'border-border text-muted hover:bg-hover'
                    }`}
                  >
                    <input
                      type="radio"
                      name={`${uid}-mode`}
                      checked={mode === m.mode}
                      onChange={() => setMode(m.mode)}
                      disabled={busy}
                      className="sr-only"
                    />
                    {m.label}
                  </label>
                ))}
              </div>
              <p className="mt-1 text-[11px] desk:text-meta text-subtle">{MODES.find((m) => m.mode === mode)?.hint}</p>
            </fieldset>
          )}

          {canTrust && (
            <label className="mt-3 flex cursor-pointer items-start gap-2 text-xs">
              <input
                type="checkbox"
                checked={trust}
                onChange={(e) => setTrust(e.target.checked)}
                disabled={busy}
                className="mt-0.5 accent-[var(--accent)]"
              />
              <span>
                {t('tasksComputer.folder.trust')}
                {trust && (
                  <span className="mt-0.5 block text-[11px] desk:text-meta text-subtle">
                    {t('tasksComputer.folder.trustNote', { name: TASKS_TERMS.trustedFolders })}
                  </span>
                )}
              </span>
            </label>
          )}

          {reason && !fullAccess && (
            <p className="mt-2 flex items-start gap-1.5 text-xs text-danger">
              <ShieldAlert size={13} className="mt-0.5 shrink-0" />
              {reason}
            </p>
          )}
          {error && <p className="mt-2 text-xs text-danger">{error}</p>}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button variant="ghost" disabled={busy} onClick={() => void respond('deny')}>
              {t('tasksComputer.tier.deny')}
            </Button>
            <Button variant={impossible ? 'ghost' : 'secondary'} disabled={busy} onClick={() => void respond('later')}>
              {t('tasksComputer.delete.notNow')}
            </Button>
            {impossible ? (
              // La carpeta pedida no se puede usar: la salida es seguir en la carpeta de la tarea. Solo NIEGA la petición y se lo explica a la IA.
              <Button variant="primary" disabled={busy} onClick={() => void respond('stay')} data-testid="folder-stay">
                {busy && <Loader2 size={14} className="animate-spin" />} {t('tasksComputer.folder.stay')}
              </Button>
            ) : (
              <Button variant="primary" disabled={busy || noPath} onClick={() => void respond('allow')}>
                {busy && <Loader2 size={14} className="animate-spin" />} {t('tasksComputer.confirm.allow')}
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

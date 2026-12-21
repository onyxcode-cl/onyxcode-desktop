/**
 * Aprobaciones de Tareas: tarjeta detallada (en la conversación) y barra fija sobre el
 * compositor con "Permitir una vez / Siempre / Rechazar" y qué ocurrirá exactamente.
 * Las peticiones de otra carpeta (`external_directory`) tienen su propia tarjeta (`FolderRequestCard`).
 * Siempre se muestra el comando, la ruta o los parámetros LITERALES; la descripción del modelo va aparte
 * y marcada como no verificada.
 */
import { useEffect, useRef, useState } from 'react'
import type { PermissionRequest } from '@opencode-ai/sdk/v2/client'
import { ShieldAlert, Trash2 } from 'lucide-react'
import { isProtectedPermission } from '@shared/protected-path'
import { Button } from '../../../components/Button'
import { DiffView, hasDiffChanges } from '../../../components/DiffView'
import { PermCommandNotice } from '../../../components/permission/PermCommandNotice'
import { hasHiddenChars } from '../../../components/permission/PermissionShell'
import { useT } from '../../../lib/i18n'
import { isRemoteSurface } from '../../../lib/platform'
import { ApprovalBarDesk, PermissionCardDesk } from './PermissionCardDesk'
import { DeletePermissionCard } from './DeletePermissionCard'
import { FolderRequestCard } from './FolderRequestCard'
import { permActions } from './perm-actions'
import { useShowPath } from './conn-paths'
import { useTasks } from './store'
import {
  alwaysHint,
  describePermission,
  useCanAlways,
  useDeleteGrantCommand,
  useMcpServers,
  usePermissionCommandPolicy,
  useReply,
  useRequestTitle,
  useToolInput
} from './permission-model'

export { hasHiddenChars }
export { toolInputOf } from './permission-model'
export {
  alwaysHint,
  describePermission,
  useCanAlways,
  useDeleteGrantCommand,
  useMcpServers,
  usePermissionCommandPolicy,
  useReply,
  useRequestTitle,
  useToolInput
}

/** Área de texto «Dile al agente qué cambiar…» del botón «Rechazar con indicaciones». */
export function RejectWithNote({
  busy,
  onSend,
  onCancel
}: {
  busy: boolean
  onSend: (text: string) => void
  onCancel: () => void
}): React.JSX.Element {
  const t = useT()
  const [text, setText] = useState('')
  const box = useRef<HTMLDivElement>(null)
  // Los botones quedan bajo el pliegue de la conversación: se trae todo el bloque a la vista.
  useEffect(() => {
    box.current?.scrollIntoView?.({ block: 'nearest' })
  }, [])
  return (
    <div ref={box} className="mt-3">
      <textarea
        autoFocus
        value={text}
        rows={3}
        disabled={busy}
        data-perm-note
        aria-label={t('tasksComputer.perm.noteAria')}
        placeholder={t('perm.notePlaceholder')}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onCancel()
          else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && text.trim()) onSend(text)
        }}
        className="w-full resize-y rounded-lg border border-border-strong bg-elevated px-3 py-2 text-sm focus:shadow-[0_0_0_3px_var(--accent-ring)] focus:outline-none"
      />
      <div className="mt-2 flex items-center gap-2">
        <Button variant="primary" disabled={busy || !text.trim()} onClick={() => onSend(text)}>
          {t('perm.no')}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={onCancel}>
          {t('tasksComputer.cancel')}
        </Button>
      </div>
    </div>
  )
}

/** Tarjeta detallada dentro de la conversación (otra carpeta ⇒ `FolderRequestCard`). */
export function PermissionCard({ request }: { request: PermissionRequest }): React.JSX.Element | null {
  // Lote C: mientras el Modo auto está considerando esta petición (vía rápida), no se muestra
  // ninguna tarjeta; si no la aprueba, `autoPending` se limpia y vuelve a aparecer con normalidad.
  const autoPending = useTasks((s) => !!s.autoPending[request.id])
  const deleteCommand = useDeleteGrantCommand(request)
  if (deleteCommand) return <DeletePermissionCard request={request} command={deleteCommand} />
  if (autoPending) return null
  if (request.permission === 'external_directory') return <FolderRequestCard request={request} />
  // Celular/PWA: marcado de siempre, sin cambios. Escritorio: rediseño ND (anatomía y teclado seguros).
  if (isRemoteSurface()) return <GenericPermissionCard request={request} />
  return <PermissionCardDesk request={request} />
}

const BTN_VARIANT = { primary: 'primary', danger: 'danger', neutral: 'ghost', outline: 'secondary' } as const
const BTN_EXTRA = { primary: '', danger: '', neutral: 'bg-active! text-fg!', outline: 'bg-transparent! border-border-strong!' } as const

function GenericPermissionCard({ request }: { request: PermissionRequest }): React.JSX.Element {
  const t = useT()
  const servers = useMcpServers()
  const showPath = useShowPath()
  const toolInput = useToolInput(request)
  const d = describePermission(request, servers, showPath, toolInput)
  const title = useRequestTitle(request, d.title)
  const { busy, error, answer, reject } = useReply(request)
  const [noting, setNoting] = useState(false)
  const canAlways = useCanAlways(request, d.danger)
  const policy = usePermissionCommandPolicy(request)
  const Icon = d.icon
  const showDiff = !!d.diff && hasDiffChanges(d.diff)
  // Celular (decisiones-pwa #1): el orden y las variantes salen de `permActions`; la tarjeta solo recorre la lista.
  const actions = permActions({ danger: d.danger, canAlways, noting })
  return (
    <div
      id={`perm-${request.id}`}
      tabIndex={-1}
      className={`rounded-xl border p-4 outline-none ${d.danger ? 'border-danger/40 bg-danger/5' : 'border-warning/40 bg-warning/5'}`}
    >
      <div className="flex items-start gap-3">
        <span
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
            d.danger ? 'bg-danger/15 text-danger' : 'bg-warning/15 text-warning'
          }`}
        >
          <Icon size={16} className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[17px] leading-6 font-semibold">{title}</p>
          <p className="mt-0.5 text-sm leading-5 text-muted">{d.effect}</p>
          {d.detail && (
            <pre className="mt-2 max-h-40 overflow-auto rounded-lg bg-code px-2.5 py-1.5 font-mono text-xs leading-[18px] whitespace-pre-wrap">
              {d.detail}
            </pre>
          )}
          <PermCommandNotice notice={policy.notice} />
          {d.diff && (
            <div className="mt-2 overflow-hidden rounded-md border border-border bg-code">
              {showDiff ? (
                <DiffView patch={d.diff} path={d.file} hideFileHeaders className="max-h-56" />
              ) : (
                <pre className="max-h-56 overflow-auto px-2.5 py-1.5 font-mono text-xs whitespace-pre-wrap">{d.diff}</pre>
              )}
            </div>
          )}
          {(d.diff ? hasHiddenChars(d.diff) : false) && (
            <p className="mt-1.5 flex items-start gap-1.5 text-xs text-danger">
              <ShieldAlert size={13} className="mt-0.5 shrink-0" />
              {t('tasksComputer.perm.hidden')}
            </p>
          )}
          {d.detail && hasHiddenChars(d.detail) && (
            <p className="mt-1.5 flex items-start gap-1.5 text-xs text-danger">
              <ShieldAlert size={13} className="mt-0.5 shrink-0" />
              {t('tasksComputer.perm.hidden')}
            </p>
          )}
          {d.sections?.map((sec) => (
            <div key={sec.label} className="mt-2">
              <p className="text-[11px] desk:text-meta font-medium text-subtle">{sec.label}</p>
              <pre className="mt-1 max-h-32 overflow-auto rounded-md border border-border bg-code px-2.5 py-1.5 font-mono text-xs whitespace-pre-wrap">
                {sec.text}
              </pre>
              {hasHiddenChars(sec.text) && (
                <p className="mt-1.5 flex items-start gap-1.5 text-xs text-danger">
                  <ShieldAlert size={13} className="mt-0.5 shrink-0" />
                  {t('tasksComputer.perm.hidden')}
                </p>
              )}
            </div>
          ))}
          {d.aiDescription && (
            <div className="mt-2 rounded-md border border-border/70 bg-hover/40 px-2.5 py-1.5">
              <p className="text-[11px] desk:text-meta font-medium text-subtle">{t('tasksComputer.perm.aiDesc')}</p>
              <p className="mt-0.5 text-xs text-muted">{d.aiDescription}</p>
            </div>
          )}
          {isProtectedPermission(request.metadata) && (
            <p role="note" className="mt-1.5 flex items-start gap-1.5 text-xs font-medium text-warning">
              <ShieldAlert size={13} className="mt-0.5 shrink-0" />
              {t('tasksComputer.perm.protectedPath')}
            </p>
          )}
          {error && <p className="mt-1.5 text-xs text-danger">{error}</p>}
        </div>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        {actions.map((a) => (
          <Button
            key={a.id}
            variant={BTN_VARIANT[a.variant]}
            className={`min-h-11 basis-full rounded-(--m-btn-radius)! ${BTN_EXTRA[a.variant]}`}
            disabled={busy}
            onClick={() => (a.id === 'note' ? setNoting(true) : answer(a.reply))}
            title={a.title === 'alwaysHint' ? alwaysHint(request) : undefined}
          >
            {t(a.labelKey)}
          </Button>
        ))}
      </div>
      {noting && <RejectWithNote busy={busy} onSend={reject} onCancel={() => setNoting(false)} />}
    </div>
  )
}

/**
 * ¿Se pinta la barra? Solo se oculta cuando la tarjeta grande equivalente (mismos botones, mismo orden) está
 * en pantalla. Cierre seguro: si la tarjeta no existe o no se puede observar, la barra se ve (F8-B91).
 */
export function shouldShowBar({ cardFound, cardVisible }: { cardFound: boolean; cardVisible: boolean }): boolean {
  return !(cardFound && cardVisible)
}

/** Ancestro con scroll vertical más cercano (la conversación), o `null` (ventana). */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY
    if (oy === 'auto' || oy === 'scroll') return p
  }
  return null
}

/** Ids de solicitudes cuya tarjeta de la conversación se ve (≥60 %). Sin tarjeta u observador: ninguna. */
function useVisibleCards(ids: string[]): Set<string> {
  const [visible, setVisible] = useState<Set<string>>(() => new Set())
  const key = ids.join('|')
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined' || !key) {
      setVisible((v) => (v.size ? new Set() : v))
      return
    }
    const watched = new Map<string, { el: HTMLElement; io: IntersectionObserver }>()
    const set = (id: string, on: boolean): void =>
      setVisible((prev) => {
        if (prev.has(id) === on) return prev
        const next = new Set(prev)
        if (on) next.add(id)
        else next.delete(id)
        return next
      })
    const sync = (): void => {
      for (const id of key.split('|')) {
        const el = document.getElementById(`perm-${id}`)
        const cur = watched.get(id)
        if (cur && cur.el === el && el.isConnected) continue
        cur?.io.disconnect()
        watched.delete(id)
        if (!el) {
          set(id, false)
          continue
        }
        const io = new IntersectionObserver(
          (entries) =>
            set(
              id,
              entries.some((e) => e.isIntersecting && e.intersectionRatio >= 0.6)
            ),
          {
            root: scrollParent(el),
            threshold: [0, 0.6, 1]
          }
        )
        io.observe(el)
        watched.set(id, { el, io })
      }
    }
    sync()
    // La tarjeta puede montarse o desmontarse después (otra tarea, Modo auto): se vuelve a buscar.
    const timer = setInterval(sync, 800)
    return () => {
      clearInterval(timer)
      for (const { io } of watched.values()) io.disconnect()
    }
  }, [key])
  return visible
}

/** Barra fija sobre el compositor: la primera solicitud pendiente cuya tarjeta no se ve (sin contar las del Modo auto). */
export function ApprovalBar({ requests }: { requests: PermissionRequest[] }): React.JSX.Element | null {
  const autoPending = useTasks((s) => s.autoPending)
  const pending = requests.filter((r) => !autoPending[r.id])
  const seen = useVisibleCards(pending.map((r) => r.id))
  const hiddenOnes = pending.filter((r) => shouldShowBar({ cardFound: true, cardVisible: seen.has(r.id) }))
  const first = hiddenOnes[0]
  if (!first) return null
  return <ApprovalBarInner key={first.id} request={first} more={hiddenOnes.length - 1} />
}

function ApprovalBarInner({ request, more }: { request: PermissionRequest; more: number }): React.JSX.Element {
  const deleteCommand = useDeleteGrantCommand(request)
  if (deleteCommand) return <DeleteApprovalBar request={request} command={deleteCommand} />
  // Celular/PWA: barra de siempre. Escritorio: barra compacta del rediseño ND (armada, sin atajos).
  if (isRemoteSurface()) return <RemoteApprovalBar request={request} more={more} />
  return <ApprovalBarDesk request={request} more={more} />
}

/** La barra lleva a la única tarjeta de borrado; repetir sus botones duplica la oferta si solo se ve parte de ella. */
function DeleteApprovalBar({ request, command }: { request: PermissionRequest; command: string }): React.JSX.Element {
  const t = useT()
  const review = (): void => {
    const el = document.getElementById(`perm-${request.id}`)
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    el?.focus({ preventScroll: true })
  }
  return (
    <div className="mx-auto mb-2 w-full max-w-3xl px-6">
      <div className="flex items-center gap-3 rounded-xl border border-warning/50 bg-warning/10 px-3 py-2">
        <Trash2 size={16} className="shrink-0 text-warning" />
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted">{command}</span>
        <Button variant="secondary" size="sm" onClick={review}>
          {t('tasksComputer.perm.review')}
        </Button>
      </div>
    </div>
  )
}

function RemoteApprovalBar({ request, more }: { request: PermissionRequest; more: number }): React.JSX.Element {
  const t = useT()
  const servers = useMcpServers()
  const showPath = useShowPath()
  const toolInput = useToolInput(request)
  const d = describePermission(request, servers, showPath, toolInput)
  const title = useRequestTitle(request, d.title)
  const { busy, error, answer } = useReply(request)
  const canAlways = useCanAlways(request, d.danger)
  const Icon = d.icon
  const review = (): void => {
    const el = document.getElementById(`perm-${request.id}`)
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    el?.focus({ preventScroll: true })
  }
  return (
    <div className="mx-auto mb-2 w-full max-w-3xl px-6 animate-rise-in">
      <div
        className={`flex items-center gap-3 rounded-xl border px-3 py-2 shadow-sm ${
          d.danger ? 'border-danger/50 bg-danger/10' : 'border-warning/50 bg-warning/10'
        }`}
      >
        <Icon size={16} className={`shrink-0 ${d.danger ? 'text-danger' : 'text-warning'}`} />
        <button type="button" className="min-w-0 flex-1 text-left" title={t('tasksComputer.perm.details')} onClick={review}>
          <span className="block truncate text-sm font-medium">
            {title}
            {more > 0 && <span className="ml-1.5 text-xs font-normal text-muted">{t('tasksComputer.perm.more', { more })}</span>}
          </span>
          <span className="block truncate font-mono text-[11px] desk:text-meta text-muted">{error ?? d.detail}</span>
        </button>
        <div className="flex shrink-0 items-center gap-1.5">
          {d.kind === 'folder' ? (
            // Otra carpeta: hay que elegir carpeta y modo en la tarjeta; no hay «Permitir una vez» rápido.
            <Button variant="primary" className="!px-2.5 !py-1 text-xs" onClick={review}>
              {t('tasksComputer.perm.review')}
            </Button>
          ) : (
            <>
              <Button variant="ghost" className="!px-2 !py-1 text-xs" disabled={busy} onClick={() => answer('reject')}>
                {t('perm.no')}
              </Button>
              {canAlways && (
                <Button className="!px-2 !py-1 text-xs" disabled={busy} onClick={() => answer('always')} title={alwaysHint(request)}>
                  {t('tasksComputer.perm.alwaysShort')}
                </Button>
              )}
              <Button
                variant={d.danger ? 'danger' : 'primary'}
                className="!px-2.5 !py-1 text-xs"
                disabled={busy}
                onClick={() => answer('once')}
              >
                {t('perm.allow')}
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

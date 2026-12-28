import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Clock, FolderCode, FolderLock, FolderOpen, GitBranch, GitBranchPlus, Plus, Search, ShieldCheck, X } from 'lucide-react'
import { t, type MsgKey } from '@shared/i18n'
import { Button } from '../../../components/Button'
import { IconButton } from '../../../components/IconButton'
import { useT } from '../../../lib/i18n'
import { baseName, tildify } from '../../../lib/paths'
import { PageHeader } from '../../../components/PageHeader'
import { isRemoteSurface, platformCaps } from '../../../lib/platform'
import { m } from '../../../app/mobile/m'
import { useSettings } from '../../../stores/settings'
import { useUi } from '../../../stores/ui'
import type { ProjectScanItem, ProjectScanKind } from '@shared/ipc-code'
import { errorMessage, nativeCode, useClient } from './client'
import { pickAndOpenFolder } from './new-code-session'
import { useCode } from './store'
import { timeAgo } from './ui'
import { CONFIRM_DELAY_MS, isFolderVerified, openProjectTrusted, resolveTrust, usePendingTrust, type PendingTrust } from './trust'
import { askMacAgain, setBlockedFolder, useBlockedFolder } from './folder-access'

/** Clave de texto por tipo de elemento que puede traer una carpeta (W-A2). */
const KIND_KEY: Record<ProjectScanKind, MsgKey> = {
  mcp: 'code.trust.kind.mcp',
  plugin: 'code.trust.kind.plugin',
  package: 'code.trust.kind.package',
  formatter: 'code.trust.kind.formatter',
  lsp: 'code.trust.kind.lsp',
  shell: 'code.trust.kind.shell',
  provider: 'code.trust.kind.provider',
  permission: 'code.trust.kind.permission',
  instructions: 'code.trust.kind.instructions',
  agent: 'code.trust.kind.agent',
  command: 'code.trust.kind.command',
  unreviewed: 'code.trust.kind.unreviewed'
}

/** Tope de filas que se pintan en el diálogo (el resto se resume en «N más…»); evita una carpeta con miles de archivos cuelgue la lista. */
const MAX_TRUST_ROWS = 40

/** Una fila de «lo que trae la carpeta»: tipo, nombre y, si hay, el comando seguro o el host (claves, URLs y variables salen como «•••»). */
function TrustItemRow({ item }: { item: ProjectScanItem }): React.JSX.Element {
  const te = useT()
  return (
    <li className="min-w-0 border-b border-border/60 py-1.5 text-xs last:border-0">
      <div className="flex min-w-0 items-baseline justify-between gap-2">
        <span className="min-w-0 truncate font-medium text-fg">{item.name}</span>
        <span className="shrink-0 text-subtle">{te(KIND_KEY[item.kind])}</span>
      </div>
      {item.detail && (
        <div className="break-all font-mono text-[11px] desk:text-meta text-subtle" title={item.detail}>
          {item.detail}
        </div>
      )}
      {item.overrides && (
        <div className="text-[11px] desk:text-meta text-warning">{te('code.trust.overrides', { name: item.overrides })}</div>
      )}
    </li>
  )
}

/** Lista de lo que trae la carpeta, recortada; el cuerpo del diálogo cambia según si es la primera vez o una re-pregunta. */
function TrustItemList({ p }: { p: PendingTrust }): React.JSX.Element {
  const te = useT()
  const shown = p.items.slice(0, MAX_TRUST_ROWS)
  const hidden = p.items.length - shown.length
  return (
    <div className="mt-2">
      <p id="trust-desc" className="text-sm leading-relaxed text-muted desk:leading-5">
        {te(p.again ? 'code.trust.bodyAgain' : 'code.trust.bodyWith')}
      </p>
      <ul className="mt-2 max-h-48 min-w-0 overflow-y-auto rounded-lg border border-border/60 px-2">
        {shown.map((item) => (
          <TrustItemRow key={item.id} item={item} />
        ))}
      </ul>
      {hidden > 0 && <p className="mt-1 text-[11px] desk:text-meta text-subtle">{te('code.trust.more', { count: hidden })}</p>}
    </div>
  )
}

/** Ruta con «…» en el MEDIO: se ve el principio y, sobre todo, el final (el nombre de la carpeta), que es lo que dice qué es (E12). */
export function MidPath({ path }: { path: string }): React.JSX.Element {
  const full = tildify(path)
  const parts = full.split(/([/\\])/)
  // Los dos últimos tramos (con su separador) quedan siempre completos; el resto se recorta por el final con «…».
  const tailLen = Math.min(parts.length, 4)
  const tail = parts.slice(parts.length - tailLen).join('')
  const head = parts.slice(0, parts.length - tailLen).join('')
  return (
    <>
      {head && <span className="min-w-0 truncate">{head}</span>}
      <span className={head ? 'shrink-0' : 'min-w-0 truncate'}>{tail}</span>
    </>
  )
}

export { baseName }
export { openProjectTrusted }

/** Diálogo de confianza de carpeta ("Trust this workspace?") y, aparte, la tarjeta de permisos de macOS; montado en `ProjectPicker`/`CodeWorkspace`. */
export function TrustGate(): React.JSX.Element {
  return (
    <>
      <TrustDialog />
      <FolderAccessCard />
    </>
  )
}

/**
 * Tarjeta de carpeta que macOS no deja leer (F8-B210). Sustituye al «proyecto medio abierto»: el motor no se arranca para esta
 * carpeta. «Volver a comprobar» y «Elegir otra carpeta» reintentan desde cero (sin recordar la negativa).
 */
export interface FolderAccessCardProps {
  /** Quién la pinta: cada modo (Code / Tareas) muestra solo las carpetas que él mismo intentó abrir. */
  owner?: 'code' | 'tasks'
  /** Reintenta abrir la carpeta (acción de la persona). Por defecto: abrir el proyecto en Code. */
  onOpen?: (dir: string, opts?: { passive?: boolean; current?: () => boolean }) => Promise<unknown>
  /** Anota dónde está la persona al reintentar y devuelve si sigue ahí. Por defecto: el proyecto y la conversación de Code. */
  place?: () => () => boolean
  /** «Elegir otra carpeta». Por defecto: el selector de Code. */
  onPickOther?: () => void
}

function codePlace(): () => boolean {
  const { directory, activeSessionID } = useCode.getState()
  return () => useCode.getState().directory === directory && useCode.getState().activeSessionID === activeSessionID
}

export function FolderAccessCard({
  owner = 'code',
  onOpen = openProjectTrusted,
  place = codePlace,
  onPickOther
}: FolderAccessCardProps = {}): React.JSX.Element | null {
  const t = useT()
  const blocked = useBlockedFolder()
  const firstRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!blocked) return
    firstRef.current?.focus()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setBlockedFolder(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [blocked])
  if (!blocked || (blocked.owner ?? 'code') !== owner) return null
  const { dir, reason, cause, resetFailed } = blocked
  // Causa «motor»: el motor es la mini-app «Lazunox Motor» (id propio), así que «Volver a preguntar a macOS» también sirve: el
  // restablecimiento incluye su id (folder-access.ts, resetFolderPermission).
  const engine = cause === 'engine'
  const canReset = blocked.canReset
  const close = (): void => setBlockedFolder(null)
  const askAgain = (): void => {
    const here = place()
    const { mode } = useUi.getState()
    void askMacAgain(dir, onOpen, engine ? 'engine' : 'all', () => useUi.getState().mode === mode && here())
  }
  const btn =
    'rounded-lg px-3 py-1.5 text-sm font-medium desk:h-10 desk:px-4 desk:py-0 desk:rounded-[10px] bg-elevated text-fg border border-border hover:bg-hover'
  const primaryBtn =
    'rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-accent-fg hover:opacity-90 desk:h-10 desk:px-4 desk:py-0 desk:rounded-[10px] desk:hover:opacity-100 desk:hover:bg-accent-hover'
  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-fg/30 p-6">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="folder-access-title"
        aria-describedby="folder-access-desc"
        className="w-full max-w-sm rounded-2xl border border-border bg-elevated p-5 shadow-2xl desk:max-w-[460px] desk:p-6 desk:rounded-modal desk:border-transparent desk:shadow-modal desk:animate-rise-in"
      >
        <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-accent-soft text-accent desk:mb-4 desk:rounded-card">
          <FolderLock size={20} aria-hidden="true" />
        </div>
        <h3 id="folder-access-title" className="text-base font-semibold desk:text-[17px] desk:leading-6">
          {reason === 'denied'
            ? t(engine ? 'code.folderAccess.engineTitle' : 'code.folderAccess.title')
            : t('code.folderAccess.titleTimeout')}
        </h3>
        <p className="mt-1.5 flex min-w-0 font-mono text-xs text-subtle desk:text-meta" title={dir}>
          <MidPath path={dir} />
        </p>
        <p id="folder-access-desc" className="mt-2 text-sm leading-relaxed text-muted desk:leading-5">
          {reason === 'denied'
            ? t(engine ? 'code.folderAccess.engineBody' : 'code.folderAccess.body')
            : t(engine ? 'code.folderAccess.engineBodyTimeout' : 'code.folderAccess.bodyTimeout')}
        </p>
        {canReset && !resetFailed && (
          <p className="mt-2 text-sm leading-relaxed text-muted desk:leading-5">{t('code.folderAccess.askAgainTip')}</p>
        )}
        {resetFailed && (
          <p role="status" className="mt-2 text-sm leading-relaxed text-muted desk:leading-5">
            {t('code.folderAccess.resetFailed')}
          </p>
        )}
        <div className="mt-4 flex flex-wrap justify-end gap-2 desk:mt-6">
          <button type="button" className={btn} onClick={close}>
            {t('code.ui.cancel')}
          </button>
          <button
            type="button"
            className={btn}
            onClick={() => {
              close()
              if (onPickOther) onPickOther()
              else void pickAndOpenFolder()
            }}
          >
            {t('code.folderAccess.other')}
          </button>
          <button
            type="button"
            className={btn}
            onClick={() => {
              close()
              void onOpen(dir)
            }}
          >
            {t('code.folderAccess.retry')}
          </button>
          <button
            type="button"
            className={btn}
            onClick={() =>
              void nativeCode('dialogs')
                ?.dialog.openFolderPrivacy('allFiles')
                .catch(() => undefined)
            }
          >
            {t('code.folderAccess.fullDisk')}
          </button>
          <button
            ref={canReset ? undefined : firstRef}
            type="button"
            onClick={() =>
              void nativeCode('dialogs')
                ?.dialog.openFolderPrivacy('files')
                .catch(() => undefined)
            }
            className={canReset ? btn : primaryBtn}
          >
            {t('code.folderAccess.openSettings')}
          </button>
          {canReset && (
            <button ref={firstRef} type="button" className={primaryBtn} onClick={askAgain}>
              {t('code.folderAccess.askAgain')}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function TrustDialog(): React.JSX.Element | null {
  const t = useT()
  const p = usePendingTrust()
  const cancelRef = useRef<HTMLButtonElement>(null)
  const scanning = p?.scanning ?? false
  const pendingDir = p?.dir ?? null
  // «Confiar» solo se puede pulsar CONFIRM_DELAY_MS después de que aparece el diálogo de ESTA carpeta (el siguiente de la cola sale en el mismo
  // sitio: un doble clic no debe aceptarlo sin verlo). Se guarda para qué carpeta se armó, así el cambio de carpeta desarma al instante.
  const [armedFor, setArmedFor] = useState<string | null>(null)
  useEffect(() => {
    if (!pendingDir) return
    const id = setTimeout(() => setArmedFor(pendingDir), CONFIRM_DELAY_MS)
    return () => clearTimeout(id)
  }, [pendingDir])
  const armed = armedFor !== null && armedFor === pendingDir
  useEffect(() => {
    if (!pendingDir) return
    // El foco queda en «Cancelar» y NO se mueve solo cuando llega la lista: un Intro pulsado justo entonces no puede confiar sin leerla.
    cancelRef.current?.focus()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        resolveTrust(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pendingDir])
  if (!p) return null
  const hasList = p.items.length > 0
  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-fg/30 p-6">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="trust-title"
        aria-describedby="trust-desc"
        className="w-full max-w-sm rounded-2xl border border-border bg-elevated p-5 shadow-2xl desk:max-w-[420px] desk:p-6 desk:rounded-modal desk:border-transparent desk:shadow-modal desk:animate-rise-in"
      >
        <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-accent-soft text-accent desk:mb-4 desk:rounded-card">
          <ShieldCheck size={20} />
        </div>
        <h3 id="trust-title" className="text-base font-semibold desk:text-[17px] desk:leading-6">
          {t(p.unreviewed ? 'code.trust.titleUnreviewed' : p.again ? 'code.trust.titleAgain' : 'code.trust.title')}
        </h3>
        <p className="mt-1.5 flex min-w-0 font-mono text-xs text-subtle desk:text-meta" title={p.dir}>
          <MidPath path={p.dir} />
        </p>
        {scanning ? (
          <p id="trust-desc" className="mt-2 text-sm leading-relaxed text-muted desk:leading-5">
            {t('code.trust.scanning')}
          </p>
        ) : hasList ? (
          <TrustItemList p={p} />
        ) : (
          <p id="trust-desc" className="mt-2 text-sm leading-relaxed text-muted desk:leading-5">
            {t(p.unreviewed ? 'code.trust.bodyUnreviewed' : p.scan === null ? 'code.trust.bodyUnknown' : 'code.trust.body')}
          </p>
        )}
        <div className="mt-4 flex justify-end gap-2 desk:mt-6">
          <button
            ref={cancelRef}
            type="button"
            onClick={() => resolveTrust(false)}
            className="rounded-lg px-3 py-1.5 text-sm font-medium text-muted hover:bg-hover hover:text-fg desk:h-10 desk:px-4 desk:py-0 desk:rounded-[10px] desk:bg-elevated desk:text-fg desk:shadow-raised desk:hover:bg-hover"
          >
            {t('code.ui.cancel')}
          </button>
          <button
            type="button"
            disabled={scanning || !armed}
            onClick={() => (armed ? resolveTrust(true) : undefined)}
            className="rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-accent-fg disabled:opacity-50 hover:opacity-90 desk:h-10 desk:px-4 desk:py-0 desk:rounded-[10px] desk:hover:opacity-100 desk:hover:bg-accent-hover"
          >
            {t(p.again ? 'code.trust.confirmAgain' : 'code.trust.confirm')}
          </button>
        </div>
      </div>
    </div>
  )
}

/** Abre una carpeta ya conocida (tarjeta de recientes), pidiendo confianza si hace falta. */
async function openTrusted(dir: string): Promise<void> {
  const { setGlobalError } = useCode.getState()
  try {
    await openProjectTrusted(dir)
  } catch (err) {
    setGlobalError(errorMessage(err))
  }
}

/**
 * Crea un worktree nuevo (git real, vía `git:createWorktree`) a partir de `base` y lo abre como
 * proyecto independiente — la forma más simple de dar "sesión aislada en worktree" sin cambiar el
 * modelo de sesión-por-carpeta del resto de la app.
 */
export async function createWorktreeAndOpen(base: string, branch: string): Promise<void> {
  const { setGlobalError } = useCode.getState()
  const native = nativeCode()
  if (!native) {
    setGlobalError(t('code.picker.worktreeDesktopOnly'))
    return
  }
  try {
    const { path } = await native.git.createWorktree(base, branch)
    await openProjectTrusted(path)
  } catch (err) {
    setGlobalError(errorMessage(err))
  }
}

/** Diálogo "Nueva sesión en worktree": rama (con prefijo) a partir de la carpeta actual. */
export function NewWorktreeDialog({ directory, onClose }: { directory: string; onClose: () => void }): React.JSX.Element {
  const t = useT()
  const [prefix] = useState('sesion/')
  const [name, setName] = useState(() => new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-'))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const branch = `${prefix}${name}`.replace(/\s+/g, '-')

  const submit = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await createWorktreeAndOpen(directory, branch)
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-fg/30 p-6" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="worktree-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm rounded-2xl border border-border bg-elevated p-5 shadow-2xl desk:max-w-[420px] desk:p-6 desk:rounded-modal desk:border-transparent desk:shadow-modal desk:animate-rise-in"
      >
        <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-accent-soft text-accent desk:mb-4 desk:rounded-card">
          <GitBranchPlus size={20} />
        </div>
        <h3 id="worktree-title" className="text-base font-semibold desk:text-[17px] desk:leading-6">
          {t('code.worktree.title')}
        </h3>
        <p className="mt-1 text-sm leading-relaxed text-muted desk:leading-5">
          {t('code.worktree.descBefore')}
          <code className="font-mono text-xs">{'git worktree'}</code>
          {t('code.worktree.descAfter')}
        </p>
        <label htmlFor="worktree-branch" className="mt-3 block text-xs font-medium text-subtle">
          {t('code.worktree.branchName')}
        </label>
        <div className="mt-1 flex items-center overflow-hidden rounded-lg border border-border bg-bg">
          <span className="shrink-0 border-r border-border bg-hover px-2 py-1.5 font-mono text-xs text-subtle">{prefix}</span>
          <input
            id="worktree-branch"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="min-w-0 flex-1 bg-transparent px-2 py-1.5 font-mono text-xs outline-none"
          />
        </div>
        {error && <p className="mt-2 text-xs text-danger">{error}</p>}
        <div className="mt-4 flex justify-end gap-2 desk:mt-6">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-3 py-1.5 text-sm font-medium text-muted hover:bg-hover hover:text-fg desk:h-10 desk:px-4 desk:py-0 desk:rounded-[10px] desk:bg-elevated desk:text-fg desk:shadow-raised desk:hover:bg-hover"
          >
            {t('code.ui.cancel')}
          </button>
          <button
            type="button"
            disabled={busy || !name.trim()}
            onClick={() => void submit()}
            className="rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-accent-fg hover:opacity-90 disabled:opacity-50 desk:h-10 desk:px-4 desk:py-0 desk:rounded-[10px] desk:hover:opacity-100 desk:hover:bg-accent-hover"
          >
            {busy ? t('code.worktree.creating') : t('code.worktree.create', { branch })}
          </button>
        </div>
      </div>
    </div>
  )
}

interface ProjectMeta {
  branch: string | null
  isRepo: boolean
  lastActivity: number | null
  lastTitle: string | null
  missing?: boolean
}

/** Rama git y última actividad (sesión OpenCode más reciente o último commit). */
function useProjectMeta(dir: string): ProjectMeta | null {
  const client = useClient()
  const [meta, setMeta] = useState<ProjectMeta | null>(null)
  useEffect(() => {
    let cancelled = false
    const native = nativeCode()
    void (async () => {
      const [branch, sessions, log] = await Promise.all([
        native ? native.git.currentBranch(dir).catch(() => undefined) : Promise.resolve(undefined),
        // Cualquier petición al motor con una carpeta carga sus complementos de código: solo las carpetas que ya pasaron la verificación de
        // confianza en esta ejecución le piden sesiones (el resto se muestra con lo que da git, local).
        client && isFolderVerified(dir)
          ? client.session.list({ directory: dir, roots: true, limit: 5 }).catch(() => null)
          : Promise.resolve(null),
        native ? native.git.log(dir, 1).catch(() => []) : Promise.resolve([])
      ])
      const latest = (sessions?.data ?? []).reduce<{ updated: number; title: string } | null>(
        (acc, x) => (!acc || x.time.updated > acc.updated ? { updated: x.time.updated, title: x.title } : acc),
        null
      )
      const commitDate = log[0]?.date ?? null
      const lastActivity = Math.max(latest?.updated ?? 0, commitDate ?? 0) || null
      if (!cancelled)
        setMeta({
          branch: branch ?? null,
          isRepo: branch !== undefined && (branch !== null || log.length > 0),
          lastActivity,
          lastTitle: latest && latest.updated >= (commitDate ?? 0) ? latest.title : (log[0]?.subject ?? null)
        })
    })()
    return () => {
      cancelled = true
    }
  }, [dir, client])
  return meta
}

function ProjectCard({
  dir,
  open,
  onOpen,
  onRemove
}: {
  dir: string
  /** Ya está abierto (está en `openDirectories`): se muestra la chapa "Abierto" en vez de ocultar la tarjeta. */
  open: boolean
  onOpen: () => void
  onRemove: () => void
}): React.JSX.Element {
  const t = useT()
  const meta = useProjectMeta(dir)
  return (
    <div className="group relative">
      <button
        type="button"
        onClick={onOpen}
        className="flex h-full w-full flex-col gap-2 rounded-xl border border-border bg-elevated p-3.5 text-left transition hover:-translate-y-px hover:border-border-strong hover:shadow-md"
      >
        <div className="flex w-full items-center gap-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-sm font-semibold text-accent uppercase">
            {baseName(dir)
              .replace(/^[._-]+/, '')
              .charAt(0) || '·'}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <div className="truncate text-sm font-semibold">{baseName(dir)}</div>
              {open && (
                <span className="shrink-0 rounded-full bg-accent-soft px-1.5 py-px text-[10px] desk:text-meta font-medium text-accent">
                  {t('code.picker.openBadge')}
                </span>
              )}
            </div>
            <div className="flex min-w-0 font-mono text-[11px] desk:text-meta text-subtle" title={dir}>
              <MidPath path={dir} />
            </div>
          </div>
        </div>
        {meta?.lastTitle && <div className="line-clamp-1 text-xs text-muted">{meta.lastTitle}</div>}
        <div className="mt-auto flex items-center gap-2 text-[11px] desk:text-meta text-subtle">
          {meta === null ? (
            <span className="h-3 w-24 animate-pulse rounded bg-hover" />
          ) : (
            <>
              {meta.branch ? (
                <span className="flex min-w-0 items-center gap-1 rounded-full border border-border px-1.5 py-px font-mono">
                  <GitBranch size={11} className="shrink-0" />
                  <span className="truncate">{meta.branch}</span>
                </span>
              ) : (
                <span className="rounded-full border border-dashed border-border px-1.5 py-px">
                  {meta.isRepo ? t('code.picker.detached') : t('code.picker.noGit')}
                </span>
              )}
              {meta.lastActivity && (
                <span className="ml-auto flex shrink-0 items-center gap-1">
                  <Clock size={11} /> {timeAgo(meta.lastActivity)}
                </span>
              )}
            </>
          )}
        </div>
      </button>
      <button
        type="button"
        title={t('code.picker.removeRecent')}
        aria-label={t('code.picker.removeRecent')}
        onClick={onRemove}
        className="absolute top-2 right-2 hidden h-6 w-6 items-center justify-center rounded-md text-subtle group-hover:flex hover:bg-hover hover:text-fg"
      >
        <X size={13} />
      </button>
    </div>
  )
}

export function ProjectPicker({ onCancel }: { onCancel?: () => void } = {}): React.JSX.Element {
  const t = useT()
  const recent = useSettings((s) => s.settings.recentFolders)
  const update = useSettings((s) => s.update)
  const globalError = useCode((s) => s.globalError)
  const openDirectories = useCode((s) => s.openDirectories)
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState('')

  // Esc cancela (vuelve al proyecto con foco) cuando se abrió para AGREGAR uno más, no para elegir el primero.
  useEffect(() => {
    if (!onCancel) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  // En la PWA del celular no hay diálogo de carpetas del Mac: solo se abren las que ya están en «Recientes».
  const dialogs = platformCaps().nativeDialogs
  const open = (): void => {
    setBusy(true)
    void pickAndOpenFolder().finally(() => setBusy(false))
  }
  const list = recent.filter((d) => !query.trim() || d.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 12)

  return (
    <div className="flex h-full flex-col">
      <TrustGate />
      {/* Celular: la cabecera es la del armazón (MobileShell); no hay otra. */}
      {!isRemoteSurface() && (
        <PageHeader
          title={t('code.picker.title')}
          leading={
            onCancel ? (
              <IconButton label={t('code.picker.back')} onClick={onCancel} className="-ml-1.5">
                <ArrowLeft size={16} strokeWidth={1.75} />
              </IconButton>
            ) : undefined
          }
          actions={
            // Sin carpetas recientes el botón principal es el del centro: uno solo por pantalla vacía (U11).
            dialogs && recent.length > 0 ? (
              <Button variant="primary" disabled={busy} onClick={open}>
                <FolderOpen size={15} /> {t('code.picker.open')}
              </Button>
            ) : undefined
          }
        />
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-4xl px-8 pt-8 pb-10" {...m('projects')}>
          <p className="text-sm text-muted">{t('code.picker.choose')}</p>
          {globalError && <div className="mt-4 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">{globalError}</div>}

          {recent.length === 0 ? (
            <div className="mt-16 flex flex-col items-center px-6 text-center">
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-accent-soft text-accent">
                <FolderCode size={24} />
              </div>
              <h2 className="text-lg font-semibold">{t('code.picker.emptyTitle')}</h2>
              <p className="mt-1 max-w-sm text-sm text-muted">{t('code.picker.emptyBody')}</p>
              {dialogs && (
                <Button variant="primary" className="mt-5" disabled={busy} onClick={open}>
                  <FolderOpen size={15} /> {t('code.picker.openEllipsis')}
                </Button>
              )}
            </div>
          ) : (
            <>
              <div className="mt-8 mb-3 flex items-center gap-3">
                <h2 className="text-[12px] font-medium text-subtle">{t('code.picker.recent')}</h2>
                {(recent.length > 6 || isRemoteSurface()) && (
                  <div
                    className="ml-auto flex items-center gap-1.5 rounded-lg border border-border bg-elevated px-2 py-1"
                    {...m('projects-search')}
                  >
                    <Search size={13} className="text-subtle" />
                    <input
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder={t('code.picker.filter')}
                      className="w-40 bg-transparent text-xs outline-none placeholder:text-subtle"
                    />
                  </div>
                )}
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {list.map((dir) => (
                  <ProjectCard
                    key={dir}
                    dir={dir}
                    open={openDirectories.includes(dir)}
                    onOpen={() => void openTrusted(dir)}
                    onRemove={() => void update({ recentFolders: recent.filter((d) => d !== dir) })}
                  />
                ))}
                {dialogs && (
                  <button
                    type="button"
                    onClick={open}
                    disabled={busy}
                    className="flex min-h-[112px] flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-border-strong text-sm text-muted transition hover:border-accent hover:bg-accent-soft/40 hover:text-fg"
                  >
                    <Plus size={18} /> {t('code.picker.openAnother')}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

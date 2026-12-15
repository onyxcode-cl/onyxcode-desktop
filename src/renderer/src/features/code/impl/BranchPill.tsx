import { useEffect, useState } from 'react'
import { GitBranch } from 'lucide-react'
import { CODE_CHANGES, useMobileNavStore } from '../../../app/mobile/nav'
import { useT } from '../../../lib/i18n'
import { isRemoteSurface } from '../../../lib/platform'
import { nativeCode } from './client'
import { useCode } from './store'
import { Tip } from './ui'
import { useVisibleFsVersion } from './useVisibleFsVersion'

interface BranchInfo {
  branch: string | null
  ahead: number
  behind: number
  changes: number
  upstream: string | null
}

/** Última consulta de rama por (carpeta, versión): `SidePanels` y `BranchPill` la comparten y solo hay un `git:status` por aviso (Pf1). */
let branchLoad: { key: string; at: number; promise: Promise<BranchInfo | null> } | null = null
/** Ventana en la que dos consumidores montados por el mismo aviso comparten la consulta (no sirve para remontajes tardíos). */
const BRANCH_SHARE_MS = 1_000

function loadBranch(directory: string, fsVersion: number): Promise<BranchInfo | null> {
  const key = `${directory}\0${fsVersion}`
  if (branchLoad?.key === key && Date.now() - branchLoad.at < BRANCH_SHARE_MS) return branchLoad.promise
  const api = nativeCode()
  const promise: Promise<BranchInfo | null> = api
    ? api.git.status(directory).then((st) =>
        st.isRepo
          ? {
              branch: st.detached ? (st.head?.slice(0, 7) ?? null) : st.branch,
              ahead: st.ahead,
              behind: st.behind,
              changes: st.files.length,
              upstream: st.upstream
            }
          : null
      )
    : Promise.resolve(null)
  branchLoad = { key, at: Date.now(), promise }
  // Una consulta fallida no se reutiliza (el siguiente cambio la vuelve a pedir).
  promise.catch(() => {
    if (branchLoad?.promise === promise) branchLoad = null
  })
  return promise
}

/** Rama actual + ahead/behind (se refresca cuando cambian archivos). */
export function useBranch(directory: string): BranchInfo | null {
  const fsVersion = useVisibleFsVersion()
  const [info, setInfo] = useState<BranchInfo | null>(null)
  // Al cambiar de proyecto no se muestra la rama del anterior mientras carga la nueva.
  useEffect(() => {
    setInfo(null)
  }, [directory])
  useEffect(() => {
    let cancelled = false
    loadBranch(directory, fsVersion)
      .then((i) => !cancelled && setInfo(i))
      .catch(() => !cancelled && setInfo(null))
    return () => {
      cancelled = true
    }
  }, [directory, fsVersion])
  return info
}

export function BranchPill({ directory }: { directory: string }): React.JSX.Element | null {
  const t = useT()
  const info = useBranch(directory)
  const togglePanel = useCode((s) => s.togglePanel)
  const panel = useCode((s) => s.panel)
  if (!info || !info.branch) return null
  const sync = info.ahead > 0 || info.behind > 0
  const tip = [
    t('code.branch.name', { branch: info.branch }),
    info.upstream ? t('code.branch.tracks', { upstream: info.upstream }) : t('code.branch.noUpstream'),
    info.changes ? t('code.branch.changes', { count: info.changes }) : t('code.branch.clean')
  ].join(' · ')
  return (
    <Tip label={tip} className="no-drag desk:max-w-40 desk:shrink-0">
      <button
        type="button"
        onClick={() =>
          isRemoteSurface() ? useMobileNavStore.getState().push(CODE_CHANGES) : panel !== 'changes' && togglePanel('changes')
        }
        className={`no-drag flex max-w-52 items-center gap-1.5 rounded-full border border-border bg-bg font-mono text-[11px] text-muted hover:border-border-strong hover:text-fg desk:max-w-full desk:min-w-0 desk:rounded-ctl-sm desk:border-transparent desk:hover:border-transparent desk:bg-active desk:hover:bg-hover desk:h-6 desk:text-[12px] desk:px-2 ${isRemoteSurface() ? 'min-h-8 px-2.5' : 'px-2 py-0.5'}`}
      >
        <GitBranch size={12} className="shrink-0" />
        <span className="truncate" title={info.branch}>
          {info.branch}
        </span>
        {sync && (
          <span className="flex shrink-0 items-center gap-1 text-subtle">
            {info.ahead > 0 && <span>↑{info.ahead}</span>}
            {info.behind > 0 && <span>↓{info.behind}</span>}
          </span>
        )}
        {info.changes > 0 && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning" />}
      </button>
    </Tip>
  )
}

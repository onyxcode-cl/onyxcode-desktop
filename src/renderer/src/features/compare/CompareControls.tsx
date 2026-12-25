import { providerLabel } from '../../lib/provider-label'
/**
 * «Comparar modelos…» del «+» del compositor (Code y Chat), su lanzador (2–4 modelos) y el chip «Comparar ×N» con el que se arma la
 * comparación. En el celular no existe (devuelve `null`).
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, Columns3, Search, X } from 'lucide-react'
import { isVerifiedFreeChoice } from '@shared/ai-availability'
import { COMPARE_MODELS_MAX } from '@shared/ipc-code'
import type { CompareMode, CompareModelRef } from '@shared/ipc-code'
import type { ModelRef } from '@shared/types'
import { Button } from '../../components/Button'
import type { ComposerAction } from '../../components/composer/ComposerPlus'
import { useT } from '../../lib/i18n'
import { portalContentHeight, portalPosition } from '../../lib/portal-position'
import { sortProviders, useProviders } from '../../stores/providers'
import { useServer } from '../../stores/server'
import { compareAvailable } from './api'
import { isLimitedProvider, isActiveManifest, modelKey, validateSelection } from './model'
import { armModels, ctxKey, disarm, useCompare } from './store'

interface Row {
  ref: CompareModelRef
  name: string
  provider: string
}

/** Fila «Comparar modelos…» del «+» del compositor; `null` donde no existe (celular). */
export function useCompareAction(run: () => void): ComposerAction | null {
  const t = useT()
  const busy = useCompare((s) => Object.values(s.manifests).some(isActiveManifest))
  if (!compareAvailable()) return null
  return {
    id: 'compare',
    label: t('compare.action.title'),
    icon: <Columns3 size={15} aria-hidden />,
    disabled: busy,
    title: busy ? t('compare.launcher.busy') : undefined,
    popup: 'dialog',
    run
  }
}

/** Lo que se ve de «Comparar» fuera del menú: el chip de la comparación armada y, abierto, su lanzador junto al «+». */
export function CompareControls({
  mode,
  directory,
  current,
  variant,
  align = 'left',
  open,
  onClose,
  anchor
}: {
  mode: CompareMode
  directory: string | null
  current: ModelRef
  variant?: string | null
  /** Hacia qué lado se abre el lanzador respecto al ancla. */
  align?: 'left' | 'right'
  open: boolean
  onClose: () => void
  anchor: React.RefObject<HTMLButtonElement | null>
}): React.JSX.Element | null {
  const armed = useCompare((s) => s.armed[ctxKey(mode, directory)])
  if (!compareAvailable()) return null
  const close = (focus = true): void => {
    onClose()
    if (focus) requestAnimationFrame(() => anchor.current?.focus())
  }
  return (
    <>
      {armed && <ArmedChip count={armed.length} onRemove={() => disarm(mode, directory)} />}
      {open && (
        <Launcher mode={mode} directory={directory} current={current} variant={variant} align={align} anchor={anchor} onClose={close} />
      )}
    </>
  )
}

/** Chip «Comparar ×N» del compositor, con su ✕ para quitar la comparación armada. */
export function ArmedChip({ count, onRemove }: { count: number; onRemove: () => void }): React.JSX.Element {
  const t = useT()
  return (
    <span
      data-testid="compare-chip"
      className="flex h-6 items-center gap-1 rounded-full bg-accent-soft pr-1 pl-2.5 text-[12px] font-medium text-accent"
    >
      {t('compare.chip', { count })}
      <button
        type="button"
        onClick={onRemove}
        title={t('compare.chip.remove')}
        aria-label={t('compare.chip.remove')}
        className="flex h-4 w-4 items-center justify-center rounded-full hover:bg-accent/15"
      >
        <X size={11} />
      </button>
    </span>
  )
}

function Launcher({
  mode,
  directory,
  current,
  variant,
  align,
  anchor,
  onClose
}: {
  mode: CompareMode
  directory: string | null
  current: ModelRef
  variant?: string | null
  align: 'left' | 'right'
  anchor: React.RefObject<HTMLButtonElement | null>
  onClose: (focus?: boolean) => void
}): React.JSX.Element {
  const t = useT()
  const uid = useId()
  const client = useServer((s) => s.client)
  const { providers, loading, load, loaded } = useProviders()
  const armed = useCompare((s) => s.armed[ctxKey(mode, directory)])
  const [selected, setSelected] = useState<CompareModelRef[]>(() => armed ?? [{ ...current, ...(variant ? { variant } : {}) }])
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [position, setPosition] = useState<ReturnType<typeof portalPosition> | null>(null)

  useEffect(() => {
    if (client) void load(client)
  }, [client, load])

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  useEffect(() => {
    const onDown = (e: MouseEvent): void => {
      const target = e.target as Node
      if (!rootRef.current?.contains(target) && !anchor.current?.contains(target)) onClose(false)
    }
    const close = (): void => onClose(false)
    const onScroll = (e: Event): void => {
      if (e.target instanceof Node && !rootRef.current?.contains(e.target)) close()
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('resize', close)
    document.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('resize', close)
      document.removeEventListener('scroll', onScroll, true)
    }
  }, [onClose, anchor])

  const rows = useMemo<Row[]>(() => {
    const q = query.trim().toLowerCase()
    return sortProviders(providers).flatMap((p) =>
      Object.values(p.models)
        .filter((m) => m.status !== 'deprecated')
        .filter(
          (m) =>
            !q ||
            m.name.toLowerCase().includes(q) ||
            m.id.toLowerCase().includes(q) ||
            providerLabel(p.id, p.name).toLowerCase().includes(q) ||
            p.name.toLowerCase().includes(q)
        )
        .sort((a, b) => a.name.localeCompare(b.name, 'es'))
        .map((m) => ({ ref: { providerID: p.id, modelID: m.id }, name: m.name, provider: providerLabel(p.id, p.name) }))
    )
  }, [providers, query])

  // Launcher se desmonta al cerrar: la búsqueda siempre nace vacía. Sitúa también el cursor en el modelo actual.
  useEffect(() => {
    if (query) return
    const i = rows.findIndex((r) => r.ref.providerID === current.providerID && r.ref.modelID === current.modelID)
    setCursor(Math.max(0, i))
  }, [query, rows, current.providerID, current.modelID])

  useEffect(() => {
    listRef.current?.querySelector(`[data-idx="${cursor}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [cursor, rows])

  useLayoutEffect(() => {
    const panel = rootRef.current
    const rect = anchor.current?.getBoundingClientRect()
    if (!panel || !rect) return
    const listLimit = 18 * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16)
    const next = portalPosition({
      anchor: rect,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      height: portalContentHeight(panel, listRef.current, listLimit),
      width: 340,
      placement: 'top',
      topInset: 48,
      gap: 8,
      align: align === 'right' ? 'end' : 'start'
    })
    setPosition((prev) =>
      prev && Object.keys(next).every((key) => prev[key as keyof typeof next] === next[key as keyof typeof next]) ? prev : next
    )
  }, [anchor, align, rows, selected, loaded, loading, t])

  const isOn = (r: CompareModelRef): boolean => selected.some((s) => s.providerID === r.providerID && s.modelID === r.modelID)
  // Con «solo gratis» activo solo se pueden añadir modelos con tarifa cero; uno marcado antes se puede quitar.
  const paid = (r: CompareModelRef): boolean => !!current.freeOnly && !isVerifiedFreeChoice(providers, r)
  const toggle = (r: CompareModelRef): void =>
    setSelected((cur) => {
      if (cur.some((s) => s.providerID === r.providerID && s.modelID === r.modelID)) {
        return cur.filter((s) => !(s.providerID === r.providerID && s.modelID === r.modelID))
      }
      if (cur.length >= COMPARE_MODELS_MAX || paid(r)) return cur
      // El esfuerzo elegido en el compositor solo acompaña al modelo actual.
      const v = variant && r.providerID === current.providerID && r.modelID === current.modelID ? { variant } : {}
      return [...cur, { ...r, ...v }]
    })

  const issue = validateSelection(selected) ?? (loaded && selected.some(paid) ? 'paid' : null)
  const submit = (): void => {
    if (issue) return
    armModels(mode, directory, selected)
    onClose(true)
  }

  const move = (delta: number): void => {
    setCursor((c) => {
      const n = Math.max(0, Math.min(rows.length - 1, c + delta))
      requestAnimationFrame(() => listRef.current?.querySelector(`[data-idx="${n}"]`)?.scrollIntoView({ block: 'nearest' }))
      return n
    })
  }

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onClose(true)
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      move(1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      move(-1)
    } else if (
      (e.key === ' ' && e.target === listRef.current) ||
      (e.key === 'Enter' && (e.target === listRef.current || e.target === inputRef.current))
    ) {
      const r = rows[cursor]
      if (r) {
        e.preventDefault()
        toggle(r.ref)
      }
    }
  }

  const hint =
    issue === 'min'
      ? t('compare.launcher.min')
      : selected.length >= COMPARE_MODELS_MAX && issue !== 'paid'
        ? t('compare.launcher.max')
        : t('compare.launcher.hint')

  return createPortal(
    <div
      ref={rootRef}
      role="dialog"
      aria-label={t('compare.launcher.title')}
      data-testid="compare-launcher"
      onKeyDown={onKeyDown}
      style={
        position
          ? { top: position.top, bottom: position.bottom, left: position.left, width: position.width, maxHeight: position.maxHeight }
          : undefined
      }
      className={`no-drag [&_*]:[-webkit-app-region:no-drag] fixed z-50 flex w-[340px] flex-col overflow-hidden animate-pop-in rounded-xl border border-border bg-elevated shadow-lg ${position?.side === 'top' ? 'origin-bottom' : 'origin-top'}`}
    >
      <div className="flex h-9 shrink-0 items-center gap-2 px-3 pt-1">
        <span className="text-[13px] font-medium">{t('compare.launcher.title')}</span>
        <span role="status" aria-live="polite" className="ml-auto text-[11.5px] desk:text-meta text-subtle">
          {hint}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-2 border-y border-border px-3 py-2">
        <Search size={13} className="text-subtle" aria-hidden />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setCursor(0)
          }}
          placeholder={t('common.modelPicker.searchPlaceholder')}
          aria-label={t('common.modelPicker.search')}
          aria-controls={`${uid}-list`}
          className="w-full bg-transparent text-[13px] outline-none placeholder:text-subtle"
        />
      </div>
      <div
        ref={listRef}
        id={`${uid}-list`}
        role="listbox"
        aria-multiselectable="true"
        aria-label={t('compare.launcher.list')}
        aria-activedescendant={rows[cursor] ? `${uid}-o${cursor}` : undefined}
        tabIndex={0}
        className="min-h-0 max-h-72 overflow-y-auto p-1 outline-none"
      >
        {!loaded && loading && <div className="px-3 py-3 text-[13px] text-muted">{t('compare.launcher.loading')}</div>}
        {loaded && rows.length === 0 && <div className="px-3 py-3 text-[13px] text-muted">{t('compare.launcher.empty')}</div>}
        {rows.map((r, i) => {
          const on = isOn(r.ref)
          const full = !on && (selected.length >= COMPARE_MODELS_MAX || paid(r.ref))
          return (
            <div
              key={modelKey(r.ref)}
              id={`${uid}-o${i}`}
              role="option"
              aria-selected={on}
              aria-disabled={full || undefined}
              data-idx={i}
              onMouseEnter={() => setCursor(i)}
              onClick={() => toggle(r.ref)}
              title={`${r.name} · ${r.provider}`}
              className={`flex h-9 cursor-pointer items-center gap-2.5 rounded-lg px-3 ${i === cursor ? 'bg-hover' : ''} ${full ? 'opacity-50' : ''}`}
            >
              <span
                aria-hidden
                className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${on ? 'border-accent bg-accent text-accent-fg' : 'border-border-strong'}`}
              >
                {on && <Check size={11} strokeWidth={3} />}
              </span>
              <span className="min-w-[7rem] flex-1 truncate text-[13px]">{r.name}</span>
              {isLimitedProvider(r.ref.providerID) && (
                <span className="shrink-0 text-[10.5px] desk:text-meta tracking-[0.06em] text-subtle uppercase">
                  {t('compare.launcher.goLimit')}
                </span>
              )}
              <span className="max-w-[72px] shrink truncate text-[11.5px] desk:text-meta text-subtle">{r.provider}</span>
            </div>
          )
        })}
      </div>
      <div className="flex shrink-0 items-center gap-2 border-t border-border p-2.5">
        <p className="min-w-0 flex-1 text-[11.5px] desk:text-meta leading-snug text-subtle">
          {t(current.freeOnly ? 'compare.launcher.freeOnly' : 'compare.launcher.note')}
        </p>
        <Button size="sm" variant="primary" disabled={!!issue} onClick={submit}>
          {t('compare.launcher.submit', { count: selected.length })}
        </Button>
      </div>
    </div>,
    document.body
  )
}

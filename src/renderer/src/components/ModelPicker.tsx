import { providerLabel } from '../lib/provider-label'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Brain, Check, ChevronDown, ChevronLeft, ChevronRight, Loader2, Search } from 'lucide-react'
import type { ModelRef } from '@shared/types'
import { priceStatus } from '@shared/ai-availability'
import { sameModel } from '@shared/model-change'
import { PREFERRED_PROVIDER, sortProviders, useProviders } from '../stores/providers'
import { useServer } from '../stores/server'
import { isSubmitKey } from '../lib/textarea'
import { useT } from '../lib/i18n'
import { isMacPlatform, isRemoteSurface } from '../lib/platform'
import { useSettings } from '../stores/settings'
import { ModelPrice } from './ModelPrice'
import { Sheet } from './mobile/Sheet'
import { portalContentHeight, portalPosition } from '../lib/portal-position'

interface Props {
  value: ModelRef
  onChange: (model: ModelRef) => void
  /** Dirección preferida; se invierte si no cabe en la ventana. */
  placement?: 'top' | 'bottom'
  /** El modelo elegido no está en la lista: se muestra su id marcado como «no disponible» (no se sustituye por otro). */
  unavailable?: boolean
  /** Esfuerzo dentro de la hoja del celular; en escritorio lo muestra EffortPicker. */
  effort?: { variant: string | null | undefined; onChange: (variant: string | null) => void }
  /** Compositor simple de escritorio: solo el nombre, sin cápsula, punto ni flecha. */
  plain?: boolean
}

const cap = (v: string): string => v.charAt(0).toUpperCase() + v.slice(1)

/** Selector de modelo con los proveedores/modelos del servidor (`config.providers`). */
export function ModelPicker({ value, onChange, placement = 'top', unavailable = false, effort, plain = false }: Props): React.JSX.Element {
  const t = useT()
  // En el celular el selector es una hoja a pantalla completa (no un popover): filas de 48 px y el teclado no lo tapa.
  const sheet = isRemoteSurface()
  const client = useServer((s) => s.client)
  const defaultModel = useSettings((s) => s.settings.defaultModel)
  const mod = isMacPlatform() ? '⌘' : 'Ctrl+'
  const { providers, loading, error, load, loaded, refresh } = useProviders()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  // Submenú «Esfuerzo»: abierto o no, y la fila enfocada dentro (0 = estándar, 1… = variantes).
  const [sub, setSub] = useState(false)
  const [subCursor, setSubCursor] = useState(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<ReturnType<typeof portalPosition> | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const subRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (client) void load(client)
  }, [client, load])

  // Al abrir se muestra la lista que ya hay y se pone al día detrás.
  useEffect(() => {
    if (open && client) void refresh(client)
  }, [open, client, refresh])

  useEffect(() => {
    if (!open || sheet) return
    const onDown = (e: MouseEvent): void => {
      const target = e.target as Node
      if (!rootRef.current?.contains(target) && !panelRef.current?.contains(target)) setOpen(false)
    }
    // Como PortalMenu, cierra al cambiar la ventana o desplazar el ancla; el scroll de la lista sigue funcionando.
    const close = (): void => setOpen(false)
    const onScroll = (e: Event): void => {
      if (e.target instanceof Node && !panelRef.current?.contains(e.target)) close()
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('resize', close)
    document.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('resize', close)
      document.removeEventListener('scroll', onScroll, true)
    }
  }, [open, sheet])

  const current = useMemo(() => {
    const p = providers.find((x) => x.id === value.providerID)
    const model = p?.models[value.modelID]
    // Ya cargados los proveedores y el modelo no está entre ellos: no mostrar un id crudo que no se puede usar.
    return { name: model?.name ?? (loaded ? null : value.modelID) }
  }, [providers, value, loaded])

  const effortVariants = useMemo(() => {
    const info = providers.find((x) => x.id === value.providerID)?.models[value.modelID]
    return effort && info?.variants ? Object.keys(info.variants) : []
  }, [providers, value, effort])
  const hasEffort = sheet && effortVariants.length > 0
  const effortValue = effort?.variant ?? null
  const effortOptions: Array<{ id: string | null; label: string }> = [
    { id: null, label: t('common.effort.standard') },
    ...effortVariants.map((v) => ({ id: v, label: cap(v) }))
  ]

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase()
    return sortProviders(providers)
      .map((p) => ({
        provider: p,
        models: Object.values(p.models)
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
      }))
      .filter((g) => g.models.length > 0)
  }, [providers, query])

  const flat = useMemo(() => groups.flatMap((g) => g.models.map((m) => ({ providerID: g.provider.id, modelID: m.id }))), [groups])

  // Medir al cambiar el contenido incluye búsqueda, proveedores tardíos y el submenú de esfuerzo.
  // offsetHeight no incluye la escala de animate-pop-in; el alto natural de la lista se limita a 20rem.
  useLayoutEffect(() => {
    if (!open || sheet) return
    const panel = panelRef.current
    const anchor = triggerRef.current?.getBoundingClientRect()
    if (!panel || !anchor) return
    const list = listRef.current
    const listLimit = 20 * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16)
    const height = portalContentHeight(panel, sub ? subRef.current : list, sub ? Infinity : listLimit)
    const next = portalPosition({
      anchor,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      height,
      width: listLimit,
      placement,
      topInset: 48,
      gap: 8,
      align: 'start'
    })
    setPosition((prev) =>
      prev && Object.keys(next).every((key) => prev[key as keyof typeof next] === next[key as keyof typeof next]) ? prev : next
    )
  }, [open, sheet, sub, placement, groups, hasEffort, effortVariants, loading, error, t])

  // Al abrir, situar el cursor en el modelo actual.
  useEffect(() => {
    if (!open || query) return
    const i = flat.findIndex((r) => r.providerID === value.providerID && r.modelID === value.modelID)
    setCursor(i >= 0 ? i : 0)
    setSub(false)
  }, [open, query, flat, value.providerID, value.modelID])

  useEffect(() => {
    listRef.current?.querySelector(`[data-idx="${cursor}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [cursor, open, flat])

  // Dentro del submenú el foco vive en la fila actual (así el teclado del menú sigue funcionando).
  useEffect(() => {
    if (!sub) return
    subRef.current?.querySelector<HTMLElement>(`[data-sub-idx="${subCursor}"]`)?.focus()
  }, [sub, subCursor])

  const openSub = (): void => {
    const i = effortOptions.findIndex((o) => o.id === effortValue)
    setSubCursor(i >= 0 ? i : 0)
    setSub(true)
  }
  const closeSub = (): void => {
    setSub(false)
    setCursor(flat.length)
  }
  const chooseEffort = (v: string | null): void => {
    if (v !== effortValue) effort?.onChange(v)
    setOpen(false)
    setSub(false)
    setQuery('')
  }

  const choose = (ref: ModelRef): void => {
    onChange(value.freeOnly && sameModel(value, ref) ? value : ref)
    setOpen(false)
    setQuery('')
  }

  const openDesktopEffort = (e: React.KeyboardEvent): boolean => {
    const mod = isMacPlatform() ? e.metaKey : e.ctrlKey
    if (sheet || !mod || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'e') return false
    if (triggerRef.current?.dispatchEvent(new Event('model-effort-open', { bubbles: true, cancelable: true })) !== false) return false
    e.preventDefault()
    setOpen(false)
    return true
  }

  const onKeyDown = (e: React.KeyboardEvent): void => {
    const mod = isMacPlatform() ? e.metaKey : e.ctrlKey
    if (openDesktopEffort(e)) return
    if (hasEffort && mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'e') {
      // ⌘E / Ctrl+E: abre (o cierra) el submenú «Esfuerzo».
      e.preventDefault()
      if (sub) closeSub()
      else openSub()
      return
    }
    if (sub) {
      const n = effortOptions.length
      if (e.key === 'Escape' || e.key === 'ArrowLeft') {
        e.preventDefault()
        e.stopPropagation()
        closeSub()
      } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        setSubCursor((c) => (c + 1) % n)
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        setSubCursor((c) => (c - 1 + n) % n)
      } else if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault()
        setSubCursor(e.key === 'Home' ? 0 : n - 1)
      } else if (/^[1-9]$/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const o = effortOptions[Number(e.key) - 1]
        if (o) {
          e.preventDefault()
          chooseEffort(o.id)
        }
      } else if (isSubmitKey(e, { allowShift: true })) {
        e.preventDefault()
        const o = effortOptions[subCursor]
        if (o) chooseEffort(o.id)
      }
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
    } else if ((isMacPlatform() ? e.metaKey : e.ctrlKey) && /^[1-9]$/.test(e.key)) {
      // ⌘1…⌘9 / Ctrl+1…9: elige el modelo de esa posición sin soltar el cuadro de búsqueda.
      const r = flat[Number(e.key) - 1]
      if (r) {
        e.preventDefault()
        choose(r)
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      // Con esfuerzo disponible, una fila más al final: la del submenú «Esfuerzo».
      setCursor((c) => Math.min(hasEffort ? flat.length : flat.length - 1, c + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setCursor((c) => Math.max(0, c - 1))
    } else if (isSubmitKey(e, { allowShift: true })) {
      e.preventDefault()
      if (hasEffort && cursor === flat.length) {
        openSub()
        return
      }
      const r = flat[cursor]
      if (r) choose(r)
    } else if (e.key === 'ArrowRight' && hasEffort && cursor === flat.length) {
      e.preventDefault()
      openSub()
    }
  }

  // El esfuerzo se ve en el chip solo cuando NO es el predeterminado (estándar) y el modelo lo admite.
  const showEffort = hasEffort && effortValue !== null && effortVariants.includes(effortValue)
  const modelText = unavailable
    ? `${value.modelID} · ${t('common.modelPicker.unavailable')}`
    : (current.name ?? t('common.modelPicker.choose'))
  const triggerLabel = `${t('common.modelPicker.sheetTitle')}: ${modelText}${showEffort ? `, ${t('common.effort.title')}: ${cap(effortValue!)}` : ''}`

  let idx = -1

  const body =
    !open && !sheet ? null : (
      <>
        <div
          {...(sheet ? { 'data-model-search': '' } : {})}
          className={`flex items-center gap-2 border-b border-border px-3 py-2.5 desk:h-10 desk:gap-2.5 desk:py-0${sheet ? '' : ' shrink-0'}`}
        >
          <Search size={sheet ? 16 : 14} className="text-subtle" />
          <input
            autoFocus={!sheet}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setCursor(0)
            }}
            placeholder={t('common.modelPicker.searchPlaceholder')}
            aria-label={t('common.modelPicker.search')}
            className={`w-full bg-transparent text-sm outline-none placeholder:text-subtle ${sheet ? 'min-h-11' : ''}`}
          />
        </div>
        <div
          ref={listRef}
          role="listbox"
          aria-label={t('common.modelPicker.sheetTitle')}
          className={sheet ? 'p-1' : 'min-h-0 max-h-80 overflow-y-auto p-1'}
        >
          {loading && (
            <div className="flex items-center gap-2 px-3 py-2 text-sm text-muted">
              <Loader2 size={14} className="animate-spin" /> {t('common.modelPicker.loading')}
            </div>
          )}
          {error && <div className="px-3 py-2 text-sm text-danger">{error}</div>}
          {!loading && !error && groups.length === 0 && (
            <div className="px-3 py-6 text-center text-sm text-muted">{t('common.modelPicker.empty')}</div>
          )}
          {groups.map(({ provider, models }) => (
            <div key={provider.id} className="pb-1">
              <div
                {...(sheet ? { 'data-model-provider': '' } : {})}
                className="flex items-center gap-1.5 px-2.5 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-subtle uppercase desk:pt-3 desk:text-meta desk:font-medium desk:tracking-normal desk:normal-case"
              >
                {providerLabel(provider.id, provider.name)}
                {provider.id === PREFERRED_PROVIDER && (
                  <span className="rounded-full bg-gold-soft px-1.5 text-[9.5px] desk:text-meta tracking-normal text-gold-text normal-case desk:rounded-md desk:bg-accent-soft desk:text-caption desk:text-accent">
                    {t('common.modelPicker.recommended')}
                  </span>
                )}
              </div>
              {models.map((m) => {
                idx++
                const i = idx
                const selected = provider.id === value.providerID && m.id === value.modelID
                const focused = i === cursor
                return (
                  <button
                    key={m.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    data-idx={i}
                    {...(sheet ? { 'data-model-row': '' } : { onMouseMove: () => cursor !== i && setCursor(i) })}
                    onClick={() => choose({ providerID: provider.id, modelID: m.id })}
                    className={`flex w-full items-center gap-2 rounded-lg px-2.5 text-left text-sm transition-colors ${sheet ? 'min-h-12 py-2.5' : 'py-1.5'} desk:h-8 desk:rounded-ctl desk:py-0 desk:text-ui ${focused ? 'bg-hover text-fg' : selected ? 'text-fg' : 'text-muted'}`}
                  >
                    <span className={`flex-1 truncate ${selected ? 'font-medium' : ''}`}>{m.name}</span>
                    {m.capabilities.reasoning && (
                      <span
                        className="inline-flex items-center gap-0.5 rounded-md bg-hover px-1 py-px text-[10px] desk:text-meta text-subtle desk:text-muted desk:bg-active desk:px-1.5 desk:text-caption"
                        title={t('common.modelPicker.reasoningTitle')}
                      >
                        <Brain size={10} /> {t('common.modelPicker.reasons')}
                      </span>
                    )}
                    <ModelPrice status={priceStatus([provider], { providerID: provider.id, modelID: m.id })} />
                    {m.id === defaultModel.modelID && provider.id === defaultModel.providerID && (
                      <span className="rounded-md bg-hover px-1.5 text-caption text-subtle">{t('common.modelPicker.default')}</span>
                    )}
                    {!sheet && i < 9 && (
                      <kbd className="rounded border border-border px-1 font-sans text-[10.5px] leading-4 text-subtle desk:text-meta">{`${mod}${i + 1}`}</kbd>
                    )}
                    {selected ? (
                      <Check size={sheet ? 18 : 14} className="text-accent" />
                    ) : (
                      <span className={sheet ? 'w-[18px]' : 'w-3.5'} />
                    )}
                  </button>
                )
              })}
            </div>
          ))}
        </div>
        {hasEffort && (
          <div className={`border-t border-border p-1${sheet ? '' : ' shrink-0'}`}>
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={false}
              data-effort-row=""
              onClick={openSub}
              {...(sheet ? {} : { onMouseMove: () => cursor !== flat.length && setCursor(flat.length) })}
              className={`flex w-full items-center gap-2 rounded-lg px-2.5 text-left text-sm transition-colors ${sheet ? 'min-h-12 py-2.5' : 'py-1.5'} desk:h-8 desk:rounded-ctl desk:py-0 desk:text-ui ${cursor === flat.length ? 'bg-hover text-fg' : 'text-muted'}`}
            >
              <Brain size={sheet ? 16 : 14} className="shrink-0" aria-hidden />
              <span className="flex-1 truncate">{t('common.effort.submenu')}</span>
              <span className="truncate font-medium text-fg">{effortValue ? cap(effortValue) : t('common.effort.standard')}</span>
              {!sheet && (
                <kbd className="rounded border border-border px-1 font-sans text-[10.5px] leading-4 text-subtle desk:text-meta">{`${mod}E`}</kbd>
              )}
              <ChevronRight size={sheet ? 18 : 14} className="shrink-0 text-subtle" aria-hidden />
            </button>
          </div>
        )}
      </>
    )

  const subBody = (
    <div ref={subRef} role="menu" aria-label={t('common.effort.menu')} className={sheet ? 'p-1' : 'min-h-0 overflow-y-auto p-1'}>
      <button
        type="button"
        data-effort-back=""
        onClick={closeSub}
        className={`flex w-full items-center gap-2 rounded-lg px-2.5 text-left text-[11.5px] font-semibold text-subtle hover:bg-hover desk:h-8 desk:rounded-ctl desk:py-0 desk:text-meta ${sheet ? 'min-h-12 py-2.5' : 'py-1.5'}`}
      >
        <ChevronLeft size={sheet ? 18 : 14} aria-hidden />
        {t('common.effort.menu')}
      </button>
      {effortOptions.map((o, n) => {
        const active = effortValue === o.id
        return (
          <button
            key={o.id ?? 'standard'}
            type="button"
            role="menuitemradio"
            aria-checked={active}
            data-sub-idx={n}
            data-option={o.id ?? 'standard'}
            tabIndex={n === subCursor ? 0 : -1}
            onClick={() => chooseEffort(o.id)}
            onMouseMove={() => subCursor !== n && setSubCursor(n)}
            className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm font-medium outline-none hover:bg-hover focus-visible:bg-hover focus-visible:ring-2 focus-visible:ring-accent desk:h-8 desk:rounded-ctl desk:py-0 desk:text-ui ${sheet ? 'min-h-12 py-2.5' : 'py-1.5'} ${active ? 'text-fg' : 'text-muted'}`}
          >
            <span className="min-w-0 flex-1 truncate">{o.label}</span>
            {!sheet && n < 9 && (
              <kbd className="rounded border border-border px-1 font-sans text-[10.5px] leading-4 text-subtle desk:text-meta">{n + 1}</kbd>
            )}
            {active ? (
              <Check size={sheet ? 18 : 14} className="text-accent" aria-hidden />
            ) : (
              <span className={sheet ? 'w-[18px]' : 'w-3.5'} />
            )}
          </button>
        )
      })}
    </div>
  )

  return (
    <div
      ref={rootRef}
      className={
        plain ? 'relative desk:max-w-full desk:min-w-[4rem] desk:@max-[24rem]:min-w-7' : 'relative desk:max-w-full desk:min-w-[4rem]'
      }
    >
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          setQuery('')
          setSub(false)
          setOpen((o) => !o)
        }}
        onKeyDown={openDesktopEffort}
        data-model-picker=""
        aria-haspopup="listbox"
        aria-expanded={open}
        className={
          plain
            ? `no-drag flex h-7 max-w-full min-w-0 items-center rounded-lg px-1.5 text-[13px] transition-colors ${open ? 'bg-hover text-fg' : 'text-muted hover:bg-hover hover:text-fg'}`
            : `no-drag flex max-w-[280px] items-center desk:max-w-[min(280px,100%)] desk:min-w-0 gap-1.5 rounded-full px-2.5 text-[13px] transition-colors ${sheet ? 'min-h-11 min-w-0 px-3' : 'py-1'} ${open ? 'bg-hover text-fg' : 'text-muted hover:bg-hover hover:text-fg'}`
        }
        title={plain ? `${modelText} · ${value.providerID}/${value.modelID}` : `${value.providerID}/${value.modelID}`}
        aria-label={triggerLabel}
      >
        {!plain && (
          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${current.name === null || unavailable ? 'bg-warning' : 'bg-accent'}`} />
        )}
        {unavailable ? (
          <span className="truncate font-medium text-warning">
            {value.modelID} · {t('common.modelPicker.unavailable')}
          </span>
        ) : current.name === null ? (
          <span className="truncate font-medium text-warning">{t('common.modelPicker.choose')}</span>
        ) : (
          <span className="truncate font-medium">{current.name}</span>
        )}
        {showEffort && (
          <span
            data-testid="model-effort-badge"
            className="flex shrink-0 items-center gap-1 rounded-md bg-hover px-1.5 text-[11.5px] leading-5 font-medium text-fg desk:text-meta"
          >
            <Brain size={11} aria-hidden />
            <span className="inline desk:@max-[41rem]:sr-only">{cap(effortValue!)}</span>
          </span>
        )}
        {!plain && <ChevronDown size={13} className={`shrink-0 transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />}
      </button>
      {sheet && (
        <Sheet open={open} onClose={() => setOpen(false)} title={t('common.modelPicker.sheetTitle')} size="full">
          <div onKeyDown={onKeyDown}>{sub ? subBody : body}</div>
        </Sheet>
      )}
      {open &&
        !sheet &&
        createPortal(
          <div
            ref={panelRef}
            style={
              position
                ? { top: position.top, bottom: position.bottom, left: position.left, width: position.width, maxHeight: position.maxHeight }
                : undefined
            }
            className={`no-drag [&_*]:[-webkit-app-region:no-drag] fixed z-50 flex w-80 flex-col animate-pop-in overflow-hidden rounded-xl border border-border bg-elevated shadow-xl desk:rounded-card desk:shadow-pop ${position?.side === 'top' ? 'origin-bottom-left' : 'origin-top-left'}`}
            onKeyDown={onKeyDown}
          >
            {sub ? subBody : body}
          </div>,
          document.body
        )}
    </div>
  )
}

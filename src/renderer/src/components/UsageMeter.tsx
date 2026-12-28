/**
 * Medidor de uso del compositor (estilo de los clientes de escritorio de referencia): un anillo con el % de contexto usado
 * y, al abrirlo, el contexto, el gasto de la sesión y el de hoy / últimos 30 días (todos los proyectos).
 * Los datos salen de los mensajes ya cargados y de `experimental.session.list` (cacheado 60 s).
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { BarChart3 } from 'lucide-react'
import type { AssistantMessage, Message } from '@opencode-ai/sdk/v2/client'
import type { ModelRef } from '@shared/types'
import { useT } from '../lib/i18n'
import { formatCost, formatTokens } from '../lib/format'
import { errorMessage, type OpencodeClient } from '../lib/opencode'
import { useProviders } from '../stores/providers'
import { useServer } from '../stores/server'
import { useUi } from '../stores/ui'
import { isRemoteSurface } from '../lib/platform'
import { contextUsage, contextTone } from '../lib/context-usage'
import { useDismiss } from '../lib/use-dismiss'
import type { ComposerAction } from './composer/ComposerPlus'

interface Agg {
  cost: number
  sessions: number
}
interface GlobalUsage {
  today: Agg
  month: Agg
}

const DAY = 86_400_000
const PAGE = 200
const MAX_PAGES = 10
const CACHE_MS = 60_000
let cache: { at: number; value: GlobalUsage } | null = null

export async function loadGlobalUsage(client: OpencodeClient): Promise<GlobalUsage> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value
  const now = new Date()
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startMonth = now.getTime() - 30 * DAY
  const today: Agg = { cost: 0, sessions: 0 }
  const month: Agg = { cost: 0, sessions: 0 }
  const seen = new Set<string>()
  let cursor: number | undefined
  for (let page = 0; page < MAX_PAGES; page++) {
    const r = await client.experimental.session.list({ limit: PAGE, ...(cursor !== undefined ? { cursor } : {}) })
    if (r.error || !r.data) throw new Error(errorMessage(r.error))
    for (const s of r.data) {
      if (seen.has(s.id)) continue
      seen.add(s.id)
      if (s.time.updated >= startMonth) {
        month.cost += s.cost ?? 0
        month.sessions++
      }
      if (s.time.updated >= startToday) {
        today.cost += s.cost ?? 0
        today.sessions++
      }
    }
    const last = r.data[r.data.length - 1]
    // La lista viene de más reciente a más antigua: al pasar de 30 días ya no hay nada que sumar.
    if (r.data.length < PAGE || !last || last.time.updated < startMonth || cursor === last.time.updated) break
    cursor = last.time.updated
  }
  const value = { today, month }
  cache = { at: Date.now(), value }
  return value
}

function Ring({ pct }: { pct: number }): React.JSX.Element {
  const r = 7.5
  const c = 2 * Math.PI * r
  const tone = pct > 90 ? 'var(--danger)' : pct > 70 ? 'var(--warning)' : 'var(--accent)'
  // Escritorio: sin arco mínimo forzado (con 0 % un punto redondo parecía un cargador); el celular conserva el suyo.
  const mobile = isRemoteSurface()
  const arc = mobile ? Math.max(pct, pct > 0 ? 4 : 0) : pct >= 1 ? pct : 0
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden className="usage-ring -rotate-90">
      <circle cx="10" cy="10" r={r} fill="none" stroke="var(--border-strong)" strokeWidth="2.25" className="usage-ring-track" />
      <circle
        cx="10"
        cy="10"
        r={r}
        fill="none"
        stroke={tone}
        strokeWidth="2.25"
        strokeLinecap={mobile ? 'round' : 'butt'}
        strokeDasharray={`${(arc / 100) * c} ${c}`}
        className="usage-ring-arc transition-[stroke-dasharray] duration-500"
      />
    </svg>
  )
}

function Stat({ label, value }: { label: string; value: string }): React.JSX.Element {
  return (
    <div className="flex items-baseline justify-between gap-3 text-[12.5px]">
      <span className="text-muted">{label}</span>
      <span className="font-medium tabular-nums">{value}</span>
    </div>
  )
}

interface Usage {
  pct: number
  limit: number
  name: string
  session: { cost: number; input: number; output: number; reasoning: number; cache: number; context: number }
}

/** Uso real de la conversación, o `null` si no hay nada que medir (sin respuestas, sin ventana declarada o un 0 % redondeado). */
function useUsage(messages: { info: Message }[], model: ModelRef): Usage | null {
  const providers = useProviders((s) => s.providers)
  return useMemo(() => {
    const usage = contextUsage(messages, model, providers)
    const assistants = messages.map((m) => m.info).filter((i): i is AssistantMessage => i.role === 'assistant')
    // Sin ningún turno del asistente no hay nada que medir (el aro vacío se leía como «cargando»; también en el celular).
    // El uso es el del último mensaje que ya trae tokens y la ventana, la del modelo que lo respondió.
    if (usage.kind !== 'ready' || assistants.length === 0 || usage.used === 0 || usage.pct === 0) return null
    const sum = { cost: 0, input: 0, output: 0, reasoning: 0, cache: 0, context: usage.used }
    for (const a of assistants) {
      sum.cost += a.cost ?? 0
      sum.input += a.tokens.input
      sum.output += a.tokens.output
      sum.reasoning += a.tokens.reasoning
      sum.cache += a.tokens.cache.read + a.tokens.cache.write
    }
    return { pct: usage.pct, limit: usage.limit, name: usage.name, session: sum }
  }, [messages, model, providers])
}

/** Contexto, gasto de la sesión y totales: el contenido del globo del medidor y del panel «Uso» del «+». */
function UsageDetail({ usage, onLeave }: { usage: Usage; onLeave?: () => void }): React.JSX.Element {
  const t = useT()
  const client = useServer((s) => s.client)
  const [global, setGlobal] = useState<GlobalUsage | 'loading' | 'error'>('loading')
  const { pct, limit, session } = usage

  useEffect(() => {
    if (!client) return
    let cancelled = false
    setGlobal('loading')
    loadGlobalUsage(client)
      .then((v) => !cancelled && setGlobal(v))
      .catch(() => !cancelled && setGlobal('error'))
    return () => {
      cancelled = true
    }
  }, [client])

  const openDetail = (): void => {
    onLeave?.()
    useUi.getState().openSettingsAt('usage')
  }

  return (
    <>
      <div className="mb-1.5 flex items-baseline justify-between">
        <span className="text-[13px] font-medium">{t('settings.usage.meter.context')}</span>
        <span className="text-[13px] tabular-nums text-muted">{pct}%</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-inset">
        <div
          className={`h-full rounded-full transition-[width] duration-500 ${contextTone(pct) === 'danger' ? 'bg-danger' : contextTone(pct) === 'warn' ? 'bg-warning' : 'bg-accent'}`}
          style={{ width: `${Math.max(pct, pct > 0 ? 2 : 0)}%` }}
        />
      </div>
      <p className="mt-1.5 text-[12px] text-subtle">
        {t('settings.usage.meter.contextOf', { used: formatTokens(session.context), limit: formatTokens(limit), model: usage.name })}
      </p>

      <div className="my-3 border-t border-border" />

      <div className="mb-1.5 text-[13px] font-medium">{t('settings.usage.meter.thisSession')}</div>
      <div className="flex flex-col gap-1">
        <Stat label={t('settings.usage.stat.cost')} value={formatCost(session.cost)} />
        <Stat label={t('settings.usage.meter.input')} value={formatTokens(session.input)} />
        <Stat label={t('settings.usage.meter.output')} value={formatTokens(session.output + session.reasoning)} />
        <Stat label={t('settings.usage.meter.cache')} value={formatTokens(session.cache)} />
      </div>

      <div className="my-3 border-t border-border" />

      <div className="mb-1.5 text-[13px] font-medium">{t('settings.usage.meter.allProjects')}</div>
      {global === 'loading' && <p className="text-[12.5px] text-subtle">{t('settings.usage.meter.calculating')}</p>}
      {global === 'error' && <p className="text-[12.5px] text-danger">{t('settings.usage.meter.error')}</p>}
      {typeof global === 'object' && (
        <div className="flex flex-col gap-1">
          <Stat label={t('settings.usage.meter.today', { count: global.today.sessions })} value={formatCost(global.today.cost)} />
          <Stat label={t('settings.usage.meter.days30', { count: global.month.sessions })} value={formatCost(global.month.cost)} />
        </div>
      )}

      <button
        type="button"
        onClick={openDetail}
        className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg border border-border py-1.5 text-[12.5px] text-muted transition-colors hover:border-border-strong hover:bg-hover hover:text-fg"
      >
        <BarChart3 size={13} /> {t('settings.usage.meter.detail')}
      </button>
    </>
  )
}

/** Fila «Espacio de conversación» del «+» del compositor. */
export function useUsageAction(messages: { info: Message }[], model: ModelRef): ComposerAction | null {
  const t = useT()
  const usage = useUsage(messages, model)
  if (!usage) return null
  return {
    id: 'usage',
    label: t('settings.usage.meter.context'),
    icon: <Ring pct={usage.pct} />,
    value: `${usage.pct} %`,
    panel: (close) => <UsageDetail usage={usage} onLeave={close} />
  }
}

export function UsageMeter({
  messages,
  model,
  onlyHigh = false
}: {
  messages: { info: Message }[]
  model: ModelRef
  /** Compositor simple: el aro solo sale cuando el espacio empieza a faltar (ámbar o rojo); antes, el uso está en el «+». */
  onlyHigh?: boolean
}): React.JSX.Element | null {
  const t = useT()
  const [open, setOpen] = useState(false)
  const rootRef = useDismiss(
    open,
    useCallback(() => setOpen(false), [])
  )
  const usage = useUsage(messages, model)
  if (!usage || (onlyHigh && contextTone(usage.pct) === 'ok')) return null
  const { pct, session } = usage

  return (
    <div
      ref={rootRef}
      data-usage-meter
      className="no-drag relative"
      // Con el globo abierto, Esc solo lo cierra: no llega al atajo global que detiene la tarea.
      onKeyDown={(e) => open && e.key === 'Escape' && e.preventDefault()}
    >
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={t('settings.usage.meter.aria', { pct })}
        title={t('settings.usage.meter.title', { pct, cost: formatCost(session.cost) })}
        className={`flex h-7 items-center gap-1.5 rounded-md px-1.5 text-muted transition-colors hover:bg-hover hover:text-fg ${open ? 'bg-hover text-fg' : ''}`}
      >
        <Ring pct={pct} />
        {!isRemoteSurface() && (
          <span className={`text-[12px] whitespace-nowrap tabular-nums text-subtle ${onlyHigh ? 'inline desk:@max-[30rem]:hidden' : ''}`}>
            {pct} %
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 bottom-full z-50 mb-2 w-72 animate-pop-in origin-bottom-right rounded-xl border border-border bg-elevated p-3.5 shadow-xl">
          <UsageDetail usage={usage} onLeave={() => setOpen(false)} />
        </div>
      )}
    </div>
  )
}

import type { TextMatch, TextReadMode } from './screen-text'

type Recovery = { kind: 'fast' | 'paused'; until: number }
type Outcome = TextMatch | { status: 'stale' | 'paused' | 'probe-timeout' }

/** Uso serial en el MCP. Solo conserva la salud del lector, nunca la imagen, la búsqueda ni el resultado. */
export class ScreenReadRecovery {
  private readonly states = new Map<string, Recovery>()

  constructor(
    private readonly now = () => performance.now(),
    private readonly limit = 64
  ) {}

  private remember(key: string, kind: Recovery['kind']): void {
    this.states.delete(key)
    if (this.states.size >= this.limit) this.states.delete(this.states.keys().next().value!)
    this.states.set(key, { kind, until: this.now() + (kind === 'paused' ? 30_000 : 120_000) })
  }

  async lookup(
    session: string,
    isolated: boolean,
    app: string,
    read: (mode: TextReadMode) => Promise<TextMatch>,
    allowed: () => Promise<boolean>
  ): Promise<Outcome> {
    const key = JSON.stringify([session, isolated, app])
    const state = this.states.get(key)
    const now = this.now()
    if (state?.kind === 'paused' && now < state.until) return { status: 'paused' }
    // Después de una pausa se admite una única lectura. Una captura nueva no reinicia el plazo.
    const probe = state?.kind === 'paused'
    const fast = probe || (state?.kind === 'fast' && now < state.until)
    if (state && now >= state.until) this.states.delete(key)
    if (!(await allowed())) return { status: 'stale' }
    let result = await read(fast ? 'fast' : 'accurate')
    if (!(await allowed())) return { status: 'stale' }
    const retry = result.status === 'timeout' && !probe
    if (retry) {
      result = await read('fast')
      if (!(await allowed())) return { status: 'stale' }
    }
    if (result.status === 'timeout') {
      this.remember(key, 'paused')
      return probe ? { status: 'probe-timeout' } : result
    }
    if ((retry || probe) && result.status !== 'unavailable') this.remember(key, 'fast')
    return result
  }
}

import type { ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'

/** Puerto libre en `host` (por defecto 127.0.0.1). */
export function getFreePort(host = '127.0.0.1'): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, host, () => {
      const addr = srv.address()
      if (addr && typeof addr === 'object') {
        const { port } = addr
        srv.close(() => resolve(port))
      } else {
        srv.close(() => reject(new Error('No se pudo obtener un puerto libre')))
      }
    })
  })
}

/**
 * Espera a que `<baseUrl>/global/health` responda. `label` se usa en los mensajes de error
 * (p. ej. "opencode serve"). Devuelve la versión reportada; `onCapabilities` recibe las extensiones que declara (vacío en un motor anterior).
 */
export async function waitForHealth(
  baseUrl: string,
  authorization: string,
  child: ChildProcess,
  opts: { label: string; timeoutMs: number; intervalMs?: number; onCapabilities?: (list: string[]) => void }
): Promise<string | undefined> {
  const { label, timeoutMs, intervalMs = 150 } = opts
  const deadline = performance.now() + timeoutMs
  const announcement = `opencode server listening on ${baseUrl}`
  const stdout = child.stdout
  let tail = ''
  let announced = false
  let ended = false
  let wake: (() => void) | undefined
  let active: AbortController | undefined

  // El aviso solo adelanta un sondeo. La respuesta HTTP autenticada sigue siendo obligatoria.
  function onData(chunk: Buffer | string): void {
    const lines = (tail + chunk.toString()).split('\n')
    tail = (lines.pop() ?? '').slice(-announcement.length - 2)
    if (!lines.some((line) => line === announcement || line === announcement + '\r')) return
    announced = true
    stdout?.off?.('data', onData)
    wake?.()
  }
  function onExit(): void {
    ended = true
    active?.abort()
    wake?.()
  }
  function checkAlive(): void {
    if (ended || child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`${label} terminó durante el arranque (code=${child.exitCode})`)
    }
  }
  function pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        wake = undefined
        resolve()
      }
      const timer = setTimeout(done, ms)
      wake = done
    })
  }

  child.once?.('exit', onExit)
  stdout?.on?.('data', onData)
  try {
    while (performance.now() < deadline) {
      checkAlive()
      const controller = new AbortController()
      active = controller
      const timer = setTimeout(() => controller.abort(), Math.min(2000, Math.ceil(deadline - performance.now())))
      try {
        const res = await fetch(`${baseUrl}/global/health`, {
          headers: { authorization },
          redirect: 'error',
          signal: controller.signal
        })
        if (res.ok) {
          const body = (await res.json()) as { healthy?: boolean; version?: string; capacidades?: unknown }
          if (
            !ended &&
            child.exitCode === null &&
            child.signalCode === null &&
            !controller.signal.aborted &&
            performance.now() < deadline &&
            body.healthy !== false
          ) {
            opts.onCapabilities?.(Array.isArray(body.capacidades) ? body.capacidades.filter((c) => typeof c === 'string') : [])
            return body.version
          }
        } else {
          void res.body?.cancel().catch(() => {})
        }
      } catch {
        // El servidor puede estar escuchando sin haber terminado de arrancar.
      } finally {
        clearTimeout(timer)
        active = undefined
      }
      checkAlive()
      const remaining = deadline - performance.now()
      if (remaining <= 0) break
      if (!announced) await pause(Math.min(intervalMs, Math.ceil(remaining)))
      announced = false
    }
    throw new Error(`${label} no respondió en ${timeoutMs / 1000}s`)
  } finally {
    child.off?.('exit', onExit)
    stdout?.off?.('data', onData)
  }
}

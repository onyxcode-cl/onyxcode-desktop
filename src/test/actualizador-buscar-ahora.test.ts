// @vitest-environment jsdom
/**
 * F8-B597: Ajustes › Acerca de, pulsando los botones que ve la persona, conectado al código real de main (`registerUpdateHandlers`,
 * comprobador e instalador del Mac). Son dobles la red, la descarga y la verificación del paquete, el permiso de escritura en
 * /Applications y el lanzador del reemplazo: no se descarga, instala ni ejecuta nada.
 */
import { click, mount, type Mounted } from './dom-render'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const H = vi.hoisted(() => ({
  datos: '',
  escribible: true,
  /** La comprobación de la carpeta espera a que se resuelva; lo que responde ya está decidido al llegar. */
  frenar: null as Promise<void> | null,
  consultas: 0,
  descargas: 0,
  swaps: 0,
  quits: 0,
  handlers: new Map<string, (payload?: unknown) => unknown>(),
  oyentes: new Map<string, Set<(p: unknown) => void>>()
}))
vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getVersion: () => '2.0.0',
    getPath: (n: string) => (n === 'exe' ? '/Applications/Lazunox.app/Contents/MacOS/Lazunox' : H.datos),
    isInApplicationsFolder: () => true,
    once: () => undefined,
    quit: () => void H.quits++
  }
}))
vi.mock('../main/store', () => ({ settingsStore: { get: () => ({ checkUpdates: true }), onChange: () => undefined } }))
vi.mock('../main/ipc/handle', () => ({
  handle: (_ipc: unknown, channel: string, fn: (payload?: unknown) => unknown) => void H.handlers.set(channel, fn),
  broadcast: (channel: string, p: unknown) => H.oyentes.get(channel)?.forEach((f) => f(p))
}))
vi.mock('../main/update/swap', async (original) => ({
  ...(await original<object>()),
  currentAppRealPath: () => '/Applications/Lazunox.app',
  startSwap: (d: { quit: () => void }) => {
    H.swaps++
    d.quit()
  }
}))
vi.mock('../main/update/installer', async (original) => {
  type Instalador = { ready: unknown; emit: (e: object) => void }
  const real = await original<{ UpdateInstaller: { prototype: object } }>()
  Object.assign(real.UpdateInstaller.prototype, {
    async run(this: Instalador, r: { version: string; tag: string }) {
      H.descargas++
      this.emit({ type: 'verifying' })
      this.ready = { ...r, manifest: {}, stagedApp: '/paquete/Lazunox.app' }
      this.emit({ type: 'ready' })
    },
    verifyApp: async () => undefined
  })
  return {
    ...real,
    canWrite: async () => {
      const ok = H.escribible
      await H.frenar
      return ok
    }
  }
})
vi.mock('../renderer/src/features/settings/impl/EngineRow', () => ({ EngineRow: () => null }))
vi.mock('../renderer/src/features/settings/impl/extras', () => ({ getExtras: () => null }))

const previo = {
  platform: Object.getOwnPropertyDescriptor(process, 'platform')!,
  arch: Object.getOwnPropertyDescriptor(process, 'arch')!,
  resourcesPath: Object.getOwnPropertyDescriptor(process, 'resourcesPath')
}
let view: Mounted
// El reloj de verdad: algunos casos ponen uno de prueba.
const esperar = setTimeout
const asentar = (): Promise<void> => act(async () => void (await new Promise((r) => esperar(r, 0))))
const botones = (): string[] => view.qa('[data-testid="update-actions"] button').map((b) => b.textContent ?? '')
const texto = (id: string): string => view.q(`[data-testid="${id}"]`)?.textContent ?? ''
async function pulsar(nombre: string): Promise<void> {
  const b = view.qa<HTMLButtonElement>('button').find((x) => x.textContent === nombre)
  expect(b, `botón «${nombre}»`).toBeDefined()
  expect(b!.disabled).toBe(false)
  click(b!)
  await asentar()
}

beforeEach(async () => {
  Object.defineProperty(process, 'platform', { ...previo.platform, value: 'darwin' })
  Object.defineProperty(process, 'arch', { ...previo.arch, value: 'arm64' })
  Object.defineProperty(process, 'resourcesPath', { configurable: true, value: '/Applications/Lazunox.app/Contents/Resources' })
  H.datos = mkdtempSync(join(tmpdir(), 'lazunox-buscar-'))
  H.escribible = true
  H.frenar = null
  H.consultas = H.descargas = H.swaps = H.quits = 0
  H.handlers.clear()
  H.oyentes.clear()
  vi.resetModules()
  const { RELEASES_REPO } = await import('@shared/brand')
  vi.stubGlobal('fetch', async (url: string | URL) => {
    expect(String(url)).toMatch(/\/releases\/latest$/)
    H.consultas++
    return Response.json({
      tag_name: 'v2.1.0',
      html_url: `https://github.com/${RELEASES_REPO}/releases/tag/v2.1.0`,
      draft: false,
      prerelease: false
    })
  })
  ;(window as unknown as { api: unknown }).api = {
    platform: 'darwin',
    invoke: async (channel: string, payload?: unknown) => {
      const fn = H.handlers.get(channel)
      if (!fn) return { ok: false, code: 'x', error: 'sin canal' }
      try {
        return { ok: true, data: await fn(payload) }
      } catch (err) {
        return { ok: false, code: 'x', error: (err as Error).message }
      }
    },
    on: (channel: string, f: (p: unknown) => void) => {
      const s = H.oyentes.get(channel) ?? new Set()
      H.oyentes.set(channel, s.add(f))
      return () => void s.delete(f)
    },
    send: () => undefined
  }
})
afterEach(() => {
  vi.useRealTimers()
  view.unmount()
  Object.defineProperty(process, 'platform', previo.platform)
  Object.defineProperty(process, 'arch', previo.arch)
  if (previo.resourcesPath) Object.defineProperty(process, 'resourcesPath', previo.resourcesPath)
  else Reflect.deleteProperty(process, 'resourcesPath')
  rmSync(H.datos, { recursive: true, force: true })
})

/** Abre Ajustes con main ya arrancado. */
async function abrir(): Promise<void> {
  // La ruta va en una variable: main se compila con otra configuración de TypeScript.
  const main = '../main/ipc/update'
  const { registerUpdateHandlers } = (await import(main)) as { registerUpdateHandlers: (ipc: object) => { stop: () => void } }
  registerUpdateHandlers({}).stop()
  const { AboutSection } = await import('../renderer/src/features/settings/impl/AboutSection')
  view = mount(createElement(AboutSection))
  await asentar()
}

it('AUD590: falla al reiniciar, se arregla la carpeta y «Buscar ahora» devuelve «Reintentar», que llega hasta el final', async () => {
  await abrir()
  await pulsar('Buscar ahora')
  expect(botones()).toEqual(['Actualizar'])
  await pulsar('Actualizar')
  expect(botones()).toEqual(['Reiniciar ahora'])
  H.escribible = false
  await pulsar('Reiniciar ahora')
  expect(texto('update-status')).toContain('no se puede actualizar sola')
  const soloManual = botones()
  expect(soloManual).toHaveLength(1)
  expect(soloManual).not.toContain('Reintentar')

  // Sigue rota: buscar no cambia nada.
  await pulsar('Buscar ahora')
  expect(botones()).toEqual(soloManual)

  H.escribible = true
  await pulsar('Buscar ahora')
  expect(botones()).toEqual(['Reintentar', ...soloManual])
  expect([H.consultas, H.descargas, H.swaps, H.quits]).toEqual([3, 1, 0, 0])

  await pulsar('Reintentar')
  expect(botones()).toEqual(['Reiniciar ahora'])
  await pulsar('Reiniciar ahora')
  expect([H.descargas, H.swaps, H.quits]).toEqual([2, 1, 1])
})

it('la carpeta no valía desde el principio: al arreglarla, «Buscar ahora» cambia la descarga manual por «Actualizar»', async () => {
  H.escribible = false
  await abrir()
  await pulsar('Buscar ahora')
  const manual = botones()
  expect(manual).toHaveLength(1)
  expect(manual).not.toContain('Actualizar')
  H.escribible = true
  await pulsar('Buscar ahora')
  expect(botones()).toEqual(['Actualizar'])
  expect([H.descargas, H.swaps]).toEqual([0, 0])
})

it('la carpeta vuelve a romperse tras recuperarla: «Reintentar» no descarga, lo explica y deja solo la descarga manual', async () => {
  H.escribible = false
  await abrir()
  H.escribible = true
  await pulsar('Buscar ahora')
  H.escribible = false
  await pulsar('Actualizar')
  expect(texto('update-action-error')).not.toBe('')
  expect(botones()).not.toContain('Actualizar')
  expect([H.descargas, H.swaps]).toEqual([0, 0])
})

/** Deja de contestar a partir de ahora, con reloj de prueba. */
function colgar(): { soltar: () => Promise<void>; pasar: (ms: number) => Promise<void> } {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const p = Promise.withResolvers<void>()
  H.frenar = p.promise
  return {
    soltar: async () => {
      H.frenar = null
      p.resolve()
      await asentar()
    },
    pasar: async (ms) => {
      await act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
      await asentar()
    }
  }
}

it('el sistema no contesta: «Buscar ahora» acaba diciendo el resultado, no ofrece «Actualizar» y se puede volver a buscar', async () => {
  await abrir()
  await pulsar('Buscar ahora')
  expect(botones()).toEqual(['Actualizar'])
  const s = colgar()
  await pulsar('Buscar ahora')
  expect(texto('update-result')).toBe('')
  await s.pasar(10_000)
  expect(texto('update-result')).toContain('2.1.0')
  const manual = botones()
  expect(manual).toHaveLength(1)
  expect(manual).not.toContain('Actualizar')
  await s.soltar()
  expect(botones()).toEqual(manual)
  expect(vi.getTimerCount()).toBe(0)
  await pulsar('Buscar ahora')
  expect(botones()).toEqual(['Actualizar'])
  expect([H.descargas, H.swaps, H.quits]).toEqual([0, 0, 0])
})

it('el sistema no contesta a «Actualizar»: lo explica, no descarga, y tras volver a buscar funciona', async () => {
  await abrir()
  await pulsar('Buscar ahora')
  const s = colgar()
  await pulsar('Actualizar')
  await s.pasar(10_000)
  expect(texto('update-action-error')).toContain('no se puede actualizar sola')
  expect(botones()).not.toContain('Actualizar')
  await s.soltar()
  expect([H.descargas, vi.getTimerCount()]).toEqual([0, 0])
  await pulsar('Buscar ahora')
  await pulsar('Actualizar')
  expect(botones()).toEqual(['Reiniciar ahora'])
  expect([H.descargas, H.swaps, H.quits]).toEqual([1, 0, 0])
})

it('el sistema no contesta a «Reiniciar ahora»: no reemplaza ni cierra, y tras volver a buscar se puede reintentar', async () => {
  await abrir()
  await pulsar('Buscar ahora')
  await pulsar('Actualizar')
  const s = colgar()
  await pulsar('Reiniciar ahora')
  await s.pasar(10_000)
  expect(texto('update-status')).toContain('no se puede actualizar sola')
  await s.soltar()
  expect([H.swaps, H.quits, vi.getTimerCount()]).toEqual([0, 0, 0])
  await pulsar('Buscar ahora')
  expect(botones()).toContain('Reintentar')
  expect([H.descargas, H.swaps, H.quits]).toEqual([1, 0, 0])
})

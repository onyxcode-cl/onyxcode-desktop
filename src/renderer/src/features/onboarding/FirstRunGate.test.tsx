// @vitest-environment jsdom
// Recorrido de la primera vez: bienvenida → «Preparando» (lista con casillas) → conectar la IA, una sola pantalla a la vez y en ese orden.
// Quien ya terminó el asistente no ve la bienvenida. «Más tarde» deja pasar y Ajustes puede volver a abrir la lista.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/types'
import { permissionsComponent, type PreflightComponent, type PreflightReport } from '@shared/preflight'
import type { MacPermissionState } from '@shared/mac-permissions'
import { afterWslNoticePaint } from './wsl-auto'
import { PERMS_POLL_MS, PERMS_POLL_TRIES } from './perms-wait'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const c = (id: PreflightComponent['id'], o: Partial<PreflightComponent> = {}): PreflightComponent => ({
  id,
  essential: ['storage', 'engine'].includes(id),
  ok: true,
  installable: ['craft', 'runtimes', 'sandbox'].includes(id),
  ...o
})
let platform: 'darwin' | 'win32' = 'darwin'
let trustResult: { ok: boolean; error?: string } = { ok: true }
let wslResult: { ok: boolean; error?: string } = { ok: true }
let wslRun: (() => Promise<typeof wslResult>) | undefined
let updateReport: ((report: PreflightReport) => void) | undefined
let craftResult: { ok: boolean; error?: string } = { ok: true }
let craftRun: (() => Promise<typeof craftResult>) | undefined
let freeBytes = 50e9
let allReady = false
let macStatus: MacPermissionState = { accessibility: false, screenRecording: false }
let reportRun: (() => Promise<PreflightReport>) | undefined
const report = (): PreflightReport => ({
  at: 1,
  platform,
  appVersion: '1.8.9',
  freeBytes,
  components: [
    c('storage'),
    c('disk'),
    c('engine'),
    c('craft', { ok: false, reason: 'missing', sizeBytes: 205e6 }),
    c('runtimes', { ok: false, reason: 'missing', sizeBytes: 67e6 }),
    ...(platform === 'darwin' ? [c('trust', { ok: false, reason: 'missing', installable: true })] : []),
    ...(platform === 'darwin'
      ? [c('perms', { ok: false, reason: 'both' }), c('location')]
      : [c('sandbox', { ok: false, reason: 'needsSetup', sizeBytes: 2e9 })])
  ]
})
const calls: string[] = []
vi.mock('../tasks/bridge', () => ({
  hasTasksBridge: () => true,
  onTasks: (_channel: string, listener: (report: PreflightReport) => void) => {
    updateReport = listener
    return () => {
      updateReport = undefined
    }
  },
  cw: vi.fn(async (channel: string) => {
    calls.push(channel)
    if (channel === 'preflight:run') {
      if (reportRun) return reportRun()
      const r = report()
      return allReady ? { ...r, components: r.components.map((c) => ({ ...c, ok: true })) } : r
    }
    if (channel === 'preflight:wsl') return wslRun ? wslRun() : wslResult
    if (channel === 'preflight:trust') return trustResult
    if (channel === 'computer:status') return { ...macStatus }
    if (channel === 'computer:repairPermissions') return 'reset'
    if (channel === 'craft:status') return { installing: true, progress: { total: 100, done: 37 } }
    if (channel === 'craft:install') return craftRun ? craftRun() : craftResult
    if (channel === 'tasks:sandbox:status') return { state: 'ready', setup: null }
    return undefined
  })
}))
vi.mock('./Wizard', () => ({
  OnboardingGate: ({ total }: { total: number }) =>
    createElement('div', { 'data-testid': 'wizard-step' }, `Conectar tu IA · Paso ${total} de ${total}`)
}))
const runtimesInstall = vi.fn(async () => ({ ok: true }))
vi.mock('../settings/impl/runtimes-view', () => ({
  runtimesApi: { install: (...a: unknown[]) => runtimesInstall(...(a as [])), status: vi.fn(async () => ({})) },
  runtimesPct: () => null
}))
vi.mock('../code/impl/client', () => ({ nativeCode: () => null }))

import { FirstRunGate } from './FirstRunGate'
import { openPreflight } from './preflight-open'
import { useSettings } from '../../stores/settings'
import { resetAutoInstall } from './auto-install'

let host: HTMLDivElement
let root: Root
const q = (id: string): Element | null => host.querySelector(`[data-testid="${id}"]`)
const btn = (label: string): HTMLButtonElement | undefined =>
  [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
const flush = async (): Promise<void> => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
}
const mount = async (onboarded: boolean, os: 'darwin' | 'win32' = 'darwin'): Promise<void> => {
  platform = os
  ;(window as unknown as { api: unknown }).api = { platform: os, capsFlags: { tasksWin: true } }
  useSettings.setState({ loaded: true, settings: { ...DEFAULT_SETTINGS, onboarded } })
  await act(async () => {
    root.render(createElement(FirstRunGate))
  })
  await flush()
}

beforeEach(() => {
  vi.unstubAllGlobals()
  calls.length = 0
  runtimesInstall.mockClear()
  wslResult = { ok: true }
  wslRun = undefined
  trustResult = { ok: true }
  craftResult = { ok: true }
  craftRun = undefined
  freeBytes = 50e9
  allReady = false
  macStatus = { accessibility: false, screenRecording: false }
  reportRun = undefined
  Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
  resetAutoInstall()
  localStorage.clear?.()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('primera vez: Bienvenida → Aceptar todo → Permisos → Conectar IA', () => {
  const start = async (onboarded = false, os: 'darwin' | 'win32' = 'darwin'): Promise<void> => {
    await mount(onboarded, os)
    if (!onboarded) {
      await act(async () => btn('Empezar')!.click())
      await flush()
    }
  }

  it('1) bienvenida primero: revisa el recorrido sin descargar ni mostrar la lista o el asistente', async () => {
    await mount(false)
    expect(q('welcome')).not.toBeNull()
    expect(q('preflight-screen')).toBeNull()
    expect(q('wizard-step')).toBeNull()
    expect(calls).toEqual(['preflight:run'])
    expect(q('welcome-step')?.textContent).toBe('Paso 1 de 4')
    expect(q('welcome')?.textContent).toContain('activar los permisos')
  })

  it('2) «Empezar» → «Instalar lo necesario» (paso 2 de 4 en Mac): lista ArtCraft, Node.js y uv y firma; las herramientas se instalan solas', async () => {
    await start()
    expect(q('preflight-step')?.textContent).toContain('Paso 2 de 4')
    expect(q('preflight-row-trust')).not.toBeNull()
    expect(q('preflight-row-craft')).not.toBeNull()
    expect(q('preflight-row-runtimes')).not.toBeNull()
    expect(q('pick-craft')).toBeNull()
    expect(calls).toContain('craft:install')
    expect(runtimesInstall).toHaveBeenCalledTimes(1)
    expect(q('welcome')).toBeNull()
    expect(q('wizard-step')).toBeNull()
  })

  it('el paso de instalar NO lleva permisos; esos van aparte', async () => {
    await start()
    expect(q('preflight-row-perms')).toBeNull()
    expect(q('preflight-row-files')).toBeNull()
    expect(q('preflight-row-trust')).not.toBeNull()
  })

  it('la instalación automática nunca pide permisos de macOS', async () => {
    await start()
    expect(calls).not.toContain('computer:requestPermissions')
    expect(calls).not.toContain('preflight:trust')
  })

  it('Mac: «Confiar en la firma» sale en la lista de instalar, con su explicación, y entra en «Aceptar todo» (sin tocar permisos)', async () => {
    await start()
    const row = q('preflight-row-trust')!
    expect(row.textContent).toContain('Confiar en la firma de Lazunox')
    expect(row.textContent).toContain('macOS puede pedirte la contraseña')
    expect(row.textContent).toContain('Falta tu clic')
    expect(calls).not.toContain('preflight:trust')
    await act(async () => btn('Aceptar todo e instalar')!.click())
    await flush()
    await flush()
    expect(calls).toContain('preflight:trust')
    expect(calls).not.toContain('computer:requestPermissions')
  })

  it('cancelar el aviso de contraseña de macOS no es un error: la fila queda «Falta tu clic» y el recorrido sigue', async () => {
    trustResult = { ok: false, error: 'cancelled' }
    await start()
    await act(async () => btn('Aceptar todo e instalar')!.click())
    await flush()
    await flush()
    const row = q('preflight-row-trust')!
    expect(row.getAttribute('data-state')).toBe('pending')
    expect(row.textContent).toContain('Falta tu clic')
    expect(host.textContent).not.toContain('No pudimos confirmar el cambio')
    expect(btn('Más tarde')).toBeDefined()
  })

  it('si macOS rechaza el cambio: «No se pudo» con el motivo y «Reintentar» en su fila', async () => {
    trustResult = { ok: false, error: 'failed' }
    await start()
    await act(async () => btn('Aceptar todo e instalar')!.click())
    await flush()
    await flush()
    const row = q('preflight-row-trust')!
    expect(row.getAttribute('data-state')).toBe('failed')
    expect(row.textContent).toContain('No pudimos confirmar el cambio')
    expect(row.textContent).toContain('Reintentar')
  })

  it('Mac: con la firma rechazada no ofrece «Aceptar todo» ni solicita cambiar la regla', async () => {
    reportRun = async () => {
      const r = report()
      return {
        ...r,
        components: r.components.map((item) => (item.id === 'trust' ? { ...item, installable: false, reason: 'denied' } : item))
      }
    }
    await start()
    expect(q('preflight-row-trust')?.textContent).toContain('rechaza esta firma')
    expect(btn('Aceptar todo e instalar')).toBeUndefined()
    expect(q('preflight-row-trust')?.textContent).not.toContain('Falta tu clic')
    expect(calls).not.toContain('preflight:trust')
  })

  it('Windows: no hay pieza de firma', async () => {
    await start(false, 'win32')
    expect(q('preflight-row-trust')).toBeNull()
  })

  it('3) «Más tarde» en Mac pasa al paso de permisos (paso 3 de 4), con su aviso de «se activan a mano», y de ahí al asistente', async () => {
    await start()
    await act(async () => btn('Más tarde')!.click())
    await flush()
    expect(q('preflight-step')?.textContent).toContain('Paso 3 de 4')
    expect(q('preflight-row-perms')).not.toBeNull()
    expect(q('preflight-row-craft')).toBeNull()
    expect(q('preflight-perms-note')?.textContent).toContain('a mano')
    expect(q('preflight-row-perms')?.textContent).toContain('Falta tu clic')
    expect(q('wizard-step')).toBeNull()
    await act(async () => btn('Más tarde')!.click())
    await flush()
    expect(q('preflight-screen')).toBeNull()
    expect(q('wizard-step')?.textContent).toContain('Paso 4 de 4')
    expect(localStorage.getItem('lazunox.preflight.dismissed')).toContain('trust')
    expect(localStorage.getItem('lazunox.preflight.dismissed')).not.toContain('craft')
  })

  it('ofrece ayuda inmediata, solo inicia la reparación al pulsar y no vuelve a solicitar acceso por su cuenta', async () => {
    reportRun = async () => ({ ...report(), components: [c('engine'), permissionsComponent({ ...macStatus, helperOk: true })] })
    await start()
    await act(async () => btn('Continuar')!.click())
    await act(async () => btn('Los permisos no se activan')!.click())
    expect(host.textContent).toContain('firma anterior')
    expect(calls).not.toContain('computer:repairPermissions')
    await act(async () => btn('Reparar permisos…')!.click())
    await flush()
    expect(calls.filter((c) => c === 'computer:repairPermissions')).toHaveLength(1)
    expect(calls).not.toContain('computer:requestPermissions')
    expect(host.textContent).toContain('Se restablecieron')
    expect(btn('Reparar permisos…')).toBeUndefined()
    expect(btn('Dar permisos')).toBeDefined()
  })

  it('si la app discrepa sobre Accesibilidad, solo ofrece pedir Pantalla aunque cambie la discrepancia durante la espera', async () => {
    macStatus = { helperOk: true, accessibility: true, screenRecording: false, macClient: { accessibility: false, screenRecording: false } }
    reportRun = async () => ({ ...report(), components: [c('engine'), permissionsComponent(macStatus)] })
    await start()
    await act(async () => btn('Continuar')!.click())
    await act(async () => btn('Los permisos no se activan')!.click())
    expect(btn('Reparar permisos…')).toBeUndefined()
    expect(btn('Dar permisos')).toBeDefined()
    vi.useFakeTimers()
    try {
      await act(async () => btn('Dar permisos')!.click())
      const client = macStatus.macClient
      macStatus = { ...macStatus, macClient: undefined }
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PERMS_POLL_MS)
      })
      expect(btn('Reparar permisos…')).toBeDefined()
      macStatus = { ...macStatus, macClient: client }
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PERMS_POLL_MS)
      })
      expect(btn('Reparar permisos…')).toBeUndefined()
      expect(btn('Dar permisos')).toBeDefined()
      expect(calls).not.toContain('computer:repairPermissions')
    } finally {
      vi.useRealTimers()
    }
  })

  it('Mac actualiza Pantalla tras conceder Accesibilidad y solo pide el siguiente permiso con otro clic', async () => {
    reportRun = async () => ({
      ...report(),
      components: [
        c('engine'),
        c('perms', { ok: macStatus.accessibility && macStatus.screenRecording, reason: macStatus.accessibility ? 'screen' : 'both' })
      ]
    })
    await start()
    await act(async () => btn('Continuar')!.click())
    const count = (channel: string): number => calls.filter((v) => v === channel).length
    vi.useFakeTimers()
    try {
      await act(async () => btn('Dar permisos')!.click())
      expect(btn('Dar permisos')?.disabled).toBe(false)
      expect(count('computer:requestPermissions')).toBe(1)
      const before = count('preflight:run')
      macStatus.accessibility = true
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PERMS_POLL_MS * 2)
      })
      expect(count('preflight:run')).toBe(before)
      expect(q('preflight-row-perms')?.textContent).toContain('Grabación de pantalla')
      expect(q('preflight-row-perms')?.getAttribute('data-state')).toBe('pending')
      expect(btn('Dar permisos')?.disabled).toBe(false)
      expect(count('computer:requestPermissions')).toBe(1)
      const read = reportRun
      const previous = await read()
      let finish!: (r: PreflightReport) => void
      reportRun = () => new Promise((resolve) => (finish = resolve))
      await act(async () => btn('Dar permisos')!.click())
      expect(count('computer:requestPermissions')).toBe(2)
      await act(async () => {
        window.dispatchEvent(new Event('focus'))
      })
      const reads = count('computer:status')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PERMS_POLL_MS)
      })
      expect(count('computer:status')).toBe(reads + 1)
      macStatus.screenRecording = true
      reportRun = read
      await act(async () => {
        window.dispatchEvent(new Event('focus'))
      })
      expect(q('preflight-row-perms')?.getAttribute('data-state')).toBe('ready')
      await act(async () => finish(previous))
      expect(q('preflight-row-perms')?.getAttribute('data-state')).toBe('ready')
      expect(btn('Dar permisos')).toBeUndefined()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PERMS_POLL_MS * PERMS_POLL_TRIES)
      })
      expect(count('computer:status')).toBe(reads + 1)
      expect(count('computer:requestPermissions')).toBe(2)
      expect(calls).not.toContain('computer:reportPermsStall')
    } finally {
      vi.useRealTimers()
    }
  })

  it('confirma ambos permisos aunque otra revisión termine tarde o publique una muestra anterior', async () => {
    const initial = { ...report(), components: [c('engine'), c('perms', { ok: false, reason: 'both' })] }
    reportRun = async () => initial
    await start()
    await act(async () => btn('Continuar')!.click())
    vi.useFakeTimers()
    try {
      await act(async () => btn('Dar permisos')!.click())
      let finish!: (r: PreflightReport) => void
      reportRun = () => new Promise((resolve) => (finish = resolve))
      await act(async () => {
        window.dispatchEvent(new Event('focus'))
      })
      macStatus = { accessibility: true, screenRecording: true }
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PERMS_POLL_MS)
      })
      const state = () => q('preflight-row-perms')?.getAttribute('data-state')
      expect(state()).toBe('ready')
      await act(async () => finish(initial))
      await act(async () => updateReport?.(initial))
      expect(state()).toBe('ready')
      expect(btn('Dar permisos')).toBeUndefined()
      // Una nueva comprobación sí debe reflejar permisos revocados.
      reportRun = async () => ({ ...initial, at: 2 })
      await act(async () => btn('Revisar de nuevo')!.click())
      expect(state()).toBe('pending')
      expect(calls.filter((c) => c === 'computer:requestPermissions')).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('reintenta una sola lectura si al arrancar aún no respondía el ayudante', async () => {
    reportRun = async () => ({ ...report(), components: [c('engine'), c('perms', { ok: false, reason: 'unknown' })] })
    await start()
    macStatus = { accessibility: true, screenRecording: true }
    vi.useFakeTimers()
    try {
      await act(async () => btn('Continuar')!.click())
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6000)
      })
      expect(q('preflight-row-perms')?.getAttribute('data-state')).toBe('ready')
      expect(calls.filter((key) => key === 'computer:status')).toHaveLength(1)
      expect(calls).not.toContain('computer:requestPermissions')
    } finally {
      vi.useRealTimers()
    }
  })

  it('integra el diagnóstico de permisos tardío de la revisión actual y descarta los anteriores', async () => {
    const initial = { ...report(), at: 2, components: [c('engine'), c('perms', { ok: false, reason: 'unknown' })] }
    reportRun = async () => initial
    await start()
    await act(async () => btn('Continuar')!.click())
    expect(btn('Dar permisos')).toBeUndefined()
    const granted = { ...initial, components: [c('engine'), c('perms')] }
    await act(async () => updateReport?.({ ...granted, at: 1 }))
    expect(q('preflight-row-perms')?.getAttribute('data-state')).toBe('pending')
    await act(async () => updateReport?.(granted))
    expect(q('preflight-row-perms')?.getAttribute('data-state')).toBe('ready')
    expect(calls).not.toContain('computer:requestPermissions')
  })

  it('Windows: muestra ArtCraft y el entorno de Overdrive, instala solo y permite continuar al asistente', async () => {
    await start(false, 'win32')
    expect(q('preflight-screen')).not.toBeNull()
    expect(q('preflight-row-craft')).not.toBeNull()
    expect(q('preflight-row-sandbox')).not.toBeNull()
    expect(q('wizard-step')).toBeNull()
    expect(calls).toContain('craft:install')
    expect(calls).toContain('tasks:sandbox:setup')
    expect(runtimesInstall).toHaveBeenCalledTimes(1)
  })
})

describe('quien ya terminó el asistente', () => {
  it('no ve la bienvenida y, tras «Más tarde» en un arranque anterior, la lista no vuelve sola', async () => {
    localStorage.setItem('lazunox.preflight.dismissed', JSON.stringify({ version: '1.8.9', ids: ['craft', 'runtimes', 'trust', 'perms'] }))
    allReady = true
    await mount(true)
    expect(q('welcome')).toBeNull()
    expect(q('preflight-screen')).toBeNull()
  })

  it('Ajustes › «Instalar o activar piezas» vuelve a abrir la lista aunque se haya dejado para más tarde, con el mismo botón, sin numerar pasos', async () => {
    localStorage.setItem('lazunox.preflight.dismissed', JSON.stringify({ version: '1.8.9', ids: ['craft', 'runtimes', 'trust', 'perms'] }))
    await mount(true)
    await act(async () => openPreflight())
    await flush()
    expect(q('preflight-screen')).not.toBeNull()
    expect(q('preflight-step')).toBeNull()
    // Mismo recorrido: primero instalar, luego (en Mac) permisos; cada «Más tarde» avanza y el último cierra.
    await act(async () => btn('Más tarde')!.click())
    await flush()
    expect(q('preflight-row-perms')).not.toBeNull()
    await act(async () => btn('Más tarde')!.click())
    await flush()
    expect(q('preflight-screen')).toBeNull()
  })
})

describe('instalación automática en segundo plano', () => {
  it('tras actualizar, las piezas faltantes abren la pantalla e instalan solas aunque se hayan descartado antes', async () => {
    localStorage.setItem('lazunox.preflight.dismissed', JSON.stringify({ version: '1.8.8', ids: ['craft', 'runtimes', 'sandbox'] }))
    await mount(true, 'win32')
    expect(q('preflight-screen')).not.toBeNull()
    expect(q('pick-craft')).toBeNull()
    expect(calls).toContain('craft:install')
    expect(calls).toContain('tasks:sandbox:setup')
    expect(runtimesInstall).toHaveBeenCalledTimes(1)
    expect(host.textContent).not.toContain('Aceptar todo e instalar')
  })

  it('sin internet no descarga nada y deja un aviso discreto; al volver la conexión, instala', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
    await mount(true, 'win32')
    expect(calls).not.toContain('craft:install')
    expect(q('autoinstall-pill')?.getAttribute('data-phase')).toBe('offline')
    expect(q('autoinstall-pill')?.textContent).toContain('Sin internet')
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
    await act(async () => window.dispatchEvent(new Event('online')))
    await flush()
    await flush()
    expect(calls).toContain('craft:install')
  })

  it.each(['darwin', 'win32'] as const)(
    '%s: falla una descarga, el aviso sigue sin red y al reconectar termina solo lo pendiente',
    async (os) => {
      craftRun = async () => {
        Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
        return { ok: false, error: 'offline' }
      }
      await mount(true, os)
      await flush()
      await flush()
      expect(calls.filter((channel) => channel === 'craft:install')).toHaveLength(1)
      expect(q('autoinstall-pill')?.getAttribute('data-phase')).toBe('offline')
      expect(runtimesInstall).toHaveBeenCalledTimes(1)
      // La revisión posterior al fallo y otra revisión manual no deben borrar el aviso ni descargar sin conexión.
      await act(async () => openPreflight())
      await flush()
      expect(q('autoinstall-pill')?.textContent).toContain('Sin internet')
      expect(calls.filter((channel) => channel === 'craft:install')).toHaveLength(1)

      let finish!: (result: typeof craftResult) => void
      craftRun = () => new Promise((resolve) => (finish = resolve))
      Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
      await act(async () => window.dispatchEvent(new Event('online')))
      await flush()
      expect(calls.filter((channel) => channel === 'craft:install')).toHaveLength(2)
      expect(q('autoinstall-pill')?.getAttribute('data-phase')).toBe('running')
      expect(runtimesInstall).toHaveBeenCalledTimes(1)
      if (os === 'win32') expect(calls.filter((channel) => channel === 'tasks:sandbox:setup')).toHaveLength(1)

      await act(async () => finish({ ok: true }))
      await flush()
      expect(q('autoinstall-pill')).toBeNull()
      expect(calls.filter((channel) => channel === 'craft:install')).toHaveLength(2)
    }
  )

  it('sin espacio suficiente (regla del disco) no instala nada y avisa con «Reintentar»', async () => {
    freeBytes = 100e6
    await mount(true, 'win32')
    expect(calls).not.toContain('craft:install')
    expect(runtimesInstall).not.toHaveBeenCalled()
    const pill = q('autoinstall-pill')!
    expect(pill.getAttribute('data-phase')).toBe('nodisk')
    expect(pill.textContent).toContain('No hay espacio suficiente')
    freeBytes = 50e9
    await act(async () => btn('Reintentar')!.click())
    await flush()
    await flush()
    expect(calls).toContain('craft:install')
  })

  it('si falla de verdad (p. ej. la comprobación de integridad) dice el motivo y ofrece «Reintentar», sin bloquear la app', async () => {
    craftResult = { ok: false, error: 'hash' }
    await mount(true, 'win32')
    await flush()
    const pill = q('autoinstall-pill')!
    expect(pill.getAttribute('data-phase')).toBe('failed')
    expect(btn('Reintentar')).toBeDefined()
    expect(q('preflight-screen')).not.toBeNull()
    expect(q('preflight-row-craft')?.getAttribute('data-state')).toBe('failed')
    expect(q('preflight-row-craft')?.textContent).toContain('Reintentar')
    craftResult = { ok: true }
    const before = calls.filter((x) => x === 'craft:install').length
    await act(async () => btn('Reintentar')!.click())
    await flush()
    await flush()
    expect(calls.filter((x) => x === 'craft:install').length).toBe(before + 1)
    expect(runtimesInstall).toHaveBeenCalledTimes(1)
    expect(calls.filter((x) => x === 'tasks:sandbox:setup')).toHaveLength(1)
  })

  it('Ajustes › «Instalar o activar piezas» sigue mostrando todo con sus casillas (recomendado marcado, Node.js y uv desmarcado)', async () => {
    await mount(true)
    await act(async () => openPreflight())
    await flush()
    expect(q('preflight-row-craft')).not.toBeNull()
    await act(async () => btn('Elegir qué instalar')!.click())
    expect((q('pick-craft') as HTMLInputElement).checked).toBe(true)
    expect((q('pick-runtimes') as HTMLInputElement).checked).toBe(false)
    expect(btn('Instalar lo marcado')).toBeDefined()
  })
})

describe('V30: preparación visible y no bloqueante', () => {
  it.each(['darwin', 'win32'] as const)('%s: ArtCraft dice Listo en cuanto termina, mientras Node y uv siguen', async (os) => {
    let finishCraft!: (result: typeof craftResult) => void
    let finishRuntimes!: (result: { ok: boolean }) => void
    craftRun = () => new Promise((resolve) => (finishCraft = resolve))
    runtimesInstall.mockImplementationOnce(() => new Promise((resolve) => (finishRuntimes = resolve)))
    await mount(false, os)
    await act(async () => btn('Empezar')!.click())
    await flush()
    try {
      expect(q('preflight-row-craft')?.getAttribute('data-state')).toBe('downloading')
      expect(q('preflight-row-runtimes')?.getAttribute('data-state')).toBe('pending')
      await act(async () => finishCraft({ ok: true }))
      await flush()
      expect(q('preflight-row-craft')?.getAttribute('data-state')).toBe('ready')
      expect(q('preflight-row-craft')?.textContent).toContain('Listo')
      expect(q('preflight-row-craft')?.textContent).not.toContain('Pendiente')
      expect(q('preflight-row-runtimes')?.getAttribute('data-state')).toBe('downloading')
      expect(btn('Continuar mientras termina')?.disabled).toBe(false)
      // El informe inicial sigue atrasado: no hace falta otra revisión para mostrar el éxito.
      expect(calls.filter((channel) => channel === 'preflight:run')).toHaveLength(1)
    } finally {
      await act(async () => {
        finishCraft({ ok: true })
        finishRuntimes({ ok: true })
      })
      await flush()
    }
  })

  it('Windows: avance de cada pieza y continuar mientras termina; el final no vuelve a abrir la pantalla', async () => {
    let finish!: (result: typeof craftResult) => void
    craftRun = () => new Promise((resolve) => (finish = resolve))
    await mount(false, 'win32')
    await act(async () => btn('Empezar')!.click())
    await flush()
    expect(q('preflight-screen')).not.toBeNull()
    expect(q('preflight-row-craft')?.getAttribute('data-state')).toBe('downloading')
    expect(q('preflight-row-craft')?.textContent).toContain('37 %')
    expect(q('preflight-row-sandbox')?.textContent).toContain('Overdrive')
    expect(q('preflight-progress')).not.toBeNull()
    expect(btn('Continuar mientras termina')?.disabled).toBe(false)
    await act(async () => btn('Continuar mientras termina')!.click())
    expect(q('preflight-screen')).toBeNull()
    expect(q('wizard-step')).not.toBeNull()
    expect(q('autoinstall-pill')?.getAttribute('data-phase')).toBe('running')
    await act(async () => finish({ ok: true }))
    await flush()
    expect(calls.filter((c) => c === 'craft:install')).toHaveLength(1)
    expect(calls.filter((c) => c === 'tasks:sandbox:setup')).toHaveLength(1)
    expect(q('preflight-screen')).toBeNull()
  })

  it('segunda apertura con todo listo: pasa directo sin instalar', async () => {
    allReady = true
    await mount(true, 'win32')
    expect(q('preflight-screen')).toBeNull()
    expect(q('wizard-step')).not.toBeNull()
    expect(calls).not.toContain('craft:install')
    expect(calls).not.toContain('tasks:sandbox:setup')
    expect(runtimesInstall).not.toHaveBeenCalled()
  })

  it('primer recorrido con todo listo: muestra la revisión y permite continuar', async () => {
    allReady = true
    await mount(false, 'win32')
    await act(async () => btn('Empezar')!.click())
    await flush()
    expect(q('preflight-screen')).not.toBeNull()
    expect(btn('Continuar')).toBeDefined()
  })

  it('arranque posterior: conserva los 3,5 s y ofrece la preparación si el informe tardío trae piezas faltantes', async () => {
    platform = 'win32'
    ;(window as unknown as { api: unknown }).api = { platform, capsFlags: { tasksWin: true } }
    useSettings.setState({ loaded: true, settings: { ...DEFAULT_SETTINGS, onboarded: true } })
    vi.useFakeTimers()
    try {
      reportRun = () => new Promise((resolve) => setTimeout(() => resolve(report()), 6000))
      await act(async () => root.render(createElement(FirstRunGate)))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3500)
      })
      expect(q('preflight-checking')).toBeNull()
      expect(q('wizard-step')).not.toBeNull()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2500)
      })
      expect(q('preflight-row-craft')).not.toBeNull()
      expect(q('preflight-row-sandbox')).not.toBeNull()
      expect(calls).toContain('tasks:sandbox:setup')
    } finally {
      vi.useRealTimers()
    }
  })

  it('primera revisión lenta de Windows: espera el recorrido antes de anunciarlo, sin descargar en la bienvenida', async () => {
    platform = 'win32'
    useSettings.setState({ loaded: true, settings: { ...DEFAULT_SETTINGS, onboarded: false } })
    vi.useFakeTimers()
    try {
      reportRun = () => new Promise((resolve) => setTimeout(() => resolve(report()), 6000))
      await act(async () => root.render(createElement(FirstRunGate)))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3500)
      })
      expect(q('preflight-checking')).not.toBeNull()
      expect(q('wizard-step')).toBeNull()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2500)
      })
      expect(q('welcome-step')?.textContent).toBe('Paso 1 de 3')
      expect(calls).not.toContain('craft:install')
      await act(async () => btn('Empezar')!.click())
      expect(q('preflight-step')?.textContent).toContain('Paso 2 de 3')
      expect(q('preflight-row-sandbox')).not.toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['darwin', 'win32'] as const)('%s sin permisos pendientes: solo tres pasos, sin anunciarlos en la bienvenida', async (os) => {
    allReady = true
    await mount(false, os)
    expect(q('welcome-step')?.textContent).toBe('Paso 1 de 3')
    expect(q('welcome')?.textContent).not.toMatch(/permisos|Mac/)
    await act(async () => btn('Empezar')!.click())
    expect(q('preflight-step')?.textContent).toContain('Paso 2 de 3')
    await act(async () => btn('Continuar')!.click())
    expect(q('wizard-step')?.textContent).toContain('Paso 3 de 3')
    expect(q('preflight-screen')).toBeNull()
  })

  it('Mac con solo permisos pendientes: conserva preparar como paso 2 y no cambia el total al concederlos', async () => {
    reportRun = async () => ({ ...report(), components: [c('engine'), c('perms', { ok: false })] })
    await mount(false)
    expect(q('welcome-step')?.textContent).toBe('Paso 1 de 4')
    await act(async () => btn('Empezar')!.click())
    expect(q('preflight-step')?.textContent).toContain('Paso 2 de 4')
    await act(async () => btn('Continuar')!.click())
    expect(q('preflight-step')?.textContent).toContain('Paso 3 de 4')
    reportRun = async () => ({ ...report(), components: [c('engine'), c('perms')] })
    await act(async () => btn('Revisar de nuevo')!.click())
    expect(q('preflight-step')?.textContent).toContain('Paso 3 de 4')
    await act(async () => btn('Continuar')!.click())
    expect(q('wizard-step')?.textContent).toContain('Paso 4 de 4')
  })

  it('Mac: conceder permisos mientras prepara no elimina el paso anunciado; fallar al revisar tampoco lo salta', async () => {
    await mount(false)
    await act(async () => btn('Empezar')!.click())
    allReady = true
    await act(async () => btn('Revisar de nuevo')!.click())
    expect(q('preflight-step')?.textContent).toContain('Paso 2 de 4')
    await act(async () => btn('Continuar')!.click())
    expect(q('preflight-step')?.textContent).toContain('Paso 3 de 4')
    expect(q('preflight-row-perms')?.getAttribute('data-state')).toBe('ready')
    reportRun = async () => {
      throw new Error('revisión no disponible')
    }
    await act(async () => btn('Revisar de nuevo')!.click())
    expect(q('preflight-step')?.textContent).toContain('Paso 3 de 4')
    await act(async () => btn('Continuar')!.click())
    expect(q('wizard-step')?.textContent).toContain('Paso 4 de 4')
  })

  it('sin revisión: cuenta solo bienvenida y conexión, y un informe tardío no retrocede desde conectar', async () => {
    platform = 'darwin'
    useSettings.setState({ loaded: true, settings: { ...DEFAULT_SETTINGS, onboarded: false } })
    let resolve!: (r: PreflightReport) => void
    reportRun = () =>
      new Promise((done) => {
        resolve = done
      })
    vi.useFakeTimers()
    try {
      await act(async () => root.render(createElement(FirstRunGate)))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000)
      })
      expect(q('welcome-step')?.textContent).toBe('Paso 1 de 2')
      expect(q('welcome')?.textContent).not.toMatch(/instalar|permisos/)
      await act(async () => btn('Empezar')!.click())
      expect(q('wizard-step')?.textContent).toContain('Paso 2 de 2')
      await act(async () => resolve(report()))
      expect(q('wizard-step')?.textContent).toContain('Paso 2 de 2')
      expect(q('preflight-screen')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('antes de cargar los ajustes', () => {
  it('cubre la pantalla (nada de inicio detrás) y no revisa todavía', async () => {
    ;(window as unknown as { api: unknown }).api = { platform: 'darwin', capsFlags: {} }
    useSettings.setState({ loaded: false })
    await act(async () => {
      root.render(createElement(FirstRunGate))
    })
    expect(q('firstrun-loading')?.className).toContain('fixed inset-0')
    expect(calls).not.toContain('preflight:run')
  })
})

describe('V32: WSL en preparación', () => {
  it('UAC rechazado: deja reintentar y continuar; no crea la distro', async () => {
    wslResult = { ok: false, error: 'wsl-uac' }
    await mount(false, 'win32')
    await act(async () => btn('Empezar')!.click())
    await flush()
    expect(q('preflight-row-sandbox')?.textContent).toContain('No se concedió permiso')
    expect(calls).not.toContain('tasks:sandbox:setup')
    expect(btn('Reintentar')).toBeDefined()
    await act(async () => btn('Más tarde')!.click())
    expect(q('wizard-step')).not.toBeNull()
  })
  it('reinicio: ofrece Reiniciar ahora y Más tarde, sin crear la distro antes del reinicio', async () => {
    wslResult = { ok: false, error: 'wsl-restart' }
    await mount(false, 'win32')
    await act(async () => btn('Empezar')!.click())
    await flush()
    expect(btn('Reiniciar ahora')).toBeDefined()
    expect(btn('Más tarde')).toBeDefined()
    expect(calls).not.toContain('tasks:sandbox:setup')
    await act(async () => btn('Reiniciar ahora')!.click())
    expect(calls).toContain('preflight:wsl:restart')
  })
  it('un informe WSL tardío actualiza sin volver a abrir la preparación tras continuar', async () => {
    allReady = true
    await mount(false, 'win32')
    await act(async () => btn('Empezar')!.click())
    await flush()
    await act(async () => btn('Continuar')!.click())
    expect(q('wizard-step')).not.toBeNull()
    await act(async () => updateReport?.(report()))
    await flush()
    expect(q('preflight-screen')).toBeNull()
    expect(q('wizard-step')).not.toBeNull()
  })
})

it('V32: Reintentar tras rechazar UAC instala solo el entorno pendiente', async () => {
  wslResult = { ok: false, error: 'wsl-uac' }
  await mount(false, 'win32')
  await act(async () => btn('Empezar')!.click())
  await flush()
  expect(calls.filter((c) => c === 'preflight:wsl')).toHaveLength(1)
  wslResult = { ok: true }
  await act(async () => btn('Reintentar')!.click())
  await flush()
  await flush()
  expect(calls.filter((c) => c === 'preflight:wsl')).toHaveLength(2)
  expect(calls.filter((c) => c === 'tasks:sandbox:setup')).toHaveLength(1)
  expect(calls.filter((c) => c === 'craft:install')).toHaveLength(1)
})

describe('V36: WSL automático después de actualizar', () => {
  const settleWsl = async (): Promise<void> => {
    // Espera al fotograma y la tarea del aviso aun cuando el equipo tarde más de 30 ms en pintar.
    await act(afterWslNoticePaint)
  }
  let version: string
  let sandbox: PreflightComponent
  const reopen = async (): Promise<void> => {
    await act(async () => root.unmount())
    resetAutoInstall()
    root = createRoot(host)
    await mount(true, 'win32')
    await settleWsl()
  }
  beforeEach(() => {
    version = '1.8.36'
    sandbox = c('sandbox', { ok: false, reason: 'needsWsl' })
    reportRun = async () => ({ ...report(), appVersion: version, components: [c('storage'), c('engine'), sandbox] })
  })

  it.each([
    ['needsWsl', undefined],
    ['needsWsl2', 'old-wsl'],
    ['needsWsl2', 'kernel']
  ])('versión nueva con %s/%s: instala sola y muestra el aviso antes del IPC UAC', async (reason, detail) => {
    sandbox = { ...sandbox, reason, detail }
    wslRun = async () => {
      expect(q('preflight-screen')).not.toBeNull()
      expect(q('preflight-wsl-notice')?.textContent).toBe('Lazunox va a instalar WSL para Overdrive. Windows te pedirá permiso')
      expect(host.querySelector('input[type="checkbox"]')).toBeNull()
      return { ok: true }
    }
    await mount(true, 'win32')
    await settleWsl()
    expect(calls.filter((x) => x === 'preflight:wsl')).toHaveLength(1)
    expect(calls.filter((x) => x === 'tasks:sandbox:setup')).toHaveLength(1)
  })

  it.each(['wsl-uac', 'wsl-install'])('%s: continuar, reabrir sin repetir y volver a intentar en la versión siguiente', async (error) => {
    wslResult = { ok: false, error }
    await mount(true, 'win32')
    await settleWsl()
    expect(calls.filter((x) => x === 'preflight:wsl')).toHaveLength(1)
    expect(calls).not.toContain('tasks:sandbox:setup')
    const leave = btn('Más tarde') ?? btn('Continuar de todos modos')
    expect(leave).toBeDefined()
    await act(async () => leave!.click())
    expect(q('wizard-step')).not.toBeNull()
    await reopen()
    expect(calls.filter((x) => x === 'preflight:wsl')).toHaveLength(1)
    expect(btn('Reintentar')).toBeDefined()
    version = '1.8.37'
    await reopen()
    expect(calls.filter((x) => x === 'preflight:wsl')).toHaveLength(2)
  })

  it('misma versión: el botón Reintentar permite otro UAC tras reabrir', async () => {
    wslResult = { ok: false, error: 'wsl-uac' }
    await mount(true, 'win32')
    await settleWsl()
    await reopen()
    wslResult = { ok: true }
    await act(async () => btn('Reintentar')!.click())
    await settleWsl()
    expect(calls.filter((x) => x === 'preflight:wsl')).toHaveLength(2)
    expect(calls.filter((x) => x === 'tasks:sandbox:setup')).toHaveLength(1)
  })

  it('WSL y entorno listos: entrada directa, sin instalar ni UAC', async () => {
    sandbox = c('sandbox')
    await mount(true, 'win32')
    expect(q('preflight-screen')).toBeNull()
    expect(calls).not.toContain('preflight:wsl')
    expect(calls).not.toContain('tasks:sandbox:setup')
  })

  it.each([
    ['needsWsl', 'restart'],
    ['needsWsl', 'org'],
    ['needsVirtualization', undefined],
    ['policyDisabled', undefined]
  ])('%s/%s: solo aviso, sin UAC aunque cambie la versión', async (reason, detail) => {
    sandbox = { ...sandbox, reason, detail, installable: false }
    await mount(true, 'win32')
    version = '1.8.37'
    await reopen()
    expect(calls).not.toContain('preflight:wsl')
    expect(calls).not.toContain('tasks:sandbox:setup')
    if (detail === 'restart') expect(btn('Reiniciar ahora')).toBeDefined()
  })

  it('WSL ausente llega tarde: abre preparación y avisa antes de instalar', async () => {
    reportRun = async () => ({ ...report(), appVersion: version, components: [c('storage'), c('engine')] })
    await mount(true, 'win32')
    expect(q('preflight-screen')).toBeNull()
    await act(async () => updateReport?.({ ...report(), appVersion: version, components: [c('storage'), c('engine'), sandbox] }))
    await settleWsl()
    expect(calls.filter((x) => x === 'preflight:wsl')).toHaveLength(1)
  })

  it('primer uso: WSL también se instala solo después de la bienvenida', async () => {
    await mount(false, 'win32')
    expect(calls).not.toContain('preflight:wsl')
    await act(async () => btn('Empezar')!.click())
    await settleWsl()
    expect(calls.filter((x) => x === 'preflight:wsl')).toHaveLength(1)
    expect(calls).toContain('tasks:sandbox:setup')
  })

  it('Mac: no intenta WSL aunque un informe incluya ese pendiente', async () => {
    await mount(true, 'darwin')
    expect(calls).not.toContain('preflight:wsl')
    expect(q('preflight-wsl-notice')).toBeNull()
  })
})

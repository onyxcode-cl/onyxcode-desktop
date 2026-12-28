// @vitest-environment jsdom
import '../../../../../test/jsdom-first'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpencodeInfo } from '@shared/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const T = vi.hoisted(() => ({ calls: [] as string[], info: null as unknown, afterRestart: null as unknown, switched: null as unknown }))
vi.mock('../../../lib/api', () => {
  const call = async (channel: string): Promise<unknown> => {
    T.calls.push(channel)
    if (channel === 'app:opencodeInfo') return T.info
    if (channel === 'app:useBundledEngine') return T.switched
    if (channel === 'opencode:restart') {
      T.info = T.afterRestart
      return { baseUrl: 'http://x', authorization: 'a' }
    }
    return undefined
  }
  return { api: { invoke: async (c: string) => ({ ok: true, data: await call(c) }), on: () => () => undefined, send: vi.fn() }, call }
})

import { EngineRow } from './EngineRow'
import { useServer } from '../../../stores/server'
import { useSessions } from '../../../stores/sessions'

const chosen: OpencodeInfo = {
  found: true,
  path: '/x/opencode',
  source: 'settings',
  version: '1.19.0',
  sdkVersion: '1.19.0',
  compatible: true,
  bundledAvailable: true
}
const included: OpencodeInfo = { ...chosen, path: '/app/opencode', source: 'bundled' }

let host: HTMLDivElement
let root: Root
const flush = async (): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
}
const mount = async (info: OpencodeInfo): Promise<void> => {
  T.info = info
  act(() => root.render(createElement(EngineRow)))
  await flush()
}
const buttons = (): (string | null)[] => [...host.querySelectorAll('button')].map((b) => b.textContent)
const click = async (label: string): Promise<void> => {
  const b = [...host.querySelectorAll('button')].find((x) => x.textContent === label)
  if (!b) throw new Error(`sin botón «${label}»: ${host.textContent}`)
  act(() => b.click())
  await flush()
}

beforeEach(() => {
  T.calls.length = 0
  T.afterRestart = included
  T.switched = { status: 'ok', info: included }
  useServer.setState({ status: { state: 'ready', restarts: 0 }, error: null })
  useSessions.setState({ status: {} })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('Ajustes > Acerca de > Motor', () => {
  it('ruta elegida con la misma versión que el incluido: dice de dónde sale, su ruta y ofrece volver', async () => {
    await mount(chosen)
    expect(host.textContent).toContain('Motor externo 1.19.0 (ruta elegida)')
    expect(host.textContent).toContain('/x/opencode')
    expect(buttons()).toEqual(['Usar el motor incluido'])
    await click('Usar el motor incluido')
    expect(T.calls.indexOf('app:useBundledEngine')).toBeLessThan(T.calls.indexOf('opencode:restart'))
    expect(host.textContent).toContain('Lazunox Motor 1.19.0 (incluido)')
    expect(host.querySelector('[role="status"]')!.textContent).toBe('Listo, ahora usas el motor incluido.')
    expect(host.textContent).not.toContain('/x/opencode')
    // El botón pulsado ya no está: el foco se queda en la fila, no se pierde.
    expect(document.activeElement?.textContent).toBe('Lazunox Motor 1.19.0 (incluido)')
    expect(buttons()).toEqual([])
  })

  it('motor incluido: sin ruta, sin aviso y sin botón', async () => {
    await mount(included)
    expect(host.textContent).toBe('MotorLazunox Motor 1.19.0 (incluido)')
    expect(buttons()).toEqual([])
  })

  it('fijado por el entorno: lo explica y no ofrece un botón que no serviría, sea cual sea la versión', async () => {
    for (const over of [{ version: '1.19.0' }, { version: '1.20.0', compatible: false }, { version: null, compatible: false }]) {
      await mount({ ...chosen, source: 'env', ...over })
      expect(host.textContent).toContain('(fijado fuera de la app)')
      expect(host.textContent).toContain('no se puede cambiar desde aquí')
      expect(host.textContent).not.toContain('puedes volver al motor incluido')
      expect(host.textContent!.includes('La versión 1.20.0 no es la probada')).toBe(over.version === '1.20.0')
      expect(buttons()).toEqual([])
      act(() => root.unmount())
      root = createRoot(host)
    }
  })

  it('sin motor incluido (desarrollo): informa del origen, sin botón', async () => {
    await mount({ ...chosen, source: 'cli', bundledAvailable: false })
    expect(host.textContent).toContain('Motor externo 1.19.0 (tu CLI)')
    expect(buttons()).toEqual([])
  })

  it('con trabajo en marcha pide confirmar; «Cancelar» no toca nada', async () => {
    useSessions.setState({ status: { s1: 'busy' } })
    await mount(chosen)
    await click('Usar el motor incluido')
    expect(host.textContent).toContain('Hay trabajo en marcha')
    expect(document.activeElement?.textContent).toBe('Cancelar')
    await click('Cancelar')
    expect(T.calls).not.toContain('app:useBundledEngine')
    await click('Usar el motor incluido')
    await click('Cambiar y reiniciar')
    expect(host.textContent).toContain('(incluido)')
  })

  it('si tras reiniciar sigue el de fuera no dice «listo» y deja reintentar', async () => {
    T.afterRestart = chosen
    await mount(chosen)
    await click('Usar el motor incluido')
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.textContent).not.toContain('Listo')
    expect(buttons()).toEqual(['Usar el motor incluido'])
  })
})

import { describe, expect, it, vi } from 'vitest'
import { permsStage, type MacPermissionState } from '@shared/mac-permissions'
import { waitForMacPerms, PERMS_POLL_TRIES, type PermsWaitDeps } from './perms-wait'

function deps(seq: Array<MacPermissionState | null>): PermsWaitDeps & { stages: string[] } {
  let i = 0
  const stages: string[] = []
  return {
    stages,
    status: vi.fn(async () => seq[Math.min(i++, seq.length - 1)]),
    report: vi.fn(async () => undefined),
    sleep: vi.fn(async () => undefined),
    alive: () => true,
    onSample: (s) => stages.push(permsStage(s))
  }
}

describe('waitForMacPerms', () => {
  it('termina en ready sin pedir nada más si ambos se conceden', async () => {
    const d = deps([
      { accessibility: false, screenRecording: false },
      { accessibility: true, screenRecording: true }
    ])
    expect(await waitForMacPerms(d)).toBe('ready')
    expect(d.stages).toEqual(['pending', 'ready'])
    expect(d.report).not.toHaveBeenCalled()
  })

  it('al conceder Accesibilidad avisa de inmediato y sigue observando Pantalla', async () => {
    const d = deps([
      { accessibility: false, screenRecording: false },
      { accessibility: true, screenRecording: false },
      { accessibility: true, screenRecording: false },
      { accessibility: true, screenRecording: true }
    ])
    expect(await waitForMacPerms(d)).toBe('ready')
    expect(d.stages).toEqual(['pending', 'screen', 'screen', 'ready'])
    expect(d.status).toHaveBeenCalledTimes(4)
  })

  it('tras agotar la espera reporta y devuelve timeout', async () => {
    const d = deps([{ accessibility: true, screenRecording: false }])
    expect(await waitForMacPerms(d)).toBe('timeout')
    expect(d.status).toHaveBeenCalledTimes(PERMS_POLL_TRIES)
    expect(d.report).toHaveBeenCalledTimes(1)
  })

  it('descarta la lectura en curso si se abandona la pantalla o se inicia otro intento', async () => {
    const d = deps([{ accessibility: true, screenRecording: false }])
    const result = waitForMacPerms(d)
    d.alive = () => false
    expect(await result).toBe('timeout')
    expect(d.stages).toEqual([])
    expect(d.sleep).not.toHaveBeenCalled()
    expect(d.report).not.toHaveBeenCalled()
  })

  it('una caída del ayudante no simula una revocación', async () => {
    const d = deps([
      { accessibility: true, screenRecording: false },
      { accessibility: false, screenRecording: false, helperOk: false },
      { accessibility: true, screenRecording: true }
    ])
    expect(await waitForMacPerms(d)).toBe('ready')
    expect(d.stages).toEqual(['screen', 'ready'])
  })

  it('si no se puede confirmar el permiso no se reporta un bloqueo', async () => {
    const d = deps([null])
    vi.mocked(d.status).mockRejectedValueOnce(new Error('IPC'))
    expect(await waitForMacPerms(d)).toBe('unknown')
    expect(d.stages).toEqual([])
    expect(d.report).not.toHaveBeenCalled()
  })

  it('un estado nulo (fallo de IPC) no rompe la espera', async () => {
    const d = deps([null, { accessibility: true, screenRecording: true }])
    expect(await waitForMacPerms(d)).toBe('ready')
  })
})

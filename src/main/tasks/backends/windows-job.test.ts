import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { spawnWindowsJob } from './windows-job'

const spawn = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ spawn }))
vi.mock('../../process/child-env', () => ({ minimalEnv: () => ({ VARIABLE: 'slim' }) }))

describe('supervisor incluido de tareas nativas', () => {
  it('arranca en un Job oculto con canal privado, sin heredar el entorno completo', () => {
    const stdin = new EventEmitter()
    const child = { pid: 88, stdin }
    spawn.mockReturnValueOnce(child)
    const args = ['serve', '--port', '1111']
    expect(spawnWindowsJob('/paquete', args, '/proyecto', {})).toBe(child)
    expect(spawn).toHaveBeenCalledWith(join('/paquete', 'opencode', 'lzx-engine-host.exe'), args, {
      cwd: '/proyecto',
      env: { VARIABLE: 'slim' },
      windowsHide: true,
      detached: false,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    expect(() => stdin.emit('error', new Error('EPIPE'))).not.toThrow()
  })
  it('rechaza el fallo de arranque sin quedar esperando un exit que nunca llegará', () => {
    const child = new EventEmitter()
    spawn.mockReturnValueOnce(child)
    expect(() => spawnWindowsJob('/paquete', ['serve'], '/proyecto', {})).toThrow('supervisor')
    expect(() => child.emit('error', new Error('ENOENT'))).not.toThrow()
  })
})

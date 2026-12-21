import { describe, expect, it, vi } from 'vitest'
import { handoffLegacyUpdate } from './legacy-console-win'

const data = 'C:\\Perfil\\Lazunox'
const version = '1.9.1'
const exe = 'C:\\Programs\\Lazunox\\Lazunox.exe'
const ctx = () => ({
  exe,
  args: [] as string[],
  env: { SystemRoot: 'C:\\Windows', PATH: 'C:\\Windows\\System32;C:\\Windows' } as NodeJS.ProcessEnv,
  exists: () => false,
  list: (dir: string) => (dir === data + '\\update\\run' ? ['swap-1.9.1-abcdef123456.ps1'] : ['.Lazunox.bak-1.9.0']),
  launch: vi.fn((): { status: number | null } => ({ status: 0 }))
})

describe('entrega del arranque desde el actualizador antiguo de Windows', () => {
  it('solo ejecuta la propia app, separada de la consola y una única vez', () => {
    const c = ctx()
    c.args = ['--user-data-dir=' + data]
    expect(handoffLegacyUpdate(data, version, c)).toBe(true)
    const env = { ...c.env, ELECTRON_NO_ATTACH_CONSOLE: '1' }
    expect(c.launch).toHaveBeenCalledWith(
      'C:\\Programs\\Lazunox\\resources\\python-bin\\win-x64\\python\\pythonw.exe',
      [
        '-I',
        '-S',
        '-B',
        '-c',
        expect.stringContaining('close_fds=True,creationflags=s.DETACHED_PROCESS|s.CREATE_NEW_PROCESS_GROUP'),
        exe,
        ...c.args
      ],
      { cwd: 'C:\\Programs\\Lazunox', windowsHide: true, timeout: 5000, stdio: 'ignore', env }
    )
    expect(handoffLegacyUpdate(data, version, { ...c, env })).toBe(false)
    expect(c.launch).toHaveBeenCalledTimes(1)
  })
  it('conserva un arranque normal o con argumentos propios y no usa scripts ni copias ajenos', () => {
    const c = ctx()
    for (const patch of [
      { env: {} },
      { env: { ...c.env, PATH: 'C:\\Windows;C:\\git' } },
      { exe: 'C:\\dev\\electron.exe' },
      { args: ['--inspect'] },
      { args: ['--user-data-dir=C:\\X', '--other'] },
      { exists: () => true },
      { list: () => ['.Lazunox.bak-1.9.0', 'swap-1.9.0-abcdef123456.ps1'] },
      { list: () => ['swap-1.9.1-abcdef123456.ps1'] },
      { list: () => ['swap-1.9.1-a.ps1', '.Lazunox.bak-1.9.0'] },
      {
        list: () => {
          throw new Error('ENOENT')
        }
      }
    ])
      expect(handoffLegacyUpdate(data, version, { ...c, ...patch })).toBe(false)
    expect(c.launch).not.toHaveBeenCalled()
  })
  it('mantiene el arranque si no pudo crear otra instancia', () => {
    const c = ctx()
    c.launch
      .mockReturnValueOnce({ status: null })
      .mockReturnValueOnce({ status: 1 })
      .mockImplementationOnce(() => {
        throw new Error('EIO')
      })
    expect(handoffLegacyUpdate(data, version, c)).toBe(false)
    expect(handoffLegacyUpdate(data, version, c)).toBe(false)
    expect(handoffLegacyUpdate(data, version, c)).toBe(false)
  })
})

/**
 * Rama de Windows de `pids.ts` con `execFileSync` simulado y `process.platform` forzado a win32: sin
 * `/bin/ps` ni `process.kill(-pid)`. Corre igual en macOS y en Windows (no lanza procesos reales).
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let userData = ''
vi.mock('electron', () => ({ app: { getPath: () => userData } }))
const exec = vi.fn()
vi.mock('node:child_process', () => ({ execFileSync: (...a: unknown[]) => exec(...a) }))

import { collectDescendants, isOpencodeServe, killStaleServers, killTree, parseWinProcesses, windowsInspectionShell } from './pids'

const esPowerShell = (path: string): boolean => /\\(?:powershell|pwsh)\.exe$/i.test(path)

describe('selección de PowerShell para recuperar servidores de Windows', () => {
  const moderno = 'D:\\Program Files\\PowerShell\\7\\pwsh.exe'
  const incluido = 'D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
  const env = { ProgramFiles: 'D:\\Program Files', SystemRoot: 'D:\\Windows', PATH: 'C:\\otro' }

  it('usa PowerShell 7 de la instalación del sistema si está disponible', () => {
    expect(windowsInspectionShell(env, (p) => p === moderno)).toBe(moderno)
    expect(windowsInspectionShell({ PROGRAMFILES: env.ProgramFiles }, (p) => p === moderno)).toBe(moderno)
  })
  it('preserva el ejecutable incluido si no hay PowerShell 7 o se propone una ruta relativa o de red', () => {
    expect(windowsInspectionShell(env, () => false)).toBe(incluido)
    for (const ProgramFiles of ['.', 'D:relativa', '\\\\equipo\\recurso']) {
      expect(windowsInspectionShell({ ...env, ProgramFiles }, () => true)).toBe(incluido)
    }
  })
})

const gone = (): never => {
  throw Object.assign(new Error('ausente'), { code: 'ESRCH' })
}

// El sondeo por PID solo da por terminado al hijo tras su propia orden de cierre simulada.
const intentosDeCierre = (pid: number): number =>
  exec.mock.calls.filter(([cmd, args]) => cmd === 'taskkill.exe' && args[1] === String(pid)).length

const vivoHastaCierre = (pid: number): true => (intentosDeCierre(pid) ? gone() : true)

const realPlatform = process.platform
const setPlatform = (p: string): void => {
  Object.defineProperty(process, 'platform', { value: p, configurable: true })
}

beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'lazunox-pids-win-'))
  exec.mockReset()
  vi.spyOn(process, 'kill').mockImplementation(vivoHastaCierre)
  setPlatform('win32')
})
afterEach(() => {
  vi.restoreAllMocks()
  setPlatform(realPlatform)
  rmSync(userData, { recursive: true, force: true })
})

describe('isOpencodeServe', () => {
  it.each([
    '/Users/x/.opencode/bin/opencode serve --port 4096',
    'opencode serve --hostname 127.0.0.1',
    '"C:\\Program Files\\Lazunox\\resources\\opencode\\opencode.exe" serve --port 5000 --hostname 127.0.0.1',
    'C:\\lazunox\\opencode.exe serve --port 5000',
    'sandbox-exec -f p.sb /a/opencode serve --port 1',
    '/Applications/Lazunox.app/Contents/Resources/opencode/Lazunox Motor.app/Contents/MacOS/opencode serve --port 4096',
    'sandbox-exec -f p.sb /Applications/Lazunox.app/Contents/Resources/opencode/Lazunox Motor.app/Contents/MacOS/opencode serve --port 1'
  ])('reconoce %s', (cmd) => expect(isOpencodeServe(cmd)).toBe(true))
  it.each(['/usr/bin/sleep 60', '"C:\\x\\opencode.exe" --version', 'C:\\opencode-helper.exe serve', 'node server.js serve'])(
    'rechaza %s',
    (cmd) => expect(isOpencodeServe(cmd)).toBe(false)
  )
})

describe('parseWinProcesses / collectDescendants', () => {
  it('acepta un objeto suelto o una lista y tolera basura', () => {
    expect(parseWinProcesses('{"ProcessId":5,"ParentProcessId":1,"Created":"134114511876543210","CommandLine":"a b"}')).toEqual([
      { pid: 5, ppid: 1, command: 'a b' }
    ])
    expect(parseWinProcesses('[{"ProcessId":5,"ParentProcessId":1,"Created":"134114511876543210","CommandLine":null},{"x":1}]')).toEqual([
      { pid: 5, ppid: 1, command: '' }
    ])
    expect(parseWinProcesses('')).toEqual([])
    expect(parseWinProcesses('no es json')).toEqual([])
  })
  it('recorre el árbol sin incluir la raíz ni el propio proceso', () => {
    const pairs: Array<[number, number]> = [
      [2, 1],
      [3, 2],
      [4, 3],
      [5, 9],
      [99, 2]
    ]
    expect(collectDescendants(pairs, 2, 99).sort()).toEqual([3, 4])
  })
})

describe('killTree en win32', () => {
  it('usa taskkill /T /F con timeout y sin ventana, y no lanza si falla', () => {
    killTree(1234, 'SIGTERM')
    expect(exec).toHaveBeenCalledTimes(1)
    const [cmd, args, opts] = exec.mock.calls[0]
    expect(cmd).toBe('taskkill.exe')
    expect(args).toEqual(['/PID', '1234', '/T', '/F'])
    expect(opts).toMatchObject({ windowsHide: true, timeout: 5000 })
    exec.mockImplementation(() => {
      throw new Error('no existe')
    })
    expect(() => killTree(1234)).not.toThrow()
  })
  it('no hace nada sin pid', () => {
    killTree(undefined)
    expect(exec).not.toHaveBeenCalled()
  })
})

describe('killStaleServers en win32', () => {
  it('inspecciona con CIM, mata solo un opencode serve y limpia pids.json', () => {
    writeFileSync(
      join(userData, 'pids.json'),
      JSON.stringify([
        { pid: 4001, kind: 'main', startedAt: 1 },
        { pid: 4002, kind: 'main', startedAt: 1 }
      ])
    )
    exec.mockImplementation((cmd: string, args: string[]) => {
      if (esPowerShell(cmd)) {
        const script = args[args.length - 1]
        if (script.includes('ProcessId=4001'))
          return '{"ProcessId":4001,"ParentProcessId":1,"Created":"134114511876543210","CommandLine":"\\"C:\\\\a\\\\opencode.exe\\" serve --port 5000"}'
        if (script.includes('ProcessId=4002'))
          return '{"ProcessId":4002,"ParentProcessId":1,"Created":"134114511876543210","CommandLine":"C:\\\\Windows\\\\notepad.exe"}'
      }
      return ''
    })
    expect(killStaleServers()).toBe(1)
    const killed = exec.mock.calls.filter((c) => c[0] === 'taskkill.exe').map((c) => c[1][1])
    expect(killed).toEqual(['4001'])
    expect(exec.mock.calls.filter(([cmd]) => esPowerShell(cmd))).toHaveLength(2)
    expect(vi.mocked(process.kill).mock.calls).toEqual([
      [4001, 0],
      [4001, 0],
      [4002, 0]
    ])
    const ps = exec.mock.calls.find((c) => esPowerShell(c[0]))
    expect(ps?.[1]).toEqual(expect.arrayContaining(['-NoProfile', '-NonInteractive']))
    expect(ps?.[2]).toMatchObject({ timeout: 5000, windowsHide: true })
    expect(JSON.parse(readFileSync(join(userData, 'pids.json'), 'utf8'))).toEqual([])
  })
  it('sin pids.json no consulta nada', () => {
    expect(killStaleServers()).toBe(0)
    expect(exec).not.toHaveBeenCalled()
  })
})

describe('recuperación de identidad y cierre verificado en Windows', () => {
  const entry = { pid: process.pid + 1, kind: 'main', startedAt: 1 }
  const created = '134114511876543210'
  const row = { ProcessId: entry.pid, ParentProcessId: 74, CommandLine: 'C:\\motor\\opencode.exe serve', Created: created }
  const save = (...rows: object[]): void => writeFileSync(join(userData, 'pids.json'), JSON.stringify(rows))
  const saved = (): unknown => JSON.parse(readFileSync(join(userData, 'pids.json'), 'utf8'))
  const closures = (): string[] => exec.mock.calls.filter(([cmd]) => cmd === 'taskkill.exe').map(([, args]) => args[1])

  beforeEach(() => {
    save(entry)
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  it.each([
    ['acceso denegado', new Error('0x80041003')],
    ['plazo agotado', new Error('ETIMEDOUT')],
    ['salida vacía', ''],
    ['JSON incompleto', '{'],
    ['PID vivo sin fila', '[]'],
    ['PID inesperado', JSON.stringify({ ...row, ProcessId: entry.pid + 2 })],
    ['PID textual', JSON.stringify({ ...row, ProcessId: String(entry.pid) })],
    ['varias filas', JSON.stringify([row, row])],
    ['línea ausente', JSON.stringify({ ...row, CommandLine: null })],
    ['línea en blanco', JSON.stringify({ ...row, CommandLine: '  ' })],
    ['sin creación', JSON.stringify({ ...row, Created: null })],
    ['fecha redondeada', JSON.stringify({ ...row, Created: Number(created) })]
  ] as const)('CIM indeterminado por %s conserva la entrada y no intenta cerrar', (_, value) => {
    exec.mockImplementation(() => {
      if (value instanceof Error) throw value
      return value
    })
    expect(killStaleServers()).toBe(0)
    expect(closures()).toEqual([])
    expect(saved()).toEqual([{ ...entry, retryBefore: expect.any(Number) }])
    expect(console.log).not.toHaveBeenCalled()
    expect(vi.mocked(process.kill).mock.calls.every(([, signal]) => signal === 0)).toBe(true)
  })

  it('con ESRCH descarta el PID sin lanzar PowerShell ni contar un cierre', () => {
    vi.mocked(process.kill).mockImplementation(gone)
    expect(killStaleServers()).toBe(0)
    expect(process.kill).toHaveBeenCalledExactlyOnceWith(entry.pid, 0)
    expect(exec).not.toHaveBeenCalled()
    expect(closures()).toEqual([])
    expect(saved()).toEqual([])
    expect(console.log).not.toHaveBeenCalled()
  })

  it('si termina mientras CIM busca la fila, confirma de nuevo la ausencia sin contar un cierre', () => {
    exec.mockReturnValue('[]')
    vi.mocked(process.kill).mockImplementation(() => (exec.mock.calls.length ? gone() : true))
    expect(killStaleServers()).toBe(0)
    expect(vi.mocked(process.kill).mock.calls).toEqual([
      [entry.pid, 0],
      [entry.pid, 0]
    ])
    expect(exec).toHaveBeenCalledOnce()
    expect(esPowerShell(exec.mock.calls[0][0])).toBe(true)
    expect(closures()).toEqual([])
    expect(saved()).toEqual([])
    expect(console.log).not.toHaveBeenCalled()
  })

  it.each(['EPERM', 'EACCES', 'EIO', undefined])('el error %s del sondeo exige CIM y preserva el PID sin identificar', (code) => {
    vi.mocked(process.kill).mockImplementation(() => {
      throw Object.assign(new Error('sondeo indeterminado'), { code })
    })
    exec.mockReturnValue('[]')
    expect(killStaleServers()).toBe(0)
    expect(vi.mocked(process.kill).mock.calls).toEqual([
      [entry.pid, 0],
      [entry.pid, 0]
    ])
    expect(vi.mocked(process.kill).mock.invocationCallOrder[0]).toBeLessThan(exec.mock.invocationCallOrder[0])
    expect(exec).toHaveBeenCalledOnce()
    expect(esPowerShell(exec.mock.calls[0][0])).toBe(true)
    expect(exec.mock.calls[0][1].at(-1)).toContain(`ProcessId=${entry.pid}'`)
    expect(closures()).toEqual([])
    expect(saved()).toEqual([{ ...entry, retryBefore: expect.any(Number) }])
    expect(console.log).not.toHaveBeenCalled()
  })

  it.each(['EPERM', 'EIO'])('el error %s al consultar al propietario protege la entrada de otra instancia', (code) => {
    const other = { ...entry, owner: entry.pid + 1 }
    save(other)
    vi.mocked(process.kill).mockImplementation(() => {
      throw Object.assign(new Error('propietario indeterminado'), { code })
    })
    expect(killStaleServers()).toBe(0)
    expect(process.kill).toHaveBeenCalledExactlyOnceWith(other.owner, 0)
    expect(exec).not.toHaveBeenCalled()
    expect(saved()).toEqual([other])
  })

  it.each(['fallo', 'vivo', 'EPERM', 'EACCES'])('taskkill con resultado %s no acredita salida y se revalida al reintentar', (estado) => {
    exec.mockReturnValueOnce(JSON.stringify(row)).mockImplementationOnce(() => {
      if (estado === 'fallo') throw new Error('timeout')
      return ''
    })
    vi.mocked(process.kill).mockImplementation((pid) => {
      const intentos = intentosDeCierre(pid)
      if (intentos === 2) return gone()
      if (intentos === 1 && estado.startsWith('E')) throw Object.assign(new Error('acceso'), { code: estado })
      return true
    })
    expect(killStaleServers()).toBe(0)
    expect(closures()).toEqual([String(entry.pid)])
    expect(console.log).not.toHaveBeenCalled()
    expect(saved()).toEqual([{ ...entry, retryCreated: created }])
    expect(exec.mock.calls[0][1].at(-1)).toContain('-ErrorAction Stop')
    expect(exec.mock.calls[0][1].at(-1)).toContain('CreationDate')
    exec.mockReturnValueOnce(JSON.stringify([row])).mockReturnValueOnce('')
    expect(killStaleServers()).toBe(1)
    expect(closures()).toEqual([String(entry.pid), String(entry.pid)])
    expect(saved()).toEqual([])
    expect(console.log).toHaveBeenCalledTimes(1)
  })

  it('un fallo de taskkill seguido de salida espontánea no es un cierre acreditado', () => {
    exec.mockReturnValueOnce(JSON.stringify(row)).mockImplementationOnce(() => {
      throw new Error('timeout')
    })
    expect(killStaleServers()).toBe(0)
    expect(closures()).toEqual([String(entry.pid)])
    expect(saved()).toEqual([])
    expect(console.log).not.toHaveBeenCalled()
  })

  it('conserva la fecha en una consulta fallida y rechaza un PID reciclado con idéntico comando', () => {
    const retry = { ...entry, retryCreated: created }
    save(retry)
    exec.mockReturnValueOnce(JSON.stringify({ ...row, Created: null }))
    expect(killStaleServers()).toBe(0)
    expect(saved()).toEqual([retry])
    exec.mockReturnValueOnce(JSON.stringify({ ...row, Created: '134114511876543211' }))
    expect(killStaleServers()).toBe(0)
    expect(closures()).toEqual([])
    expect(saved()).toEqual([])
  })

  it('protege otra instancia y continúa tras una lectura fallida', () => {
    const other = { ...entry, pid: entry.pid + 1, owner: entry.pid + 2 }
    const next = { ...entry, pid: entry.pid + 3 }
    save(entry, other, next)
    exec
      .mockReturnValueOnce('{')
      .mockReturnValueOnce(JSON.stringify({ ...row, ProcessId: next.pid }))
      .mockReturnValueOnce('')
    expect(killStaleServers()).toBe(1)
    expect(closures()).toEqual([String(next.pid)])
    expect(saved()).toEqual([{ ...entry, retryBefore: expect.any(Number) }, other])
  })

  it('una consulta fallida no autoriza cerrar un proceso posterior registrado con el mismo PID', () => {
    const first = 1700000000000
    vi.spyOn(Date, 'now').mockReturnValue(first)
    exec.mockReturnValueOnce('{')
    expect(killStaleServers()).toBe(0)
    vi.mocked(Date.now).mockReturnValue(first + 100)
    exec.mockReturnValueOnce('{')
    expect(killStaleServers()).toBe(0)
    expect(saved()).toEqual([{ ...entry, retryBefore: first }])
    exec.mockReturnValueOnce(JSON.stringify({ ...row, Created: '133444736000010000' }))
    expect(killStaleServers()).toBe(0)
    expect(closures()).toEqual([])
    expect(saved()).toEqual([])
  })

  it.each([
    { ParentProcessId: 99, Created: '133444736000000000', expected: 0 },
    { ParentProcessId: 74, Created: '133444736000010000', expected: 0 },
    { ParentProcessId: 74, Created: '133444736000009999', expected: 1 }
  ])('confirma padre y fecha de la entrada de trackPid (%j)', ({ ParentProcessId, Created, expected }) => {
    const tracked = { ...entry, owner: 74, startedAt: 1700000000000 }
    save(tracked)
    vi.mocked(process.kill).mockImplementation((pid) => (pid === tracked.owner ? gone() : vivoHastaCierre(pid)))
    exec.mockReturnValueOnce(JSON.stringify({ ...row, ParentProcessId, Created })).mockReturnValueOnce('')
    expect(killStaleServers()).toBe(expected)
    expect(exec.mock.calls.filter(([cmd]) => esPowerShell(cmd))).toHaveLength(1)
    expect(closures()).toHaveLength(expected)
    expect(saved()).toEqual([])
  })
})

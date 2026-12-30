import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  bakDirWin,
  isUpdatingWin,
  powershellPath,
  resetUpdatingWin,
  stagedDirWin,
  startSwapWin,
  validateSwapArgsWin,
  type SwapArgsWin,
  type SwapContextWin
} from './swap-win'

// Pruebas de lógica pura con rutas de Windows (node:path/win32): corren igual en macOS y en Windows.
const TARGET = 'C:\\Users\\Ana Maria\\AppData\\Local\\Programs\\Lazunox'
function ctx(): SwapContextWin {
  return { userData: 'C:\\Users\\Ana Maria\\AppData\\Roaming\\Lazunox', currentApp: TARGET, currentVersion: '0.5.0', pid: 4321 }
}
function good(c: SwapContextWin): SwapArgsWin {
  return {
    pid: c.pid,
    target: c.currentApp,
    staged: 'C:\\Users\\Ana Maria\\AppData\\Local\\Programs\\.Lazunox.staging-0.5.1',
    bak: 'C:\\Users\\Ana Maria\\AppData\\Local\\Programs\\.Lazunox.bak-0.5.0',
    markerDir: 'C:\\Users\\Ana Maria\\AppData\\Roaming\\Lazunox\\update',
    version: '0.5.1'
  }
}

afterEach(() => resetUpdatingWin())

describe('rutas hermanas', () => {
  it('staged y bak cuelgan de la carpeta padre del destino', () => {
    expect(stagedDirWin(TARGET, '0.5.1')).toBe(good(ctx()).staged)
    expect(bakDirWin(TARGET, '0.5.0')).toBe(good(ctx()).bak)
  })
})

describe('validateSwapArgsWin', () => {
  it('acepta los argumentos esperados (incluida una ruta con espacios)', () => {
    const c = ctx()
    expect(validateSwapArgsWin(good(c), c)).toBeNull()
  })
  it('compara las rutas sin distinguir mayúsculas (NTFS)', () => {
    const c = ctx()
    expect(validateSwapArgsWin({ ...good(c), target: TARGET.toUpperCase() }, c)).toBeNull()
  })
  it.each([
    ['pid ajeno', { pid: 1234 }],
    ['pid 1', { pid: 1 }],
    ['pid no entero', { pid: 4321.5 }],
    ['target distinto de la app en ejecución', { target: 'C:\\Users\\Ana Maria\\AppData\\Local\\Programs\\Otra\\Lazunox' }],
    ['staged fuera de la carpeta del destino', { staged: 'C:\\Temp\\.Lazunox.staging-0.5.1' }],
    ['staged de otra versión', { staged: 'C:\\Users\\Ana Maria\\AppData\\Local\\Programs\\.Lazunox.staging-9.9.9' }],
    ['staged anidado en el destino', { staged: `${TARGET}\\.Lazunox.staging-0.5.1` }],
    ['marcadores fuera de userData', { markerDir: 'C:\\Temp\\update' }],
    ['marcadores dentro del destino', { markerDir: `${TARGET}\\update` }],
    ['copia en otra carpeta', { bak: 'C:\\Temp\\.Lazunox.bak-0.5.0' }],
    ['copia con otra versión', { bak: 'C:\\Users\\Ana Maria\\AppData\\Local\\Programs\\.Lazunox.bak-0.0.1' }],
    ['versión no semver', { version: '1.0.0"; calc' }],
    ['ruta con ..', { staged: 'C:\\Users\\Ana Maria\\AppData\\Local\\Programs\\..\\Programs\\.Lazunox.staging-0.5.1' }],
    ['ruta con salto de línea', { markerDir: 'C:\\Users\\Ana Maria\\AppData\\Roaming\\Lazunox\\update\nx' }],
    ['ruta con comillas', { markerDir: 'C:\\Users\\Ana"Maria\\update' }],
    ['ruta con flujo ADS', { bak: 'C:\\Users\\Ana Maria\\AppData\\Local\\Programs\\.Lazunox.bak-0.5.0:x' }],
    ['ruta UNC', { staged: '\\\\srv\\share\\.Lazunox.staging-0.5.1' }],
    ['ruta relativa', { bak: '.Lazunox.bak-0.5.0' }],
    ['ruta con barra final', { staged: 'C:\\Users\\Ana Maria\\AppData\\Local\\Programs\\.Lazunox.staging-0.5.1\\' }],
    ['ruta con barras normales', { markerDir: 'C:/Users/Ana Maria/AppData/Roaming/Lazunox/update' }]
  ])('rechaza %s', (_n, over) => {
    const c = ctx()
    expect(validateSwapArgsWin({ ...good(c), ...over }, c)).not.toBeNull()
  })
  it('rechaza un destino que no se llama Lazunox', () => {
    const c = { ...ctx(), currentApp: 'C:\\Programs\\App' }
    const a = {
      ...good(c),
      target: 'C:\\Programs\\App',
      staged: 'C:\\Programs\\.Lazunox.staging-0.5.1',
      bak: 'C:\\Programs\\.Lazunox.bak-0.5.0'
    }
    expect(validateSwapArgsWin(a, c)).toBe('target no es la carpeta Lazunox')
  })
})

describe('powershellPath', () => {
  it('construye la ruta absoluta de System32', () => {
    expect(powershellPath('C:\\Windows')).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
  })
  it.each(['', 'Windows', '\\\\srv\\x', 'C:\\Windows\\', 'C:\\Win"dows'])('rechaza %j', (v) => {
    expect(powershellPath(v)).toBeNull()
  })
})

describe('startSwapWin', () => {
  function deps(over: Partial<Parameters<typeof startSwapWin>[0]> = {}) {
    const calls: { cmd: string; args: string[]; opts: Record<string, unknown> }[] = []
    let quit = 0
    const child = new EventEmitter()
    return {
      calls,
      get quit() {
        return quit
      },
      child,
      d: {
        scriptSource: 'C:\\app\\resources\\updater\\swap.ps1',
        ctx: ctx(),
        systemRoot: 'C:\\Windows',
        copyScript: (_s: string, runDir: string, v: string) => `${runDir}\\swap-${v}-abc.ps1`,
        spawn: (cmd: string, args: string[], opts: Record<string, unknown>) => {
          calls.push({ cmd, args, opts })
          return child
        },
        quit: () => void quit++,
        ...over
      } as Parameters<typeof startSwapWin>[0]
    }
  }

  it('abre PowerShell sin consola y solo cierra tras confirmar que ha arrancado', async () => {
    const x = deps()
    const started = startSwapWin(x.d, good(ctx()).staged, '0.5.1')
    expect(x.quit).toBe(0)
    expect(isUpdatingWin()).toBe(false)
    x.child.emit('exit', 0, null)
    const copy = await started
    expect(copy).toBe('C:\\Users\\Ana Maria\\AppData\\Roaming\\Lazunox\\update\\run\\swap-0.5.1-abc.ps1')
    expect(x.calls).toHaveLength(1)
    const c = x.calls[0]
    expect(c.cmd).toBe(TARGET + '\\resources\\python-bin\\win-x64\\python\\python.exe')
    expect(c.opts).toMatchObject({ detached: true, stdio: 'ignore', windowsHide: true })
    // La carpeta de trabajo NO puede ser la de la app (si no, Windows no deja renombrarla): es SystemRoot.
    expect(c.opts.cwd).toBe('C:\\Windows')
    expect(c.opts).not.toHaveProperty('shell')
    expect(c.args.slice(0, 4)).toEqual(['-I', '-S', '-B', '-c'])
    expect(c.args[4]).toContain('subprocess.CREATE_NO_WINDOW')
    expect(c.args[4]).toContain('sys.argv[1:]')
    expect(c.args[4]).not.toContain(TARGET)
    expect(c.args[5]).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
    const ps = c.args.slice(6)
    expect(ps.slice(0, 8)).toEqual([
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-WindowStyle',
      'Hidden',
      '-File'
    ])
    expect(ps[8]).toBe(copy)
    expect(ps.slice(9)).toEqual([
      '-AppPid',
      '4321',
      '-Target',
      TARGET,
      '-Staged',
      good(ctx()).staged,
      '-Bak',
      good(ctx()).bak,
      '-MarkerDir',
      good(ctx()).markerDir,
      '-Version',
      '0.5.1'
    ])
    expect(x.quit).toBe(1)
    expect(isUpdatingWin()).toBe(true)
  })

  it('pasa los nombres con espacios, acentos y caracteres de shell como argumentos literales', async () => {
    const c = { ...ctx(), userData: 'C:\\Users\\José & Co (local)\\AppData\\Roaming\\Lazunox' }
    const x = deps({ ctx: c })
    const started = startSwapWin(x.d, good(c).staged, '0.5.1')
    x.child.emit('exit', 0, null)
    await started
    expect(x.calls[0].args).toContain(c.userData + '\\update')
    expect(x.calls[0].args[4]).not.toContain(c.userData)
  })

  it.each(['error', 'exit', 'timeout'])('si falla el lanzador (%s), la app queda abierta', async (kind) => {
    const x = deps()
    const started = startSwapWin(x.d, good(ctx()).staged, '0.5.1')
    if (kind === 'error') x.child.emit('error', new Error('ENOENT'))
    else if (kind === 'exit') x.child.emit('exit', 1, null)
    else x.child.emit('exit', null, 'SIGTERM')
    await expect(started).rejects.toThrow()
    expect(x.quit).toBe(0)
    expect(isUpdatingWin()).toBe(false)
  })

  it('el entorno del script es mínimo y fija PATH a System32', async () => {
    const x = deps({ extraEnv: { LAZUNOX_SWAP_WAIT_BOOT: '5' } })
    const started = startSwapWin(x.d, good(ctx()).staged, '0.5.1')
    x.child.emit('exit', 0, null)
    await started
    const env = x.calls[0].opts.env as Record<string, string>
    expect(env.ELECTRON_NO_ATTACH_CONSOLE).toBe('1')
    expect(env.PATH).toBe('C:\\Windows\\System32;C:\\Windows')
    expect(env.SystemRoot).toBe('C:\\Windows')
    expect(env.LAZUNOX_SWAP_WAIT_BOOT).toBe('5')
    expect(Object.keys(env)).not.toContain('OPENAI_API_KEY')
  })

  it('con argumentos no válidos lanza, no ejecuta nada ni cierra la app', async () => {
    const x = deps()
    await expect(startSwapWin(x.d, 'C:\\Temp\\.Lazunox.staging-0.5.1', '0.5.1')).rejects.toThrow(/no válidos/)
    await expect(startSwapWin(x.d, good(ctx()).staged, '0.5.1; calc')).rejects.toThrow(/no válidos/)
    await expect(startSwapWin(deps({ systemRoot: 'C:\\Win"dows' }).d, good(ctx()).staged, '0.5.1')).rejects.toThrow()
    expect(x.calls).toHaveLength(0)
    expect(x.quit).toBe(0)
    expect(isUpdatingWin()).toBe(false)
  })
})

// El script no se puede ejecutar en macOS (no hay PowerShell): estas comprobaciones son estáticas, NO sustituyen la prueba real.
describe('resources/updater/swap.ps1 (comprobación estática)', () => {
  const ps = readFileSync(resolve(__dirname, '../../../resources/updater/swap.ps1'), 'utf8')

  it('la recuperación solo termina procesos de la copia y no abre terminales por cada proceso', () => {
    const stop = ps.slice(ps.indexOf('function Stop-ProcsUnder'), ps.indexOf('function Move-Dir'))
    expect(stop).toContain('$p.Path.StartsWith(')
    expect(stop).toContain('$info.UseShellExecute = $false')
    expect(stop).toContain('$info.CreateNoWindow = $true')
    expect(stop).toContain('"/T /F /PID $([int]$id)"')
    expect(stop).toContain('[System.Diagnostics.Process]::Start($info)')
  })

  it('desconecta tanto el arranque nuevo como la restauración antes de abrir Electron', () => {
    const launch = ps.slice(ps.indexOf('function Launch('), ps.indexOf('# 1. Esperar'))
    expect(launch).toContain("$env:ELECTRON_NO_ATTACH_CONSOLE = '1'")
    expect(launch.indexOf('ELECTRON_NO_ATTACH_CONSOLE')).toBeLessThan(launch.indexOf('Start-Process'))
    expect(ps).toContain('Launch $Target $false')
    expect(ps).toContain('Launch $Target $true')
  })

  it('se sale de la carpeta de la app antes de renombrarla (si hereda la de instalación, Windows no deja renombrarla) y guarda el motivo si falla', () => {
    const idx = (t: string): number => ps.indexOf(t)
    expect(idx('Set-Location -LiteralPath $env:SystemRoot')).toBeGreaterThan(-1)
    expect(idx('Set-Location -LiteralPath $env:SystemRoot')).toBeLessThan(idx('Move-Dir $Target $Bak'))
    expect(ps).toMatch(/Save-MoveError; Write-Result \$false \$false 'backup-failed'/)
  })

  it('reconoce la clave real del instalador NSIS: nombre con versión y carpeta sacada de UninstallString', () => {
    expect(ps).toContain("'^Lazunox( \\d+\\.\\d+\\.\\d+([-+][0-9A-Za-z.-]+)*)?$'")
    expect(ps).toContain('Uninstall Lazunox\\.exe')
    expect(ps).not.toContain("$p.DisplayName -eq 'Lazunox'")
  })

  it('al actualizar deja también el nombre con la versión nueva (Lazunox X.Y.Z)', () => {
    expect(ps).toContain("-Name 'DisplayName' -Value ('Lazunox ' + $v)")
  })
  it('declara los parámetros que pasa startSwapWin, en el mismo orden', () => {
    const names = ['AppPid', 'Target', 'Staged', 'Bak', 'MarkerDir', 'Version'].map(
      (n) => ps.indexOf(`[string]$${n}`) >= 0 || ps.indexOf(`[int]$${n}`) >= 0
    )
    expect(names.every(Boolean)).toBe(true)
  })
  it('no evalúa texto ni usa shells', () => {
    expect(ps).not.toMatch(/Invoke-Expression|\biex\b|cmd\.exe|-EncodedCommand|DownloadString|Invoke-WebRequest/i)
  })
  it('fija el modo de prueba a C:\\onyx o TEMP y no toca el registro en él', () => {
    expect(ps).toContain('C:\\onyx\\')
    expect(ps).toContain('if ($Test) { return $null }')
  })
  it('aparta la nueva en otra carpeta si ya hay una fallida del mismo nombre', () => {
    const rollback = ps.slice(ps.indexOf('# 6. Rollback'), ps.indexOf('if ($oldDisplay)'))
    expect(rollback).toContain('[IO.Directory]::Exists($Failed) -or [IO.File]::Exists($Failed)')
    expect(rollback).toContain("$Failed = $Failed + '-' + [Guid]::NewGuid().ToString('N')")
    expect(rollback).toContain('Move-Dir $Target $Failed')
  })

  it('conserva los respaldos y no relanza un destino sin confirmar', () => {
    const restore = ps.slice(ps.indexOf('function Restore-Old'), ps.indexOf('# 3. Poner'))
    expect(restore).toContain('-not (Move-Dir $Bak $Target)')
    expect(restore).toMatch(/Write-Result \$false \$false 'restore-failed'\s+exit 1/)
    expect(ps).not.toMatch(/Remove-Tree|\[IO\.Directory\]::Delete/)
    expect(ps).toContain("if (-not $restored) { $reason = 'restore-failed' }")
    expect(ps).toContain('if (($restored -or -not $backedUp) -and [IO.Directory]::Exists($Target))')
  })

  it('registra el reemplazo antes del primer movimiento y publica el resultado sin borrar la señal previa', () => {
    const inicio = ps.indexOf("Write-Result $false $false 'swap-pending'")
    expect(inicio).toBeGreaterThan(ps.indexOf('while (Get-Process -Id $AppPid'))
    expect(inicio).toBeLessThan(ps.indexOf('Move-Dir $Target $Bak'))
    expect(ps).toContain('[IO.File]::Replace(')
    expect(ps).toContain(`"swapPid":' + $PID`)
    expect(ps).toContain("if ($err -eq 'swap-pending') { throw }")
  })

  it('conserva los pasos de seguridad: esperar al PID, copia, boot-ok y rollback', () => {
    for (const s of [
      'Get-Process -Id $AppPid',
      'Move-Dir $Target $Bak',
      'Move-Dir $Staged $Target',
      'boot-ok-$Version',
      'Restore-Old',
      "'boot-timeout'",
      "'backup-failed'",
      "'replace-failed'"
    ])
      expect(ps).toContain(s)
  })
})

import { app, type IpcMain } from 'electron'
import { t } from '@shared/i18n'
import { dirname, join } from 'node:path'
import { RELEASES_REPO, APP_ID, UPDATE_KEY_ID, UPDATE_PUBLIC_KEY } from '@shared/brand'
import { IDLE_INSTALL, validateInstallLocation } from '@shared/update-install'
import { resolveInstallConfig, resolveUpdateConfig } from '../update/config'
import { UpdateChecker } from '../update/checker'
import { canWrite, nodeInstallerFs, nodeRun, UpdateInstaller, type InstallerDeps } from '../update/installer'
import { nodeRunWin, WinUpdateInstaller } from '../update/installer-win'
import { markJustUpdated } from '../update/front'
import { clearSwapResult, hasRecoveryBackup, readSwapRecord, swapErrorCode, updateDir } from '../update/markers'
import { currentAppRealPath, startSwap } from '../update/swap'
import { currentInstallDirWin, startSwapWin } from '../update/swap-win'
import { evaluateLocationWin, probeWritable } from '../update/win-location'
import { bootMarkers } from '../update/boot'
import { IS_TEST_BUILD } from '../update/test-build'
import { settingsStore } from '../store'
import { broadcast, handle } from './handle'

/** Lo que se espera a que el sistema conteste si la carpeta de la app se puede actualizar. */
const LOCATION_TIMEOUT_MS = 10_000

function testEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) if (v !== undefined && /^LAZUNOX_(SWAP_|TEST_)/.test(k)) out[k] = v
  return out
}

/**
 * Aviso de versión nueva + actualizador propio: servicios en main y canales
 * `app:updateState|checkUpdates|dismissUpdate|updateDownload|updateCancel|updateInstall|bootConfirm`
 * y eventos `app:updateState|updateProgress`. El renderer solo pide acciones: nunca pasa URLs ni rutas.
 */
export function registerUpdateHandlers(ipcMain: IpcMain): UpdateChecker {
  const userData = app.getPath('userData')
  // Las variables de prueba solo se honran sin empaquetar o en un build de prueba (`LAZUNOX_TEST_BUILD=1`, compilación
  // aparte, docs/DISTRIBUCION.md §11); un build normal las ignora siempre.
  const useRealConfig = app.isPackaged && !IS_TEST_BUILD
  const updateConfig = resolveUpdateConfig({ isPackaged: useRealConfig, env: process.env, repo: RELEASES_REPO })
  const installConfig = resolveInstallConfig({
    isPackaged: useRealConfig,
    env: process.env,
    repo: RELEASES_REPO,
    update: updateConfig,
    updateKey: UPDATE_PUBLIC_KEY,
    updateKeyId: UPDATE_KEY_ID,
    platform: process.platform,
    arch: process.arch,
    windowsStore: (process as NodeJS.Process & { windowsStore?: boolean }).windowsStore === true
  })
  const isWin = process.platform === 'win32'
  // %SystemRoot% validado: de él salen tar.exe, reg.exe y powershell.exe, siempre por ruta absoluta.
  const systemRoot = /^[A-Za-z]:\\[^\\"/<>|?*\x00-\x1f]+$/.test(process.env.SystemRoot ?? '')
    ? (process.env.SystemRoot as string)
    : 'C:\\Windows'
  // Windows: carpeta REAL de la app en ejecución (…\\Programs\\Lazunox). Sin empaquetar solo existe la de pruebas.
  const installDirWin: string | null = !isWin
    ? null
    : app.isPackaged
      ? currentInstallDirWin(app.getPath('exe'))
      : installConfig.testInstallDir

  let locationOk = false
  let lastPhase = IDLE_INSTALL.phase
  /** Cambia al cancelar y con cada fase: una petición de descarga que esperaba desde antes ya no empieza nada. */
  let turn = 0

  const installerDeps: InstallerDeps = {
    fetch: (url, init) => fetch(url, init),
    run: isWin ? nodeRunWin(systemRoot) : nodeRun,
    fs: nodeInstallerFs(),
    userData,
    appId: APP_ID,
    currentVersion: app.getVersion(),
    repo: updateConfig.repo,
    downloadBase: installConfig.downloadBase,
    allowLoopbackHttp: installConfig.allowLoopbackHttp,
    keys: installConfig.keys,
    userAgent: `Lazunox/${app.getVersion()}`,
    onState: (s) => {
      broadcast('app:updateProgress', s)
      if (s.phase !== lastPhase) {
        lastPhase = s.phase
        turn++
        checker.refresh()
      }
    }
  }
  // Windows: la subclase con los assets win32-x64 y la verificación del ZIP/asar; el Mac queda exactamente como estaba.
  const installer = isWin
    ? new WinUpdateInstaller({ ...installerDeps, installDir: installDirWin ?? '', systemRoot })
    : new UpdateInstaller(installerDeps)

  const dir = updateDir(userData)
  // La app nueva puede arrancar mientras el script todavía espera su confirmación.
  let waitingForSwap = false
  let recoveryPending = false
  const checker = new UpdateChecker({
    fetch: (url, init) => fetch(url, init),
    now: () => Date.now(),
    setTimeout: (fn, ms) => {
      const t = setTimeout(fn, ms)
      t.unref?.()
      return t
    },
    currentVersion: app.getVersion(),
    config: updateConfig,
    isEnabled: () => settingsStore.get().checkUpdates,
    stateFile: join(userData, 'update-check.json'),
    onState: (s) => broadcast('app:updateState', s),
    installer: {
      installable: () => installConfig.enabled && locationOk && !waitingForSwap && !recoveryPending,
      install: () => installer.getState()
    }
  })

  /** Windows: solo la carpeta por usuario que registró el instalador NSIS (clave HKCU, fuera de Program Files/Store/Temp), con permiso de escritura. */
  async function evaluateLocationOnWin(): Promise<boolean> {
    if (!installDirWin) return false
    if (!app.isPackaged || IS_TEST_BUILD) {
      // Pruebas (sin empaquetar o build de prueba): sin clave de registro, pero sí permiso de escritura (igual que el Mac).
      return (await probeWritable(installDirWin)) && (await probeWritable(dirname(installDirWin)))
    }
    const r = await evaluateLocationWin({
      run: nodeRunWin(systemRoot),
      systemRoot,
      installDir: installDirWin,
      env: process.env,
      tempDir: app.getPath('temp')
    })
    return r.ok
  }

  /** Carpeta de instalación válida: en /Applications o ~/Applications, sin translocar, fuera de /Volumes y con permiso de escritura. */
  async function evaluateLocation(): Promise<boolean> {
    if (!installConfig.enabled) return false
    if (isWin) return evaluateLocationOnWin()
    let appPath: string | null
    let inApplications: boolean
    if (app.isPackaged) {
      appPath = currentAppRealPath(app.getPath('exe'))
      inApplications = IS_TEST_BUILD || (typeof app.isInApplicationsFolder === 'function' && app.isInApplicationsFolder())
    } else if (installConfig.testInstallDir) {
      appPath = join(installConfig.testInstallDir, 'Lazunox.app')
      inApplications = true
    } else return false
    if (!appPath) return false
    const parentWritable = await canWrite(dirname(appPath))
    const appWritable = app.isPackaged ? await canWrite(appPath) : parentWritable
    return validateInstallLocation({ appPath, inApplicationsFolder: inApplications, parentWritable, appWritable }).ok
  }
  /** Sin respuesta a tiempo, la carpeta no vale: ante la duda no se ofrece, descarga ni reemplaza nada. Lo que conteste después se ignora. */
  const evaluateLocationInTime = (): Promise<boolean> =>
    new Promise((done) => {
      const timer = setTimeout(() => done(false), LOCATION_TIMEOUT_MS)
      void evaluateLocation()
        .catch(() => false)
        .then((ok) => {
          clearTimeout(timer)
          done(ok)
        })
    })
  let latestLocation: Promise<boolean>
  /** Manda la última comprobación empezada: una anterior que termina después no cambia nada y responde lo que diga la última. */
  const refreshLocation = (): Promise<boolean> => {
    const mine: Promise<boolean> = evaluateLocationInTime().then((ok) => {
      if (mine !== latestLocation) return latestLocation
      if (ok !== locationOk) {
        locationOk = ok
        checker.refresh()
      }
      return ok
    })
    latestLocation = mine
    return mine
  }

  function consumeSwapRecord(): void {
    const record = readSwapRecord(dir)
    if (record === 'pending') {
      waitingForSwap = true
      return
    }
    // Si desaparece el marcador mientras estábamos esperando, no equivale a éxito.
    const uncertain = record === 'unreadable' || record === 'abandoned' || (waitingForSwap && !record)
    waitingForSwap = false
    const last = typeof record === 'object' ? record : null
    const code = last && swapErrorCode(last)
    if (uncertain || code === 'restore-failed') {
      recoveryPending = hasRecoveryBackup(isWin ? installDirWin : currentAppRealPath(app.getPath('exe')), isWin)
    }
    if (last) {
      markJustUpdated(last, app.getVersion())
      if (code) installer.preset(code, last.version)
      if (!recoveryPending) clearSwapResult(dir)
    } else if (recoveryPending) {
      installer.preset('restore-failed', app.getVersion())
    } else if (record === 'abandoned') {
      // El script terminó y se comprobó que no queda ningún respaldo pendiente.
      clearSwapResult(dir)
    }
  }
  consumeSwapRecord()

  // Solo se relee si el primer arranque se adelantó al resultado definitivo.
  function refreshSwap(): void {
    if (!waitingForSwap) return
    consumeSwapRecord()
    if (!waitingForSwap) checker.refresh()
  }

  handle(ipcMain, 'app:updateState', () => checker.getState())
  // «Buscar ahora» también vuelve a comprobar la carpeta: si se arregló, se puede reintentar sin reiniciar la app. No descarga nada.
  handle(ipcMain, 'app:checkUpdates', async () => {
    refreshSwap()
    await Promise.all([checker.check(true), refreshLocation()])
    return checker.getState()
  })
  handle(ipcMain, 'app:dismissUpdate', ({ version }) => checker.dismiss(version))
  let timer: NodeJS.Timeout | undefined
  handle(ipcMain, 'app:bootConfirm', () => {
    bootMarkers()?.confirmed()
    // El script puede publicar el resultado justo después del primer pintado. Sin sondeo en arranques normales.
    if (!waitingForSwap || timer) return
    const end = Date.now() + 120_000
    timer = setInterval(() => {
      refreshSwap()
      if (!waitingForSwap || Date.now() >= end) clearInterval(timer)
    }, 1000)
    timer.unref()
  })

  handle(ipcMain, 'app:updateDownload', async () => {
    refreshSwap()
    if (waitingForSwap) throw new Error(t('merr.update.cleaning'))
    if (recoveryPending) throw new Error(t('notices.updateError.restoreFailed'))
    const mine = turn
    const clean = await installer.waitForCleanup()
    if (mine !== turn) return checker.getState()
    if (!clean) throw new Error(t('merr.update.cleaning'))
    const valid = await refreshLocation()
    if (mine !== turn) return checker.getState()
    const tag = checker.latestTag()
    const { latest, installable } = checker.getState()
    if (!installConfig.enabled || !valid || !installable) throw new Error(t('merr.update.notSelf'))
    if (!tag || !latest) throw new Error(t('merr.update.noneKnown'))
    void installer.download({ version: latest.version, tag })
    return checker.getState()
  })
  handle(ipcMain, 'app:updateCancel', () => {
    turn++
    const phase = installer.getState().phase
    if (phase === 'downloading' || phase === 'verifying') installer.cancel()
    else installer.reset()
    return checker.getState()
  })
  handle(ipcMain, 'app:updateInstall', async () => {
    if (installer.getState().phase !== 'ready') return checker.getState()
    const currentApp = app.isPackaged ? (isWin ? installDirWin : currentAppRealPath(app.getPath('exe'))) : null
    // Sin empaquetar (desarrollo y E2E) nunca se sustituye nada: solo una app empaquetada puede reemplazarse.
    if (!currentApp) {
      installer.fail('location')
      return checker.getState()
    }
    try {
      const ready = await installer.beginInstall(refreshLocation)
      // Se canceló mientras se comprobaba, u otra pulsación ya lo está haciendo.
      if (!ready) return checker.getState()
      // Solo un build de prueba pasa variables al script (modo de prueba de swap.sh/swap.ps1; docs/DISTRIBUCION.md §11).
      const extraEnv = IS_TEST_BUILD ? testEnv(process.env) : undefined
      const ctx = { userData, currentApp, currentVersion: app.getVersion(), pid: process.pid }
      if (isWin) {
        await startSwapWin(
          { scriptSource: join(process.resourcesPath, 'updater', 'swap.ps1'), ctx, systemRoot, extraEnv, quit: () => app.quit() },
          ready.stagedApp,
          ready.version
        )
      } else {
        startSwap(
          { scriptSource: join(process.resourcesPath, 'updater', 'swap.sh'), ctx, extraEnv, quit: () => app.quit() },
          ready.stagedApp,
          ready.version
        )
      }
      installer.markRestarting()
    } catch (err) {
      console.warn('[update] no se pudo iniciar el reemplazo:', err instanceof Error ? err.message : err)
      installer.fail('install')
    }
    return checker.getState()
  })

  let wasEnabled = settingsStore.get().checkUpdates
  settingsStore.onChange((s) => {
    if (s.checkUpdates === wasEnabled) return
    wasEnabled = s.checkUpdates
    checker.refresh()
    if (s.checkUpdates) void checker.check(false)
  })

  void refreshLocation()
  checker.start()
  app.once('will-quit', () => {
    clearInterval(timer)
    checker.stop()
  })
  return checker
}

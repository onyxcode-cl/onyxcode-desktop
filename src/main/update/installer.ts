import { createHash } from 'node:crypto'
import { constants as FS } from 'node:fs'
import { access } from 'node:fs/promises'
import { rawFsPromises } from './raw-fs'
import { spawn } from 'node:child_process'
import { dirname, join, resolve, sep } from 'node:path'
import { describeError, recordProblem } from '../diagnostics/problem-log'
import {
  APP_BUNDLE_NAME,
  IDLE_INSTALL,
  MANIFEST_MAX_BYTES,
  MAX_REDIRECTS,
  SIGNATURE_MAX_BYTES,
  UPDATE_PLATFORMS,
  ZIP_MAX_BYTES,
  isAllowedDownloadUrl,
  isSafeZipEntry,
  parseManifest,
  reduceInstall,
  validateManifest,
  type InstallErrorCode,
  type InstallEvent,
  type InstallState,
  type UpdateManifest,
  type UpdatePlatformSpec
} from '@shared/update-install'
import { UPDATE_TEAM_ID } from './config'
import { verifyWithKeys, type UpdateKey } from './signature'

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>
export interface RunResult {
  code: number
  stdout: string
  stderr: string
}
/** Ejecuta un binario con argumentos (NUNCA por una shell). */
export type RunFn = (
  cmd: string,
  args: string[],
  opts?: { env?: Record<string, string>; signal?: AbortSignal; timeoutMs?: number }
) => Promise<RunResult>

export interface FileKind {
  isFile: boolean
  isDirectory: boolean
  isSymlink: boolean
  /** Tamaño en bytes (solo ficheros; lo usa el instalador de Windows para cotejar con el índice del ZIP). */
  size?: number
}
export interface WriteHandle {
  write(chunk: Uint8Array): Promise<void>
  close(): Promise<void>
}
/** Acceso a disco que usa el instalador (inyectable en tests). */
export interface InstallerFs {
  mkdirp(path: string, mode: number): Promise<void>
  rmrf(path: string): Promise<void>
  openWrite(path: string): Promise<WriteHandle>
  lstat(path: string): Promise<FileKind>
  readdir(path: string): Promise<string[]>
  readlink(path: string): Promise<string>
  realpath(path: string): Promise<string>
  freeBytes(path: string): Promise<number>
}

export class InstallError extends Error {
  constructor(
    readonly code: InstallErrorCode,
    message: string
  ) {
    super(message)
  }
}

function downloadErrorCode(err: unknown): InstallErrorCode {
  if (err instanceof InstallError) return err.code
  if (typeof err === 'object' && err !== null && 'code' in err && (err.code === 'ENOSPC' || err.code === 'EDQUOT')) return 'space'
  return 'unknown'
}

export interface InstallerDeps {
  fetch: FetchLike
  run: RunFn
  fs: InstallerFs
  /** Carpeta de usuario de la app; el staging vive en `<userData>/update/staging/<versión>/`. */
  userData: string
  appId: string
  currentVersion: string
  repo: string
  /** `https://github.com` (en tests: el servidor local). */
  downloadBase: string
  allowLoopbackHttp: boolean
  keys: readonly UpdateKey[]
  userAgent: string
  /** Team ID exigido a la app descargada (por defecto `UPDATE_TEAM_ID`; vacío = no se comprueba). */
  teamId?: string
  onState: (s: InstallState) => void
  /** Corta la descarga si no llega ni un byte en este tiempo. */
  idleMs?: number
}

export interface ReadyUpdate {
  version: string
  tag: string
  manifest: UpdateManifest
  /** Ruta de la .app ya verificada, dentro del staging. */
  stagedApp: string
}

export const UNCOMPRESSED_FACTOR_LIMIT = 3
export const MAX_ENTRIES = 200_000

export function stagingRoot(userData: string): string {
  return join(userData, 'update', 'staging')
}

export class UpdateInstaller {
  private state: InstallState = IDLE_INSTALL
  private ready: ReadyUpdate | null = null
  private abort: AbortController | null = null
  protected cancelled = false
  private running: Promise<void> | null = null
  private discarding: Promise<void> = Promise.resolve()
  /** Plataforma de los assets (manifiesto, firma, ZIP). La subclase de Windows la cambia; el Mac queda como siempre. */
  protected readonly spec: UpdatePlatformSpec = UPDATE_PLATFORMS['darwin-arm64']

  constructor(protected readonly d: InstallerDeps) {}

  /** Gancho: borra lo que la plataforma deja fuera de `<userData>/update/staging/<versión>` (Windows: carpeta hermana del destino). */
  protected async discardExtra(_version: string): Promise<void> {}

  getState(): InstallState {
    return this.state
  }

  getReady(): ReadyUpdate | null {
    return this.state.phase === 'ready' ? this.ready : null
  }

  protected emit(e: InstallEvent): void {
    const next = reduceInstall(this.state, e)
    if (next === this.state) return
    this.state = next
    this.d.onState(next)
  }

  /** Descarga y verifica la versión indicada (la que el aviso ya conoce). No ejecuta nada del staging. */
  download(release: { version: string; tag: string }): Promise<void> {
    if (this.running) return this.running
    const before = this.state.phase
    if (before !== 'idle' && before !== 'error' && before !== 'cancelled') return Promise.resolve()
    this.cancelled = false
    this.ready = null
    this.abort = new AbortController()
    this.emit({ type: 'start', version: release.version })
    const p = this.run(release)
      .catch((err: unknown) => {
        if (this.cancelled) return
        const code = downloadErrorCode(err)
        console.warn(`[update] descarga fallida (${code}): ${err instanceof Error ? err.message : String(err)}`)
        const e = describeError(err)
        recordProblem({
          source: 'update',
          level: 'warn',
          message: `descarga de la actualización fallida (${code}): ${e.message}`,
          stack: e.stack
        })
        this.emit({ type: 'fail', code })
        this.discard(release.version)
      })
      .finally(() => {
        this.running = null
        this.abort = null
      })
    this.running = p
    return p
  }

  /** Muestra como error el resultado de un reemplazo anterior que no salió bien (lo deja swap.sh). */
  preset(code: InstallErrorCode, version: string): void {
    if (this.state.phase !== 'idle') return
    this.state = { phase: 'error', version, received: 0, total: 0, code }
    recordProblem({ source: 'update', message: `la actualización a ${version} no se completó (${code})` })
    this.d.onState(this.state)
  }

  cancel(): void {
    if (this.state.phase !== 'downloading' && this.state.phase !== 'verifying') return
    this.cancelled = true
    this.abort?.abort()
    this.emit({ type: 'cancel' })
    const v = this.state.version
    if (v) this.discard(v, this.running)
  }

  /** Borra lo descargado de una versión, después de `after` y de lo que ya se estuviera borrando. */
  private discard(version: string, after: Promise<void> | null = null): void {
    this.discarding = Promise.all([this.discarding, after]).then(async () => {
      await Promise.all([
        this.d.fs.rmrf(join(stagingRoot(this.d.userData), version)).catch(() => undefined),
        this.discardExtra(version).catch(() => undefined)
      ])
    })
  }

  /** Termina cuando lo cancelado o descartado ya está recogido: una descarga nueva usa las mismas carpetas. */
  settled(): Promise<void> {
    return this.discarding
  }

  /** Un reintento puede avisar que sigue ocupado. Nunca se libera la carpeta mientras el extractor pueda escribir en ella. */
  async waitForCleanup(): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        this.settled().then(() => true),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), 15_000)
        })
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  /** Descarta una actualización ya lista o con error (vuelve a «idle»). */
  reset(): void {
    if (this.state.phase === 'ready') {
      const v = this.state.version
      this.ready = null
      if (v) this.discard(v)
    }
    this.emit({ type: 'reset' })
  }

  /**
   * Justo antes de sustituir: vuelve a verificar la .app del staging (recorrido, firma, Info.plist), comprueba que la carpeta
   * instalada sigue valiendo y pasa a «installing». Devuelve lo que necesita `swap.ts`, o null si mientras tanto se canceló u
   * otra llamada se adelantó: entonces no hay nada que sustituir ni error que mostrar.
   */
  async beginInstall(locationValid: () => Promise<boolean>): Promise<ReadyUpdate | null> {
    const r = this.getReady()
    if (!r) throw new InstallError('install', 'no hay una actualización lista')
    try {
      await this.verifyApp(r.stagedApp, r.manifest)
      if (!(await locationValid())) throw new InstallError('location', 'la carpeta instalada ya no se puede actualizar')
    } catch (err) {
      if (this.getReady() !== r) return null
      this.emit({ type: 'install' })
      this.emit({ type: 'fail', code: err instanceof InstallError ? err.code : 'unknown' })
      throw err
    }
    if (this.getReady() !== r) return null
    this.emit({ type: 'install' })
    return r
  }

  markRestarting(): void {
    this.emit({ type: 'restarting' })
  }

  fail(code: InstallErrorCode): void {
    if (this.state.phase === 'ready') this.emit({ type: 'install' })
    this.emit({ type: 'fail', code })
  }

  // ---- descarga ----------------------------------------------------------------------------

  private async run(release: { version: string; tag: string }): Promise<void> {
    const { d } = this
    const signal = (this.abort as AbortController).signal
    const dir = join(stagingRoot(d.userData), release.version)
    await d.fs.rmrf(dir)
    await d.fs.mkdirp(dir, 0o700)

    const base = `${d.downloadBase.replace(/\/+$/, '')}/${d.repo}/releases/download/${encodeURIComponent(release.tag)}`
    const manifestBytes = await this.fetchSmall(`${base}/${this.spec.manifestName}`, MANIFEST_MAX_BYTES, signal)
    const sigBytes = await this.fetchSmall(`${base}/${this.spec.manifestSigName}`, SIGNATURE_MAX_BYTES, signal)

    // 1. La firma manda: primero se verifica sobre los bytes exactos y solo después se interpreta el JSON.
    const keyId = verifyWithKeys(manifestBytes, sigBytes.toString('utf8'), d.keys)
    if (keyId === null) throw new InstallError('signature', 'firma del manifiesto no válida')
    let manifest: UpdateManifest | null = null
    try {
      manifest = parseManifest(JSON.parse(manifestBytes.toString('utf8')), this.spec.id)
    } catch {
      manifest = null
    }
    if (!manifest) throw new InstallError('manifest', 'manifiesto con forma no válida')
    const check = validateManifest(manifest, { appId: d.appId, current: d.currentVersion, tag: release.tag, keyId })
    if (!check.ok) throw new InstallError(check.code, check.reason)
    if (manifest.version !== release.version) throw new InstallError('manifest', 'la versión no es la del aviso')

    // 2. Estimación inicial. Cada plataforma vuelve a medir en el volumen de extracción con el ZIP ya descargado.
    const free = await d.fs.freeBytes(dir)
    if (free < manifest.zip.size * UNCOMPRESSED_FACTOR_LIMIT) throw new InstallError('space', 'espacio insuficiente')

    // 3. ZIP: tamaño firmado como tope real de lectura + hash incremental.
    const zipPath = join(dir, manifest.zip.name)
    await this.downloadZip(`${base}/${manifest.zip.name}`, manifest, zipPath, signal)
    if (this.cancelled) return

    // 4. Verificación; nada del staging se ejecuta antes de «installing».
    this.emit({ type: 'verifying' })
    const stagedApp = await this.extractAndVerify(zipPath, dir, manifest)
    if (this.cancelled) return
    this.ready = { version: manifest.version, tag: manifest.tag, manifest, stagedApp }
    this.emit({ type: 'ready' })
  }

  /** GET con redirecciones a mano: ≤3 saltos, solo hosts permitidos, sin credenciales. */
  private async fetchFollow(url: string, signal: AbortSignal, idle: { touch(): void; signal: AbortSignal }): Promise<Response> {
    let current = url
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!isAllowedDownloadUrl(current, this.d.allowLoopbackHttp)) throw new InstallError('network', 'destino de descarga no permitido')
      idle.touch()
      let res: Response
      try {
        res = await this.d.fetch(current, {
          method: 'GET',
          headers: { Accept: 'application/octet-stream', 'User-Agent': this.d.userAgent },
          redirect: 'manual',
          credentials: 'omit',
          signal: AbortSignal.any([signal, idle.signal])
        })
      } catch (err) {
        throw new InstallError('network', err instanceof Error ? err.message : 'sin conexión')
      }
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const loc = res.headers.get('location')
        await res.body?.cancel().catch(() => undefined)
        if (!loc) throw new InstallError('network', 'redirección sin destino')
        try {
          current = new URL(loc, current).href
        } catch {
          throw new InstallError('network', 'redirección no válida')
        }
        continue
      }
      if (res.status !== 200) {
        await res.body?.cancel().catch(() => undefined)
        throw new InstallError('network', `HTTP ${res.status}`)
      }
      return res
    }
    throw new InstallError('network', 'demasiadas redirecciones')
  }

  private idleGuard(): { touch(): void; signal: AbortSignal; stop(): void } {
    const ctl = new AbortController()
    const ms = this.d.idleMs ?? 30_000
    let t: ReturnType<typeof setTimeout> | null = null
    const touch = (): void => {
      if (t) clearTimeout(t)
      t = setTimeout(() => ctl.abort(), ms)
      t.unref?.()
    }
    return {
      touch,
      signal: ctl.signal,
      stop: () => {
        if (t) clearTimeout(t)
      }
    }
  }

  private async fetchSmall(url: string, max: number, signal: AbortSignal): Promise<Buffer> {
    const idle = this.idleGuard()
    try {
      const res = await this.fetchFollow(url, signal, idle)
      const declared = Number(res.headers.get('content-length'))
      if (Number.isFinite(declared) && declared > max) throw new InstallError('manifest', 'respuesta demasiado grande')
      const reader = res.body?.getReader()
      if (!reader) throw new InstallError('manifest', 'respuesta vacía')
      const chunks: Uint8Array[] = []
      let total = 0
      try {
        for (;;) {
          idle.touch()
          const { done, value } = await reader.read()
          if (done) break
          total += value.byteLength
          if (total > max) {
            await reader.cancel().catch(() => undefined)
            throw new InstallError('manifest', 'respuesta demasiado grande')
          }
          chunks.push(value)
        }
      } catch (err) {
        if (err instanceof InstallError) throw err
        throw new InstallError('network', 'lectura interrumpida')
      }
      if (total === 0) throw new InstallError('manifest', 'respuesta vacía')
      return Buffer.concat(chunks)
    } finally {
      idle.stop()
    }
  }

  private async downloadZip(url: string, m: UpdateManifest, dest: string, signal: AbortSignal): Promise<void> {
    const size = Math.min(m.zip.size, ZIP_MAX_BYTES)
    const idle = this.idleGuard()
    const hash = createHash('sha256')
    try {
      const res = await this.fetchFollow(url, signal, idle)
      const declared = Number(res.headers.get('content-length'))
      if (Number.isFinite(declared) && res.headers.has('content-length') && declared !== size)
        throw new InstallError('size', 'tamaño declarado distinto del firmado')
      const reader = res.body?.getReader()
      if (!reader) throw new InstallError('network', 'respuesta vacía')
      let out: WriteHandle | undefined
      try {
        out = await this.d.fs.openWrite(dest)
        let received = 0
        let lastPct = -1
        for (;;) {
          idle.touch()
          const { done, value } = await reader.read().catch(() => {
            throw new InstallError('network', 'descarga interrumpida')
          })
          if (done) break
          received += value.byteLength
          if (received > size) throw new InstallError('size', 'la descarga supera el tamaño firmado')
          hash.update(value)
          await out.write(value)
          const pct = Math.floor((received / size) * 100)
          if (pct !== lastPct) {
            lastPct = pct
            this.emit({ type: 'progress', received, total: size })
          }
        }
        if (received !== size) throw new InstallError('size', 'descarga incompleta')
        if (hash.digest('hex') !== m.zip.sha256) throw new InstallError('hash', 'SHA-256 distinto del firmado')
      } catch (err) {
        // Al recoger una descarga fallida, conservar el error original.
        void reader.cancel().catch(() => undefined)
        await out?.close().catch(() => undefined)
        throw err
      }
      // Un fallo diferido de escritura al cerrar también invalida el ZIP.
      await out.close()
    } finally {
      idle.stop()
    }
  }

  // ---- verificación ------------------------------------------------------------------------

  protected async extractZip(cmd: string, args: string[], volume: string): Promise<void> {
    if (this.cancelled) throw new InstallError('unknown', 'cancelado')
    const ex = await this.d.run(cmd, args, { signal: this.abort?.signal, timeoutMs: 10 * 60_000 })
    if (this.cancelled) throw new InstallError('unknown', 'cancelado')
    if (ex.code === 0) return
    // Tras una extracción parcial ya se han consumido bytes. Ni comparar con el total original ni interpretar stderr es fiable.
    const free = await this.d.fs.freeBytes(volume).catch(() => null)
    if (free !== null && free <= 0) throw new InstallError('space', 'sin espacio durante la extracción')
    throw new InstallError('zip', 'no se pudo extraer el ZIP')
  }

  protected async extractAndVerify(zipPath: string, dir: string, m: UpdateManifest): Promise<string> {
    const { run } = this.d
    // 2. Listado con zipinfo: cada entrada validada ANTES de extraer nada.
    const list = await run('/usr/bin/zipinfo', ['-1', zipPath])
    if (list.code !== 0) throw new InstallError('zip', 'no se pudo listar el ZIP')
    const entries = list.stdout.split('\n').filter((l) => l.length > 0)
    if (entries.length === 0 || entries.length > MAX_ENTRIES) throw new InstallError('zip', 'listado del ZIP no válido')
    for (const e of entries)
      if (!isSafeZipEntry(e)) throw new InstallError('zip', `entrada no permitida: ${JSON.stringify(e.slice(0, 80))}`)
    // Tope de tamaño descomprimido (ZIP bomba), independiente del espacio disponible.
    const totals = await run('/usr/bin/zipinfo', ['-t', zipPath])
    const uncompressed = /(\d+) bytes uncompressed/.exec(totals.stdout)?.[1]
    if (totals.code !== 0 || !uncompressed) throw new InstallError('zip', 'no se pudo medir el ZIP')
    if (Number(uncompressed) > m.zip.size * UNCOMPRESSED_FACTOR_LIMIT + 1024 * 1024 * 1024)
      throw new InstallError('zip', 'el ZIP se expande demasiado')
    if (this.cancelled) throw new InstallError('unknown', 'cancelado')
    if ((await this.d.fs.freeBytes(dir)) < Number(uncompressed)) throw new InstallError('space', 'espacio insuficiente para extraer el ZIP')
    if (this.cancelled) throw new InstallError('unknown', 'cancelado')

    // 3. Extracción con ditto en una carpeta propia del staging.
    const extractDir = join(dir, 'extract')
    await this.d.fs.mkdirp(extractDir, 0o700)
    await this.extractZip('/usr/bin/ditto', ['-x', '-k', zipPath, extractDir], dir)
    const app = join(extractDir, APP_BUNDLE_NAME)
    await this.verifyApp(app, m)
    // 8. La app descargada no debe llevar cuarentena.
    await run('/usr/bin/xattr', ['-dr', 'com.apple.quarantine', app])
    return app
  }

  /** Pasos 4 a 7: recorrido lstat, `codesign --verify`, identificador de firma y Info.plist. */
  async verifyApp(app: string, m: UpdateManifest): Promise<void> {
    const { run } = this.d
    const st = await this.d.fs.lstat(app).catch(() => null)
    if (!st || !st.isDirectory || st.isSymlink) throw new InstallError('zip', 'falta Lazunox.app')
    await this.walk(app)

    const cs = await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
    if (cs.code !== 0) throw new InstallError('signing', 'la firma del paquete no es coherente')
    const dv = await run('/usr/bin/codesign', ['-dv', app])
    const ident = /^Identifier=(.*)$/m.exec(`${dv.stderr}\n${dv.stdout}`)?.[1]?.trim()
    if (dv.code !== 0 || ident !== this.d.appId) throw new InstallError('signing', 'identificador de firma distinto')
    const team = this.d.teamId ?? UPDATE_TEAM_ID
    if (team !== '') {
      // Un valor mal formado se trata como configuración rota (falla cerrado): nunca se interpola en un requisito sin validar.
      if (!/^[A-Z0-9]{10}$/.test(team)) throw new InstallError('signing', 'UPDATE_TEAM_ID mal formado')
      const rq = await run('/usr/bin/codesign', [
        '--verify',
        '--strict',
        `-R=anchor apple generic and certificate leaf[subject.OU] = "${team}"`,
        app
      ])
      if (rq.code !== 0) throw new InstallError('signing', 'la app descargada no está firmada por el equipo esperado')
    }

    const plist = join(app, 'Contents', 'Info.plist')
    const id = await run('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', plist])
    const ver = await run('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', plist])
    if (id.code !== 0 || id.stdout.trim() !== m.appId) throw new InstallError('signing', 'Info.plist: identificador distinto')
    if (ver.code !== 0 || ver.stdout.trim() !== m.version) throw new InstallError('downgrade', 'Info.plist: versión distinta de la firmada')
  }

  /** Todo symlink debe resolverse dentro de la .app; nada de dispositivos, FIFOs ni sockets. */
  private async walk(root: string): Promise<void> {
    const realRoot = await this.d.fs.realpath(root)
    const inside = (p: string): boolean => p === realRoot || p.startsWith(realRoot + sep)
    const visit = async (dir: string): Promise<void> => {
      for (const name of await this.d.fs.readdir(dir)) {
        const p = join(dir, name)
        const k = await this.d.fs.lstat(p)
        if (k.isSymlink) {
          const target = await this.d.fs.readlink(p)
          if (target.startsWith('/') || target.includes('\0')) throw new InstallError('zip', `symlink absoluto: ${name}`)
          let real: string
          try {
            real = await this.d.fs.realpath(p)
          } catch {
            // Enlace colgante: se resuelve a mano desde la carpeta real que lo contiene.
            real = resolve(await this.d.fs.realpath(dirname(p)), target)
          }
          if (!inside(real)) throw new InstallError('zip', `symlink fuera de la app: ${name}`)
        } else if (k.isDirectory) await visit(p)
        else if (!k.isFile) throw new InstallError('zip', `tipo de archivo no permitido: ${name}`)
      }
    }
    await visit(root)
  }
}

// ---- implementaciones reales ---------------------------------------------------------------

export function nodeInstallerFs(): InstallerFs {
  const { lstat, mkdir, open, readdir, readlink, realpath, rm, statfs } = rawFsPromises()
  return {
    mkdirp: async (p, mode) => void (await mkdir(p, { recursive: true, mode })),
    rmrf: (p) => rm(p, { recursive: true, force: true }),
    openWrite: async (p) => {
      const file = await open(p, 'wx', 0o600)
      return {
        write: (chunk) => file.writeFile(chunk),
        close: () => file.close()
      }
    },
    lstat: async (p) => {
      const s = await lstat(p)
      return { isFile: s.isFile(), isDirectory: s.isDirectory(), isSymlink: s.isSymbolicLink(), size: s.size }
    },
    readdir: (p) => readdir(p),
    readlink: (p) => readlink(p),
    realpath: (p) => realpath(p),
    freeBytes: async (p) => {
      const s = await statfs(p)
      return Number(s.bavail) * Number(s.bsize)
    }
  }
}

/** Comprueba permiso de escritura (para validar el lugar de instalación). */
export async function canWrite(p: string): Promise<boolean> {
  try {
    await access(p, FS.W_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Los extractores son procesos directos. Tras cancelar se espera el cierre de sus tuberías antes de reutilizar
 * el directorio. Una señal fallida también puede emitir error mientras el proceso sigue escribiendo.
 */
export function runUpdateTool(
  cmd: string,
  args: string[],
  env: Record<string, string>,
  windowsHide: boolean,
  opts?: Parameters<RunFn>[2]
): Promise<RunResult> {
  return new Promise((ok) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide, env })
    let stdout = ''
    let stderr = ''
    let stopped = false
    let exited = false
    let failed = false
    let deadline: ReturnType<typeof setTimeout> | undefined
    let force: ReturnType<typeof setTimeout> | undefined
    const kill = (signal: NodeJS.Signals): void => {
      if (exited) return
      try {
        child.kill(signal)
      } catch {
        // El cierre sigue siendo la única confirmación de que el proceso ya no escribe.
      }
    }
    const stop = (): void => {
      if (stopped || exited) return
      stopped = true
      force = setTimeout(() => kill('SIGKILL'), 2000)
      kill('SIGTERM')
    }
    const cleanup = (): void => {
      exited = true
      if (deadline) clearTimeout(deadline)
      if (force) clearTimeout(force)
      opts?.signal?.removeEventListener('abort', stop)
    }
    child.stdout.on('data', (b: Buffer) => (stdout = (stdout + b.toString('utf8')).slice(-8 * 1024 * 1024)))
    child.stderr.on('data', (b: Buffer) => (stderr = (stderr + b.toString('utf8')).slice(-64 * 1024)))
    child.on('error', (e) => {
      failed = true
      stderr = (stderr + e.message).slice(-64 * 1024)
      if (child.pid === undefined) {
        cleanup()
        ok({ code: 127, stdout, stderr })
      }
    })
    child.once('exit', cleanup)
    child.once('close', (code) => {
      cleanup()
      ok({ code: failed ? 127 : stopped ? 1 : (code ?? 1), stdout, stderr })
    })
    if (opts?.timeoutMs !== undefined) deadline = setTimeout(stop, opts.timeoutMs)
    if (opts?.signal?.aborted) stop()
    else opts?.signal?.addEventListener('abort', stop, { once: true })
  })
}

export const nodeRun: RunFn = (cmd, args, opts) => runUpdateTool(cmd, args, { PATH: '/usr/bin:/bin', LC_ALL: 'C' }, false, opts)

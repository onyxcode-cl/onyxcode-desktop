/**
 * Control total en Windows, con la plataforma inyectada: lo que `control-total.e2e.ts` comprueba del gestor en macOS. Allí no usa WSL: exige
 * Tareas y Control del PC, consentimiento del equipo y (en `sandbox.win.test.ts`) que Lazunox no corra elevado.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const HOME = 'C:\\Users\\Ben'
const DOCS = 'C:\\Users\\Ben\\Documents'
const state = vi.hoisted(() => ({ userData: '', policy: null as null | Record<string, unknown>, dirs: new Set<string>() }))
const started = vi.hoisted(() => [] as Array<Record<string, unknown>>)
const stopped = vi.hoisted(() => [] as string[])

vi.mock('node:os', async (original) => ({ ...(await original<object>()), homedir: () => 'C:\\Users\\Ben' }))
// Las rutas `C:\…` salen del disco doble; el resto (userData temporal) es el disco real.
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>()
  return {
    ...real,
    statSync: (p: string, ...rest: []) => {
      if (!/^[A-Z]:\\/.test(String(p))) return real.statSync(p, ...rest)
      if (!state.dirs.has(p)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return { isDirectory: () => true }
    }
  }
})
vi.mock('../project-profile', () => ({ projectProfiles: () => ({ accessOf: () => 'comandos' }) }))
vi.mock('electron', () => ({
  app: { getPath: () => state.userData, getAppPath: () => '/nonexistent', isPackaged: false, getVersion: () => '0' }
}))
vi.mock('../embedded-browser/service', () => ({ embeddedBrowser: {} }))
vi.mock('../embedded-browser/mcp-server', () => ({
  embeddedBrowserMcp: { setApi: () => undefined, configFor: async () => null, revokeToken: () => undefined }
}))
vi.mock('./policy', () => ({ loadManagedPolicy: () => state.policy, isHostCommandsDisabled: () => false }))
vi.mock('../migrations/migrate-folder-scratch', () => ({ migrateFolderScratch: () => undefined }))
vi.mock('./sandbox', () => ({
  sandboxKey: (f: string) => f.replace(/[^A-Za-z0-9]/g, '_'),
  startTasksServer: async (folder: string, opts: Record<string, unknown>) => {
    started.push({ folder, ...opts })
    return {
      folder,
      baseUrl: 'http://127.0.0.1:1',
      authorization: 'x',
      sandboxed: !opts.noSandbox,
      version: '0',
      pid: undefined,
      stop: async () => void stopped.push(folder),
      paths: { map: { kind: 'identity' }, directory: folder }
    }
  }
}))

import { FULL_ACCESS_NOT_GRANTED } from '@shared/ipc-tasks'
import { TasksManager } from './manager'
import { createWinHost } from './win-context'

const host = createWinHost({
  env: {
    USERPROFILE: HOME,
    SystemRoot: 'C:\\Windows',
    ProgramData: 'C:\\ProgramData',
    ProgramFiles: 'C:\\Program Files',
    LOCALAPPDATA: 'C:\\Users\\Ben\\AppData\\Local'
  },
  userData: 'C:\\Users\\Ben\\AppData\\Roaming\\Lazunox',
  execPath: 'C:\\Users\\Ben\\AppData\\Local\\Programs\\Lazunox\\Lazunox.exe',
  readDrives: async () => [{ letter: 'C', kind: 'fixed' }],
  fs: {
    lstat: (p) => {
      if (!state.dirs.has(p)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return { isSymbolicLink: () => false }
    },
    readdir: () => [],
    realpath: (p) => p,
    isDirectory: (p) => state.dirs.has(p)
  }
})
const make = (): TasksManager => new TasksManager({ platform: 'win32', win: host, tasksWin: true, computerWin: true })
const saved = (): Record<string, unknown> =>
  JSON.parse(readFileSync(join(state.userData, 'tasks-folders.json'), 'utf8')) as Record<string, unknown>

beforeEach(() => {
  state.userData = mkdtempSync(join(tmpdir(), 'lzx-full-win-'))
  state.policy = null
  state.dirs = new Set(['C:\\', 'C:\\Users', HOME, DOCS])
  started.length = 0
  stopped.length = 0
})
afterEach(() => rmSync(state.userData, { recursive: true, force: true }))

it('con el consentimiento arranca sin carpeta autorizada, fuera de WSL y en la carpeta personal', async () => {
  const m = make()
  await expect(m.start(HOME, true)).rejects.toThrow(FULL_ACCESS_NOT_GRANTED)
  const at = m.grantFullAccessConsent()
  expect(m.grantFullAccessConsent()).toBe(at)
  expect(m.fullAccessState()).toEqual({ consentAt: at, workspace: HOME, home: HOME, disabled: false })
  const conn = await m.start(HOME, true)
  expect(conn).toMatchObject({ folder: HOME, fullAccess: true })
  expect(started).toEqual([expect.objectContaining({ folder: HOME, platform: 'win32', noSandbox: true, winFullAccess: true })])
  expect(m.listFolders()).toEqual([])
  expect(saved()).toMatchObject({ fullAccessConsentAt: at, folders: [] })
  await m.stopAll()
})

it('el modo aislado sigue pidiendo una carpeta y rechaza la personal; al elegirla arranca sin los permisos de Control total', async () => {
  const m = make()
  m.grantFullAccessConsent()
  await m.refreshPolicy()
  await expect(m.start(HOME, false)).rejects.toThrow()
  expect(() => m.approveFolder(HOME)).toThrow()
  await expect(m.start(DOCS, false)).rejects.toThrow()
  expect(started).toEqual([])
  m.approveFolder(DOCS)
  expect(await m.start(DOCS, false)).toMatchObject({ folder: DOCS, fullAccess: false })
  expect(started).toEqual([expect.objectContaining({ folder: DOCS, noSandbox: false, winFullAccess: false })])
  await m.stopAll()
})

it('retirar el consentimiento detiene Control total, lo borra del disco y vuelve a exigirlo', async () => {
  const m = make()
  m.grantFullAccessConsent()
  await m.start(HOME, true)
  await m.revokeFullAccessConsent()
  expect(stopped).toEqual([HOME])
  expect(m.liveServers()).toEqual([])
  expect(m.fullAccessState().consentAt).toBeNull()
  expect(saved()).not.toHaveProperty('fullAccessConsentAt')
  await expect(m.start(HOME, true)).rejects.toThrow(FULL_ACCESS_NOT_GRANTED)
})

it('la política de la organización lo impide aunque haya consentimiento', async () => {
  const m = make()
  m.grantFullAccessConsent()
  state.policy = { disableFullAccess: true }
  expect(m.fullAccessState()).toMatchObject({ consentAt: null, disabled: true })
  await expect(m.start(HOME, true)).rejects.toThrow(FULL_ACCESS_NOT_GRANTED)
  expect(started).toEqual([])
})

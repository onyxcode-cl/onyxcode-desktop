import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ENGINE_EXPERIMENTS_DEFAULTS } from '@shared/engine-experiments'

const state = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  root: '',
  steps: [] as string[],
  capabilities: [] as string[],
  release: (): void => undefined
}))
vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => state.root, getAppPath: () => state.root } }))
vi.mock('../runtimes/service', () => ({ runtimesService: () => ({ bins: () => ({ node: null, uv: null, npmCli: null }) }) }))
vi.mock('./shell-bg-bundled', () => ({ bundledShellBgPath: () => null }))
vi.mock('../tasks/mcp-tasks', () => ({ MCP_ENV_WRAPPER: [] }))
vi.mock('node:child_process', async (orig) => ({
  ...(await orig<typeof import('node:child_process')>()),
  spawn: () =>
    Object.assign(new EventEmitter(), {
      pid: 4242,
      exitCode: null,
      signalCode: null,
      stdout: new EventEmitter(),
      stderr: new EventEmitter()
    })
}))
vi.mock('./engine-trust', () => ({ engineTrust: { declareAll: async () => (state.steps.push('confianza'), []) } }))
vi.mock('../store', () => ({ settingsStore: { get: () => state.settings } }))
vi.mock('../extras/mcp-config', () => ({
  appOpencodeConfigEnv: () => ({}),
  readAppMcpConfig: () => ({ path: '/x', servers: {} }),
  readAppPermission: () => ({})
}))
vi.mock('./code-mcp-permission', async (orig) => ({
  ...(await orig<typeof import('./code-mcp-permission')>()),
  readGlobalOpencodeConfig: () => ({ servers: [], permission: {} })
}))
vi.mock('../tasks/opencode-config', () => ({ getOpencodeEnv: () => ({}) }))
vi.mock('../embedded-browser/mcp-server', () => ({ embeddedBrowserMcp: { setApi: () => {}, configFor: async () => null } }))
vi.mock('../embedded-browser/service', () => ({ embeddedBrowser: {} }))
vi.mock('../documents', () => ({ documentsMcp: { configFor: async () => null, revokeToken: () => false } }))
vi.mock('../diagnostics/problem-log', () => ({ recordProblem: () => {} }))
vi.mock('../util/net', () => ({
  getFreePort: async () => 4999,
  waitForHealth: async (_url: string, _auth: string, _child: unknown, o: { onCapabilities?: (list: string[]) => void }) => {
    state.steps.push('salud')
    o.onCapabilities?.(state.capabilities)
    return '1.19.0'
  }
}))
vi.mock('./pids', () => ({ killTree: () => [], killPids: () => {}, trackPid: () => {}, untrackPid: () => {} }))
// Sin red: el catálogo no llega hasta que la prueba lo suelta.
vi.mock('./catalog-wait', () => ({
  catalogFile: () => '/x',
  waitForCatalog: () => {
    state.steps.push('espera')
    return new Promise<string>((ok) => (state.release = () => ok('timeout')))
  }
}))
vi.mock('../process/disclaim', () => ({ withDisclaim: (command: string, args: string[]) => ({ command, args, disclaimed: false }) }))

import { bundledBinaryName, OpencodeServer } from './server'

const executable = (...path: string[]): string => {
  const file = join(state.root, ...path)
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, '#!/bin/sh\n')
  chmodSync(file, 0o755)
  return file
}

describe('arranque sin catálogo de modelos', () => {
  const saved = { bin: process.env.OPENCODE_BIN, dir: process.env.LAZUNOX_TEST_BUNDLED_DIR, resources: process.resourcesPath }
  const resources = (path: string): void => {
    Object.defineProperty(process, 'resourcesPath', { value: path, configurable: true, writable: true })
  }
  beforeEach(() => {
    delete process.env.OPENCODE_BIN
    delete process.env.LAZUNOX_TEST_BUNDLED_DIR
    state.root = mkdtempSync(join(tmpdir(), 'lzx-arranque-'))
    state.steps = []
    state.capabilities = ['aviso-turno']
    state.settings = { engineExperiments: ENGINE_EXPERIMENTS_DEFAULTS, language: 'es', opencodeBin: '' }
    resources(state.root)
    executable('opencode', bundledBinaryName())
  })
  afterEach(() => {
    if (saved.bin !== undefined) process.env.OPENCODE_BIN = saved.bin
    if (saved.dir !== undefined) process.env.LAZUNOX_TEST_BUNDLED_DIR = saved.dir
    resources(saved.resources)
    rmSync(state.root, { recursive: true, force: true })
  })
  const server = (): OpencodeServer => new OpencodeServer({ chatDirectory: join(state.root, 'chat') })

  it('el motor incluido que adopta el catálogo tardío queda listo sin esperarlo, y con la confianza ya declarada', async () => {
    const s = server()
    await s.start()
    expect(s.getEngine()?.source).toBe('bundled')
    expect(s.getStatus().state).toBe('ready')
    expect(state.steps).toEqual(['salud', 'confianza'])
  })

  // lazunox.41 y anteriores no declaran nada y se quedarían con la lista de respaldo. Uno elegido en Ajustes puede ser una compilación intermedia.
  it.each([
    ['incluido, sin capacidades', 'bundled', []],
    ['incluido, con otra capacidad', 'bundled', ['otra']],
    ['elegido en Ajustes', 'settings', ['aviso-turno']]
  ] as const)('se sigue esperando antes de quedar listo: %s', async (_name, source, capabilities) => {
    if (source === 'settings') state.settings.opencodeBin = executable('propio', bundledBinaryName())
    state.capabilities = [...capabilities]
    const s = server()
    const started = s.start()
    await vi.waitFor(() => expect(state.steps).toEqual(['salud', 'espera']))
    expect(s.getStatus().state).toBe('starting')
    expect(s.getConnection()).toBeNull()
    state.release()
    await started
    expect(s.getEngine()?.source).toBe(source)
    expect(state.steps).toEqual(['salud', 'espera', 'confianza'])
  })
})

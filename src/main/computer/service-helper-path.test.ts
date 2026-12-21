import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ app: '', packaged: false }))
vi.mock('electron', () => ({
  app: {
    getPath: () => h.app,
    getAppPath: () => h.app,
    get isPackaged() {
      return h.packaged
    }
  },
  globalShortcut: { register: () => true, unregister: () => undefined },
  powerMonitor: { on: () => undefined },
  shell: { openExternal: async () => undefined },
  systemPreferences: { isTrustedAccessibilityClient: () => true, getMediaAccessStatus: () => 'granted' }
}))

import { ComputerService } from './service'

describe('ComputerService.helperPath en pruebas', () => {
  const dirs: string[] = []
  afterEach(() => {
    h.packaged = false
    delete process.env.COMPUTER_TEST_NO_REPO_HELPER
    process.env.COMPUTER_TEST_NO_REPO_HELPER = '1'
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it('con la guarda de pruebas nunca devuelve un helper que viva bajo el directorio de trabajo (el real compilado del repo)', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'lzx-hp-'))
    dirs.push(tmp)
    h.app = tmp
    const svc = new ComputerService()
    const p = svc.helperPath()
    expect(p === null || !p.startsWith(process.cwd())).toBe(true)
  })

  it('un helper falso fuera del repo (en una carpeta temporal) sí se resuelve', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'lzx-hp-'))
    dirs.push(tmp)
    h.app = tmp
    // Misma ruta que `helperCandidates` de cada plataforma (macOS: bin/cu-helper; Windows: win/bin/cu-helper.exe).
    const win = process.platform === 'win32'
    const bin = join(tmp, 'resources', 'computer-use', ...(win ? ['win', 'bin'] : ['bin']))
    const name = win ? 'cu-helper.exe' : 'cu-helper'
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, name), '#!/bin/sh\n', { mode: 0o755 })
    const svc = new ComputerService()
    expect(svc.helperPath()).toBe(join(bin, name))
  })
  it('una app instalada nunca usa el helper de desarrollo de otra copia', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'lzx-hp-'))
    dirs.push(tmp)
    h.app = tmp
    h.packaged = true
    const win = process.platform === 'win32'
    const name = win ? 'cu-helper.exe' : 'cu-helper'
    const dev = join(tmp, 'resources', 'computer-use', ...(win ? ['win', 'bin'] : ['bin']))
    mkdirSync(dev, { recursive: true })
    writeFileSync(join(dev, name), '')
    const previous = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
    const resourcesPath = join(tmp, 'installed')
    Object.defineProperty(process, 'resourcesPath', { configurable: true, value: resourcesPath })
    try {
      const svc = new ComputerService()
      expect(svc.helperPath()).toBeNull()
      const packaged = join(resourcesPath, 'computer-use', 'bin')
      mkdirSync(packaged, { recursive: true })
      writeFileSync(join(packaged, name), '')
      expect(svc.helperPath()).toBe(join(packaged, name))
    } finally {
      if (previous) Object.defineProperty(process, 'resourcesPath', previous)
      else Reflect.deleteProperty(process, 'resourcesPath')
    }
  })
})

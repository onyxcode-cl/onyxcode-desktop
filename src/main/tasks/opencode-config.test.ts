/**
 * Agentes del bundle y refresco de `userData/opencode-config/agents/`: al cambiar de versión, el
 * agente antiguo (con el nombre anterior) debe BORRARSE (si no, OpenCode seguiría cargando un agente huérfano).
 */
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LEGACY_AGENT_ID } from '../migrations/legacy-names'
import { posixOnly } from '../../test/platform'

let userData = ''
let version = '0.2.2'

vi.mock('electron', () => ({
  net: {},
  app: {
    getPath: () => userData,
    getAppPath: () => process.cwd(),
    isPackaged: true,
    getVersion: () => version
  }
}))

beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'lazunox-ocfg-'))
  vi.resetModules()
})
afterEach(() => rmSync(userData, { recursive: true, force: true }))

const agentsOf = (dir: string): string[] => readdirSync(join(dir, 'agents')).sort()

describe('agentes del bundle', () => {
  it('los ids del bundle son exactamente chat, computer, lazunox-chat-helper, lazunox-helper y tasks', async () => {
    const { getBundledOpencodeDir } = await import('./opencode-config')
    const ids = readdirSync(join(getBundledOpencodeDir(), 'agents'))
      .filter((n) => n.endsWith('.md'))
      .map((n) => n.replace(/\.md$/, ''))
      .sort()
    expect(ids).toEqual(['chat', 'computer', 'lazunox-chat-helper', 'lazunox-helper', 'tasks'])
  })
})

describe('prepareOpencodeConfigDir: refresco por versión', () => {
  it('al reinstalar la misma versión repara guías antiguas o ausentes y conserva las demás y las habilidades', async () => {
    version = '1.9.2'
    const { prepareOpencodeConfigDir, getBundledOpencodeDir, planGatePluginSource } = await import('./opencode-config')
    const dest = join(userData, 'opencode-config')
    const agents = join(dest, 'agents')
    const bundle = join(getBundledOpencodeDir(), 'agents')
    const actual = join(agents, 'chat.md')
    mkdirSync(agents, { recursive: true })
    mkdirSync(join(dest, 'skills'), { recursive: true })
    writeFileSync(join(dest, '.lazunox-version'), version)
    writeFileSync(join(agents, 'tasks.md'), 'guía anterior de la misma versión')
    writeFileSync(join(agents, 'propia.md'), 'otra guía')
    writeFileSync(join(dest, 'skills', 'personal.md'), 'habilidad propia')
    writeFileSync(actual, readFileSync(join(bundle, 'chat.md')))
    utimesSync(actual, 946684800, 946684800)
    const fecha = statSync(actual).mtimeMs
    expect(prepareOpencodeConfigDir()).toBe(dest)
    for (const name of agentsOf(getBundledOpencodeDir())) {
      expect(readFileSync(join(agents, name)).equals(readFileSync(join(bundle, name)))).toBe(true)
    }
    expect(statSync(actual).mtimeMs).toBe(fecha)
    expect(readFileSync(join(agents, 'propia.md'), 'utf8')).toBe('otra guía')
    expect(readFileSync(join(dest, 'skills', 'personal.md'), 'utf8')).toBe('habilidad propia')
    expect(readFileSync(join(dest, 'plugins', 'lazunox-plan-gate.js'), 'utf8')).toBe(planGatePluginSource())
  })

  it('no escribe sobre archivos compartidos al reparar guías de la misma versión', async () => {
    version = '1.9.2'
    const dest = join(userData, 'opencode-config')
    const agents = join(dest, 'agents')
    mkdirSync(agents, { recursive: true })
    writeFileSync(join(dest, '.lazunox-version'), version)
    const original = join(userData, 'original.md')
    writeFileSync(original, 'conservar')
    linkSync(original, join(agents, 'chat.md'))
    // Crear un symlink de archivo requiere privilegios especiales en Windows.
    const otro = join(userData, 'otro.md')
    writeFileSync(otro, 'sin cambios')
    if (posixOnly) symlinkSync(otro, join(agents, 'computer.md'))
    const { prepareOpencodeConfigDir } = await import('./opencode-config')
    prepareOpencodeConfigDir()
    expect(readFileSync(original, 'utf8')).toBe('conservar')
    expect(readFileSync(otro, 'utf8')).toBe('sin cambios')
    expect(existsSync(join(agents, 'tasks.md'))).toBe(true)
  })

  it('no repone agentes a través de una carpeta enlazada', async () => {
    version = '1.9.2'
    const dest = join(userData, 'opencode-config')
    const otra = join(userData, 'otra')
    mkdirSync(dest, { recursive: true })
    mkdirSync(otra)
    writeFileSync(join(dest, '.lazunox-version'), version)
    symlinkSync(otra, join(dest, 'agents'), posixOnly ? 'dir' : 'junction')
    const { prepareOpencodeConfigDir } = await import('./opencode-config')
    prepareOpencodeConfigDir()
    expect(readdirSync(otra)).toEqual([])
  })

  it('borra agents/tasks.md heredado y deja los agentes del bundle', async () => {
    const dest = join(userData, 'opencode-config')
    mkdirSync(join(dest, 'agents'), { recursive: true })
    writeFileSync(join(dest, 'agents', `${LEGACY_AGENT_ID}.md`), 'agente viejo')
    writeFileSync(join(dest, 'agents', 'chat.md'), 'viejo')
    writeFileSync(join(dest, '.lazunox-version'), '0.2.2')
    version = '0.3.0'
    const { prepareOpencodeConfigDir } = await import('./opencode-config')
    const dir = prepareOpencodeConfigDir()
    expect(existsSync(join(dir, 'agents', `${LEGACY_AGENT_ID}.md`))).toBe(false)
    expect(agentsOf(dir)).toEqual(['chat.md', 'computer.md', 'lazunox-chat-helper.md', 'lazunox-helper.md', 'tasks.md'])
    expect(readFileSync(join(dir, 'agents', 'chat.md'), 'utf8')).not.toBe('viejo')
    expect(readFileSync(join(dir, 'agents', 'tasks.md'), 'utf8')).toContain(
      'activa Permitir borrar, mover y renombrar en Overdrive › menú ⋯ de la cabecera › Ficha del proyecto › Carpetas'
    )
    expect(readFileSync(join(dir, '.lazunox-version'), 'utf8')).toBe('0.3.0')
  })
})

describe('getOpencodeEnv', () => {
  it('XDG_DATA_HOME apunta al almacén propio <userData>/opencode-data', async () => {
    const { getOpencodeEnv } = await import('./opencode-config')
    expect(getOpencodeEnv().XDG_DATA_HOME).toBe(join(userData, 'opencode-data'))
  })
})

describe('plugin lazunox-session escrito en la carpeta de config', () => {
  const FLAG = 'LAZUNOX_UNIFIED_APPS'
  afterEach(() => {
    delete process.env[FLAG]
  })

  it('con LAZUNOX_UNIFIED_APPS=0: byte a byte el de siempre', async () => {
    process.env[FLAG] = '0'
    const { prepareOpencodeConfigDir, sessionPluginSource } = await import('./opencode-config')
    const dir = prepareOpencodeConfigDir()
    const text = readFileSync(join(dir, 'plugins', 'lazunox-session.js'), 'utf8')
    expect(text).toBe(sessionPluginSource(false))
    expect(text).not.toContain('computer_')
  })

  it('con bandera: inyecta la sesión en computer_* solo en servidores con puente, sin activar la puerta del plan', async () => {
    process.env[FLAG] = '1'
    const { prepareOpencodeConfigDir, planGatePluginSource } = await import('./opencode-config')
    const dir = prepareOpencodeConfigDir()
    const text = readFileSync(join(dir, 'plugins', 'lazunox-session.js'), 'utf8')
    expect(text).toContain("process.env.LAZUNOX_UNIFIED_BRIDGE === '1'")
    expect(text).toContain("input.tool.startsWith('computer_')")
    expect(text).not.toContain('PLAN_GATE')
    // la puerta del plan no cambia con la bandera
    expect(readFileSync(join(dir, 'plugins', 'lazunox-plan-gate.js'), 'utf8')).toBe(planGatePluginSource())
  })
})

it('la config compartida instala video para Chat, Code y Overdrive', async () => {
  const { prepareOpencodeConfigDir } = await import('./opencode-config')
  const dir = prepareOpencodeConfigDir()
  expect(readFileSync(join(dir, 'skills/video/SKILL.md'), 'utf8')).toContain('name: video')
})

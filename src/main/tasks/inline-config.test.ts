/**
 * Caracterización del config inline de OpenCode (`buildInlineConfig`, usado por
 * `TasksManager.inlineConfig`) ANTES del renombre interno a `tasks`. Las claves
 * `agent.<id>.permission` son SEGURIDAD: si se renombra el agente sin moverlas, los permisos dejan
 * de aplicarse SIN AVISO. Estos tests fijan los permisos actuales, que existan para los ids
 * `TASKS_AGENT_ID`/`COMPUTER_AGENT_ID` y que ninguna clave de agente quede sin agente definido.
 */
import { readdirSync } from 'node:fs'
import { FREE_MODEL_PREFERENCE } from '@shared/model-fallback'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/nonexistent', getAppPath: () => '/nonexistent', isPackaged: false, getVersion: () => '0' }
}))

import { buildInlineConfig, type InlineConfigInput } from './inline-config'
import { TASKS_BASE_PERMISSION } from './helper-permissions'
import { CHAT_AGENT_ID, COMPUTER_AGENT_ID, TASKS_AGENT_ID } from './opencode-config'

const AGENTS_DIR = join(process.cwd(), 'resources', 'opencode', 'agents')
const definedAgents = (): string[] =>
  readdirSync(AGENTS_DIR)
    .filter((n) => n.endsWith('.md'))
    .map((n) => n.slice(0, -3))
    .sort()

const BROWSER = { type: 'remote', url: 'http://127.0.0.1:1234/mcp' }
const COMPUTER = { type: 'remote', url: 'http://127.0.0.1:5678/mcp' }
const MCP_PERM = { 'github_*': 'ask' }
const RULES_PERM = { bash: { 'npm test': 'allow' }, external_directory: { '/fixture/x/*': 'allow' } }

const empty: InlineConfigInput = {
  fullAccess: false,
  extras: [],
  browserMcp: null,
  computerMcp: null,
  mcpContribution: { mcp: {}, permission: {} },
  rulesPermission: {},
  skills: {}
}

type Agents = Record<string, { permission?: Record<string, unknown>; disable?: boolean }>
const agentsOf = (c: Record<string, unknown>): Agents => (c.agent ?? {}) as Agents

/** Todos los escenarios relevantes (sandbox/Control total × con y sin extras, MCP y reglas). */
const scenarios: Array<[string, InlineConfigInput]> = [
  ['sandbox vacío', empty],
  ['sandbox + extras', { ...empty, extras: [{ path: '/fixture/a' }, { path: '/fixture/b' }] }],
  ['sandbox + navegador', { ...empty, browserMcp: BROWSER }],
  [
    'sandbox + MCP usuario + reglas',
    { ...empty, mcpContribution: { mcp: { github: { type: 'local' } }, permission: MCP_PERM }, rulesPermission: RULES_PERM }
  ],
  ['control total vacío', { ...empty, fullAccess: true }],
  ['control total + computer + navegador', { ...empty, fullAccess: true, computerMcp: COMPUTER, browserMcp: BROWSER }],
  [
    'control total + todo',
    {
      ...empty,
      fullAccess: true,
      extras: [],
      computerMcp: COMPUTER,
      browserMcp: BROWSER,
      mcpContribution: { mcp: { github: { type: 'local' } }, permission: MCP_PERM },
      rulesPermission: RULES_PERM
    }
  ]
]

describe('buildInlineConfig: ids de agente', () => {
  it('los ids actuales son los del bundle de agentes', () => {
    expect(TASKS_AGENT_ID).toBe('tasks')
    expect(COMPUTER_AGENT_ID).toBe('computer')
    // + los subagentes (lazunox-helper de solo lectura y lazunox-chat-helper del Chat), sin clave agent.<id> en la config inline
    expect(definedAgents()).toEqual([CHAT_AGENT_ID, COMPUTER_AGENT_ID, 'lazunox-chat-helper', 'lazunox-helper', TASKS_AGENT_ID].sort())
  })

  it.each(scenarios)('%s: toda clave agent.<id> tiene su agente definido (o es un disable del computer)', (_n, input) => {
    const defined = definedAgents()
    for (const [id, agent] of Object.entries(agentsOf(buildInlineConfig(input)))) {
      if (id === 'lazunox-worker') expect(agent).toMatchObject({ mode: 'subagent', prompt: expect.any(String) })
      else expect(defined).toContain(id)
    }
  })

  it.each(scenarios)('%s: solo se tocan los agentes de tareas y computer, nunca chat', (_n, input) => {
    for (const id of Object.keys(agentsOf(buildInlineConfig(input))))
      expect([TASKS_AGENT_ID, COMPUTER_AGENT_ID, 'lazunox-worker']).toContain(id)
  })
})

describe('buildInlineConfig: share', () => {
  it.each(scenarios)('%s: share queda en disabled (nada se sube a opencode.ai)', (_n, input) => {
    expect(buildInlineConfig(input).share).toBe('disabled')
  })
})

describe('buildInlineConfig: permisos del agente de tareas', () => {
  it('sandbox vacío: oculta computer e incluye el ejecutor aislado', () => {
    const c = buildInlineConfig(empty)
    expect(c).toEqual({
      autoupdate: false,
      share: 'disabled',
      agent: {
        [COMPUTER_AGENT_ID]: { disable: true },
        [TASKS_AGENT_ID]: { permission: { task: TASKS_BASE_PERMISSION.task } },
        'lazunox-worker': expect.objectContaining({ mode: 'subagent' })
      }
    })
  })

  it('sandbox + extras: external_directory pregunta por defecto y permite las carpetas extra (orden importa)', () => {
    const c = buildInlineConfig({ ...empty, extras: [{ path: '/fixture/a' }, { path: '/fixture/b' }] })
    const perm = agentsOf(c)[TASKS_AGENT_ID].permission!
    expect(perm).toEqual({
      task: TASKS_BASE_PERMISSION.task,
      external_directory: { '*': 'ask', '/fixture/a': 'allow', '/fixture/a/*': 'allow', '/fixture/b': 'allow', '/fixture/b/*': 'allow' }
    })
    expect(Object.keys(perm.external_directory as object)[0]).toBe('*')
    expect(agentsOf(c)[COMPUTER_AGENT_ID]).toEqual({ disable: true })
  })

  it('sandbox + allowDirs (skills de la app): se leen sin preguntar aunque no haya carpetas extra', () => {
    const c = buildInlineConfig({ ...empty, allowDirs: ['/fixture/cfg/skills'] })
    expect(agentsOf(c)[TASKS_AGENT_ID].permission).toEqual({
      task: TASKS_BASE_PERMISSION.task,
      external_directory: { '*': 'ask', '/fixture/cfg/skills': 'allow', '/fixture/cfg/skills/*': 'allow' }
    })
  })

  it('Windows: con `toSandbox` las carpetas extra se conceden con su ruta DENTRO de la distro; sin él, macOS no cambia', () => {
    const win = buildInlineConfig({
      ...empty,
      extras: [{ path: 'D:\\Datos\\b' }],
      toSandbox: (p) => `/win/${p[0]!.toLowerCase()}${p.slice(2).replace(/\\/g, '/')}`
    })
    expect(agentsOf(win)[TASKS_AGENT_ID].permission).toEqual({
      task: TASKS_BASE_PERMISSION.task,
      external_directory: { '*': 'ask', '/win/d/Datos/b': 'allow', '/win/d/Datos/b/*': 'allow' }
    })
    const mac = buildInlineConfig({ ...empty, extras: [{ path: '/fixture/a' }] })
    expect(JSON.stringify(mac)).toBe(
      JSON.stringify(buildInlineConfig({ ...empty, extras: [{ path: '/fixture/a' }], toSandbox: undefined }))
    )
  })

  it('sandbox: el navegador entra como MCP sin deny de browser_*', () => {
    const c = buildInlineConfig({ ...empty, browserMcp: BROWSER })
    expect(c.mcp).toEqual({ browser: BROWSER })
    expect(agentsOf(c)[TASKS_AGENT_ID]).toEqual({ permission: { task: TASKS_BASE_PERMISSION.task } })
  })

  it('Control total: el agente de tareas deniega computer_* y browser_* (solo si hay navegador)', () => {
    const sin = buildInlineConfig({ ...empty, fullAccess: true, computerMcp: COMPUTER })
    expect(agentsOf(sin)[TASKS_AGENT_ID].permission).toEqual({ 'computer_*': 'deny' })
    expect(sin.mcp).toEqual({ computer: COMPUTER })
    const con = buildInlineConfig({ ...empty, fullAccess: true, computerMcp: COMPUTER, browserMcp: BROWSER })
    expect(agentsOf(con)[TASKS_AGENT_ID].permission).toEqual({ 'computer_*': 'deny', 'browser_*': 'deny' })
    expect(con.mcp).toEqual({ computer: COMPUTER, browser: BROWSER })
    // Control total: el agente computer NO se deshabilita.
    expect(agentsOf(con)[COMPUTER_AGENT_ID]).toBeUndefined()
  })

  it('Control total sin ningún MCP: mantiene igualmente el deny de computer_*', () => {
    const c = buildInlineConfig({ ...empty, fullAccess: true })
    expect(c.mcp).toBeUndefined()
    expect(agentsOf(c)[TASKS_AGENT_ID].permission).toEqual({ 'computer_*': 'deny' })
  })

  it('permisos de MCP del usuario y reglas recordadas: idénticos en el agente de tareas y en computer', () => {
    const c = buildInlineConfig({
      ...empty,
      extras: [{ path: '/fixture/a' }],
      mcpContribution: { mcp: { github: { type: 'local' } }, permission: MCP_PERM },
      rulesPermission: RULES_PERM
    })
    const a = agentsOf(c)
    expect(a[TASKS_AGENT_ID].permission).toEqual({
      task: TASKS_BASE_PERMISSION.task,
      external_directory: {
        '*': 'ask',
        '/fixture/a': 'allow',
        '/fixture/a/*': 'allow',
        ...RULES_PERM.external_directory
      },
      ...MCP_PERM,
      bash: RULES_PERM.bash
    })
    expect(a[COMPUTER_AGENT_ID].permission).toEqual({ ...MCP_PERM, ...RULES_PERM })
    expect(a[COMPUTER_AGENT_ID].disable).toBe(true)
    expect(c.mcp).toEqual({ github: { type: 'local' } })
  })

  it('las reglas recordadas no pueden quitar el deny de computer_*/browser_* en Control total', () => {
    const c = buildInlineConfig({
      ...empty,
      fullAccess: true,
      computerMcp: COMPUTER,
      browserMcp: BROWSER,
      rulesPermission: { bash: { ls: 'allow' } }
    })
    expect(agentsOf(c)[TASKS_AGENT_ID].permission).toMatchObject({ 'computer_*': 'deny', 'browser_*': 'deny', bash: { ls: 'allow' } })
  })

  it.each(scenarios)('%s: snapshot completo del config', (_n, input) => {
    expect(buildInlineConfig(input)).toMatchSnapshot()
  })
})

describe('buildInlineConfig: pureza', () => {
  it('no muta las entradas y es determinista', () => {
    const input: InlineConfigInput = {
      ...empty,
      mcpContribution: { mcp: {}, permission: { ...MCP_PERM } },
      rulesPermission: structuredClone(RULES_PERM)
    }
    const before = JSON.stringify(input)
    const a = buildInlineConfig(input)
    expect(JSON.stringify(input)).toBe(before)
    expect(JSON.stringify(buildInlineConfig(input))).toBe(JSON.stringify(a))
  })
})

describe('buildInlineConfig: ruta computer del puente de apps (modo unificado)', () => {
  const BRIDGE = { type: 'remote', url: 'http://127.0.0.1:9999/mcp', headers: { Authorization: 'Bearer sesion' } }

  it('sin bridgeMcp (o null) el resultado es idéntico al de siempre', () => {
    for (const [, input] of scenarios) {
      const base = JSON.stringify(buildInlineConfig(input))
      expect(JSON.stringify(buildInlineConfig({ ...input, bridgeMcp: null }))).toBe(base)
      expect(JSON.stringify(buildInlineConfig({ ...input, bridgeMcp: undefined }))).toBe(base)
    }
  })

  it('en sandbox añade mcp.computer junto al navegador y no toca el resto', () => {
    const c = buildInlineConfig({ ...empty, browserMcp: BROWSER, bridgeMcp: BRIDGE })
    expect((c.mcp as Record<string, unknown>).computer).toEqual(BRIDGE)
    expect((c.mcp as Record<string, unknown>).browser).toEqual(BROWSER)
    expect(agentsOf(c)[COMPUTER_AGENT_ID]).toEqual({ disable: true })
  })

  it('instructions: solo en sandbox, con la ruta traducida; vacío o ausente no añade la clave', () => {
    expect(buildInlineConfig({ ...empty, instructions: ['/cfg/unified-apps.md'] }).instructions).toEqual(['/cfg/unified-apps.md'])
    expect(buildInlineConfig({ ...empty, instructions: ['C:\\cfg\\a.md'], toSandbox: (p) => `/win/${p}` }).instructions).toEqual([
      '/win/C:\\cfg\\a.md'
    ])
    expect('instructions' in buildInlineConfig({ ...empty, instructions: [] })).toBe(false)
    expect('instructions' in buildInlineConfig({ ...empty, fullAccess: true, instructions: ['/x.md'] })).toBe(false)
  })

  it('en Control total no se usa (su MCP computer es el real)', () => {
    const c = buildInlineConfig({ ...empty, fullAccess: true, computerMcp: COMPUTER, bridgeMcp: BRIDGE })
    expect((c.mcp as Record<string, unknown>).computer).toEqual(COMPUTER)
  })
})

describe('herramienta `documentos` (motor del Chat para el agente aislado)', () => {
  const DOCS = { type: 'remote', url: 'http://127.0.0.1:9999/mcp/documentos', headers: { Authorization: 'Bearer sesion' } }

  it('sin ella, la config es la de siempre', () => {
    const base = buildInlineConfig(empty)
    expect(JSON.stringify(base)).not.toContain('documentos')
    expect(buildInlineConfig({ ...empty, documentsMcp: null })).toEqual(base)
  })

  it('en el sandbox añade mcp.documentos y su permiso allow solo para el agente de tareas', () => {
    const c = buildInlineConfig({ ...empty, documentsMcp: DOCS })
    expect((c.mcp as Record<string, unknown>).documentos).toEqual(DOCS)
    expect(agentsOf(c)[TASKS_AGENT_ID]?.permission?.['documentos_*']).toBe('allow')
    expect(agentsOf(c)[COMPUTER_AGENT_ID]?.permission?.['documentos_*']).toBeUndefined()
  })

  it('convive con extras, navegador y carpeta de skills sin perder sus permisos', () => {
    const c = buildInlineConfig({ ...empty, extras: [{ path: '/fixture/a' }], browserMcp: BROWSER, documentsMcp: DOCS })
    const perm = agentsOf(c)[TASKS_AGENT_ID]?.permission as Record<string, unknown>
    expect(perm['documentos_*']).toBe('allow')
    expect((perm.external_directory as Record<string, string>)['/fixture/a']).toBe('allow')
    expect(Object.keys(c.mcp as object).sort()).toEqual(['browser', 'documentos'])
  })

  it('con Control total no se añade (solo sandbox)', () => {
    const c = buildInlineConfig({ ...empty, fullAccess: true, documentsMcp: DOCS })
    expect(JSON.stringify(c)).not.toContain('documentos')
  })
})

describe('herramienta `equipo` (comandos aprobados fuera del aislamiento)', () => {
  const HOST = { type: 'remote', url: 'http://127.0.0.1:9998/mcp/equipo', headers: { Authorization: 'Bearer sesion' } }

  it('sin ella no hay rastro', () => {
    expect(JSON.stringify(buildInlineConfig({ ...empty, hostMcp: null }))).not.toContain('equipo')
    expect(buildInlineConfig({ ...empty, hostMcp: null })).toEqual(buildInlineConfig(empty))
  })

  it('en el sandbox añade mcp.equipo con `allow` en el motor: la aprobación la pide main, no el motor (que vive en la jaula)', () => {
    const c = buildInlineConfig({ ...empty, hostMcp: HOST })
    expect((c.mcp as Record<string, unknown>).equipo).toEqual(HOST)
    const perm = agentsOf(c)[TASKS_AGENT_ID]?.permission as Record<string, unknown>
    expect(perm['equipo_*']).toBe('allow')
    // Ninguna regla `ask` para equipo en toda la config que recibe el motor (la persona no ve dos preguntas).
    expect(JSON.stringify(c)).not.toMatch(/"equipo_[^"]*":"ask"/)
    expect(agentsOf(c)[COMPUTER_AGENT_ID]?.permission?.['equipo_*']).toBeUndefined()
  })

  it('convive con documentos y el navegador', () => {
    const c = buildInlineConfig({
      ...empty,
      browserMcp: BROWSER,
      documentsMcp: { type: 'remote', url: 'http://127.0.0.1:1/mcp' },
      hostMcp: HOST
    })
    expect(Object.keys(c.mcp as object).sort()).toEqual(['browser', 'documentos', 'equipo'])
    const perm = agentsOf(c)[TASKS_AGENT_ID]?.permission as Record<string, unknown>
    expect(perm['documentos_*']).toBe('allow')
    expect(perm['equipo_*']).toBe('allow')
  })

  it('con Control total no se añade (solo sandbox)', () => {
    expect(JSON.stringify(buildInlineConfig({ ...empty, fullAccess: true, hostMcp: HOST }))).not.toContain('equipo')
  })
})

describe('modelo de respaldo en Tareas', () => {
  const fb = { models: ['opencode/big-pickle', 'anthropic/claude-x', 'noexiste/m'], otherProvider: true }
  const ids = ['anthropic']

  it('sin respaldo: la config queda igual que hoy', () => {
    expect(buildInlineConfig({ ...empty })).toEqual(buildInlineConfig({ ...empty, modelFallback: undefined, credentialProviderIds: ids }))
    expect(
      'respaldo' in
        buildInlineConfig({ ...empty, modelFallback: { enabled: false, models: ['opencode/big-pickle'], otherProvider: false } })
    ).toBe(false)
  })
  it('sin lista propia: modo automático (mismo servicio que el modelo de la tarea, que ya es alcanzable) en sandbox y con control total', () => {
    for (const fullAccess of [false, true]) {
      const c = buildInlineConfig({ ...empty, fullAccess, modelFallback: { models: [], otherProvider: true }, credentialProviderIds: [] })
      expect(c.respaldo).toEqual({ automatico: true, preferencia: [...FREE_MODEL_PREFERENCE] })
    }
  })
  it('sandbox: deja solo opencode y servicios de la tabla fija con credencial; el resto se omite', () => {
    const c = buildInlineConfig({ ...empty, modelFallback: fb, credentialProviderIds: ids })
    expect(c.respaldo).toEqual({ modelos: ['opencode/big-pickle', 'anthropic/claude-x'], otro_proveedor: true })
  })
  it('sandbox: si ninguno es alcanzable no se escribe la clave', () => {
    const c = buildInlineConfig({ ...empty, modelFallback: { models: ['noexiste/m'], otherProvider: false }, credentialProviderIds: [] })
    expect('respaldo' in c).toBe(false)
  })
  it('control total: pasa la lista tal cual', () => {
    const c = buildInlineConfig({ ...empty, fullAccess: true, modelFallback: fb })
    expect((c.respaldo as { modelos: string[] }).modelos).toHaveLength(3)
  })
})

describe('borrado protegido por el sistema, por carpeta', () => {
  it('solo sin permiso explícito permite intentar rm/rmdir/unlink dentro del aislamiento', () => {
    const c = buildInlineConfig({ ...empty, allowDelete: false })
    expect(agentsOf(c)[TASKS_AGENT_ID].permission?.bash).toEqual({ 'rm *': 'allow', 'rmdir *': 'allow', 'unlink *': 'allow' })
    for (const allowDelete of [true, undefined]) {
      expect(agentsOf(buildInlineConfig({ ...empty, allowDelete }))[TASKS_AGENT_ID]?.permission?.bash).toBeUndefined()
    }
    expect(
      agentsOf(buildInlineConfig({ ...empty, allowDelete: false, fullAccess: true }))[TASKS_AGENT_ID]?.permission?.bash
    ).toBeUndefined()
  })
  it('no pisa los deny/ask recordados ni altera las reglas de los demás agentes', () => {
    const c = buildInlineConfig({ ...empty, allowDelete: false, rulesPermission: { bash: { 'rm *': 'deny', 'rmdir *': 'ask' } } })
    expect(agentsOf(c)[TASKS_AGENT_ID].permission?.bash).toEqual({ 'rm *': 'deny', 'rmdir *': 'ask', 'unlink *': 'allow' })
    expect(agentsOf(c)[COMPUTER_AGENT_ID].permission?.bash).toEqual({ 'rm *': 'deny', 'rmdir *': 'ask' })
  })
})

it('video usa el proxy de Overdrive sin abrirlo al agente de Control total', () => {
  const video = { type: 'remote', url: 'http://127.0.0.1:1/video', headers: { Authorization: 'Bearer proxy-video' } }
  const c = buildInlineConfig({ ...empty, videoMcp: video })
  expect((c.mcp as Record<string, unknown>).video).toEqual(video)
  expect(agentsOf(c)[TASKS_AGENT_ID]?.permission).toMatchObject({
    video_cuadros: 'allow',
    video_render: 'allow',
    video_musica_buscar: 'allow'
  })
  expect(agentsOf(c)[COMPUTER_AGENT_ID]?.permission?.video_render).toBeUndefined()
  expect(
    (buildInlineConfig({ ...empty, fullAccess: true, videoMcp: video }).mcp as Record<string, unknown> | undefined)?.video
  ).toBeUndefined()
})

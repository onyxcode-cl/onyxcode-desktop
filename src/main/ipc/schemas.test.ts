import { describe, expect, it } from 'vitest'
import { IPC_INVOKE_CHANNELS } from '@shared/ipc'
import { CODE_INVOKE_CHANNELS } from '@shared/ipc-code'
import { CHANNEL_ROLES, IPC_SCHEMAS, missingSchemas } from './schemas'

describe('contrato IPC', () => {
  it('la nota limita el alto, exige sesión y no admite inyectar posiciones ni usar el rol de píldora', () => {
    const parse = IPC_SCHEMAS['computer:chatLayout']
    const req = { sessionId: 'ses_123', layout: 'note', height: 302 }
    expect(parse(req)).toEqual(req)
    for (const bad of [{ height: 244 }, { height: 441 }, { height: 260.5 }, { sessionId: '' }, { layout: 'other' }, { x: 0 }]) {
      expect(() => parse({ ...req, ...bad })).toThrow()
    }
    expect(CHANNEL_ROLES.pill.has('computer:chatLayout')).toBe(false)
  })
  it('todos los canales de invoke tienen esquema', () => {
    expect(missingSchemas()).toEqual([])
  })
})

describe('settings:set', () => {
  it('admite la marca de restauración booleana y rechaza texto', () => {
    const model = { providerID: 'go', modelID: 'flash' }
    const parse = IPC_SCHEMAS['settings:set']
    expect(parse({ defaultModel: model, defaultModelChosen: false })).toEqual({ defaultModel: model, defaultModelChosen: false })
    expect(() => parse({ defaultModel: model, defaultModelChosen: 'false' })).toThrow()
  })
  it('conserva la marca de uso gratuito en preferencias y rutinas, sin extenderla a otros campos', () => {
    const model = { providerID: 'opencode', modelID: 'modelo', freeOnly: true }
    const modelsByMode = { chat: model, code: model, tasks: model }
    const routine = { name: 'Prueba', prompt: 'Resume', mode: 'chat', model, schedule: { kind: 'daily', time: '12:00' }, enabled: true }
    expect(IPC_SCHEMAS['settings:set']({ defaultModel: model })).toEqual({ defaultModel: model })
    expect(IPC_SCHEMAS['extras:setPrefs']({ modelsByMode })).toEqual({ modelsByMode })
    expect(IPC_SCHEMAS['routines:save'](routine)).toEqual(routine)
    expect(() => IPC_SCHEMAS['extras:setPrefs']({ planExecModels: { plan: model } })).toThrow()
    for (const invalid of [{ freeOnly: false }, { freeOnly: 'true' }, { freeOnly: 1 }, { extra: true }]) {
      const bad = { ...model, ...invalid }
      expect(() => IPC_SCHEMAS['settings:set']({ defaultModel: bad })).toThrow()
      expect(() => IPC_SCHEMAS['extras:setPrefs']({ modelsByMode: { code: bad } })).toThrow()
      expect(() => IPC_SCHEMAS['routines:save']({ ...routine, model: bad })).toThrow()
    }
  })

  it('acepta solo modos e ids conocidos en el orden de tarjetas', () => {
    const v = IPC_SCHEMAS['settings:set']
    const summaryCardOrder = { code: ['context', 'project'], tasks: ['changes', 'plan'] }
    expect(v({ summaryCardOrder })).toEqual({ summaryCardOrder })
    for (const bad of [{ chat: [] }, { code: ['unknown'] }, { code: [7] }, { tasks: Array(6).fill('plan') }]) {
      expect(() => v({ summaryCardOrder: bad })).toThrow()
    }
  })
  it('reserva la elección del motor al proceso principal', () => {
    expect(() => IPC_SCHEMAS['settings:set']({ preferBundledEngine: true })).toThrow()
  })
  it('acepta checkUpdates booleano y rechaza otros tipos', () => {
    const v = IPC_SCHEMAS['settings:set']
    expect(v({ checkUpdates: false })).toEqual({ checkUpdates: false })
    expect(() => v({ checkUpdates: 'no' })).toThrow()
  })

  it('acepta language system/es/en y rechaza otros idiomas', () => {
    const v = IPC_SCHEMAS['settings:set']
    for (const language of ['system', 'es', 'en']) expect(v({ language })).toEqual({ language })
    expect(() => v({ language: 'fr' })).toThrow()
    expect(() => v({ language: 1 })).toThrow()
  })
})

describe('settings:set codeTrustedMcp', () => {
  const v = IPC_SCHEMAS['settings:set']
  it('acepta una lista de nombres de conector válidos', () => {
    expect(v({ codeTrustedMcp: [] })).toEqual({ codeTrustedMcp: [] })
    expect(v({ codeTrustedMcp: ['gmail', 'mi-crm_2'] })).toEqual({ codeTrustedMcp: ['gmail', 'mi-crm_2'] })
  })
  it('rechaza tipos, nombres inválidos y listas desmedidas', () => {
    expect(() => v({ codeTrustedMcp: 'gmail' })).toThrow()
    expect(() => v({ codeTrustedMcp: [1] })).toThrow()
    expect(() => v({ codeTrustedMcp: ['a b'] })).toThrow()
    expect(() => v({ codeTrustedMcp: [''] })).toThrow()
    expect(() => v({ codeTrustedMcp: ['x'.repeat(65)] })).toThrow()
    expect(() => v({ codeTrustedMcp: Array.from({ length: 201 }, (_, i) => `s${i}`) })).toThrow()
  })
})

describe('settings:set engineExperiments', () => {
  const v = IPC_SCHEMAS['settings:set']
  const off = { chat: false, code: false, tasks: false }
  const ts = { chat: 'auto', code: 'off', tasks: 'off' }
  const extras = { goal: false, budget: false, review: false }
  const ok = { codeMode: { ...off, code: true }, backgroundSubagents: off, toolSearch: ts, mcpElicitation: off, codeExtras: extras }
  it('acepta el objeto completo de booleanos', () => {
    expect(v({ engineExperiments: ok })).toEqual({ engineExperiments: ok })
  })
  it('rechaza claves extra, no booleanos y objetos incompletos', () => {
    expect(() => v({ engineExperiments: { ...ok, otro: off } })).toThrow()
    expect(() => v({ engineExperiments: { ...ok, codeMode: { ...off, extra: true } } })).toThrow()
    expect(() => v({ engineExperiments: { ...ok, codeMode: { ...off, code: 'true' } } })).toThrow()
    expect(() => v({ engineExperiments: { ...ok, codeMode: { ...off, code: 1 } } })).toThrow()
    expect(() => v({ engineExperiments: { codeMode: off } })).toThrow()
    expect(() =>
      v({
        engineExperiments: { codeMode: { chat: true }, backgroundSubagents: off, toolSearch: ts, mcpElicitation: off, codeExtras: extras }
      })
    ).toThrow()
    expect(() => v({ engineExperiments: { codeMode: off, backgroundSubagents: off, toolSearch: ts } })).toThrow() // falta «formularios de conectores»
    expect(() => v({ engineExperiments: { ...ok, mcpElicitation: { ...off, chat: 'true' } } })).toThrow()
    expect(() => v({ engineExperiments: true })).toThrow()
    // búsqueda de herramientas: solo «auto»/«off», las tres claves y sin extras
    expect(() => v({ engineExperiments: { ...ok, toolSearch: { ...ts, chat: 'on' } } })).toThrow()
    expect(() => v({ engineExperiments: { ...ok, toolSearch: { ...ts, chat: true } } })).toThrow()
    expect(() => v({ engineExperiments: { ...ok, toolSearch: { chat: 'auto', code: 'off' } } })).toThrow()
    expect(() => v({ engineExperiments: { ...ok, toolSearch: { ...ts, extra: 'off' } } })).toThrow()
    expect(() => v({ engineExperiments: { codeMode: { ...off }, backgroundSubagents: off } })).toThrow()
  })
})

describe('canales de Probar clave y Diagnóstico', () => {
  const CHANNELS = ['app:testProviderKey', 'diag:logs', 'diag:copy', 'diag:export']

  it('existen en el contrato, tienen esquema y son solo de la ventana principal', () => {
    for (const c of CHANNELS) {
      expect(IPC_INVOKE_CHANNELS as readonly string[], c).toContain(c)
      expect(IPC_SCHEMAS[c], c).toBeTypeOf('function')
      for (const [role, set] of Object.entries(CHANNEL_ROLES)) expect(set.has(c), `${c} en ${role}`).toBe(false)
    }
  })

  it('app:testProviderKey: solo el id del proveedor (nunca una clave)', () => {
    const v = IPC_SCHEMAS['app:testProviderKey']
    expect(v({ providerID: 'openai' })).toEqual({ providerID: 'openai' })
    expect(v({ providerID: 'my.provider_2-x' })).toEqual({ providerID: 'my.provider_2-x' })
    for (const bad of [
      {},
      { providerID: '' },
      { providerID: 'a b' },
      { providerID: 'a/b' },
      { providerID: 'x'.repeat(201) },
      { providerID: 'openai', key: 'sk-1' },
      { providerID: 1 }
    ]) {
      expect(() => v(bad), JSON.stringify(bad).slice(0, 40)).toThrow()
    }
  })

  it('diag:logs / diag:copy: fuente de la lista y maxLines acotado', () => {
    const logs = IPC_SCHEMAS['diag:logs']
    expect(logs({ source: 'engine' })).toEqual({ source: 'engine' })
    expect(logs({ source: 'report', maxLines: 200 })).toEqual({ source: 'report', maxLines: 200 })
    for (const bad of [
      {},
      { source: 'sandbox' },
      { source: 'engine', maxLines: 0 },
      { source: 'engine', maxLines: 5001 },
      { source: 'engine', maxLines: 1.5 },
      { source: 'engine', path: '/etc/passwd' }
    ]) {
      expect(() => logs(bad), JSON.stringify(bad)).toThrow()
    }
    expect(IPC_SCHEMAS['diag:copy']({ source: 'engine-file' })).toEqual({ source: 'engine-file' })
    expect(() => IPC_SCHEMAS['diag:copy']({ source: 'otra' })).toThrow()
    expect(IPC_SCHEMAS['diag:export'](undefined)).toBeUndefined()
    expect(() => IPC_SCHEMAS['diag:export']({ x: 1 })).toThrow()
  })
})

describe('catálogo MCP (mcp:catalog, mcp:installCatalog)', () => {
  const ok = { id: 'github', name: 'github', inputs: { token: 'ghp_x' }, enable: true, askEachUse: true }

  it('existen, tienen esquema y son solo de la ventana principal', () => {
    for (const c of ['mcp:catalog', 'mcp:installCatalog']) {
      expect(IPC_SCHEMAS[c], c).toBeTypeOf('function')
      for (const [role, set] of Object.entries(CHANNEL_ROLES)) expect(set.has(c), `${c} en ${role}`).toBe(false)
    }
  })

  it('acepta una petición válida y rechaza id, nombre, entradas o booleanos malformados', () => {
    const v = IPC_SCHEMAS['mcp:installCatalog']
    expect(v(ok)).toEqual(ok)
    expect(v({ ...ok, inputs: {} })).toBeTruthy()
    for (const id of ['', 'GitHub', 'a/b', '../x', 'x'.repeat(65)]) expect(() => v({ ...ok, id }), id).toThrow()
    for (const name of ['', 'con espacio', 'a/b', 'x'.repeat(65)]) expect(() => v({ ...ok, name }), name).toThrow()
    expect(() => v({ ...ok, inputs: { token: 'x'.repeat(4097) } })).toThrow()
    expect(() => v({ ...ok, inputs: { token: 5 } })).toThrow()
    expect(() => v({ ...ok, inputs: Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`k${i}`, 'v'])) })).toThrow()
    expect(() => v({ ...ok, inputs: JSON.parse('{"__proto__":"x"}') })).toThrow()
    expect(() => v({ ...ok, enable: 'si' })).toThrow()
    expect(() => v({ ...ok, askEachUse: undefined })).toThrow()
    expect(() => v({ id: 'github', name: 'github' })).toThrow()
  })

  it('mcp:catalog no admite parámetros', () => {
    const v = IPC_SCHEMAS['mcp:catalog']
    expect(() => v(undefined)).not.toThrow()
    expect(() => v({ x: 1 })).toThrow()
  })
})

describe('canales git:discard y git:discardUndo (R2-A)', () => {
  const cwd = '/Users/x/repo'
  const uuid = '123e4567-e89b-12d3-a456-426614174000'

  it('existen, tienen esquema y son solo de la ventana principal', () => {
    for (const c of ['git:discard', 'git:discardUndo']) {
      expect(CODE_INVOKE_CHANNELS as readonly string[], c).toContain(c)
      expect(IPC_SCHEMAS[c], c).toBeTypeOf('function')
      for (const [role, set] of Object.entries(CHANNEL_ROLES)) expect(set.has(c), `${c} en ${role}`).toBe(false)
    }
  })

  it('git:discard exige cwd absoluto y una lista acotada de rutas no vacías', () => {
    const v = IPC_SCHEMAS['git:discard']
    expect(v({ cwd, paths: ['a.txt', 'src/b.txt'] })).toEqual({ cwd, paths: ['a.txt', 'src/b.txt'] })
    expect(() => v({ cwd: 'repo', paths: ['a'] })).toThrow()
    expect(() => v({ cwd, paths: 'a.txt' })).toThrow()
    expect(() => v({ cwd, paths: [''] })).toThrow()
    expect(() => v({ cwd, paths: [5] })).toThrow()
    expect(() => v({ cwd, paths: Array.from({ length: 201 }, (_, i) => `f${i}`) })).toThrow()
    expect(() => v({ cwd })).toThrow()
  })

  it('git:discardUndo solo admite ids con forma de uuid', () => {
    const v = IPC_SCHEMAS['git:discardUndo']
    expect(v({ cwd, undoId: uuid })).toEqual({ cwd, undoId: uuid })
    for (const undoId of ['', '../../etc', 'x'.repeat(36), `${uuid}/..`]) expect(() => v({ cwd, undoId }), undoId).toThrow()
  })
})

describe('canales de archivos del proyecto y «Abrir en…»', () => {
  const CHANNELS = [
    'files:watch',
    'files:setDirs',
    'files:unwatch',
    'files:create',
    'files:rename',
    'files:trash',
    'editors:list',
    'editors:open'
  ]
  const SUB = '0123456789abcdef'
  it('existen, tienen esquema y son solo de la ventana principal', () => {
    for (const c of CHANNELS) {
      expect(CODE_INVOKE_CHANNELS).toContain(c)
      expect(IPC_SCHEMAS[c], c).toBeTypeOf('function')
      for (const role of Object.keys(CHANNEL_ROLES) as Array<keyof typeof CHANNEL_ROLES>)
        expect(CHANNEL_ROLES[role].has(c), `${c} en ${role}`).toBe(false)
    }
  })
  it('files:watch: carpeta absoluta e id de suscripción con forma', () => {
    const v = IPC_SCHEMAS['files:watch']
    expect(v({ folder: '/tmp/p', subId: SUB })).toEqual({ folder: '/tmp/p', subId: SUB })
    for (const bad of [
      { folder: 'rel', subId: SUB },
      { folder: '/tmp/p', subId: 'x' },
      { folder: '/tmp/p', subId: 'a b c d e f g h' },
      { folder: '/tmp/p' },
      { folder: '/tmp/p', subId: SUB, extra: 1 }
    ])
      expect(() => v(bad)).toThrow()
  })
  it('files:setDirs acota la lista', () => {
    const v = IPC_SCHEMAS['files:setDirs']
    expect(v({ subId: SUB, dirs: ['.', 'src'] })).toEqual({ subId: SUB, dirs: ['.', 'src'] })
    expect(() => v({ subId: SUB, dirs: Array.from({ length: 101 }, () => 'a') })).toThrow()
    expect(() => v({ subId: SUB, dirs: [1] })).toThrow()
  })
  it('files:create / rename / trash: tipos estrictos', () => {
    expect(IPC_SCHEMAS['files:create']({ cwd: '/tmp/p', parent: '.', name: 'a.txt', kind: 'file' })).toBeTruthy()
    expect(() => IPC_SCHEMAS['files:create']({ cwd: '/tmp/p', parent: '.', name: 'a', kind: 'link' })).toThrow()
    expect(() => IPC_SCHEMAS['files:create']({ cwd: '/tmp/p', parent: '.', name: '', kind: 'dir' })).toThrow()
    expect(() => IPC_SCHEMAS['files:create']({ cwd: 'rel', parent: '.', name: 'a', kind: 'dir' })).toThrow()
    expect(IPC_SCHEMAS['files:rename']({ cwd: '/tmp/p', path: 'a.txt', name: 'b.txt' })).toBeTruthy()
    expect(() => IPC_SCHEMAS['files:rename']({ cwd: '/tmp/p', path: '', name: 'b' })).toThrow()
    expect(IPC_SCHEMAS['files:trash']({ cwd: '/tmp/p', path: 'a.txt' })).toBeTruthy()
    expect(() => IPC_SCHEMAS['files:trash']({ cwd: '/tmp/p', path: 'a.txt', force: true })).toThrow()
  })
  it('editors:open solo admite ids del catálogo (nunca rutas ni comandos)', () => {
    const v = IPC_SCHEMAS['editors:open']
    expect(v({ cwd: '/tmp/p', id: 'zed' })).toEqual({ cwd: '/tmp/p', id: 'zed' })
    for (const id of ['/usr/bin/vim', 'code --new-window', 'vim', '', 'ZED']) expect(() => v({ cwd: '/tmp/p', id })).toThrow()
  })
})

describe('remote:confirmAction', () => {
  it('esquema estricto y solo para la ventana principal', () => {
    const v = IPC_SCHEMAS['remote:confirmAction']
    expect(v({ requestId: 'abc123', accept: true })).toEqual({ requestId: 'abc123', accept: true })
    expect(() => v({ requestId: 'abc123' })).toThrow()
    expect(() => v({ requestId: 'a b', accept: true })).toThrow()
    expect(() => v({ requestId: 'abc', accept: true, extra: 1 })).toThrow()
    for (const [role, set] of Object.entries(CHANNEL_ROLES)) expect(set.has('remote:confirmAction'), role).toBe(false)
  })
})

describe('computer:respondAccess (scope y alsoBlock)', () => {
  it('acepta scope válido y alsoBlock; rechaza scope inválido y campos desconocidos', () => {
    const v = IPC_SCHEMAS['computer:respondAccess']
    const base = { id: 'a', decisions: [] }
    expect(v({ ...base, scope: 'session', alsoBlock: true })).toMatchObject({ scope: 'session', alsoBlock: true })
    expect(v({ ...base, scope: 'always' })).toMatchObject({ scope: 'always' })
    expect(v(base)).toEqual(base)
    expect(() => v({ ...base, scope: 'forever' })).toThrow()
    expect(() => v({ ...base, alsoBlock: 'yes' })).toThrow()
    expect(() => v({ ...base, extra: 1 })).toThrow()
  })
})

describe('remote:setDeviceTtl y remote:revokeAll', () => {
  const id = 'a'.repeat(32)
  it('solo 30, 90, 365 o null; nada extra', () => {
    const v = IPC_SCHEMAS['remote:setDeviceTtl']
    for (const days of [30, 90, 365, null]) expect(v({ deviceId: id, days })).toEqual({ deviceId: id, days })
    for (const days of [0, 7, 366, '90', undefined]) expect(() => v({ deviceId: id, days })).toThrow()
    expect(() => v({ deviceId: 'x', days: 30 })).toThrow()
    expect(() => v({ deviceId: id, days: 30, extra: 1 })).toThrow()
  })
  it('solo la ventana principal', () => {
    for (const ch of ['remote:setDeviceTtl', 'remote:revokeAll'] as const) {
      for (const [role, set] of Object.entries(CHANNEL_ROLES)) expect(set.has(ch), `${role} ${ch}`).toBe(false)
    }
  })
})

describe('extras:chatDoc:open', () => {
  const common = { title: 'T', sessionId: 's1', lang: 'es' as const, theme: 'light' as const }
  const v = IPC_SCHEMAS['extras:chatDoc:open']

  it('pdf: acepta html', () => {
    expect(() => v({ ...common, kind: 'pdf', html: '<p>x</p>' })).not.toThrow()
  })

  it('xlsx: acepta columnFormats y una celda de fórmula (el bug real que esto atrapa: faltaba declarar un campo opcional)', () => {
    expect(() =>
      v({
        ...common,
        kind: 'xlsx',
        data: { sheets: [{ name: 'A', rows: [['Monto'], [{ formula: 'SUM(A1:A1)', value: 1 }]], columnFormats: ['currency'] }] }
      })
    ).not.toThrow()
  })

  it('xlsx: rechaza un formato de columna que no exista', () => {
    expect(() => v({ ...common, kind: 'xlsx', data: { sheets: [{ name: 'A', rows: [[1]], columnFormats: ['moneda'] }] } })).toThrow()
  })

  it('pptx: acepta theme y layout por diapositiva (el mismo tipo de bug: faltaba declarar "layout")', () => {
    expect(() => v({ ...common, kind: 'pptx', data: { theme: 'dark', slides: [{ title: 'X', layout: 'section' }] } })).not.toThrow()
  })

  it('pptx: rechaza un theme o un layout que no exista', () => {
    expect(() => v({ ...common, kind: 'pptx', data: { theme: 'fucsia', slides: [{ title: 'X' }] } })).toThrow()
    expect(() => v({ ...common, kind: 'pptx', data: { slides: [{ title: 'X', layout: 'collage' }] } })).toThrow()
  })

  it('pptx: acepta layout "chart" con su gráfico (mismo tipo de bug: faltaba declarar el campo "chart")', () => {
    expect(() =>
      v({
        ...common,
        kind: 'pptx',
        data: { slides: [{ title: 'Ventas', layout: 'chart', chart: { type: 'bar', categories: ['Ene', 'Feb'], values: [10, 20] } }] }
      })
    ).not.toThrow()
  })

  it('pptx: acepta los layouts "two-col"/"cards" (sin campos extra, solo título/viñetas)', () => {
    expect(() => v({ ...common, kind: 'pptx', data: { slides: [{ title: 'X', bullets: ['a', 'b'], layout: 'two-col' }] } })).not.toThrow()
    expect(() => v({ ...common, kind: 'pptx', data: { slides: [{ title: 'X', bullets: ['a', 'b'], layout: 'cards' }] } })).not.toThrow()
  })

  it('pptx: rechaza un tipo de gráfico inventado', () => {
    expect(() =>
      v({ ...common, kind: 'pptx', data: { slides: [{ layout: 'chart', chart: { type: 'donut', categories: ['A'], values: [1] } }] } })
    ).toThrow()
  })

  it('pptx: acepta eyebrow/note por diapositiva y footer del deck (mismo tipo de bug: faltaba declarar estos campos)', () => {
    expect(() =>
      v({
        ...common,
        kind: 'pptx',
        data: { footer: 'Empresa · Q3', slides: [{ title: 'X', eyebrow: 'Informe', note: 'Cifras en miles' }] }
      })
    ).not.toThrow()
  })

  it('pptx: acepta "columns" (2 columnas con heading/bullets) en two-col', () => {
    expect(() =>
      v({
        ...common,
        kind: 'pptx',
        data: {
          slides: [
            {
              title: 'X',
              layout: 'two-col',
              columns: [
                { heading: 'Antes', bullets: ['a'] },
                { heading: 'Después', bullets: ['b'] }
              ]
            }
          ]
        }
      })
    ).not.toThrow()
  })

  it('pptx: rechaza "columns" con 1 o 3 columnas (tiene que ser exactamente 2)', () => {
    expect(() =>
      v({ ...common, kind: 'pptx', data: { slides: [{ title: 'X', layout: 'two-col', columns: [{ bullets: ['a'] }] }] } })
    ).toThrow()
    expect(() =>
      v({
        ...common,
        kind: 'pptx',
        data: { slides: [{ title: 'X', layout: 'two-col', columns: [{ bullets: ['a'] }, { bullets: ['b'] }, { bullets: ['c'] }] }] }
      })
    ).toThrow()
  })

  it('pptx: acepta "kpis" (label/value/delta por métrica, mismo tipo de bug: faltaba declarar este campo)', () => {
    expect(() =>
      v({
        ...common,
        kind: 'pptx',
        data: {
          slides: [
            {
              title: 'X',
              layout: 'kpis',
              kpis: [
                { label: 'Ventas', value: '$1M', delta: '+10%' },
                { label: 'Y', value: '2' }
              ]
            }
          ]
        }
      })
    ).not.toThrow()
  })

  it('pptx: acepta "style" (mismo tipo de bug: faltaba declarar este campo)', () => {
    expect(() =>
      v({
        ...common,
        kind: 'pptx',
        data: { style: 'editorial', slides: [{ title: 'X', layout: 'kpis', kpis: [{ label: 'A', value: '1' }] }] }
      })
    ).not.toThrow()
  })

  it('pptx: rechaza un "style" que no exista', () => {
    expect(() => v({ ...common, kind: 'pptx', data: { style: 'rococo', slides: [{ title: 'X' }] } })).toThrow()
  })

  it('rechaza un kind que no exista', () => {
    expect(() => v({ ...common, kind: 'docx', html: 'x' })).toThrow()
  })
})

describe('extras:downloadChatDoc', () => {
  const v = IPC_SCHEMAS['extras:downloadChatDoc']

  it('xlsx y pptx, con sus campos opcionales', () => {
    expect(() => v({ kind: 'xlsx', title: 'T', data: { sheets: [{ name: 'A', rows: [[1]], columnFormats: ['integer'] }] } })).not.toThrow()
    expect(() => v({ kind: 'pptx', title: 'T', data: { theme: 'warm', slides: [{ title: 'X', layout: 'closing' }] } })).not.toThrow()
  })
})

describe('extras:chatDoc:open — gráficos de Excel y libertad de diseño de PowerPoint', () => {
  const common = { title: 'T', sessionId: 's1', lang: 'es' as const, theme: 'light' as const }
  const v = IPC_SCHEMAS['extras:chatDoc:open']
  const sheet = (charts: unknown) => ({
    kind: 'xlsx',
    data: {
      sheets: [
        {
          name: 'A',
          rows: [
            ['Mes', 'V'],
            ['x', 1]
          ],
          charts
        }
      ]
    }
  })

  it('xlsx: acepta un gráfico nativo (el bug real: «Clave inesperada data.sheets[0].charts» rechazaba el documento y el panel no abría)', () => {
    expect(() =>
      v({ ...common, ...sheet([{ type: 'column', range: 'A1:C7', title: 'Ventas', at: 'F2', width: 520, height: 300 }]) } as never)
    ).not.toThrow()
    expect(() => v({ ...common, ...sheet([{ type: 'pie', range: 'A1:B7' }]) } as never)).not.toThrow()
  })

  it.each([
    [{ type: 'radar', range: 'A1:C7' }],
    [{ type: 'column', range: 'A1' }],
    [{ type: 'column', range: 'A1:C7,E1:E7' }],
    [{ type: 'column', range: 'A1:C7', at: 'F2:G3' }],
    [{ type: 'column', range: 'A1:C7', width: 5 }],
    [{ type: 'column', range: 'A1:C7', macro: 'x' }]
  ])('xlsx: rechaza un gráfico inválido (%#)', (chart) => {
    expect(() => v({ ...common, ...sheet([chart]) } as never)).toThrow()
  })

  it('pptx: acepta paleta propia, fuentes, fondo por diapositiva y lienzo libre', () => {
    expect(() =>
      v({
        ...common,
        kind: 'pptx',
        data: {
          palette: { bg: '#0E2A2F', text: '#F4F1EA', accent: '#F2B544', accent2: '#7FD1B9' },
          fonts: { title: 'Georgia', body: 'Arial' },
          slides: [
            { title: 'X', background: '#F2B544' },
            {
              layout: 'free',
              elements: [
                {
                  type: 'text',
                  x: 84,
                  y: 110,
                  w: 600,
                  h: 180,
                  text: 'Hola',
                  size: 58,
                  bold: true,
                  color: '#FFFFFF',
                  font: 'Georgia',
                  align: 'left',
                  spacing: -2
                },
                {
                  type: 'shape',
                  shape: 'ellipse',
                  x: 560,
                  y: -120,
                  w: 560,
                  h: 560,
                  fill: '#F2B544',
                  fillTo: '#E07A5F',
                  angle: 45,
                  opacity: 0.9,
                  rotate: 15,
                  text: 'ok'
                }
              ]
            }
          ]
        }
      } as never)
    ).not.toThrow()
  })

  it.each([
    ['color sin #', { palette: { bg: '0E2A2F', text: '#FFFFFF', accent: '#000000' }, slides: [{ title: 'x' }] }],
    ['color con script', { palette: { bg: '#0E2A2F', text: '#FFFFFF', accent: 'red;rm -rf' }, slides: [{ title: 'x' }] }],
    ['fuente fuera de la lista', { fonts: { title: 'Missing Font' }, slides: [{ title: 'x' }] }],
    ['forma desconocida', { slides: [{ layout: 'free', elements: [{ type: 'shape', shape: 'bomba', x: 0, y: 0, w: 1, h: 1 }] }] }],
    ['tipo de elemento desconocido', { slides: [{ layout: 'free', elements: [{ type: 'image', x: 0, y: 0, w: 1, h: 1 }] }] }],
    ['posición absurda', { slides: [{ layout: 'free', elements: [{ type: 'text', x: 99999, y: 0, w: 10, h: 10, text: 'a' }] }] }],
    ['fondo inválido', { slides: [{ title: 'x', background: 'url(x)' }] }]
  ])('pptx: rechaza %s', (_n, data) => {
    expect(() => v({ ...common, kind: 'pptx', data } as never)).toThrow()
  })
})

describe('attach:extractOffice', () => {
  it('es solo de la ventana principal y su esquema es estricto', () => {
    expect(IPC_INVOKE_CHANNELS).toContain('attach:extractOffice')
    for (const set of Object.values(CHANNEL_ROLES)) expect(set.has('attach:extractOffice')).toBe(false) // solo la ventana principal invoca
    const v = IPC_SCHEMAS['attach:extractOffice']
    expect(v({ name: 'a.docx', base64: 'AAAA' })).toEqual({ name: 'a.docx', base64: 'AAAA' })
    expect(() => v({ name: 'a.docx', base64: 'AAAA', path: '/etc/passwd' })).toThrow() // sin claves extra: nunca una ruta
    expect(() => v({ name: '', base64: 'AAAA' })).toThrow()
    expect(() => v({ name: 'a.docx' })).toThrow()
    expect(() => v({ name: 'a.docx', base64: 'A'.repeat(15 * 1024 * 1024) })).toThrow() // > 10 MB de archivo
  })
})

describe('settings:set engineLimits', () => {
  const v = IPC_SCHEMAS['settings:set']
  it('acepta un objeto escaso de enteros en rango y el vacío (restablecer)', () => {
    expect(v({ engineLimits: {} })).toEqual({ engineLimits: {} })
    const ok = {
      codeTimeoutMin: 30,
      codeMaxCalls: 10,
      codeOutputMb: 50,
      codeYieldSec: 5,
      codeMaxCells: 6,
      shellLifeMin: 240,
      shellOutputMb: 1,
      maxSubagents: 64
    }
    expect(v({ engineLimits: ok })).toEqual({ engineLimits: ok })
  })
  it('rechaza fuera de rango, decimales, texto, claves extra y no objetos', () => {
    expect(() => v({ engineLimits: { codeTimeoutMin: 0 } })).toThrow()
    expect(() => v({ engineLimits: { codeTimeoutMin: 121 } })).toThrow()
    expect(() => v({ engineLimits: { codeMaxCalls: 9 } })).toThrow()
    expect(() => v({ engineLimits: { codeMaxCalls: 10_001 } })).toThrow()
    expect(() => v({ engineLimits: { codeYieldSec: 4 } })).toThrow()
    expect(() => v({ engineLimits: { codeYieldSec: 51 } })).toThrow()
    expect(() => v({ engineLimits: { codeMaxCells: 7 } })).toThrow()
    expect(() => v({ engineLimits: { shellLifeMin: 241 } })).toThrow()
    expect(() => v({ engineLimits: { maxSubagents: 0 } })).toThrow()
    expect(() => v({ engineLimits: { maxSubagents: 65 } })).toThrow()
    expect(() => v({ engineLimits: { maxSubagents: 2.5 } })).toThrow()
    expect(() => v({ engineLimits: { codeOutputMb: 1.5 } })).toThrow()
    expect(() => v({ engineLimits: { codeOutputMb: '5' } })).toThrow()
    expect(() => v({ engineLimits: { codeOutputMb: NaN } })).toThrow()
    expect(() => v({ engineLimits: { otro: 5 } })).toThrow()
    expect(() => v({ engineLimits: [] })).toThrow()
    expect(() => v({ engineLimits: 5 })).toThrow()
  })
})

describe('settings:set rememberAlways y settings:forgetAlways', () => {
  const v = IPC_SCHEMAS['settings:set']
  it('rememberAlways solo acepta booleanos', () => {
    expect(v({ rememberAlways: false })).toEqual({ rememberAlways: false })
    expect(v({ rememberAlways: true })).toEqual({ rememberAlways: true })
    for (const bad of ['true', 1, {}, []]) expect(() => v({ rememberAlways: bad })).toThrow()
  })
  it('forgetAlways no lleva parámetros', () => {
    const f = IPC_SCHEMAS['settings:forgetAlways']
    expect(() => f(undefined)).not.toThrow()
    expect(() => f({ dir: '/' })).toThrow()
  })
})

describe('settings:alwaysList y settings:alwaysRevoke', () => {
  const list = IPC_SCHEMAS['settings:alwaysList']
  const revoke = IPC_SCHEMAS['settings:alwaysRevoke']
  it('list pide una carpeta absoluta y nada más', () => {
    expect(list({ directory: '/Users/x/proj' })).toEqual({ directory: '/Users/x/proj' })
    for (const bad of [undefined, {}, { directory: 'rel' }, { directory: '/a', extra: 1 }, { directory: 5 }])
      expect(() => list(bad)).toThrow()
  })
  it('revoke exige un id de hash (sin barras ni saltos) y sin claves extra', () => {
    expect(revoke({ directory: '/a', id: 'a1b2-C_3' })).toEqual({ directory: '/a', id: 'a1b2-C_3' })
    for (const id of ['', '../x', 'a/b', 'a b', 'a\nb', 'x'.repeat(129), 5])
      expect(() => revoke({ directory: '/a', id }), String(id)).toThrow()
    expect(() => revoke({ directory: '/a', id: 'ok', all: true })).toThrow()
    expect(() => revoke({ id: 'ok' })).toThrow()
  })
})

describe('settings:set userHooksEnabled y canales de ganchos', () => {
  it('userHooksEnabled solo acepta booleanos', () => {
    const v = IPC_SCHEMAS['settings:set']
    expect(v({ userHooksEnabled: true })).toEqual({ userHooksEnabled: true })
    for (const bad of ['true', 1, {}, []]) expect(() => v({ userHooksEnabled: bad })).toThrow()
  })
  it('1.8.12: búsqueda web y sugerencia solo aceptan booleanos', () => {
    const v = IPC_SCHEMAS['settings:set']
    expect(v({ webSearchAnyProvider: true, permissionSuggestions: false })).toEqual({
      webSearchAnyProvider: true,
      permissionSuggestions: false
    })
    for (const k of ['webSearchAnyProvider', 'permissionSuggestions']) {
      for (const bad of ['true', 1, {}, []]) expect(() => v({ [k]: bad }), `${k}=${String(bad)}`).toThrow()
    }
  })
  it('B6: modelFallback acepta hasta 3 `proveedor/modelo` y un booleano; rechaza el resto', () => {
    const v = IPC_SCHEMAS['settings:set']
    const ok = { models: ['a/b', 'c/d:free'], otherProvider: false }
    expect(v({ modelFallback: ok })).toEqual({ modelFallback: { ...ok, enabled: true } })
    expect(v({ modelFallback: { ...ok, enabled: false } })).toEqual({ modelFallback: { ...ok, enabled: false } })
    expect(v({ modelFallback: { models: [], otherProvider: true } })).toEqual({
      modelFallback: { enabled: true, models: [], otherProvider: true }
    })
    expect(() => v({ modelFallback: { ...ok, enabled: 'false' } })).toThrow()
    for (const bad of [
      { models: ['a/b', 'c/d', 'e/f', 'g/h'], otherProvider: false },
      { models: ['sin-barra'], otherProvider: false },
      { models: ['a/b c'], otherProvider: false },
      { models: ['a/b'], otherProvider: 'true' },
      { models: 'a/b', otherProvider: false },
      { models: ['a/b'] },
      { models: [], otherProvider: false, extra: 1 },
      'x'
    ])
      expect(() => v({ modelFallback: bad }), JSON.stringify(bad)).toThrow()
  })
  it('1.8.12: la huella de los ganchos y su aviso NO se pueden escribir desde el renderer (solo main)', () => {
    const v = IPC_SCHEMAS['settings:set']
    expect(() => v({ userHooksSha256: 'ab'.repeat(32) })).toThrow()
    expect(() => v({ userHooksSha256: null })).toThrow()
    expect(() => v({ userHooksReview: false })).toThrow()
    expect(() => v({ userHooksEnabled: true, userHooksSha256: 'ab'.repeat(32) })).toThrow()
    // Ni siquiera junto a un campo permitido.
    expect(() => v({ theme: 'dark', userHooksSha256: 'ab'.repeat(32) })).toThrow()
  })
  it('hooksRead no lleva parámetros', () => {
    const f = IPC_SCHEMAS['settings:hooksRead']
    expect(() => f(undefined)).not.toThrow()
    expect(() => f({ text: 'x' })).toThrow()
  })
  it('hooksWrite exige exactamente { text } de texto y con tope', () => {
    const f = IPC_SCHEMAS['settings:hooksWrite']
    expect(f({ text: '{"hooks":{}}' })).toEqual({ text: '{"hooks":{}}' })
    expect(() => f({})).toThrow()
    expect(() => f({ text: 5 })).toThrow()
    expect(() => f({ text: 'x', path: '/etc/passwd' })).toThrow()
    expect(() => f({ text: 'x'.repeat(64 * 1024 + 1) })).toThrow()
    expect(() => f(undefined)).toThrow()
  })
})

describe('tasks:prefs:set avisos de aislamiento', () => {
  it('solo acepta booleanos y conserva el esquema estricto', () => {
    const validate = IPC_SCHEMAS['tasks:prefs:set']
    for (const value of [true, false]) expect(validate({ sandboxDenialNotices: value })).toEqual({ sandboxDenialNotices: value })
    for (const value of ['false', 0]) expect(() => validate({ sandboxDenialNotices: value })).toThrow()
    expect(() => validate({ sandboxDenialNotices: true, extra: true })).toThrow()
  })
})

describe('tasks:viewer:close diagnóstico', () => {
  const validate = IPC_SCHEMAS['tasks:viewer:close']
  it('acepta cierre normal y motivos cerrados, sin texto libre de rutas o errores', () => {
    expect(validate({ openingId: '12345678-1234-1234-1234-123456789abc' })).toEqual({ openingId: '12345678-1234-1234-1234-123456789abc' })
    for (const reason of ['timeout', 'error'])
      expect(validate({ openingId: '12345678-1234-1234-1234-123456789abc', reason })).toEqual({
        openingId: '12345678-1234-1234-1234-123456789abc',
        reason
      })
    expect(() => validate({ openingId: '12345678-1234-1234-1234-123456789abc', reason: 'ruta privada' })).toThrow()
    expect(() => validate({ openingId: '12345678-1234-1234-1234-123456789abc', path: 'C:\\privado\\a.docx' })).toThrow()
  })
})

describe('V32: instalador WSL solo con comandos fijos de main', () => {
  it.each(['preflight:wsl', 'preflight:wsl:restart'] as const)('%s no admite órdenes, rutas ni parámetros', (channel) => {
    expect(IPC_SCHEMAS[channel](undefined)).toBeUndefined()
    expect(() => IPC_SCHEMAS[channel]({ command: 'runas' })).toThrow()
    expect(() => IPC_SCHEMAS[channel]({ path: 'C:\\otro.msi' })).toThrow()
    expect(Object.values(CHANNEL_ROLES).every((channels) => !channels.has(channel))).toBe(true)
  })
})

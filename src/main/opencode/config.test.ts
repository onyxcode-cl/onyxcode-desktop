import { posix, win32 } from 'node:path'
import { readFileSync } from 'node:fs'
import { FREE_MODEL_PREFERENCE, modelFallbackInline } from '@shared/model-fallback'
import { DEFAULT_SETTINGS } from '@shared/types'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildInlineConfig, CHAT_HELPER_AGENT, CHAT_READ_SENTINEL } from './config'

describe('buildInlineConfig (sidecar principal)', () => {
  it('fija share:disabled y autoupdate:false, con y sin navegador', () => {
    for (const browserMcp of [null, { type: 'remote', url: 'http://127.0.0.1:1/mcp' }]) {
      const c = buildInlineConfig({ browserMcp })
      expect(c.share).toBe('disabled')
      expect(c.autoupdate).toBe(false)
    }
    expect(buildInlineConfig().share).toBe('disabled')
  })

  it('conectores en Code (F8-B203): el bloque `permission` va tal cual y solo si trae reglas; el agente chat sigue con su deny', () => {
    expect(buildInlineConfig()).not.toHaveProperty('permission')
    expect(buildInlineConfig({ permission: {} })).not.toHaveProperty('permission')
    const permission = { 'crm_*': 'ask', 'gmail_*': 'allow', 'gmail_send *': 'deny' }
    const c = buildInlineConfig({ permission }) as {
      permission: Record<string, string>
      agent: { chat: { permission: Record<string, unknown> } }
    }
    expect(Object.entries(c.permission)).toEqual(Object.entries(permission))
    // Sin reglas de bash/edit: esas viven en el bloque de modo de cada sesión.
    expect(Object.keys(c.permission).some((k) => /^(bash|edit|write|read|webfetch|task)$/.test(k))).toBe(false)
    expect(c.agent.chat.permission['*']).toBe('deny')
  })

  it('bgshell (F8-B204): `mcp.bgshell` junto al navegador, solo si hay bloque', () => {
    const bgshellMcp = { type: 'local', command: ['/n', '/s.cjs'] }
    const browserMcp = { type: 'remote', url: 'http://127.0.0.1:1/mcp' }
    expect(buildInlineConfig({ bgshellMcp })).toMatchObject({ mcp: { bgshell: bgshellMcp } })
    expect(buildInlineConfig({ bgshellMcp, browserMcp })).toMatchObject({ mcp: { bgshell: bgshellMcp, browser: browserMcp } })
    expect(buildInlineConfig({ bgshellMcp: null, browserMcp: null })).not.toHaveProperty('mcp')
    expect((buildInlineConfig({ browserMcp }) as { mcp: object }).mcp).not.toHaveProperty('bgshell')
  })
})

describe('documentos en Code', () => {
  const documentsMcp = { type: 'remote', url: 'http://127.0.0.1:1/mcp', headers: { Authorization: 'Bearer x' } }
  const chatPerm = (o: Parameters<typeof buildInlineConfig>[0]): Record<string, unknown> =>
    (buildInlineConfig(o) as { agent: { chat: { permission: Record<string, unknown> } } }).agent.chat.permission

  it('`mcp.documentos` solo si hay bloque, junto a los demás', () => {
    expect(buildInlineConfig({ documentsMcp })).toMatchObject({ mcp: { documentos: documentsMcp } })
    expect(buildInlineConfig({ documentsMcp: null })).not.toHaveProperty('mcp')
    const bg = { type: 'local', command: ['/n'] }
    expect(buildInlineConfig({ documentsMcp, bgshellMcp: bg })).toMatchObject({ mcp: { documentos: documentsMcp, bgshell: bg } })
    expect((buildInlineConfig({ bgshellMcp: bg }) as { mcp: object }).mcp).not.toHaveProperty('documentos')
  })

  it('`instructions` solo si no está vacío', () => {
    expect(buildInlineConfig()).not.toHaveProperty('instructions')
    expect(buildInlineConfig({ instructions: [] })).not.toHaveProperty('instructions')
    expect(buildInlineConfig({ instructions: ['/a/code-documentos.md'] })).toMatchObject({ instructions: ['/a/code-documentos.md'] })
  })

  it('el agente chat sigue en deny y no cambia con la herramienta en la config', () => {
    const plain = chatPerm({})
    const withDocs = chatPerm({
      documentsMcp,
      instructions: ['/a.md'],
      permission: { documentos_crear: 'ask', documentos_renderizar: 'allow' }
    })
    expect(withDocs).toEqual(plain)
    expect(withDocs['*']).toBe('deny')
    expect(withDocs).not.toHaveProperty('documentos_crear')
  })
})

describe('Chat: elegir formato de la presentación (editable o HTML/CSS)', () => {
  const inline = JSON.stringify(buildInlineConfig())
  const chatMd = readFileSync(resolve(__dirname, '../../../resources/opencode/agents/chat.md'), 'utf8').replace(/\s+/g, ' ')

  it('el prompt del Chat pide preguntar el formato ANTES de armar una presentación, con las dos opciones', () => {
    for (const text of [inline, chatMd]) {
      expect(text).toContain('ANTES de armar una PRESENTACIÓN')
      expect(text).toContain('EDITABLE (PowerPoint)')
      expect(text).toContain('DISEÑO LIBRE (HTML/CSS)')
      expect(text).toContain('NO se edita')
      expect(text).toContain('Presentar')
      expect(text).toContain('para proyectar')
      expect(text).toContain('¿Cuál prefieres?')
      expect(text).toContain('se presenta dentro de Lazunox')
      expect(text).toContain('Descargar PowerPoint (imagen 4K)')
      expect(text).toContain('3840×2160 por lámina')
    }
  })

  it('no vuelve a preguntar si el formato ya está claro o ya se eligió', () => {
    for (const text of [inline, chatMd]) {
      expect(text).toContain('NO vuelvas a preguntar')
    }
  })

  it('trae ejemplos concretos de pedidos que siempre deben recibir la pregunta', () => {
    for (const text of [inline, chatMd]) {
      expect(text).toContain('REGLA OBLIGATORIA')
      expect(text).toContain('un PPT de X')
      expect(text).toContain('una presentación en PowerPoint de X')
    }
  })

  it('decir solo «PowerPoint», «PPT» o «PPTX» NO cuenta como elegir: sigue preguntando', () => {
    for (const text of [inline.replace(/\\"/g, '"'), chatMd]) {
      expect(text).toContain('decir solo "PowerPoint", "PPT" o "PPTX" NO alcanza')
      expect(text).not.toMatch(/"PowerPoint", "\.pptx" → pptx/)
    }
  })

  it('la copia larga y el prompt inline dicen lo mismo sobre las dos opciones', () => {
    const norm = (t: string): string => t.replace(/\\n|\s+|[-•]/g, ' ').replace(/ +/g, ' ')
    expect(norm(inline)).toContain('DISEÑO LIBRE (HTML/CSS)')
    expect(norm(chatMd)).toContain('DISEÑO LIBRE (HTML/CSS)')
  })

  it('la pregunta de formato se hace con la herramienta `question` (dos opciones) y hay respaldo en texto', () => {
    for (const text of [inline.replace(/\\"/g, '"'), chatMd]) {
      expect(text).toContain('CON LA HERRAMIENTA `question`')
      expect(text).toContain('header «Formato»')
      expect(text).toContain('«Editable (PowerPoint)»')
      expect(text).toContain('«Diseño libre (HTML/CSS)»')
      expect(text).toContain('multiple:false')
      expect(text).toContain('no está disponible')
    }
  })

  it('el agente chat permite `question` y sigue denegando todo lo demás', () => {
    const chat = (buildInlineConfig() as { agent: { chat: { permission: Record<string, unknown> } } }).agent.chat
    expect(chat.permission).toMatchObject({ '*': 'deny', webfetch: 'allow', websearch: 'allow', question: 'allow' })
    expect(Object.keys(chat.permission).sort()).toEqual([
      '*',
      'chat_fotos_imagenes_buscar',
      'chat_fotos_imagenes_usar',
      'chat_fotos_imagenes_ver',
      'question',
      'read',
      'video_cuadros',
      'video_musica_buscar',
      'video_render',
      'webfetch',
      'websearch'
    ])
    expect(chatMd).toMatch(/permission: "\*": deny webfetch: allow websearch: allow question: allow/)
  })

  // Regresión: el modelo gratuito de OpenCode responde 403 FreeTierError a toda petición cuya lista de herramientas
  // no incluya `read`. El motor quita del request la herramienta cuya última regla es `"*": deny`.
  it('`read` sigue anunciado (última regla distinta de "*") pero no puede leer ninguna ruta real', () => {
    const chat = (buildInlineConfig() as { agent: { chat: { permission: { read: Record<string, string> } } } }).agent.chat
    const rules = Object.entries(chat.permission.read)
    expect(rules[0]).toEqual(['*', 'deny'])
    const last = rules[rules.length - 1]
    expect(last[0]).not.toBe('*')
    expect(last).toEqual([CHAT_READ_SENTINEL, 'allow'])
    expect(CHAT_READ_SENTINEL.startsWith('/')).toBe(true)
    expect(CHAT_READ_SENTINEL).not.toMatch(/[*?]/)
    expect(chatMd).toContain(`read: "*": deny "${CHAT_READ_SENTINEL}": allow`)
  })
})

describe('Chat: subagentes (F8-B206)', () => {
  type ChatPerm = Record<string, unknown>
  const chatPerm = (chatSubagents?: boolean): ChatPerm =>
    (buildInlineConfig({ chatSubagents }) as { agent: { chat: { permission: ChatPerm } } }).agent.chat.permission
  const helperMd = readFileSync(resolve(__dirname, '../../../resources/opencode/agents/lazunox-chat-helper.md'), 'utf8')

  it('apagado (por defecto): sin `task`, como siempre', () => {
    expect(chatPerm()).not.toHaveProperty('task')
    expect(chatPerm(false)).not.toHaveProperty('task')
  })

  it('encendido: `task` solo para lazunox-chat-helper (lista blanca, no allow global) y lo demás igual', () => {
    const p = chatPerm(true)
    expect(Object.entries(p.task as Record<string, string>)).toEqual([
      ['*', 'deny'],
      [CHAT_HELPER_AGENT, 'allow']
    ])
    const { task: _t, ...rest } = p
    expect(rest).toEqual(chatPerm(false))
  })

  it('el ayudante tiene los permisos del Chat salvo `question`, con la web en `ask` (no escala nada en ningún modo), y no lanza subagentes', () => {
    const head = helperMd
      .split('\n---\n')[0]!
      .replace(/\s*#.*$/gm, '')
      .replace(/\s+/g, ' ')
    expect(head).toContain('mode: subagent')
    expect(head).toContain(`permission: "*": deny webfetch: ask websearch: ask read: "*": deny "${CHAT_READ_SENTINEL}": allow`)
    expect(head).not.toMatch(/\b(task|bash|edit|write|question|glob|grep|list):/)
    expect(CHAT_HELPER_AGENT).toBe('lazunox-chat-helper')
  })
})

describe('ayudante general en Code (W-A3, D5=A)', () => {
  const general = (): Record<string, unknown> =>
    (buildInlineConfig() as { agent: { general: { permission: Record<string, unknown> } } }).agent.general.permission

  it('declara «preguntar» en editar, escribir, shell, web y carpetas externas, y no lanza más ayudantes', () => {
    const p = general()
    for (const k of ['edit', 'write', 'bash', 'webfetch', 'websearch', 'external_directory']) expect(p[k], k).toBe('ask')
    expect(p.task).toBe('deny')
  })

  it('lectura libre salvo .env y recursos de conectores (`read mcp:*`, que el padre también pregunta)', () => {
    expect(general().read).toEqual({ '*': 'allow', '*.env': 'ask', '*.env.*': 'ask', '*.env.example': 'allow', 'mcp:*': 'ask' })
  })

  it('pregunta en todo lo no listado (conectores), conserva lo que el motor daba (explorar allow; question/plan_* deny; doom_loop ask)', () => {
    const p = general()
    expect(p['*']).toBe('ask')
    expect(Object.keys(p)[0]).toBe('*')
    for (const k of ['glob', 'grep', 'list', 'lsp', 'skill', 'todowrite', 'execute']) expect(p[k], k).toBe('allow')
    expect([p.question, p.plan_enter, p.plan_exit, p.doom_loop]).toEqual(['deny', 'deny', 'deny', 'ask'])
  })

  it('re-afirma AL FINAL todo deny de la app: con o sin guion bajo, comodines, alias `<clave> *` y mapas por patrón; los ask/allow no', () => {
    const perm = {
      'x_*': 'ask',
      'x_secreto *': 'deny',
      '*delete* *': 'deny',
      '*start*': 'deny',
      bash: 'deny',
      y_mapa: { '*': 'deny', 'a/*': 'allow' },
      z_ok: 'allow'
    }
    const p = (buildInlineConfig({ permission: perm }) as { agent: { general: { permission: Record<string, unknown> } } }).agent.general
      .permission
    const claves = Object.keys(p)
    expect(claves.slice(-4)).toEqual(['x_secreto *', '*delete* *', '*start*', 'y_mapa'])
    expect(p.bash).toBe('deny') // una clave que ya existía conserva su sitio, con el valor deny
    expect(p['*delete* *']).toBe('deny')
    expect(p['*start*']).toBe('deny')
    expect(p.y_mapa).toEqual({ '*': 'deny' })
    expect(p).not.toHaveProperty('z_ok')
    expect(p['x_*']).toBeUndefined()
  })

  it('no hay ningún `allow` fuera de `read` ni se tocan otros agentes nativos (explore, plan, build)', () => {
    const p = general()
    const exploracion = ['glob', 'grep', 'list', 'lsp', 'skill', 'todowrite', 'execute']
    for (const [k, v] of Object.entries(p)) if (k !== 'read' && !exploracion.includes(k)) expect(v, k).not.toBe('allow')
    const agents = (buildInlineConfig() as { agent: Record<string, unknown> }).agent
    for (const nombre of ['explore', 'plan', 'build', 'lazunox-helper']) expect(agents).not.toHaveProperty(nombre)
  })
})

describe('modelo de respaldo (B6): config del motor', () => {
  it('por defecto (sin lista propia) escribe el modo automático con la preferencia de la app; apagado no escribe nada', () => {
    const auto = { automatico: true, preferencia: [...FREE_MODEL_PREFERENCE] }
    expect(buildInlineConfig({ modelFallback: DEFAULT_SETTINGS.modelFallback })).toMatchObject({ respaldo: auto })
    // valor guardado antes de existir el interruptor (sin `enabled`): encendido
    expect(buildInlineConfig({ modelFallback: { models: [], otherProvider: true } })).toMatchObject({ respaldo: auto })
    expect(modelFallbackInline(undefined)).toEqual(auto)
    expect(buildInlineConfig({ modelFallback: { enabled: false, models: ['a/b'], otherProvider: true } })).not.toHaveProperty('respaldo')
    expect(modelFallbackInline({ enabled: false })).toBeNull()
    // sin ajuste: el valor por defecto (encendido, automático)
    expect(buildInlineConfig()).toMatchObject({ respaldo: auto })
  })
  it('con modelos escribe { modelos, otro_proveedor }', () => {
    expect(buildInlineConfig({ modelFallback: { models: ['opencode/big-free', 'opencode/x-free'], otherProvider: false } })).toMatchObject({
      respaldo: { modelos: ['opencode/big-free', 'opencode/x-free'], otro_proveedor: false }
    })
    expect(buildInlineConfig({ modelFallback: { models: ['a/b'], otherProvider: true } })).toMatchObject({
      respaldo: { modelos: ['a/b'], otro_proveedor: true }
    })
  })
  it('basura en el ajuste nunca llega al motor', () => {
    const c = buildInlineConfig({ modelFallback: { models: ['malo', 'a/b c', 'ok/uno'], otherProvider: 'true' } }) as { respaldo: unknown }
    expect(c.respaldo).toEqual({ modelos: ['ok/uno'], otro_proveedor: false })
  })
})

describe('Chat photo capability', () => {
  it('allows only its three photo tools when its own MCP exists; fails closed without it', () => {
    type ChatConfig = { agent: { chat: { permission: Record<string, unknown> } } }
    const ready = buildInlineConfig({ chatPhotosMcp: { type: 'remote', url: 'http://127.0.0.1:1/mcp' } }) as ChatConfig
    const absent = buildInlineConfig() as ChatConfig
    for (const name of ['imagenes_buscar', 'imagenes_ver', 'imagenes_usar']) {
      expect(ready.agent.chat.permission['chat_fotos_' + name]).toBe('allow')
      expect(absent.agent.chat.permission['chat_fotos_' + name]).toBe('deny')
    }
    expect(ready.agent.chat.permission['*']).toBe('deny')
    expect(ready.agent.chat.permission).not.toHaveProperty('documentos_crear')
  })
})

it('video en Chat se abre solo con su servidor; el resto de herramientas de archivos sigue cerrado', () => {
  const cfg = buildInlineConfig({ videoMcp: { type: 'remote', url: 'http://127.0.0.1:1/mcp' } }) as {
    mcp: Record<string, unknown>
    agent: { chat: { permission: Record<string, unknown>; prompt: string } }
  }
  expect(cfg.mcp.video).toBeDefined()
  expect(cfg.agent.chat.permission).toMatchObject({
    '*': 'deny',
    video_cuadros: 'allow',
    video_render: 'allow',
    video_musica_buscar: 'allow'
  })
  expect(cfg.agent.chat.prompt).toContain('video_cuadros')
  const [base, manual, media] = cfg.agent.chat.prompt.split(/<\/?manual-documentos>/)
  expect(base).toContain('No tienes acceso')
  expect(manual).toContain('PLANILLA DE EXCEL')
  expect(media).toContain('video_render')
  expect(media).toContain('editar un Word')
  expect(cfg.agent.chat.prompt).toContain('Diseña por defecto con html o archivos')
  expect(cfg.agent.chat.prompt).toContain('grafica solo para una plantilla')
  expect(cfg.agent.chat.prompt).toContain('montaje con fotos')
  expect(cfg.agent.chat.prompt).toContain('narracion solo en video_render')
  expect(cfg.agent.chat.prompt).toContain('html o archivos')
  expect(cfg.agent.chat.prompt).toContain('references/animacion.md')
  expect(cfg.agent.chat.prompt).toContain('composicion devuelta a video_render')
  expect((buildInlineConfig() as typeof cfg).agent.chat.prompt).not.toContain('video_cuadros')
  expect((buildInlineConfig() as typeof cfg).agent.chat.permission).toMatchObject({
    video_cuadros: 'deny',
    video_render: 'deny',
    video_musica_buscar: 'deny'
  })
})

it('Chat puede cargar únicamente la skill video cuando tiene el MCP', () => {
  const cfg = buildInlineConfig({ videoMcp: { type: 'remote', url: 'http://127.0.0.1:1/mcp' } }) as {
    agent: { chat: { permission: Record<string, unknown> } }
  }
  expect(cfg.agent.chat.permission.skill).toEqual({ '*': 'deny', video: 'allow' })
  const absent = buildInlineConfig() as typeof cfg
  expect(absent.agent.chat.permission.skill).toBeUndefined()
  expect(absent.agent.chat.permission['*']).toBe('deny')
})

it.each(['/perfil', 'C:\\perfil'])('Chat solo puede leer skill de video y PNG de las herramientas (%s)', (base) => {
  const normalized = base.replace(/\\/g, '/')
  const cfg = buildInlineConfig({
    videoMcp: {},
    videoRead: { skillDirectory: `${base}/skills/video`, toolOutputDirectory: `${base}/tool-output`, chatDirectory: `${base}/chat` }
  }) as {
    agent: {
      chat: { permission: { read: Record<string, string>; external_directory: Record<string, string>; '*': string; edit?: string } }
    }
  }
  const permission = cfg.agent.chat.permission
  const evaluate = (path: string, rules = permission.read) =>
    Object.entries(rules).reduce(
      (action, [pattern, next]) =>
        new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$').test(path.replace(/\\/g, '/'))
          ? (next as string)
          : action,
      'deny'
    )
  for (const path of [
    `${normalized}/skills/video/SKILL.md`,
    `${normalized}/skills/video/references/types/promo.md`,
    `${normalized}/tool-output/tool_123.png`,
    `${normalized}/chat/videos/abc/.lazunox/trabajo/video/def/contactos.png`
  ]) {
    expect(evaluate(path)).toBe('allow')
    const api = base.startsWith('C:') ? win32 : posix
    const native = base.startsWith('C:') ? path.replace(/\//g, '\\') : path
    expect(evaluate(api.relative(`${base}/chat`, native))).toBe('allow')
    // Project.fromDirectory sin Git usa worktree="/". En Windows equivale a la raíz de la unidad del cwd.
    const globalWorktree = base.startsWith('C:') ? win32.parse(native).root : '/'
    expect(evaluate(api.relative(globalWorktree, native))).toBe('allow')
    expect(evaluate(native)).toBe('allow')
    expect(evaluate(api.dirname(native).replace(/\\/g, '/') + '/*', permission.external_directory)).toBe('allow')
  }
  for (const path of [
    `${normalized}/skills/pdf/SKILL.md`,
    `${normalized}/tool-output/tool_123.txt`,
    `${normalized}/auth.json`,
    `${normalized}/chat/secreto.png`,
    `${normalized}/skills/video/hack.js`
  ]) {
    expect(evaluate(path)).toBe('deny')
    const api = base.startsWith('C:') ? win32 : posix
    expect(evaluate(api.relative(`${base}/chat`, path))).toBe('deny')
  }
  expect(Object.keys(permission.read)).toContain(`${normalized}/skills/video/references/**`)
  expect(permission['*']).toBe('deny')
  expect(permission.external_directory['*']).toBe('deny')
  expect(permission.edit).toBeUndefined()
})

/**
 * Entrada de Electron del banco de video con IA gratuita (Chat, Code y Overdrive diagnóstico).
 * No se ejecuta a mano: la compila y lanza `banco.mjs` (que fija el motor .36 verificado por huella, el perfil aislado y los
 * parámetros). Conserva el contrato de registros de `scripts/video/evaluate-run.mjs` (prompt.json + actividad.jsonl + MP4 archivado).
 *
 * Fidelidad respecto de la app (resumen; el detalle está en README.md):
 *  - Chat: mismo sistema (`buildChatSystemPrompt` + `withVideoPrompt`), misma config inline (`buildInlineConfig`) y mismos MCP reales.
 *  - Code: agente `build`, sesión con las reglas de permiso del modo «Aceptar ediciones», sistema de Code + `withVideoPrompt(.., 'code')`
 *    y el MCP de video atado a la carpeta del proyecto (`code.roots`). Los permisos que el motor pregunta se resuelven con una política
 *    fija (video y edición dentro del proyecto = una vez; el resto = rechazar). La persona real los aprobaría con un clic.
 *  - Overdrive: SOLO diagnóstico. El sandbox Seatbelt, el proxy MCP y la puerta de plan viven en el proceso principal de la app;
 *    aquí no se desactiva nada: el modo se rechaza salvo `--tasks-diagnostico` y entonces corre SIN sandbox y se marca así.
 */
import { app } from 'electron'
import { toolSearchEnvForMainSidecar } from '@shared/engine-experiments'
import { engineContractEnv } from '@shared/engine-contract-env'
import { sendTrust } from '../../../src/main/opencode/engine-trust'
import { createHash, randomBytes } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { buildInlineConfig } from '../../../src/main/opencode/config'
import { catalogFile, waitForCatalog } from '../../../src/main/opencode/catalog-wait'
import { buildChatSystemPrompt } from '@shared/chat-prompt'
import { buildCodeSystemPrompt } from '@shared/code-prompt'
import { withVideoPrompt } from '@shared/video-intent'
import { freeRequestParts, verifyFreeRequest } from '@shared/free-request'
import { rulesetForMode } from '@shared/permission-rules'
import { videoSessionRules } from '@shared/video-permissions'
import { documentsSessionRules } from '@shared/documents-permissions'
import { bgshellSessionRules } from '@shared/shell-bg-permissions'
// Alias fijado por banco.mjs hacia lazunox-motor/packages/opencode/src/provider/free.ts (la misma función que usa el motor).
import { isFree } from '@motor-free'
import { VideoImagesService } from '../../../src/main/video/image-search'
import { DocumentsMcpServer } from '../../../src/main/documents/mcp-server'
import { FreeImageRegistry } from '../../../src/main/documents/free-image-registry'
import { ChatPhotosMcpServer, activeChatPhotoSession } from '../../../src/main/documents/chat-photos'
import { VideoMcpServer } from '../../../src/main/video/mcp-server'
import { videoRequest, videoAttachment } from '../../../src/main/video/request'
import { resolveVideoPhoto } from '../../../src/main/video/photos'
import { createRenderProcess } from '../../../src/main/video/render-process'
import { seatbeltLaunch } from '../../../src/main/video/render-seatbelt'
import { asegurarPiezasVideo, installVideo, videoStatus } from '../../../src/main/video/install'
import { parseVideoPin } from '../../../src/main/video/video-pin'

declare const __BANCO_REPO__: string

// ── Parámetros ─────────────────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2)
const flag = (name: string) => argv.includes('--' + name)
const opt = (name: string, fallback = ''): string => {
  const i = argv.indexOf('--' + name)
  return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1]!.startsWith('--') ? argv[i + 1]! : fallback
}
const mode = opt('modo', 'chat') as 'chat' | 'code' | 'tasks'
const prompt = opt('pedido')
const output = resolve(opt('salida'))
const profile = resolve(opt('perfil'))
const exe = resolve(opt('motor'))
const piecesDir = resolve(opt('piezas'))
const limitSeconds = Number(opt('limite-seg', '900'))
const maxSteps = Number(opt('max-pasos', '28'))
const providerID = opt('proveedor', 'opencode')
const modelID = opt('modelo', 'nemotron-3.5-lightning-free')
const catalogOut = opt('catalogo')
const checkOnly = flag('solo-arranque') || !!catalogOut
const installPieces = flag('instalar-piezas')
const tasksDiagnostic = flag('tasks-diagnostico')
const repo = __BANCO_REPO__
const resources = join(repo, 'resources')
const skill = join(resources, 'opencode/skills/video')
const worker = join(resources, 'video/render-worker.mjs')
const nodeRoot = join(process.env.HOME_REAL || '', 'Library/Application Support/Lazunox/runtimes/node-24.22.0')
const node = { bin: join(nodeRoot, 'bin/node'), npmCli: join(nodeRoot, 'lib/node_modules/npm/bin/npm-cli.js') }
const model = { providerID, modelID }
const modelName = providerID + '/' + modelID
const start = Date.now()

const profileFolder = (name: string) => {
  const d = join(profile, name)
  mkdirSync(d, { mode: 0o700, recursive: true })
  return d
}
const userData = profileFolder('electron')
const home = profileFolder('home')
app.setPath('userData', userData)
app.setPath('sessionData', profileFolder('sessionData'))
app.setPath('temp', profileFolder('tmp'))
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('disable-component-update')
app.dock?.hide()

const password = randomBytes(32).toString('hex')
const authorization = 'Basic ' + Buffer.from('opencode:' + password).toString('base64')
const secrets = [password, authorization, authorization.slice(6)]
let child: ChildProcess | undefined,
  video: VideoMcpServer | undefined,
  chat: ChatPhotosMcpServer | undefined,
  docs: DocumentsMcpServer | undefined
let initialized = false
let projectDir = ''
let chatDir = ''
const controller = new AbortController()
const signal = controller.signal

function redact(text: string) {
  for (const token of secrets) if (token) text = text.replaceAll(token, '[oculto]')
  return text
    .replace(/data:[^\s,]+;base64,[a-z0-9+\/_=-]+/gi, '[archivo omitido]')
    .replace(/\b(?:Bearer|Basic)\s+[^\s"']+|\bsk-[\w-]{12,}/gi, '[oculto]')
    // Una ruta absoluta del perfil temporal (sin + ni =, tramos cortos) no es un secreto: el evaluador
    // compara su nombre con el MP4 archivado. Cualquier otra cadena larga se sigue ocultando.
    .replace(/[\w+\/=-]{180,}/g, (m) => (/^\/(?:[\w-]{1,80}\/)+[\w-]{1,120}$/.test(m) ? m : '[oculto]'))
    .replace(/(https?:\/\/[^\s"<>?]+)\?[^\s"<>]*/gi, '$1')
}
function clean(obj: unknown) {
  return JSON.stringify(obj, (key, value) => {
    if (/^(?:data|headers|authorization|password|token|apiKey|secret|attachments|base64)$/i.test(key)) return undefined
    if (typeof value === 'string') return redact(value)
    return value
  })
}
function log(event: string, value: unknown = {}) {
  const line = clean({ ms: Date.now() - start, event, value })
  if (initialized) appendFileSync(join(output, 'actividad.jsonl'), line + '\n', { mode: 0o600 })
  console.log(event, line.slice(0, 245))
}
async function port() {
  const srv = createServer()
  await new Promise<void>((ok, fail) => srv.once('error', fail).listen(0, '127.0.0.1', ok))
  const a = srv.address()
  await new Promise<void>((ok) => srv.close(() => ok()))
  if (!a || typeof a === 'string') throw Error('Puerto local no disponible')
  return a.port
}
/* eslint-disable @typescript-eslint/no-explicit-any */
const tools = new Map<string, string>()
function tool(p: any) {
  if (p.type !== 'tool' || !p.state) return
  const key = p.id || p.callID
  const { status, input, output: out, error } = p.state
  if (!status || tools.get(key) === status) return
  tools.set(key, status)
  log('tool', { tool: p.tool, id: key, status, input, output: out, error })
}
function archive(dir: string, files: string[] = []): string[] {
  if (!existsSync(dir)) return files
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) archive(path, files)
    else if (entry.isFile() && /\.mp4$/i.test(entry.name)) {
      const bytes = readFileSync(path)
      if (bytes.length < 16 || bytes.toString('ascii', 4, 8) !== 'ftyp') continue
      const name = files.length + 1 + '-' + basename(path)
      copyFileSync(path, join(output, name), 1)
      files.push(name)
      log('mp4', { name, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
    }
  }
  return files
}
class Blocked extends Error {
  constructor(
    readonly kind: 'cuota' | 'disponibilidad',
    message: string
  ) {
    super(message)
  }
}

// ── Piezas de video ─────────────────────────────────────────────────────────────────────────────
function pieceDeps() {
  const resourcesDir = join(resources, 'video')
  return {
    videoDir: join(piecesDir, 'video'),
    resourcesDir,
    pin: parseVideoPin(JSON.parse(readFileSync(join(resourcesDir, 'pin.json'), 'utf8'))),
    node: () => ({ paths: node, version: '24.22.0', missingBytes: 0 }),
    ensureNode: async () => node,
    fetch: (u: any, i: any) => fetch(u, { ...i, redirect: 'manual' })
  } as any
}

async function installOnly() {
  if (!existsSync(node.bin)) throw Error('Falta el Node 24 de runtimes (solo se ejecuta, no se modifica)')
  const deps = pieceDeps()
  mkdirSync(piecesDir, { recursive: true, mode: 0o700 })
  console.log('bytes pendientes', videoStatus(deps).missingBytes)
  let phase = ''
  if (!videoStatus(deps).ready)
    await installVideo(deps, (p: any) => {
      if (p.phase !== phase) {
        phase = p.phase
        console.log(p)
      }
    })
  const state = asegurarPiezasVideo(deps)
  console.log(JSON.stringify(state))
  writeFileSync(join(output, 'piezas.json'), JSON.stringify(state, null, 2))
  if (state.state !== 'ready') throw Error('Las piezas de video no quedaron listas')
}

// ── Flujo principal ─────────────────────────────────────────────────────────────────────────────
async function main() {
  mkdirSync(output, { recursive: true, mode: 0o700 })
  if (installPieces) return installOnly()
  if (mode === 'tasks' && !tasksDiagnostic)
    throw Error(
      'Overdrive no se ejercita fielmente fuera de la app (sandbox Seatbelt, proxy MCP y puerta de plan viven en main). Use --tasks-diagnostico para una reproducción SIN sandbox, marcada como diagnóstica.'
    )
  if (!['chat', 'code', 'tasks'].includes(mode)) throw Error('Modo inválido')
  if (!checkOnly && !prompt.trim()) throw Error('Falta --pedido')
  if (process.platform !== 'darwin') throw Error('El banco solo cubre macOS en esta fase')
  if (![node.bin, worker, exe, join(skill, 'SKILL.md')].every(existsSync)) throw Error('Instalación local incompleta')
  initialized = true
  chatDir = profileFolder('chat')
  projectDir = mode === 'chat' ? chatDir : profileFolder('proyecto')
  const cwd = mode === 'chat' ? chatDir : projectDir
  const system =
    mode === 'chat'
      ? withVideoPrompt(buildChatSystemPrompt({}), prompt, 'chat')
      : mode === 'code'
        ? withVideoPrompt(buildCodeSystemPrompt({ projectName: basename(projectDir) }), prompt, 'code')
        : withVideoPrompt(undefined, prompt, 'tasks')
  writeFileSync(join(output, 'prompt.json'), clean({ prompt, model, system, modo: mode }), { mode: 0o600 })
  log('inicio', { modelName, modo: mode, perfil: profile, output, solo: checkOnly })
  if (!checkOnly && (!system || (mode === 'chat' && !system.endsWith('<!-- produccion-video -->'))))
    throw Error('El texto no activó el flujo de video')

  const deps = pieceDeps()
  if (asegurarPiezasVideo(deps).state !== 'ready')
    throw Error('Faltan piezas de video en ' + piecesDir + ' (ejecute banco.mjs --instalar-piezas)')
  const pieces = () => asegurarPiezasVideo(deps)

  const n = await port()
  const connection = { baseUrl: 'http://127.0.0.1:' + n, authorization }
  const activeSession = () => activeChatPhotoSession(connection, chatDir)
  const registry = new FreeImageRegistry(join(userData, 'documentos-fotos'))
  docs = new DocumentsMcpServer({
    photoRegistry: registry,
    freeImages: () => new VideoImagesService({ config: () => ({ provider: 'serper', keys: {} }) }),
    render: async (input: any, title: any, opts: any) => (await import('../../../src/main/documents/engine')).renderBytes(input, title, opts),
    audit: (entry: unknown) => log('foto', entry)
  } as any)
  chat = new ChatPhotosMcpServer(docs, join(userData, 'chat-fotos'))
  video = new VideoMcpServer({
    privateDir: join(userData, 'video-render-tmp'),
    pieces,
    node: () => node.bin,
    consent: async () => false,
    install: async () => {
      throw Error('Instalación deshabilitada')
    },
    photo: async (root: string, session: string | null, isChat: boolean, origin: string) => {
      if (isChat && !session) return null
      return resolveVideoPhoto(registry, isChat ? await chat!.rootFor(session!) : root, origin)
    },
    render: createRenderProcess(worker, seatbeltLaunch)
  } as any)
  for (const service of [chat, video] as any[]) {
    const call = service.callTool.bind(service)
    service.callTool = async (...args: any[]) => {
      if (args[1] === 'cuadros' && typeof args[2]?.html === 'string')
        writeFileSync(join(output, 'fuente-' + (Date.now() - start) + '.html.txt'), args[2].html, { mode: 0o600 })
      // Regla del ensayo: nunca se acepta un render con avisos sin corregir (equivale a que la persona no lo autorice).
      if (args[1] === 'render' && args[2]?.aceptar_avisos === true) {
        log('rechazado', 'La persona no autorizó ignorar avisos')
        throw Error('No se permite omitir avisos en este ensayo')
      }
      const result = await call(...args)
      if (service === video) {
        const id = String(Date.now() - start) + '-' + args[1]
        writeFileSync(join(output, id + '.json'), clean({ args: args[2], result: result.content[0]?.text }), { mode: 0o600 })
        result.content.forEach((c: any, i: number) => {
          if (c.type === 'image') writeFileSync(join(output, id + '-' + i + (c.mimeType === 'image/png' ? '.png' : '.jpg')), Buffer.from(c.data, 'base64'))
        })
      }
      log('mcp-fin', {
        tool: args[1],
        parts: result.content.map((c: any) => [c.type, (c.data || c.text || '').length]),
        detail: result.content[0]?.text?.slice(0, 470)
      })
      return result
    }
  }
  const chatPhotosMcp = await chat.configFor({ folder: '<chat-fotos>', activeSession })
  const videoMcp = await video.configFor({
    folder: '<video-sidecar>',
    request: (root: string, session: string, isChat: boolean) => videoRequest(connection, isChat ? chatDir : root, session),
    media: (session: string, origin: string, kind: any) => videoAttachment(connection, chatDir, session, origin, kind),
    ...(mode === 'code' || mode === 'tasks'
      ? { code: { roots: () => [projectDir] }, session: async (root: string) => (await activeDirSession(connection, root)) }
      : {}),
    chat: { directory: chatDir, activeSession }
  } as any)
  if (!videoMcp || !chatPhotosMcp) throw Error('No iniciaron los MCP locales')
  for (const mcp of [chatPhotosMcp, videoMcp]) secrets.push((mcp.headers as { Authorization: string }).Authorization.slice(7))

  const xdgData = profileFolder('xdg-data')
  const cfg: any = buildInlineConfig({
    videoMcp,
    chatPhotosMcp,
    videoRead: { skillDirectory: skill, toolOutputDirectory: join(xdgData, 'opencode', 'tool-output'), chatDirectory: chatDir }
  })
  // Salvaguardas de «solo gratis»: el modelo auxiliar y la lista de proveedores quedan fijados al modelo verificado.
  const inline = {
    ...cfg,
    model: modelName,
    small_model: modelName,
    enabled_providers: [providerID],
    ...(checkOnly ? {} : { provider: { [providerID]: { whitelist: [modelID] } } }),
    skills: { paths: [skill] },
    ...(mode === 'chat' ? { permission: { '*': 'deny' } } : {})
  }
  const env = {
    ...toolSearchEnvForMainSidecar({}),
    ...engineContractEnv(),
    BUN_INSTALL_AUTO: 'disable',
    PATH: join(resources, 'ripgrep-bin/bin') + ':/usr/bin:/bin',
    HOME: home,
    TMPDIR: profileFolder('tmp'),
    XDG_CONFIG_HOME: profileFolder('xdg-config'),
    XDG_DATA_HOME: xdgData,
    XDG_STATE_HOME: profileFolder('xdg-state'),
    XDG_CACHE_HOME: profileFolder('xdg-cache'),
    OPENCODE_SERVER_USERNAME: 'opencode',
    OPENCODE_SERVER_PASSWORD: password,
    OPENCODE_CONFIG_DIR: profileFolder('cfg'),
    OPENCODE_CONFIG_CONTENT: JSON.stringify(inline),
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    OPENCODE_DISABLE_LSP_DOWNLOAD: '1',
    OPENCODE_DISABLE_CLAUDE_CODE: '1',
    OPENCODE_DISABLE_EXTERNAL_SKILLS: '1',
    OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
    OPENCODE_DISABLE_SHARE: '1',
    OPENCODE_DISABLE_PROJECT_CONFIG: '1',
    DO_NOT_TRACK: '1'
  }
  child = spawn(exe, ['serve', '--hostname', '127.0.0.1', '--port', String(n)], { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] })
  log('pid-temporal', { child: child.pid, parent: process.pid })
  let diagnostic = ''
  const startup = setTimeout(() => controller.abort(Error('Motor no disponible en 60 segundos')), 60000)
  startup.unref()
  child.stdout!.resume()
  child.stderr!.on('data', (d) => {
    diagnostic = (diagnostic + String(d)).slice(-1800)
  })
  child.once('error', (e) => controller.abort(e))
  const q = async (path: string, body?: unknown, directory: string | null = cwd): Promise<any> => {
    const url = new URL(connection.baseUrl + path)
    if (path !== '/global/health' && directory) url.searchParams.set('directory', directory)
    const r = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { authorization, 'Content-Type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(path === '/global/health' ? 1200 : 60000)])
    })
    if (!r.ok) throw Error(path + ' HTTP ' + r.status + ' ' + redact((await r.text()).slice(0, 600)))
    return r.status === 204 ? null : r.json()
  }
  let version = ''
  for (let i = 0; ; i++) {
    signal.throwIfAborted()
    if (child.exitCode !== null || i > 160) throw Error('No inició el motor ' + redact(diagnostic))
    try {
      version = (await q('/global/health'))?.version ?? ''
      break
    } catch {
      await delay(200)
    }
  }
  clearTimeout(startup)
  const engineSha = createHash('sha256').update(readFileSync(exe)).digest('hex')
  log('motor-listo', { binario: exe, sha256: engineSha, version, esperado: process.env.BANCO_MOTOR_SHA256 ?? null })
  if (process.env.BANCO_MOTOR_SHA256 && process.env.BANCO_MOTOR_SHA256 !== engineSha) throw Error('La huella del motor no coincide con la verificada')
  log('catalogo', await waitForCatalog(catalogFile(env), { timeoutMs: 15000 }))
  const trust = await sendTrust(connection, 'POST', cwd)
  if (trust !== 'ok') throw Error('No se pudo registrar la carpeta privada de prueba (' + mode + ')')
  const mcp = await q('/mcp')
  for (const key of ['chat_fotos', 'video']) if (mcp[key]?.status !== 'connected') throw Error('MCP no conectado ' + key)
  const skills = await q('/skill'),
    agents = await q('/agent')
  const videoSkill = skills.some((s: any) => s.name === 'video')
  const agentName = mode === 'chat' ? 'chat' : 'build'
  const agentOk = agents.some((a: any) => a.name === agentName)
  log('contrato', { modo: mode, trust, videoSkill, agente: agentName, agenteDisponible: agentOk, video: mcp.video.status, busqueda: toolSearchEnvForMainSidecar({}) })
  if (!videoSkill) throw Error('Falta la guía de video')
  if (!agentOk) throw Error('Falta el agente ' + agentName)

  // Catálogo completo con precios (sin enviar nada al modelo).
  const catalog = await q('/provider')
  const provider = catalog.all.find((p: any) => p.id === providerID)
  const summary = (m: any) => ({
    id: m.id,
    nombre: m.name,
    estado: m.status,
    costo: m.cost,
    gratis: isFree(m.cost),
    herramientas: !!m.capabilities?.toolcall,
    imagenEntrada: !!m.capabilities?.input?.image,
    razonamiento: !!m.capabilities?.reasoning,
    contexto: m.limit?.context,
    salidaMax: m.limit?.output,
    lanzado: m.release_date
  })
  const free = Object.values(provider?.models ?? {}).filter((m: any) => isFree(m.cost) && m.status !== 'deprecated')
  const catalogoResumen = {
    proveedor: providerID,
    conectado: (catalog.connected ?? []).includes(providerID),
    motor: { sha256: engineSha, version },
    totalModelos: Object.keys(provider?.models ?? {}).length,
    gratuitosConHerramientas: free.filter((m: any) => m.capabilities?.toolcall).map(summary),
    gratuitosSinHerramientas: free.filter((m: any) => !m.capabilities?.toolcall).map(summary),
    noGratuitos: Object.values(provider?.models ?? {})
      .filter((m: any) => !isFree(m.cost))
      .map((m: any) => ({ id: m.id, costo: m.cost, estado: m.status }))
  }
  log('gratuitos', catalogoResumen.gratuitosConHerramientas.map((m: any) => [m.id, m.imagenEntrada]))
  if (catalogOut) {
    writeFileSync(resolve(catalogOut), JSON.stringify({ generado: new Date().toISOString(), ...catalogoResumen }, null, 2), { mode: 0o600 })
  }
  if (checkOnly) {
    log('arranque-en-seco', { modo: mode, mcp: Object.fromEntries(Object.entries(mcp).map(([k, v]: any) => [k, v.status])), modelosGratis: free.length })
    return
  }

  // Verificación de gratuidad ANTES de enviar nada.
  const chosen = provider?.models?.[modelID]
  if (
    !chosen ||
    !(catalog.connected ?? []).includes(providerID) ||
    chosen.id !== modelID ||
    !isFree(chosen.cost) ||
    !chosen.capabilities?.toolcall ||
    chosen.status === 'deprecated'
  )
    throw Error('El modelo solicitado no consta como gratuito, con herramientas y disponible en este motor. No se envió el pedido.')
  log('modelo-verificado', { id: chosen.id, provider: providerID, cost: chosen.cost, capabilities: chosen.capabilities })
  const selected = { ...model, freeOnly: true as const }
  await verifyFreeRequest({ config: { providers: async () => ({ data: await q('/config/providers') }) } } as any, cwd, selected as any)

  // Sesión según el modo.
  let session: any
  if (mode === 'chat') {
    session = await q('/session', { title: 'Prueba de video', agent: 'chat', metadata: { mode: 'chat' } })
  } else {
    // Code: reglas de la sesión como las del modo «Aceptar ediciones» de la app (video + documentos + shell + bloque del modo).
    const permission = [
      ...bgshellSessionRules('acceptEdits'),
      ...documentsSessionRules('acceptEdits'),
      ...videoSessionRules('acceptEdits'),
      ...rulesetForMode('acceptEdits', {})
    ]
    session = await q('/session', {
      title: 'Prueba de video',
      permission,
      $body_permissionMode: 'replace',
      ...(mode === 'tasks' ? { metadata: { mode: 'tasks', fullAccess: false } } : {})
    })
  }
  if (!/^ses_[A-Za-z0-9]+$/.test(session.id)) throw Error('Sesión inválida')
  const sid = session.id
  const path = '/session/' + sid + '/message'
  const agent = mode === 'chat' ? 'chat' : 'build'
  const decided = new Set<string>()
  async function answerPermissions() {
    if (mode === 'chat') return
    const pending: any[] = (await q('/permission').catch(() => [])) ?? []
    for (const p of pending) {
      if (!p?.id || decided.has(p.id) || (p.sessionID && p.sessionID !== sid)) continue
      decided.add(p.id)
      const name = String(p.permission ?? '')
      const patterns: string[] = (p.patterns ?? []).map(String)
      const inside = patterns.every((x) => x.startsWith(projectDir) || x.startsWith(realpathSync(projectDir)) || !x.startsWith('/'))
      // Política fija de «persona prudente»: video y lectura/edición dentro del proyecto; bash solo para crear carpetas, copiar o listar
      // dentro del proyecto (sin red, sin borrar, sin tuberías ni redirecciones). Todo lo demás se rechaza y queda registrado.
      const safeBash = name === 'bash' && patterns.length > 0 && patterns.every((c) => /^(?:mkdir(?: -p)?|ls|cp|cat|pwd|echo)\b[^|;&><`$()]*$/.test(c) && (c.match(/\/[^\s]*/g) ?? []).every((x) => x.startsWith(projectDir) || x.startsWith(realpathSync(projectDir))))
      const ok = /^video_/.test(name) || safeBash || (['edit', 'write', 'read', 'glob', 'list', 'grep', 'todowrite', 'skill'].includes(name) && inside)
      log('permiso', { permission: name, patterns: patterns.slice(0, 4), respuesta: ok ? 'once' : 'reject' })
      await q('/permission/' + p.id + '/reply', { reply: ok ? 'once' : 'reject' }).catch((e) => log('permiso-error', String(e)))
    }
  }

  log('pedido-enviado', { canal: 'opencode', metodo: 'prompt_async', turnosHumanos: 1, modos: [mode], perfilLimpio: true, marcadorVideo: !!system?.includes('produccion-video') || mode !== 'chat', fidelidad: mode === 'tasks' ? 'diagnostico-sin-sandbox' : 'app' })
  await q('/session/' + sid + '/prompt_async', { agent, model, system, parts: freeRequestParts(selected as any, [{ type: 'text', text: prompt }]) })
  const logTurn = (msg: any) =>
    log('turno', {
      provider: msg.info.providerID,
      model: msg.info.modelID,
      tokens: msg.info.tokens,
      cost: msg.info.cost,
      finish: msg.info.finish,
      tiempoMs: msg.info.time?.completed && msg.info.time?.created ? msg.info.time.completed - msg.info.time.created : undefined,
      error: msg.info.error?.data?.message,
      status: msg.info.error?.data?.statusCode,
      retryAfter: msg.info.error?.data?.responseHeaders?.['retry-after'],
      reason: msg.info.error?.data?.action?.reason
    })
  let msgs: any[] = [],
    last: any = null,
    idle = 0,
    steps = 0,
    maxAttempt = 0
  const t0 = Date.now()
  try {
  for (;;) {
    await delay(3500)
    signal.throwIfAborted()
    if (child.exitCode !== null) throw Error('Se cerró el motor')
    await answerPermissions()
    const statuses = await q('/session/status')
    const st = statuses[sid]
    const status = st?.type ?? 'idle'
    if (status === 'retry') {
      const attempt = Number(st.attempt ?? 0)
      if (attempt > maxAttempt) {
        maxAttempt = attempt
        log('reintento-motor', { intento: attempt, mensaje: String(st.message ?? '').slice(0, 200) })
      }
      if (/quota|usage (?:limit|exceeded)|rate.?limit|429|budget|free ?tier|too many/i.test(st.message || '') && attempt >= 3) {
        log('cuota', { status, reason: String(st.message ?? '').slice(0, 180) })
        throw new Blocked('cuota', 'Cuota gratuita agotada o límite de velocidad')
      }
      if (/overloaded|unavailable|502|503|504|timeout|econn|fetch failed|network/i.test(st.message || '') && attempt >= 4)
        throw new Blocked('disponibilidad', 'Proveedor no disponible')
    }
    msgs = await q(path)
    const responses = msgs.filter((m) => m.info.role === 'assistant')
    if (responses.some((m) => m.info.modelID !== modelID || m.info.providerID !== providerID)) throw Error('Se detectó un cambio de modelo')
    last = responses.at(-1)
    for (const msg of responses) for (const p of msg.parts) tool(p)
    if (steps !== responses.length) {
      steps = responses.length
      log('avance', { steps, status, modelo: last?.info?.modelID, anterior: responses.at(-2)?.info?.finish })
    }
    if (last?.info?.error) break
    if (status === 'idle' && last?.info?.time?.completed) idle++
    else idle = 0
    if (idle >= 2) break
    if (steps > maxSteps) throw Error('Tope de pasos alcanzado')
    const elapsed = Date.now() - t0
    if (steps === 0 && elapsed > 100000) {
      log('sin-respuesta', { guarda: '100s', pasos: steps })
      throw new Blocked('disponibilidad', 'El proveedor no respondió en 100 s')
    }
    if (steps === 1 && elapsed > 240000 && !last?.parts?.some((p: any) => p.type === 'tool')) {
      log('sin-respuesta', { guarda: '4min', pasos: steps })
      throw Error('Proveedor sin operaciones tras cuatro minutos')
    }
    if (elapsed > limitSeconds * 1000) throw Error('Tiempo límite del ensayo agotado (' + limitSeconds + ' s)')
  }
  } catch (e) {
    // Si el ensayo se corta (tiempo, tope de pasos, modelo distinto…) los turnos ya observados también se registran:
    // sin esto turnosIA quedaba en 0 aunque el modelo hubiera dado varios pasos.
    for (const msg of msgs) if (msg.info.role === 'assistant') logTurn(msg)
    throw e
  }
  const humans = msgs.filter((m) => m.info.role === 'user' && m.parts.some((p: any) => p.type === 'text' && !p.synthetic))
  if (humans.length !== 1 || humans[0].parts.filter((p: any) => p.type === 'text' && !p.synthetic).map((p: any) => p.text).join('') !== prompt)
    throw Error('Contenido de los mensajes humanos inesperado')
  const soloGratis = humans[0].parts.some((p: any) => p.type === 'text' && p.metadata?.lazunox_free_only === true)
  log('pedido-verificado', { mensajesHumanos: humans.length, modelo: modelName, soloGratis })
  const answers: string[] = []
  for (const msg of msgs) {
    if (msg.info.role !== 'assistant') continue
    logTurn(msg)
    for (const part of msg.parts) {
      tool(part)
      if (part.type === 'text' && !part.synthetic) answers.push(redact(part.text))
    }
  }
  writeFileSync(join(output, 'respuesta.txt'), answers.join('\n\n'), { mode: 0o600 })
  if (last.info?.error) throw Error(last.info.error.data?.message || last.info.error.name)
}

async function activeDirSession(connection: { baseUrl: string; authorization: string }, directory: string) {
  try {
    const r = await fetch(`${connection.baseUrl}/session/status?directory=${encodeURIComponent(directory)}`, {
      headers: { authorization: connection.authorization },
      signal: AbortSignal.timeout(3000)
    })
    if (!r.ok) return null
    const busy = Object.entries((await r.json()) as Record<string, { type?: string }>).filter(([, v]) => v?.type && v.type !== 'idle')
    return busy.length === 1 ? busy[0]![0] : null
  } catch {
    return null
  }
}

let stopping = false
async function finish(code: number, error?: unknown) {
  if (stopping) return
  stopping = true
  if (error) {
    if (error instanceof Blocked) log('bloqueo', { tipo: error.kind, detalle: error.message })
    log('error', String(error))
  }
  controller.abort()
  child?.kill('SIGTERM')
  setTimeout(() => {
    if (child?.exitCode === null) child?.kill('SIGKILL')
  }, 1200).unref()
  try {
    await Promise.allSettled([video?.stop(), chat?.stop(), docs?.stop()])
    if (initialized && !installPieces) {
      const files = archive(join(mode === 'chat' ? chatDir : projectDir, mode === 'chat' ? 'videos' : '.'))
      const other = mode === 'chat' ? [] : archive(join(chatDir, 'videos'))
      void other
      if (!checkOnly && !files.length && code === 0) code = 2
      log('fin', { code, files })
    }
  } catch (e) {
    log('error-final', String(e))
    code = 1
  }
  app.exit(code)
}
// Gracia corta: el bucle de sondeo ya corta a limite-seg; esto solo cubre un bucle atascado. El supervisor del banco (supervisor.mjs) cierra a limite+90 s.
setTimeout(() => void finish(124, 'Tiempo límite global'), (limitSeconds + 45) * 1000).unref()
setTimeout(() => {
  if (child?.exitCode === null) child?.kill('SIGKILL')
  app.exit(124)
}, (limitSeconds + 60) * 1000).unref()
for (const name of ['SIGINT', 'SIGTERM'] as const) process.once(name, () => void finish(130, name))
void statSync
void dirname
app
  .whenReady()
  .then(main)
  .then(
    () => finish(0),
    (e) => finish(1, e)
  )

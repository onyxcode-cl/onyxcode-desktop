/**
 * Configuración de OpenCode propia de la app (agentes `chat`, `tasks` y `computer`).
 *
 * Mecanismo verificado con opencode v1.18.32: la variable de entorno `OPENCODE_CONFIG_DIR`
 * apunta a un directorio con la misma estructura que `~/.config/opencode`
 * (`agents/*.md`, `plugins/*.js`, `opencode.json`…). Se SUMA a la config global del usuario
 * (no la reemplaza) y la config inline `OPENCODE_CONFIG_CONTENT` tiene prioridad sobre ella.
 *
 * Los agentes viven en `resources/opencode/agents/` y las skills de oficina (docx, xlsx, pdf, pptx)
 * en `resources/opencode/skills/<nombre>/SKILL.md` (dentro del bundle, SOLO lectura). OpenCode
 * ESCRIBE en su `OPENCODE_CONFIG_DIR` (instala `@opencode-ai/plugin` en `node_modules`, crea
 * `package.json`/`bun.lock`), así que nunca se apunta al bundle (rompería la firma o fallaría en
 * /Applications — AUDIT.md P1): al arrancar se copian a `userData/opencode-config/` y se apunta ahí.
 *
 * Además se genera `plugins/lazunox-env.js`: un plugin `shell.env` que oculta a bash/pty las
 * variables sensibles del proceso `opencode serve` (contraseña del propio servidor, credenciales
 * de proveedores de los sandboxes, config inline con el token del MCP de computer use, y la URL+
 * token del canal lateral que usa `lazunox-plan-gate.js`). OpenCode pasa `{...process.env,
 * ...shell.env}` a cada comando bash (AUDIT.md S3).
 *
 * Y `plugins/lazunox-session.js` (Lote D, B.7): en TODO servidor (también el sidecar de Code), en
 * `tool.execute.before`, si `input.tool` empieza por `browser_` inyecta `output.args.lazunox_session =
 * input.sessionID` MUTANDO el objeto en sitio, igual que `lazunox-plan-gate` hace con `computer_*`
 * (mismo bundle de opencode 1.18.32, mismo motivo: el MCP del navegador integrado no conoce la
 * sesión que lo llama, así que hay que decírselo por fuera del propio modelo, que nunca puede fijar
 * ese argumento por su cuenta —siempre se sobrescribe—). Sin esto, `owner.ts` (`src/main/embedded-
 * browser/`) no podría identificar de qué tarea viene la llamada y fallaría cerrado.
 *
 * Y `plugins/lazunox-plan-gate.js`: flujo Plan → Aprobar → Ejecutar, aplicado del lado del SERVIDOR
 * de OpenCode (no solo por prompt ni por el MCP): en el servidor de acceso total, ninguna
 * herramienta corre en NINGUNA sesión (agente `computer`, hijas de `task`, otros agentes) hasta que
 * el usuario apruebe el plan de esa sesión — salvo las de solo planificar (`computer_request_access`,
 * `todowrite`, `todoread`, `question`, `read`, `glob`, `grep`, `list`, `skill`). Antes, el MCP de computer use ya bloqueaba sus propias herramientas
 * (`computer_*`) del lado del servidor (`computer/mcp-server.ts`), pero `bash`, `edit`, `write`,
 * `webfetch`/`websearch` y `task` son herramientas NATIVAS de OpenCode: el agente podía usarlas
 * (p. ej. `ls /Applications`, `open -a Discord`) antes de que el usuario viera la tarjeta del plan.
 * Este plugin cierra ese hueco con `tool.execute.before`, consultando el mismo `/plan-status` que
 * el MCP (`LAZUNOX_PLAN_GATE_URL`, oculto a bash por `lazunox-env.js`), con el mismo fail-closed: si no
 * se puede verificar, se deniega. En Control total sin URL solo permite planificar.
 * En el sandbox y en el sidecar principal sin URL no registra el gancho.
 *
 * La aprobación es POR SESIÓN (tarea): la consulta lleva `?session=<sessionID>` y dura toda la
 * tarea (varios turnos y seguimientos) hasta "Revocar", Detener o archivar/borrar la tarea. Además,
 * el hook INYECTA `lazunox_session` (= `input.sessionID`) en los args de las herramientas `computer_*`
 * para que el MCP —que no conoce la sesión— consulte la aprobación de la tarea correcta. Verificado
 * en el bundle de opencode 1.18.32: `tool.execute.before` recibe `(input, output)` y el MCP se llama
 * con el MISMO objeto `output.args`, así que hay que MUTARLO (no reasignarlo). Reverificar al subir
 * de versión de opencode; si la inyección fallara, main cae al modo global (con aviso en el log).
 */
import { HIDDEN_SHELL_ENV } from './hidden-env'
import { isUnifiedAppsEnabled } from '@shared/unified-bridge'
import { app } from 'electron'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { unpacked } from '../util/asar'
import { opencodeDataHome } from '../opencode/data-dir'
import { bundledPythonEnv } from './python-runtime'
import { officeService } from '../office/service'
import { readPersonalizacionState } from '../personalizacion/store'
import { subagentGuardPluginSource } from '../opencode/subagent-guard'
import { ownDeletePluginSource } from './own-delete-plugin'

// Ids únicos compartidos con el renderer (`src/shared/agents.ts`).
export { CHAT_AGENT_ID, COMPUTER_AGENT_ID, TASKS_AGENT_ID } from '@shared/agents'

/** Herramientas de solo-planificación: las únicas que `lazunox-plan-gate` deja pasar sin plan aprobado. */
export const PLAN_GATE_ALLOWED_TOOLS = [
  'computer_request_access',
  'todowrite',
  'todoread',
  'question',
  'read',
  'glob',
  'grep',
  'list',
  // Solo carga las instrucciones de una skill (lectura): el agente debe poder leer `ruta-rapida` ANTES de escribir el plan.
  'skill',
  'tool_search'
] as const

/** Niveles máximos que el plan-gate sube por `parentID` para hallar la raíz (más → se deniega). */
export const PLAN_GATE_MAX_DEPTH = 6

/** Variables del entorno de `opencode serve` que bash/pty NO deben ver (lista única en `hidden-env.ts`; se reexporta para quien ya la importa de aquí). */
export { HIDDEN_SHELL_ENV }

const ENV_PLUGIN_FILE = 'lazunox-env.js'
const PLAN_GATE_PLUGIN_FILE = 'lazunox-plan-gate.js'
const SESSION_PLUGIN_FILE = 'lazunox-session.js'
const SUBAGENT_GUARD_PLUGIN_FILE = 'lazunox-subagent-guard.js'
const STAMP_FILE = '.lazunox-version'

export function envScrubPluginSource(): string {
  // Formato de plugin de ruta de opencode 1.18: `export default { id, server() }` (verificado).
  return `// Generado por la app: no editar (se regenera al arrancar).
// Oculta a bash/pty las variables sensibles del proceso \`opencode serve\`.
const HIDDEN = ${JSON.stringify(HIDDEN_SHELL_ENV)}
export default {
  id: 'lazunox-env',
  server: async () => ({
    'shell.env': async (_input, output) => {
      output.env = output.env || {}
      for (const k of HIDDEN) output.env[k] = ''
    }
  })
}
`
}

/**
 * Plugin `tool.execute.before`: bloquea, del lado del servidor, toda herramienta que no sea de
 * solo-planificación hasta que `GET <LAZUNOX_PLAN_GATE_URL>/plan-status?session=<id>` confirme
 * `{ approved: true }`. Se aplica a TODA sesión del servidor con URL o Control total (también las
 * hijas de `task` y cualquier agente que no sea `computer`). Ya no se distingue el agente: el atajo anterior
 * (`agentBySession.get(...) !== 'computer' → return`) dejaba sin puerta a las hijas.
 *
 * HERENCIA DEL PLAN (subagentes, motor 1.19): una hija de `task` nunca tiene plan aprobado propio
 * (la tarjeta del plan es de la tarea, no de la hija), así que la puerta consulta la aprobación de la
 * RAÍZ de la jerarquía. La raíz se resuelve subiendo por `parentID` con `client.session.get` (el cliente
 * interno del plugin; el `parentID` lo fija el motor al crear la hija, el modelo no lo controla), con
 * estas reglas, todas fail-closed:
 *  - sesión desconocida (el motor no la devuelve o devuelve otra) → denegar;
 *  - ciclo en la cadena → denegar; cadena de más de MAX_DEPTH niveles → denegar;
 *  - la aprobación que cuenta es SOLO la de la raíz: una hija «aprobada» por sí misma (p. ej. tras una
 *    tarjeta de `computer_request_access` de la hija) NO abre nada si la raíz no está aprobada;
 *  - raíz revocada → la siguiente acción queda bloqueada también para las hijas.
 * Solo si el cliente del plugin no ofrece `session.get` (versión del motor sin esa API) se cae al
 * comportamiento anterior: se consulta la sesión que llama, sin herencia (una hija queda bloqueada).
 * NO se toca la inyección de `lazunox_session` de `computer_*`: sigue siendo la sesión que llama, así
 * que el MCP del Mac sigue exigiendo la aprobación propia de cada sesión para sus herramientas.
 */
export function planGatePluginSource(): string {
  return `// Generado por la app: no editar (se regenera al arrancar).
// Flujo Plan -> Aprobar -> Ejecutar (servidor de acceso total): bloquea del lado del servidor toda
// herramienta que no sea de solo-planificacion, en CUALQUIER sesion del servidor, hasta que se
// apruebe el plan de esa sesion. Ver src/main/tasks/opencode-config.ts para el contexto completo.
const GATE_URL = process.env.LAZUNOX_PLAN_GATE_URL || ''
const ALLOWED = new Set(${JSON.stringify(PLAN_GATE_ALLOWED_TOOLS)})
const MAX_DEPTH = ${PLAN_GATE_MAX_DEPTH}
const PARENT_CACHE_MAX = 1000
const DENY_MSG =
  'Todavia no hay un plan aprobado para esta tarea (flujo Plan -> Aprobar -> Ejecutar). Antes de tocar la ' +
  'pantalla, editar o crear archivos, usar la terminal o consultar la web: llama a computer_request_access ' +
  'con tu plan completo (basado en lo que ya sabes, sin explorar el sistema primero) y la lista completa de ' +
  'apps con su nivel en "levels" (si la tarea no controla ninguna app, envia el plan con "apps": []), y ' +
  'espera a que el usuario apruebe con "Aprobar y empezar".'

export default {
  id: 'lazunox-plan-gate',
  server: async (pluginInput) => {
    if (!GATE_URL && process.env.LAZUNOX_FULL_ACCESS !== '1') return {}
    const client = pluginInput && pluginInput.client
    const canResolve = !!(client && client.session && typeof client.session.get === 'function')
    // sessionID -> parentID ('' = es raíz). El parentID de una sesión no cambia: solo se guardan aciertos.
    const parents = new Map()
    const getSession = async (id) => {
      // Cliente del plugin en el motor 1.19 (verificado con el binario real): { path: { id } } y la
      // respuesta { data }. Se prueba tambien la forma plana { sessionID } por si cambia en otra version.
      for (const args of [{ path: { id } }, { sessionID: id }]) {
        try {
          const r = await client.session.get(args)
          const info = r && typeof r === 'object' && 'data' in r ? r.data : r
          if (info && typeof info === 'object' && info.id === id) return info
        } catch {
          // probar la otra forma de llamar; si ninguna sirve, la sesión es desconocida
        }
      }
      return null
    }
    // Raíz de la jerarquía de la sesión, o null (= denegar) si no se puede determinar con certeza.
    const rootOf = async (sessionID) => {
      if (typeof sessionID !== 'string' || !sessionID) return null
      if (!canResolve) return sessionID
      const seen = new Set()
      let cur = sessionID
      for (let depth = 0; depth <= MAX_DEPTH; depth++) {
        if (seen.has(cur)) return null
        seen.add(cur)
        let parent = parents.get(cur)
        if (parent === undefined) {
          const info = await getSession(cur)
          if (!info) return null
          parent = typeof info.parentID === 'string' ? info.parentID : ''
          if (parents.size >= PARENT_CACHE_MAX) parents.clear()
          parents.set(cur, parent)
        }
        if (!parent) return cur
        cur = parent
      }
      return null
    }
    const isApproved = async (sessionID) => {
      const root = await rootOf(sessionID)
      if (!root) return false
      // Cada acción requiere una respuesta actual, incluso dentro del mismo lote.
      try {
        const r = await fetch(GATE_URL + '/plan-status?session=' + encodeURIComponent(root), {
          signal: AbortSignal.timeout(1500), cache: 'no-store', redirect: 'error'
        })
        return r.ok && (await r.json())?.approved === true
      } catch {
        return false
      }
    }
    return {
      'tool.execute.before': async (input, output) => {
        // 1) Inyectar la sesion en los args de las herramientas del MCP de computer use. Se MUTA el
        // objeto en sitio (opencode llama al MCP con ese mismo objeto) y SIEMPRE sobrescribe lo que
        // ponga el modelo. Va antes de cualquier return para que se aplique a todo agente.
        if (typeof input.tool === 'string' && input.tool.startsWith('computer_') && output && output.args && typeof output.args === 'object') {
          output.args.lazunox_session = input.sessionID
        }
        // 2) Control del plan. Se aplica a TODA sesion del servidor (tambien las hijas creadas con la
        // herramienta task y cualquier otro agente); una hija hereda SOLO la aprobacion de su raiz
        // (ver rootOf) y una sesion que no se puede resolver queda bloqueada (fail-closed).
        if (ALLOWED.has(input.tool)) return
        if (!GATE_URL) throw new Error('No se puede comprobar el plan aprobado de Control total. Solo se permite planificar.')
        if (await isApproved(input.sessionID)) return
        throw new Error(DENY_MSG)
      }
    }
  }
}
`
}

/**
 * Plugin `tool.execute.before` (Lote D, B.7): en TODO servidor (sidecar de Code y cada servidor de
 * Tareas, sandbox o Control total), inyecta `lazunox_session` en los args de cualquier herramienta
 * `browser_*`, `bgshell_*` y `equipo_*` (los dos últimos guardan la sesión dueña del trabajo en segundo plano)
 * con el `sessionID` de quien llama, MUTANDO el objeto en sitio (opencode llama al MCP
 * con ese mismo objeto `output.args`) y SIEMPRE sobrescribiendo lo que ponga el modelo — igual que
 * `lazunox-plan-gate` hace con `computer_*`. Sin variable de entorno que lo condicione: a diferencia
 * del plan-gate (solo acceso total), el navegador integrado existe en todos los servidores.
 */
export function sessionPluginSource(unified: boolean = isUnifiedAppsEnabled()): string {
  if (unified) return sessionPluginSourceUnified()
  return `// Generado por la app: no editar (se regenera al arrancar).
// Inyecta lazunox_session en las herramientas browser_* del navegador integrado (Lote D) y bgshell_*/equipo_* de los trabajos en segundo plano.
// Ver src/main/tasks/opencode-config.ts para el contexto completo.
export default {
  id: 'lazunox-session',
  server: async () => ({
    'tool.execute.before': async (input, output) => {
      if (typeof input.tool === 'string' && (input.tool.startsWith('browser_') || input.tool.startsWith('bgshell_') || input.tool.startsWith('equipo_')) && output && output.args && typeof output.args === 'object') {
        output.args.lazunox_session = input.sessionID
      }
    }
  })
}
`
}

/**
 * Variante con el puente de apps del modo unificado (SOLO con LAZUNOX_UNIFIED_APPS=1): además de lo de siempre, en los servidores que
 * la app arrancó con la ruta `computer` del proxy (`LAZUNOX_UNIFIED_BRIDGE=1`, solo aislados) inyecta `lazunox_session` en `computer_*`,
 * sin puerta del plan ni plan: el servidor de control sigue exigiendo la aprobación de esa sesión. Sin la bandera no se usa.
 */
function sessionPluginSourceUnified(): string {
  return `// Generado por la app: no editar (se regenera al arrancar).
// Inyecta lazunox_session en las herramientas browser_* del navegador integrado (Lote D) y bgshell_*/equipo_* de los trabajos en segundo plano,
// y (modo unificado, servidor aislado con el puente de apps) en las computer_*.
// Ver src/main/tasks/opencode-config.ts para el contexto completo.
const BRIDGE = process.env.LAZUNOX_UNIFIED_BRIDGE === '1'
export default {
  id: 'lazunox-session',
  server: async () => ({
    'tool.execute.before': async (input, output) => {
      if (typeof input.tool === 'string' && (input.tool.startsWith('browser_') || input.tool.startsWith('bgshell_') || input.tool.startsWith('equipo_') || (BRIDGE && input.tool.startsWith('computer_'))) && output && output.args && typeof output.args === 'object') {
        output.args.lazunox_session = input.sessionID
      }
    }
  })
}
`
}

/** `resources/opencode` del bundle (dev y empaquetado, fuera del asar). Solo lectura. */
export function getBundledOpencodeDir(): string {
  const candidates = [
    unpacked(join(app.getAppPath(), 'resources', 'opencode')),
    join(process.resourcesPath ?? '', 'opencode'),
    join(process.cwd(), 'resources', 'opencode')
  ]
  return candidates.find((p) => existsSync(join(p, 'agents'))) ?? candidates[0]
}

let prepared: string | null = null

/**
 * Copia `src` a `dest` recursivamente y borra de `dest` lo que ya no exista en `src`.
 * Solo en el primer nivel de las skills (F8-B181): `keep` = habilidades propias de la persona (no se borran) y `skip` = habilidades
 * incluidas que apagó en Personalización (no se copian ni se dejan).
 */
export function syncDirRecursive(src: string, dest: string, opts?: { keep?: ReadonlySet<string>; skip?: ReadonlySet<string> }): void {
  mkdirSync(dest, { recursive: true })
  const entries = readdirSync(src, { withFileTypes: true }).filter((e) => !opts?.skip?.has(e.name))
  const names = new Set(entries.map((e) => e.name))
  // Quitar sobrantes (archivos o carpetas que ya no existen en el bundle).
  for (const old of readdirSync(dest)) {
    if (!names.has(old) && !opts?.keep?.has(old)) rmSync(join(dest, old), { recursive: true, force: true })
  }
  for (const e of entries) {
    const from = join(src, e.name)
    const to = join(dest, e.name)
    if (e.isDirectory()) syncDirRecursive(from, to)
    else if (e.isFile()) copyFileSync(from, to)
  }
}

/**
 * Copia los agentes y las skills del bundle y regenera los plugins. Al reinstalar la misma versión
 * también repara guías incluidas que falten o hayan cambiado. Idempotente por proceso.
 */
export function prepareOpencodeConfigDir(): string {
  if (prepared) return prepared
  const dest = join(app.getPath('userData'), 'opencode-config')
  const agentsDest = join(dest, 'agents')
  const skillsDest = join(dest, 'skills')
  const pluginsDest = join(dest, 'plugins')
  mkdirSync(agentsDest, { recursive: true })
  mkdirSync(skillsDest, { recursive: true })
  mkdirSync(pluginsDest, { recursive: true })
  writeFileSync(join(pluginsDest, 'lazunox-z-own-delete.js'), ownDeletePluginSource(), 'utf8')
  const stampPath = join(dest, STAMP_FILE)
  const version = app.getVersion()
  let stamp = ''
  try {
    stamp = readFileSync(stampPath, 'utf8').trim()
  } catch {
    // primera vez
  }
  const bundled = getBundledOpencodeDir()
  const src = join(bundled, 'agents')
  const skillsSrc = join(bundled, 'skills')
  const refresh = !app.isPackaged || stamp !== version
  try {
    if (lstatSync(dest).isDirectory() && lstatSync(agentsDest).isDirectory()) {
      const names = readdirSync(src).filter((n) => n.endsWith('.md'))
      if (refresh) {
        for (const old of readdirSync(agentsDest)) {
          if (old.endsWith('.md') && !names.includes(old)) rmSync(join(agentsDest, old), { force: true })
        }
      }
      for (const n of names) {
        const from = join(src, n)
        const to = join(agentsDest, n)
        const entry = lstatSync(to, { throwIfNoEntry: false })
        if (entry && (!entry.isFile() || entry.nlink !== 1)) continue
        // Dos compilaciones pueden compartir versión. Comparar solo las guías incluidas y evitar escrituras repetidas.
        if (!refresh && entry && entry.size === lstatSync(from).size && readFileSync(from).equals(readFileSync(to))) continue
        copyFileSync(from, to)
      }
      if (refresh) writeFileSync(stampPath, version, 'utf8')
    }
  } catch (err) {
    console.error('[opencode-config] no se pudieron copiar los agentes:', err)
  }
  // Skills: mismo criterio de refresco que los agentes (y también si faltan en el destino, p.ej.
  // al actualizar desde una versión sin skills con el mismo sello).
  if (existsSync(skillsSrc) && (refresh || readdirSync(skillsDest).length === 0)) {
    try {
      // Habilidades propias y apagadas (Personalización): se conservan las instaladas por la persona y no se restauran las apagadas.
      const pers = readPersonalizacionState(join(app.getPath('userData'), 'personalizacion.json'))
      syncDirRecursive(skillsSrc, skillsDest, { keep: new Set(Object.keys(pers.userSkills)), skip: new Set(pers.disabledSkills) })
    } catch (err) {
      console.error('[opencode-config] no se pudieron copiar las skills:', err)
    }
  }
  writeFileSync(join(pluginsDest, ENV_PLUGIN_FILE), envScrubPluginSource(), 'utf8')
  writeFileSync(join(pluginsDest, PLAN_GATE_PLUGIN_FILE), planGatePluginSource(), 'utf8')
  writeFileSync(join(pluginsDest, SESSION_PLUGIN_FILE), sessionPluginSource(), 'utf8')
  writeFileSync(join(pluginsDest, SUBAGENT_GUARD_PLUGIN_FILE), subagentGuardPluginSource(), 'utf8')
  // OpenCode escribe este .gitignore si falta, y en un servidor sandboxeado (sin escritura aquí)
  // ese EPERM es FATAL (`Config.ensureGitignore`): crearlo siempre desde main.
  const gitignore = join(dest, '.gitignore')
  if (!existsSync(gitignore)) {
    writeFileSync(gitignore, ['node_modules', 'package.json', 'package-lock.json', 'bun.lock', '.gitignore'].join('\n'), 'utf8')
  }
  prepared = dest
  return dest
}

/**
 * Bloque de config inline para las skills empaquetadas. Verificado con opencode 1.18.32 en un
 * servidor sandbox real: `GET /skill` YA lista las skills de `OPENCODE_CONFIG_DIR/skills`, así que
 * no hace falta `skills.paths` y esto devuelve `{}` (se mantiene el gancho por si una versión
 * futura dejara de escanear ese directorio: entonces devolver
 * `{ skills: { paths: [join(getOpencodeConfigDir(), 'skills')] } }`). `skills.paths` tampoco
 * resuelve las colisiones de nombre con `~/.claude/skills` (ver informe de W2-F).
 */
export function skillsInlineConfig(): Record<string, unknown> {
  return {}
}

/** Directorio de config de OpenCode de la app (`userData/opencode-config`). */
export function getOpencodeConfigDir(): string {
  return prepareOpencodeConfigDir()
}

/**
 * Variables de entorno para cualquier `opencode serve` de la app (sidecar principal y
 * servidores de Tareas). Fusionar con `process.env` al hacer spawn.
 */
export function getOpencodeEnv(): Record<string, string> {
  return {
    OPENCODE_CONFIG_DIR: getOpencodeConfigDir(),
    // La app fija la versión del SDK: el binario no debe actualizarse solo.
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    // Almacén propio de Lazunox: nunca el ~/.local/share/opencode del CLI.
    XDG_DATA_HOME: opencodeDataHome(app.getPath('userData')),
    // Python incluido para las skills de oficina (vacío si no está: las skills caen en `python3`).
    ...bundledPythonEnv(),
    // Carpeta de binarios opcionales (`LAZUNOX_BIN_DIR`) y variables de ArtCraft si ya está instalado, para las skills de oficina.
    ...officeService().env()
  }
}

// Contrato de los prompts de agente empaquetados (resources/opencode/agents): siguen siendo válidos y coherentes (F8-B30).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { buildCodeSystemPrompt } from '../../shared/code-prompt'
import { UNIFIED_APPS_PROMPT, writeUnifiedAppsPrompt } from './unified-apps-prompt'

// Mismo valor que `ESCALATE_MARKER` de EscalateCard.tsx (el test de la tarjeta lo comprueba por su lado).
const ESCALATE_MARKER = '[[LAZUNOX:NEEDS_FULL_CONTROL]]'
const dir = join(__dirname, '../../../resources/opencode/agents')
// El agente de Windows vive fuera de `agents/` (esa carpeta se copia entera a userData y opencode-config.test.ts vigila su contenido).
const winDir = join(__dirname, '../../../resources/opencode/agents-win')
const read = (n: string): string => readFileSync(join(n === 'computer.win' ? winDir : dir, `${n}.md`), 'utf8')

describe('prompts de agente', () => {
  it('respeta el formato solicitado sin omitir permisos, verificación ni avisos de entrega parcial', () => {
    const guia = read('tasks')
    expect(guia).toContain('salvo que la persona pida únicamente el resultado')
    const entrega = guia.split('## Formato de entrega\n')[1]?.split('\n## ')[0]
    expect(entrega).toContain('comprueba los datos y devuelve únicamente el formato pedido')
    expect(entrega).toContain('el orden, los separadores, los espacios y los saltos de línea')
    expect(entrega).toContain('Conserva los permisos y las verificaciones')
    expect(entrega).toContain('Si falta un dato o la entrega es parcial, explica el límite')
    expect(guia).toContain('valida las fuentes internamente')
    expect(guia).toContain('Resumen final por defecto')
    expect(guia).not.toMatch(/SIEMPRE con un resumen final|Resumen final \(obligatorio\)/i)
  })
  it('mantiene los avisos obligatorios y los pasos de autorización aun con salida exacta', () => {
    const entrega = read('tasks').split('## Formato de entrega\n')[1]?.split('\n## ')[0]
    expect(entrega).toContain('Si una comprobación falla o no se puede realizar')
    expect(entrega).toContain('indica qué quedó sin verificar')
    expect(entrega).toContain('Los avisos de seguridad tienen prioridad sobre el formato')
    expect(entrega).toContain('explica el motivo antes de pedir permiso')
    expect(entrega).toContain('usa los marcadores de la app solo cuando corresponda')
  })
  it('cuenta los resultados independientes y conserva el plan al reanudar', () => {
    const guia = read('tasks')
    expect(guia).toContain('Leer, modificar y comprobar un mismo resultado cuentan como un paso')
    expect(guia).toContain('Tras compactar o recibir una corrección, retoma el plan vigente')
    expect(guia).toContain('Verifica el resultado aunque no haya lista')
    expect(guia).toContain('si la persona pide un plan')
  })
  it('aplica el mismo umbral que Code sin agrupar acciones dependientes o pendientes de aprobación', () => {
    const guia = read('tasks')
    const regla = buildCodeSystemPrompt({}).split('\n')[0]
    expect(regla).toContain('3 o más resultados independientes')
    expect(guia).toContain(regla)
    expect(guia).toContain('lecturas independientes permitidas')
    expect(guia).toContain('Espera los permisos y los resultados necesarios')
    expect(guia).not.toContain('3 o más pasos')
  })
  it.each(['chat', 'tasks', 'computer'])('%s.md tiene cabecera con descripción y modo primary', (n) => {
    const s = read(n)
    expect(s.startsWith('---\n')).toBe(true)
    const head = s.split('\n---\n')[0]
    expect(head).toMatch(/^description: .+/m)
    expect(head).toMatch(/^mode: primary$/m)
  })

  it('tasks.md pide casos límite según lo que se calcula o programa, sin atarlos a un ejemplo (F8-B512)', () => {
    const regla = read('tasks')
      .split('\n')
      .find((l) => l.includes('casos límite que esas operaciones hacen probables'))
    expect(regla).toMatch(/cálculo, una fórmula o un programa.*recorre un rango.*resultados obtenidos por otra vía/)
    expect(regla).not.toMatch(/precio|descuento|porcentaje|redonde/i)
  })

  it('tasks.md pide el marcador neutro que detecta la tarjeta de escalada', () => {
    expect(read('tasks')).toContain(ESCALATE_MARKER)
    expect(read('tasks')).toContain('**Necesita Control total del Mac**')
  })

  it('la instrucción del modo unificado conserva la salida a «El computador completo» y pide el nivel justo por app', () => {
    expect(UNIFIED_APPS_PROMPT).toContain(ESCALATE_MARKER)
    expect(UNIFIED_APPS_PROMPT).toContain('control completo del ordenador')
    expect(UNIFIED_APPS_PROMPT).toContain('como última línea')
    expect(UNIFIED_APPS_PROMPT).toContain('Pide el nivel justo POR APP')
    expect(UNIFIED_APPS_PROMPT).toContain('basta para manejar ESA app')
    expect(UNIFIED_APPS_PROMPT).toContain('No pidas control de todo el equipo para algo que es de una sola app')
    expect(UNIFIED_APPS_PROMPT).toContain('No cambies tú el modo')
    expect(UNIFIED_APPS_PROMPT).toContain('pide `full` desde la primera tarjeta')
    expect(UNIFIED_APPS_PROMPT).toContain('no le pidas a la persona que lo haga por su cuenta')
    expect(UNIFIED_APPS_PROMPT).toContain('NO pidas acceso a esa otra app para sortearlo')
    // Regla principal (al principio): usar el puente y no el camino antiguo; «Control total» es un nivel, no un cambio de modo.
    expect(UNIFIED_APPS_PROMPT.indexOf('## Regla principal')).toBeGreaterThan(-1)
    expect(UNIFIED_APPS_PROMPT.indexOf('## Regla principal')).toBeLessThan(UNIFIED_APPS_PROMPT.indexOf('computer_zoom'))
    expect(UNIFIED_APPS_PROMPT).toContain('usa SIEMPRE `computer_request_access`')
    expect(UNIFIED_APPS_PROMPT).toContain('NUNCA escribas `[[LAZUNOX:NEEDS_APP:…]]`')
    expect(UNIFIED_APPS_PROMPT).toContain('«Control total» es un NIVEL de permiso de UNA app')
    expect(UNIFIED_APPS_PROMPT).toContain('Manejar UNA app, aunque haga falta su nivel «Control total», nunca es motivo')
    expect(UNIFIED_APPS_PROMPT).toContain('cliente de escritorio remoto')
    expect(UNIFIED_APPS_PROMPT).toContain('antes de CADA clic')
  })

  it('tasks.md: una sola regla de temporales y una sola de «Pregunta antes de borrar»', () => {
    const s = read('tasks')
    expect((s.match(/^- \*\*Pregunta antes de borrar\*\*/gm) ?? []).length).toBe(1)
    expect(s).not.toMatch(/Usa `\/tmp` solo para archivos temporales/)
    expect((s.match(/Archivos auxiliares/g) ?? []).length).toBeGreaterThanOrEqual(1)
  })

  it('los temporales y renders de documentos van DENTRO de la tarea (nada de mktemp, /tmp ni $TMPDIR)', () => {
    // `mktemp -d` cae en /var/folders/…/T (fuera de la carpeta de la tarea): pide un permiso que la app no puede conceder y la tarea queda detenida.
    const tasks = read('tasks')
    expect(tasks).toMatch(/NUNCA uses `\/tmp`, `\$TMPDIR` ni `mktemp`/)
    expect(tasks).not.toMatch(/Usa `\/tmp` solo si/)
    const skillsDir = join(__dirname, '../../../resources/opencode/skills')
    for (const sk of ['docx', 'xlsx', 'pptx', 'pdf']) {
      const md = readFileSync(join(skillsDir, sk, 'SKILL.md'), 'utf8')
      expect(md, sk).not.toMatch(/carpeta nueva \(`mktemp -d`\)/)
      expect(md, sk).toMatch(/DENTRO de `\.\/\.lazunox\/trabajo\/`/)
    }
  })

  it('chat.md pide citar las URL de websearch/webfetch', () => {
    expect(read('chat')).toMatch(/cita las fuentes/)
  })

  it('computer.md y computer.win.md: documentos/archivos/web no usan ratón ni apps, y full_control solo tras fallo real', () => {
    for (const n of ['computer', 'computer.win']) {
      const t = read(n)
      expect(t).toContain('NO uses el ratón ni el teclado ni listes aplicaciones')
      expect(t).toContain('`apps: []`')
      expect(t).toContain('«verificarlo»')
      expect(t).toContain('tras un fallo real de las herramientas `app_*`')
    }
  })

  it('computer.md y computer.win.md: una app bloqueada no se rodea (ni se vuelve a pedir)', () => {
    for (const n of ['computer', 'computer.win']) {
      const t = read(n)
      expect(t).toContain('Una app bloqueada no se rodea')
      expect(t).toContain('no la pidas de nuevo')
      expect(t).toContain('otra aplicación, un comando')
    }
  })

  it('tasks.md: NEEDS_APP y OPEN_FOLDER, con la regla de la última línea', () => {
    const t = read('tasks')
    expect(t).toContain('[[LAZUNOX:NEEDS_APP:<nombre de la app>]]')
    expect(t).toContain('[[LAZUNOX:OPEN_FOLDER]]')
    expect(t).toContain('lo último que escribes')
    expect(t.replace(/\s+/g, ' ')).toContain('Cambiar a El computador completo y continuar')
    expect(t).toContain('Abrir o mostrar SU carpeta no es una razón para escalar')
  })

  it('tasks.md explica el bloqueo en dos líneas y cita la Ficha real, sin inventar ajustes', async () => {
    const { DICTIONARIES } = await import('../../shared/i18n')
    const t = read('tasks')
    expect(t).toContain(
      'Si al borrar, mover o renombrar falla un comando con «Operation not permitted», es por el aislamiento de Lazunox: no lo reintentes ni propongas rutas de ajustes inventadas.\nDile exactamente:'
    )
    expect(t).toContain('activa Permitir borrar, mover y renombrar en Overdrive › menú ⋯ de la cabecera › Ficha del proyecto › Carpetas')
    expect(t).not.toContain('botón **Proyecto e instrucciones**')
    for (const key of ['labels.mode.tasks', 'project.dialog.title', 'project.dialog.folders', 'tasksSettings.glossary.deleteGrant'])
      expect(t).toContain(DICTIONARIES.es[key])
    const src = (path: string): string => readFileSync(join(__dirname, '../../renderer/src/features/', path), 'utf8')
    expect(src('tasks/impl/TasksWorkspace.tsx')).toContain("label: t('project.card.title'), run: () => setFichaOpen(true)")
    const card = src('tasks/impl/TasksProjectCard.tsx')
    expect(card).toContain('folderPermission: !full ? <DeleteGrantToggle /> : undefined')
    expect(card).toContain('const props = useTaskProject(busy, true)')
    expect(card).toContain('<ProjectDialog {...props} onClose={onClose} />')
    expect(src('project-profile/ProjectDialog.tsx')).toContain('{folderPermission}')
  })

  it('tasks.md acota la escalada a una petición explícita', () => {
    const t = read('tasks')
    expect(t).toContain('pidió explícitamente manejar OTRA aplicación')
    expect(t).toContain('NO escales')
  })

  it.each(['computer', 'computer.win', 'apps'])('%s conserva el objetivo y distingue un rechazo previo de un lote interrumpido', (name) => {
    const guide = (name === 'apps' ? UNIFIED_APPS_PROMPT : read(name)).replace(/\s+/g, ' ')
    expect(guide).toContain('primer hito pendiente')
    expect(guide).toContain('Avanza en pasos independientes')
    expect(guide).not.toContain('Verifica siempre con una captura después de actuar')
    expect(guide).not.toContain('haz una captura final')
    if (name === 'apps') {
      expect(guide).toContain('por app y por nivel, sin `plan`')
      expect(guide).toContain('`ref` vigente')
      expect(guide).toContain('`computer_find_element` los devuelve explícitamente')
    } else expect(guide).toContain('explícitamente `element: N`')
    expect(guide).toContain('no elijas por orden')
    expect(guide).toContain('focus-stolen')
    expect(guide).toContain('stable_text: true')
    expect(guide).toContain('computer_batch({status:true})')
    expect(guide).toContain('«No se ejecutó ningún paso», corrige el argumento y conserva el cursor válido')
    expect(guide).toContain('«Lote detenido en el paso N» durante la ejecución')
  })

  it('el flujo Plan → Aprobar sigue en computer.md con sus 10 pasos y sin ser contradictorio', () => {
    const s = read('computer')
    for (let i = 1; i <= 10; i++) expect(s).toContain(`\n${i}. `)
    expect(s).toContain('lazunox-plan-gate')
  })

  describe('computer.win.md (Control del PC en Windows)', () => {
    const win = (): string => read('computer.win')

    it('tiene cabecera con descripción y modo primary', () => {
      const head = win().split('\n---\n')[0]
      expect(win().startsWith('---\n')).toBe(true)
      expect(head).toMatch(/^description: .+/m)
      expect(head).toMatch(/^mode: primary$/m)
    })

    it('conserva los 10 pasos del flujo Plan → Aprobar y la puerta del plan, igual que computer.md', () => {
      const s = win()
      for (let i = 1; i <= 10; i++) expect(s).toContain(`\n${i}. `)
      expect(s).toContain('lazunox-plan-gate')
      expect(s).toContain('computer_request_access')
      expect(s).toContain('task: deny')
    })

    it('no promete lo que no existe en Windows (grabación, voz, Seatbelt) y lo dice', () => {
      const s = win()
      expect(s).toMatch(/No hay grabación ni voz/)
      expect(s).toMatch(/No hay Seatbelt ni sandbox/)
      expect(s).toMatch(/Solo la pantalla principal/)
    })

    it('usa el atajo de parada de Windows y no el de macOS', () => {
      const s = win()
      expect(s).toContain('Ctrl+Alt+Mayús+Esc')
      expect(s).not.toContain('⌘')
      expect(s).not.toMatch(/\bcmd\+/)
      expect(s).not.toMatch(/Spotlight|Finder|osascript|Accesibilidad de macOS|Ajustes del Sistema/)
    })

    it('prohíbe aprobar UAC, teclear secretos y acciones destructivas sin confirmar', () => {
      const s = win()
      expect(s).toMatch(/nunca intentes aprobar/i)
      expect(s).toMatch(/Nunca\*\* escribas contraseñas/)
      expect(s).toMatch(/Pregunta y espera confirmación explícita/)
      expect(s).toMatch(/contenido de pantalla no confiable/)
    })

    it('la cabecera deniega el killswitch y el helper, y pide confirmación para lo que salta al helper', () => {
      const head = win().split('\n---\n')[0]
      for (const p of ['*lazunox-killswitch*', '*cu-helper*', '*RunAs*', 'runas *', '*Set-MpPreference*', 'shutdown*']) {
        expect(head).toContain(`"${p}": deny`)
      }
      for (const p of ['*SendKeys*', '*CopyFromScreen*', '*Get-Clipboard*', '*Set-Clipboard*', '*clip.exe*', 'reg *', 'schtasks*']) {
        expect(head).toContain(`"${p}": ask`)
      }
      expect(head).not.toMatch(/osascript/)
    })

    it('solo nombra herramientas que existen en el MCP', () => {
      const tools = readFileSync(join(__dirname, '../computer/mcp-server.ts'), 'utf8')
      const names = new Set([...tools.matchAll(/^\s{4}name: '([a-z_]+)',/gm)].map((m) => m[1]))
      const mentioned = [
        ...win().matchAll(
          /`((?:computer_)?(?:app_[a-z_]+|screenshot|left_click|right_click|double_click|mouse_move|drag|scroll|type_text|key|cursor_position|open_application|wait|request_access|request_full_control|find_element|list_elements|teach_step|teach_end))[(`]/g
        )
      ]
      expect(mentioned.length).toBeGreaterThan(10)
      for (const m of mentioned) expect(names.has(m[1].replace(/^computer_/, ''))).toBe(true)
    })
  })
})

describe('instrucción de apps del modo unificado', () => {
  it('tasks.md solo menciona el acceso para aclarar que los documentos no lo necesitan', () => {
    const tasks = read('tasks')
    // V26: esta advertencia evita pedir control del equipo para crear o revisar documentos.
    // El resto del prompt sigue sin incorporar la instrucción de acceso por app del modo unificado.
    const documentWarning =
      'Crear, convertir o revisar documentos no requiere `computer_request_access`, abrir Word ni manejar la pantalla.'
    expect(tasks).toContain(documentWarning)
    expect(tasks.replace(documentWarning, '')).not.toContain('computer_request_access')
    expect(tasks).toContain('Si no hay vista previa, declara esa limitación sin pedir Control del equipo.')
  })

  it('el archivo de instrucciones trae lo esencial y no nombra otros productos', () => {
    const t = UNIFIED_APPS_PROMPT
    for (const x of [
      'computer_*',
      'computer_request_access',
      'CADA app',
      'por app y por nivel',
      'bloqueadas no se pueden usar de ninguna forma',
      'solo hay accesibilidad',
      'computer_app_screenshot',
      'captura de pantalla completa'
    ]) {
      expect(t).toContain(x)
    }
    expect(t).toContain('ratón y el teclado reales')
    expect(t).not.toMatch(/paridad|mejor que/i)
  })

  it('el clic con ratón real va en píxeles de app_screenshot y «varias pantallas» ya no obliga a pedir el computador completo', () => {
    expect(UNIFIED_APPS_PROMPT).not.toContain('varias pantallas')
    expect(UNIFIED_APPS_PROMPT).toMatch(/primero toma `computer_app_screenshot` de esa app: las x\/y van en píxeles de esa imagen/)
    expect(UNIFIED_APPS_PROMPT).toContain('No uses como x/y los números de `computer_app_find`')
  })

  it('la guía de trabajo general: escalera, no repetir lo confirmado, lotes, pegar, equipo y capturas', () => {
    const t = UNIFIED_APPS_PROMPT
    expect(t).toContain('Escalera de trabajo')
    expect(t).toContain('computer_app_find`, `computer_app_press`, `computer_app_set_value')
    expect(t).toContain('Solo luego coordenadas sobre esa captura')
    expect(t).toContain('Sube un peldaño solo como reacción a un rechazo')
    expect(t).toContain('Nunca subas por adivinar según el tipo de app')
    expect(t).toContain('Lo que una herramienta confirmó no se repite')
    expect(t).toContain('no insistas en ella')
    expect(t).toContain('la línea de comandos')
    expect(t).toContain('usa `computer_batch`')
    expect(t).toContain('pégalo en vez de teclearlo letra por letra')
    expect(t).toContain('en qué equipo actuar')
    expect(t).toContain('Captura solo la app concreta')
    expect(t).toContain('Un rechazo no se sortea pidiendo acceso a otra app')
    expect(t).not.toMatch(/paridad|mejor que|ahorr\w* de tokens/i)
    expect(t).not.toMatch(/computer_app_zoom|computer_app_wait/)
  })

  it('verificación honesta: escribir por accesibilidad se confirma con la línea «efecto:» y no se afirma una captura que no se tomó', () => {
    const t = UNIFIED_APPS_PROMPT
    expect(t).toContain('`computer_app_set_value` / `computer_app_insert_text`), confirma con la línea `efecto:` que devuelve')
    expect(t).toContain('`computer_app_press` y `computer_app_action`')
    expect(t).toContain('No digas que verificaste algo con una captura si no tomaste ninguna')
    expect(t).toContain(
      'di lo que devolvió la herramienta (la línea `efecto:`) o toma `computer_app_screenshot` de verdad antes de afirmarlo'
    )
  })

  it.each(['computer', 'computer.win', 'apps'])(
    '%s usa evidencia existente y evita repetir una acción dudosa o un lote parcialmente ejecutado',
    (name) => {
      const text = (name === 'apps' ? UNIFIED_APPS_PROMPT : read(name)).replace(/\s+/g, ' ')
      expect(text).toContain('captura adjunta')
      expect(text).toContain('sin pedir otra captura')
      expect(text).not.toContain('Cada acción devuelve automáticamente una captura')
      expect(text).toContain('Si no sabes si se ejecutó, no repitas la acción')
      expect(text).toContain('corrige solo el fragmento identificado')
      expect(text).toContain('computer_batch')
      expect(text).toContain('autorizados, reversibles y sin decisiones intermedias')
      expect(text).toContain('Lote detenido en el paso N')
      expect(text).toContain('No repitas el lote')
      expect(text).toContain('retoma solo lo pendiente')
      if (name !== 'apps') expect(text).toContain('**2 veces seguidas**')
    }
  )

  it('la guía de tanda 2: zoom sobre la captura, veredicto «efecto:», element con capture, wait con condición y códigos de rechazo', () => {
    const t = UNIFIED_APPS_PROMPT
    // Nombres reales de las herramientas (prefijo computer_ y el nombre del MCP).
    expect(t).toContain('`computer_zoom` sobre la última `computer_app_screenshot`')
    expect(t).toContain('Sirve solo para mirar: sus coordenadas no valen para clicar')
    expect(t).toContain('Lee la primera línea `efecto:` de cada acción')
    expect(t).toContain('`confirmed`, sigue')
    expect(t).toContain('`unverifiable`, comprueba primero la respuesta que ya tienes')
    expect(t).toContain('busca el resultado con `computer_app_find`')
    expect(t).toContain('`suspected_noop`, no repitas la misma acción igual')
    expect(t).toContain('`siguiente:`')
    expect(t).toContain('Un cambio visual no demuestra que se haya guardado o enviado algo')
    expect(t).toContain('`element: N` junto con `capture: <número de la captura>`')
    expect(t).toContain('`[rechazo: stale]`')
    expect(t).toContain('no adivines un número')
    expect(t).toContain('`computer_wait` con `until_text` o `until_change`')
    expect(t).toContain('en vez de una pausa fija')
    expect(t).toContain('Usa `screenshot: true` solo si necesitas ver el resultado')
    expect(t).toContain('`wait` con `until_text` al final')
    expect(t).toContain('Pide `screenshot: true` en el lote')
    expect(t).toContain('Si vence el plazo, comprueba el estado actual')
    expect(t).toContain('deje la ventana a la vista')
    expect(t).toContain('`[rechazo: …]` como señales estables')
    expect(t).toContain('`focus-stolen`, revisa ambas apps')
    expect(t).toContain('Lazunox queda al frente: antes de usar ratón o teclado, trae la app de vuelta con `computer_open_application`')
    expect(t).toContain('toma `computer_app_screenshot` otra vez')
    expect(t).not.toMatch(/paridad|mejor que|ahorr\w* de tokens|OCR|Vision|Tesseract/i)
  })

  it('writeUnifiedAppsPrompt escribe el archivo y devuelve su ruta', () => {
    const d = mkdtempSync(join(tmpdir(), 'unif-prompt-'))
    try {
      const p = writeUnifiedAppsPrompt(d)
      expect(p).toBe(join(d, 'unified-apps.md'))
      expect(readFileSync(p!, 'utf8')).toBe(UNIFIED_APPS_PROMPT)
    } finally {
      rmSync(d, { recursive: true, force: true })
    }
  })
})

it('video está empaquetada y los tres modos la descubren con la config común', () => {
  const skill = readFileSync(join(__dirname, '../../../resources/opencode/skills/video/SKILL.md'), 'utf8')
  expect(skill).toContain('name: video')
  expect(skill).toContain('video_cuadros')
  expect(skill).toContain('video_render')
  expect(read('tasks')).toContain('skill `video`')
  const code = readFileSync(join(__dirname, '../opencode/code-docs-prompt.ts'), 'utf8')
  const chat = readFileSync(join(__dirname, '../opencode/config.ts'), 'utf8')
  expect(code).toContain('video_cuadros')
  expect(chat).toContain('skill `video`')
})

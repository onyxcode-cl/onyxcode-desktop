#!/usr/bin/env node
/**
 * Arnés de ensayos de video DESDE LA APP REAL (ver README.md). Abre el Electron de Lazunox compilado (`out/`, modo producción:
 * `lazunox://app` con la CSP real, sin ganchos de prueba), con un perfil aislado y el motor fijado en `resources/opencode-bin/pin.json` (vía
 * `OPENCODE_BIN`, la variable soportada por la app), escribe el pedido en el compositor de Chat, Code u Overdrive como una persona, espera
 * y recoge la evidencia con el mismo formato que el banco (`actividad.jsonl`, `prompt.json`, `<ms>-cuadros|render.json`, `resultado.json`).
 *
 *  node scripts/video/banco-app/banco-app.mjs --preparar                       # una vez: runtimes (Node/uv) instalados por la propia app
 *  node scripts/video/banco-app/banco-app.mjs --modo chat --modelo muse-ember-1.1-free --pedido-id cumpleanos --salida DIR
 *  node scripts/video/banco-app/banco-app.mjs --modo chat --motor-falso --salida DIR        # desarrollo sin cuota
 */
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, copyFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import {
  CACHE_RUNTIMES,
  PIEZAS,
  REPO,
  carpetaTrabajo,
  copiarEmpaquetada,
  crearPerfil,
  diferenciasPerfilReal,
  fotoPerfilReal,
  instantaneaApp,
  matarRestos,
  prepararMotor,
  procesosCon,
  sembrarAjustes,
  sembrarPiezas
} from './lib/entorno.mjs'
import { expectedAudio } from '../../../src/shared/video-request.ts'
import { Observador, bloqueoPorReintento, decidirCierre, enEsperaDeCuota, fidelidadModo, mensajesDeUsuario, operacionesVideo, turnoDe } from './lib/registro.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(join(REPO, 'package.json'))
const dormir = (ms) => new Promise((r) => setTimeout(r, ms))
const PEDIDOS = join(REPO, 'scripts/video/banco/pedidos.json')
const TAMANOS = { vertical: '1080x1920', cuadrado: '1080x1080', horizontal: '1920x1080' }
const ETIQUETA_MODO = { chat: 'Chat', code: 'Code', tasks: 'Overdrive' }
/** Botones de aprobación que una persona pulsaría para dejar avanzar el trabajo (nunca «siempre»). Cada clic se registra. */
// Lo que pulsaría una persona que quiere el video: aprobar UNA vez (nunca «Permitir y no volver a preguntar»; nombre exacto).
// «Permitir» es el botón de los comandos en Code (PermissionPrompt); «Permitir una vez» y «Aprobar y construir», los de Overdrive.
const APROBACIONES = ['Permitir una vez', 'Permitir', 'Aprobar y construir']

export function pedidoVariado(id) {
  const p = JSON.parse(readFileSync(PEDIDOS, 'utf8')).pedidos.find((x) => x.id === id)
  if (!p) throw Error('Pedido desconocido: ' + id)
  return { id: p.id, texto: p.texto, tamano: p.formato === null ? 'libre' : TAMANOS[p.formato], segundos: p.segundos === null ? 'libre' : p.segundos }
}

/** `_electron.launch` se cuelga de forma intermitente con esta app (AGENTS.md §10): reintentos con plazo corto, como los E2E. */
async function lanzarApp(appDir, perfil, env, alReintentar = () => {}) {
  const { _electron } = require('playwright-core')
  for (let intento = 1; intento <= 6; intento++) {
    try {
      return await _electron.launch({
        executablePath: require('electron'),
        // La carpeta, no `out/main/index.js`: con el archivo, la raíz de la app es `out/main` y no se encuentran `resources/` (el `rg` incluido).
        args: ['--use-mock-keychain', appDir, `--user-data-dir=${perfil.userData}`],
        cwd: appDir,
        env,
        timeout: 10_000
      })
    } catch (e) {
      alReintentar(intento, String(e).split('\n')[0])
      matarRestos([perfil.userData])
      await dormir(800)
    }
  }
  throw Error('No se pudo lanzar Electron')
}

/**
 * App ya empaquetada (`BANCO_APP_EMPAQUETADA`): no admite el depurador de Node que usa Playwright, así que se abre como la abre la persona y se
 * maneja por el puerto de la ventana, igual que `scripts/smoke-boot-mac.sh`. Usa su propio motor incluido. Devuelve lo que el arnés pide a Electron.
 */
async function abrirEmpaquetada(ruta, perfil, env) {
  const { chromium } = require('playwright-core')
  const proceso = spawn(join(ruta, 'Contents/MacOS/Lazunox'), ['--use-mock-keychain', `--user-data-dir=${perfil.userData}`, '--remote-debugging-port=0'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  const archivo = join(perfil.userData, 'DevToolsActivePort')
  // Se conecta cuando la ventana principal ya existe: antes, Playwright se queda esperando para siempre.
  let puerto = null
  for (let i = 0; i < 300 && !puerto; i++) {
    if (proceso.exitCode !== null || proceso.signalCode !== null) throw Error('La app empaquetada se cerró al abrir')
    await dormir(200)
    if (!existsSync(archivo)) continue
    const p = readFileSync(archivo, 'utf8').split('\n')[0].trim()
    const paginas = await fetch(`http://127.0.0.1:${p}/json/list`, { signal: AbortSignal.timeout(2000) }).then((r) => r.json(), () => [])
    if (paginas.some((x) => x.url?.startsWith('lazunox://app/index.html'))) puerto = p
  }
  if (!puerto) {
    proceso.kill('SIGKILL')
    throw Error('La app empaquetada no abrió su ventana')
  }
  const navegador = await chromium.connectOverCDP('http://127.0.0.1:' + puerto).catch((e) => {
    proceso.kill('SIGKILL')
    throw e
  })
  return {
    process: () => proceso,
    windows: () => navegador.contexts().flatMap((c) => c.pages()),
    evaluate: () => Promise.reject(Error('La app empaquetada no permite sustituir los diálogos nativos')),
    close: async () => {
      const salio = new Promise((ok) => proceso.once('exit', ok))
      proceso.kill('SIGTERM')
      await salio
    }
  }
}

// ───────────────────────────── Trabajador (lo lanza el supervisor) ─────────────────────────────
async function trabajador(o) {
  const salida = o.salida
  const t0 = Date.now()
  const linea = (event, value = {}) => {
    const l = JSON.stringify({ ms: Date.now() - t0, event, value }, (k, v) => (/^(?:authorization|password|token|apiKey|secret|base64|data)$/i.test(k) ? undefined : v))
    appendFileSync(join(salida, 'actividad.jsonl'), l + '\n', { mode: 0o600 })
    console.log(event, l.slice(0, 200))
  }
  const trabajo = o.trabajo
  const motor = JSON.parse(readFileSync(join(trabajo, 'motor.json'), 'utf8'))
  const app = JSON.parse(readFileSync(join(trabajo, 'app.json'), 'utf8'))
  const perfil = JSON.parse(readFileSync(join(trabajo, 'perfil.json'), 'utf8'))
  const modelo = o.motorFalso ? { providerID: 'fake', modelID: 'fake-model' } : { providerID: 'opencode', modelID: o.modelo }
  writeFileSync(join(salida, 'prompt.json'), JSON.stringify({ prompt: o.pedido, model: modelo, system: null, modo: o.modo, canal: 'compositor de la app' }), { mode: 0o600 })
  linea('inicio', { modo: o.modo, modelo: modelo.providerID + '/' + modelo.modelID, motor: motor.tag, out: app.outSha256 })

  const env = {
    PATH: [dirname(process.execPath), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'),
    HOME: perfil.home,
    TMPDIR: perfil.tmp,
    LANG: 'es_ES.UTF-8',
    XDG_DATA_HOME: perfil.xdg.data,
    XDG_CONFIG_HOME: perfil.xdg.config,
    XDG_CACHE_HOME: perfil.xdg.cache,
    XDG_STATE_HOME: perfil.xdg.state,
    ...(app.empaquetada ? {} : { OPENCODE_BIN: motor.bin }),
    OPENCODE_SIDECAR_LOG: '1',
    LAZUNOX_E2E_HEADLESS: '1', // ventana transparente, sin foco ni Dock (la app la sigue tratando como visible)
    DO_NOT_TRACK: '1',
    LAZUNOX_MEDIR_LATENCIA: join(salida, 'latencia.jsonl'), // solo tiempos (scripts/latencia/resumen.mjs)
    ...(o.motorFalso ? { FAKE_OPENCODE_HEARTBEAT_MS: '0', LAZUNOX_CRAFT_AUTOINSTALL: '0' } : {})
  }
  const electronApp = app.empaquetada ? await abrirEmpaquetada(app.empaquetada, perfil, env) : await lanzarApp(app.dir, perfil, env, (intento, error) => linea('lanzamiento-reintento', { intento, error }))
  const salidaMain = []
  for (const s of [electronApp.process().stdout, electronApp.process().stderr])
    s?.on('data', (d) => {
      salidaMain.push(String(d))
      if (salidaMain.length > 4000) salidaMain.shift()
    })
  let page
  let dirArchivo = o.modo === 'code' ? perfil.proyecto : o.modo === 'tasks' ? perfil.tarea : null
  const fin = { code: 1 }
  let capturas = 0
  const captura = async (nombre) => {
    try {
      await page.screenshot({ path: join(salida, nombre) })
      capturas++
      return nombre
    } catch (e) {
      linea('captura-error', String(e).slice(0, 200))
      return null
    }
  }
  try {
    for (let i = 0; i < 300 && !page; i++) {
      page = electronApp.windows().find((w) => w.url().startsWith('lazunox://app/index.html'))
      if (!page) await dormir(200)
    }
    if (!page) throw Error('No apareció la ventana principal')
    await page.setViewportSize({ width: 1280, height: 820 }).catch(() => undefined)
    await page.locator('nav[aria-label="Modo"]').first().waitFor({ timeout: 90_000 })
    const invocar = (canal, arg) => page.evaluate(([c, a]) => (window).api.invoke(c, a), [canal, arg])
    let conn
    for (let i = 0; i < 300 && !conn; i++) {
      const r = await invocar('opencode:connection').catch(() => null)
      if (r?.ok && r.data?.baseUrl) conn = r.data
      else await dormir(300)
    }
    if (!conn) throw Error('La app no dio la conexión con el motor')
    const http = (c) => async (path, { directory, body } = {}) => {
      const url = new URL(c.baseUrl + path)
      if (directory) url.searchParams.set('directory', directory)
      const r = await fetch(url, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { authorization: c.authorization, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(30_000)
      })
      if (!r.ok) throw Error(path + ' HTTP ' + r.status)
      return r.status === 204 ? null : r.json()
    }
    const q = http(conn)
    const salud = await q('/global/health').catch(() => null)
    linea('motor-listo', { binario: motor.bin, sha256: motor.binSha256, version: salud?.version ?? null, esperado: motor.binSha256, tag: motor.tag })

    // Catálogo: con OPENCODE_BIN la app no espera a que el motor descargue el catálogo (server.ts); en la app instalada sí. Se espera
    // aquí a que el modelo aparezca con tarifa cero y luego se recarga la ventana para que la app lo lea como lo leería instalada.
    let elegido = null
    for (let i = 0; i < 60 && !elegido; i++) {
      const cat = await q('/provider').catch(() => null)
      const prov = cat?.all?.find((p) => p.id === modelo.providerID)
      const m = prov?.models?.[modelo.modelID]
      if (m && (cat.connected ?? []).includes(modelo.providerID)) elegido = m
      else await dormir(1000)
    }
    if (!elegido && !o.motorFalso) throw Error('El modelo no aparece en el catálogo del motor. No se envió el pedido.')
    if (!o.motorFalso) {
      const c = elegido.cost ?? {}
      const cero = c.input === 0 && c.output === 0 && c.cache?.read === 0 && c.cache?.write === 0 && (c.tiers ?? []).every((t) => t.input === 0 && t.output === 0)
      if (!cero || !elegido.capabilities?.toolcall || elegido.status === 'deprecated') throw Error('El modelo no consta como gratuito con herramientas. No se envió el pedido.')
    }
    linea('modelo-verificado', { id: elegido?.id ?? modelo.modelID, provider: modelo.providerID, cost: elegido?.cost ?? null, capabilities: elegido?.capabilities ?? null })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('nav[aria-label="Modo"]').first().waitFor({ timeout: 60_000 })

    // Diálogos nativos: el selector de carpeta devuelve la carpeta del perfil (como elegirla en Finder).
    const stubDialogo = (rutas) =>
      electronApp.evaluate(({ dialog }, paths) => {
        dialog.showOpenDialog = async () => ({ canceled: paths.length === 0, filePaths: paths })
        dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false })
      }, rutas)
    const modoBtn = page.locator('nav[aria-label="Modo"]').getByRole('button', { name: ETIQUETA_MODO[o.modo], exact: true })
    // La app empaquetada muestra «Preparando Lazunox» en su primer arranque. Se sigue sin conceder permisos ni instalar nada.
    if (app.empaquetada) {
      const seguir = page.getByRole('button', { name: /^(Más tarde|Continuar mientras termina|Continuar)$/ }).first()
      await seguir.waitFor({ timeout: 15_000 }).then(() => seguir.click(), () => undefined)
    }
    let directorio
    let qSesion = q
    let compositor
    if (o.modo === 'chat') {
      await modoBtn.click()
      await page.getByRole('button', { name: 'Nueva conversación' }).first().click()
      compositor = page.getByPlaceholder('Escribe un mensaje…')
      directorio = conn.chatDirectory
      dirArchivo = conn.chatDirectory
    } else if (o.modo === 'code') {
      await stubDialogo([perfil.proyecto])
      await modoBtn.click()
      await page.getByRole('button', { name: /Abrir carpeta/ }).first().click()
      const confiar = page.getByRole('button', { name: 'Confiar y continuar' })
      await confiar.waitFor({ timeout: 20_000 }).then(() => confiar.click(), () => undefined)
      if (await confiar.isVisible().catch(() => false)) await confiar.click()
      linea('aprobacion-ui', { boton: 'Confiar y continuar', contexto: 'abrir la carpeta del proyecto en Code' })
      compositor = page.getByPlaceholder(/^(Pide un cambio|Describe qué quieres planificar)/)
      directorio = perfil.proyecto
    } else {
      await stubDialogo([perfil.tarea])
      await modoBtn.click()
      await page.getByRole('button', { name: 'Elegir carpeta' }).first().click()
      await page.getByRole('button', { name: 'Permitir' }).click()
      linea('aprobacion-ui', { boton: 'Permitir', contexto: 'autorizar la carpeta de Overdrive' })
      compositor = page.getByPlaceholder('Describe la tarea que quieres delegar…')
      await compositor.waitFor({ timeout: 120_000 }).catch(async () => {
        await page.getByRole('button', { name: /^Nueva tarea/ }).first().click()
      })
      directorio = perfil.tarea
    }
    await compositor.waitFor({ timeout: 120_000 })
    if (o.motorFalso) {
      // Guion del motor falso: el modelo contesta solo texto (sin video) y, si la app manda su recordatorio, responde de nuevo.
      const qf = o.modo === 'tasks' ? null : q
      const guion = async (f) => {
        await f('/__e2e/script', { body: { match: '^' + o.pedido.slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), steps: [{ type: 'text', text: 'Aquí tienes la idea del video en texto.' }] } })
        await f('/__e2e/script', { body: { match: '^\\[Recordatorio automático de Lazunox', steps: [{ type: 'text', text: 'Entendido (motor falso: no hay herramientas de video).' }] } })
      }
      if (qf) await guion(qf).catch((e) => linea('aviso', 'guion del falso: ' + String(e)))
      o.guionFalso = guion
    }
    await compositor.fill(o.pedido)
    const tEnvio = Date.now()
    await page.getByRole('button', { name: 'Enviar' }).click()
    linea('pedido-enviado', { canal: 'compositor de la app', metodo: 'clic en Enviar', turnosHumanos: 1, modos: [o.modo], perfilLimpio: true, fidelidad: 'app-real' })
    if (o.modo === 'tasks') {
      for (let i = 0; i < 120; i++) {
        const r = await page.evaluate((f) => (window).api.tasks.invoke('tasks:start', { folder: f }), perfil.tarea).catch((e) => ({ ok: false, error: String(e) }))
        if (r?.ok && r.data?.baseUrl) {
          qSesion = http(r.data)
          if (o.guionFalso) await o.guionFalso(qSesion).catch((e) => linea('aviso', 'guion del falso: ' + String(e)))
          linea('overdrive-conexion', { directorio: r.data.directory ?? perfil.tarea })
          break
        }
        await dormir(1000)
      }
    }
    // Sesión creada por la app para este pedido.
    let sid = null
    for (let i = 0; i < 120 && !sid; i++) {
      const lista = await qSesion('/session', { directory: directorio }).catch(() => [])
      const nueva = (Array.isArray(lista) ? lista : []).filter((s) => (s.time?.created ?? 0) >= tEnvio - 10_000).sort((a, b) => b.time.created - a.time.created)[0]
      if (nueva) sid = nueva.id
      else await dormir(1000)
    }
    if (!sid) throw Error('No apareció la sesión del pedido en el motor')
    linea('sesion', { id: sid, directorio })

    // Bucle de observación: lo que la persona haría es esperar, aprobar las peticiones de permiso y no escribir nada más.
    const obs = new Observador(linea)
    let msgs = []
    let ultimoCambio = Date.now()
    let huellaAnt = ''
    let cuotaDesde = null
    let pasosAnt = 0
    let proximaCaptura = Date.now() + 120_000
    let sinRespuestaRegistrada = false
    let motoresVistos = new Map()
    // Segundo mensaje opcional en la misma conversación, escrito cuando el primero ya terminó («cambia el cierre…»).
    let porEnviar = o.despues
    let tTurno = tEnvio
    for (;;) {
      await dormir(3000)
      for (const p of procesosCon(motor.dir)) if (!motoresVistos.has(p.pid)) motoresVistos.set(p.pid, p.command.replace(perfil.raiz, '<perfil>').slice(0, 400))
      for (const nombre of APROBACIONES) {
        const b = page.getByRole('button', { name: nombre, exact: true }).first()
        if (await b.isVisible().catch(() => false)) {
          const ctx = await b.evaluate((el) => (el.closest('[role="dialog"],[role="alert"],section,article,div')?.textContent ?? '').slice(0, 240)).catch(() => '')
          // La app solo habilita «Permitir» con la tarjeta a la vista: hay que desplazarse hasta ella, como haría la persona.
          await b.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => undefined)
          const fallo = await b.click({ timeout: 10_000 }).then(() => undefined, (e) => String(e?.message ?? e).slice(0, 300))
          linea('aprobacion-ui', { boton: nombre, contexto: ctx, ...(fallo ? { fallo } : {}) })
        }
      }
      const estados = await qSesion('/session/status', { directory: directorio }).catch(() => ({}))
      const estado = estados?.[sid] ?? { type: 'idle' }
      msgs = (await qSesion('/session/' + sid + '/message', { directory: directorio }).catch(() => msgs)) ?? msgs
      const { pasos, ultimo } = obs.actualizar(msgs, estado)
      const huella = createHash('sha1').update(JSON.stringify([msgs.length, msgs.at(-1)?.parts?.length, estado.type, ultimo?.info?.time?.completed])).digest('hex')
      if (huella !== huellaAnt) {
        huellaAnt = huella
        ultimoCambio = Date.now()
      }
      // Un cambio de modelo o un paso nuevo reinicia la espera: el respaldo del motor está actuando.
      if (!enEsperaDeCuota(estado) || pasos !== pasosAnt) cuotaDesde = null
      else cuotaDesde ??= Date.now()
      pasosAnt = pasos
      const bloqueo = bloqueoPorReintento(estado, cuotaDesde === null ? 0 : Date.now() - cuotaDesde)
      if (bloqueo) {
        linea(bloqueo.tipo === 'cuota' ? 'cuota' : 'bloqueo', bloqueo.tipo === 'cuota' ? { status: 'retry', reason: bloqueo.detalle } : { tipo: bloqueo.tipo, detalle: bloqueo.detalle })
        await captura('pantalla-bloqueo.png')
        throw Error(bloqueo.tipo === 'cuota' ? 'Cuota gratuita agotada o límite de velocidad' : 'Proveedor no disponible')
      }
      const transcurrido = Date.now() - tEnvio
      if (pasos === 0 && transcurrido > 100_000 && !sinRespuestaRegistrada) {
        sinRespuestaRegistrada = true // solo se registra: la app no corta, la persona sigue esperando
        linea('sin-respuesta-aviso', { guarda: '100s', pasos, nota: 'informativo: el arnés no corta' })
        await captura('pantalla-sin-respuesta-100s.png')
      }
      if (Date.now() >= proximaCaptura && capturas < 12) {
        proximaCaptura = Date.now() + 120_000
        await captura(`pantalla-${Math.round(transcurrido / 1000)}s.png`)
      }
      if (ultimo?.info?.error && (estado.type ?? 'idle') === 'idle') break
      if (decidirCierre({ estado, ultimo, ultimoCambioMs: ultimoCambio, ahoraMs: Date.now(), quietoMs: o.quietoMs }) === 'terminado') {
        if (!porEnviar) break
        linea('primer-turno-terminado', { mensajes: msgs.length, ms: ultimoCambio - tEnvio })
        const campo = page.getByPlaceholder(o.modo === 'chat' ? 'Escribe un mensaje…' : /./).last()
        await campo.fill(porEnviar)
        tTurno = Date.now()
        await page.getByRole('button', { name: 'Enviar' }).click()
        linea('segundo-pedido-enviado', { texto: porEnviar, ms: tTurno - tEnvio })
        porEnviar = undefined
        ultimoCambio = Date.now()
        continue
      }
      if (Date.now() - tTurno > o.limiteSeg * 1000) {
        for (const m of msgs) if (m.info.role === 'assistant') linea('turno', turnoDe(m))
        throw Error('Tiempo límite del ensayo agotado (' + o.limiteSeg + ' s)')
      }
    }
    linea('motor-en-uso', { procesos: [...motoresVistos.values()], sandbox: [...motoresVistos.values()].some((c) => /sandbox-exec/.test(c)) })
    const { humanos, recordatorios } = mensajesDeUsuario(msgs)
    if (humanos.length !== (o.despues ? 2 : 1) || humanos[0].texto !== o.pedido) linea('aviso', { mensajesHumanos: humanos.length, coincide: humanos[0]?.texto === o.pedido })
    linea('pedido-verificado', { mensajesHumanos: humanos.length, modelo: modelo.providerID + '/' + modelo.modelID, soloGratis: humanos.every((h) => h.soloGratis), recordatoriosApp: recordatorios.length, sistema: msgs.filter((m) => m.info.role === 'user').map((m) => m.info.system?.length ?? 0) })
    const respuestas = []
    for (const m of msgs) {
      if (m.info.role !== 'assistant') continue
      linea('turno', turnoDe(m))
      for (const p of m.parts ?? []) if (p.type === 'text' && !p.synthetic) respuestas.push(p.text)
    }
    writeFileSync(join(salida, 'respuesta.txt'), respuestas.join('\n\n'), { mode: 0o600 })
    for (const op of operacionesVideo(msgs, t0)) writeFileSync(join(salida, op.archivo), JSON.stringify({ args: op.args, result: op.result }), { mode: 0o600 })
    fin.code = msgs.filter((m) => m.info.role === 'assistant').at(-1)?.info?.error ? 1 : 0
    if (o.motorFalso) linea('motor-falso-peticiones', await http(conn)('/__e2e/requests?limit=200&method=POST').catch(() => null))
  } catch (e) {
    linea('error', String(e?.message ?? e))
    fin.code = /Tiempo límite/.test(String(e)) ? 124 : 1
  } finally {
    if (page) {
      await page.waitForTimeout(1500).catch(() => undefined) // que la vista pinte el estado final
      await captura('pantalla-final.png')
      const texto = await page.evaluate(() => document.querySelector('main')?.innerText ?? document.body.innerText).catch(() => '')
      writeFileSync(join(salida, 'pantalla-final.txt'), String(texto).slice(0, 200_000), { mode: 0o600 })
    }
    await Promise.race([electronApp.close().catch(() => undefined), dormir(15_000)])
    matarRestos([perfil.raiz, motor.dir, trabajo])
    // MP4 que la persona tendría: en la carpeta del Chat, del proyecto de Code o de Overdrive.
    const archivos = []
    const archivar = (dir) => {
      if (!existsSync(dir)) return
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name)
        if (e.isDirectory()) archivar(p)
        else if (e.isFile() && /\.mp4$/i.test(e.name)) {
          const b = readFileSync(p)
          if (b.length < 16 || b.toString('ascii', 4, 8) !== 'ftyp') continue
          const nombre = archivos.length + 1 + '-' + basename(p)
          copyFileSync(p, join(salida, nombre))
          archivos.push(nombre)
          linea('mp4', { name: nombre, bytes: b.length, sha256: createHash('sha256').update(b).digest('hex'), origen: p.replace(perfil.raiz, '<perfil>') })
        }
      }
    }
    if (dirArchivo) archivar(dirArchivo)
    if (!archivos.length && fin.code === 0) fin.code = 2
    linea('fin', { code: fin.code, files: archivos })
    writeFileSync(join(salida, 'main.log'), salidaMain.join('').replaceAll(perfil.raiz, '<perfil>').slice(-400_000), { mode: 0o600 })
  }
  process.exit(fin.code)
}

// ───────────────────────────── Orquestador ─────────────────────────────
async function ensayo(o) {
  const { supervisar } = await import('../banco/supervisor.mjs')
  const { calcularFases } = await import('../banco/fases.mjs')
  const { clasificar, resumenActividad } = await import('../banco/clasificar.mjs')
  const { evaluateRun } = await import('../evaluate-run.mjs')
  mkdirSync(o.salida, { recursive: true, mode: 0o700 })
  if (readdirSync(o.salida).length) throw Error('La carpeta de salida debe estar vacía: ' + o.salida)
  const fotoAntes = fotoPerfilReal()
  const trabajo = carpetaTrabajo()
  let perfil
  const t0 = Date.now()
  let cierre = null
  let motor, app
  try {
    const empaquetada = process.env.BANCO_APP_EMPAQUETADA
    if (empaquetada) {
      if (o.modo !== 'chat' || o.motorFalso) throw Error('La app empaquetada solo se ensaya en Chat y con su propio motor: Code y Overdrive piden la carpeta en un diálogo nativo')
      ;({ motor, app } = await copiarEmpaquetada(trabajo, resolve(empaquetada)))
    } else {
      motor = await prepararMotor(trabajo, { falso: o.motorFalso })
      app = await instantaneaApp(trabajo)
    }
    perfil = crearPerfil()
    const modelo = o.motorFalso ? { providerID: 'fake', modelID: 'fake-model' } : { providerID: 'opencode', modelID: o.modelo, freeOnly: true }
    sembrarAjustes(perfil, modelo)
    const piezas = sembrarPiezas(perfil, { falso: o.motorFalso })
    for (const [n, v] of [['motor.json', motor], ['app.json', app], ['perfil.json', perfil]]) writeFileSync(join(trabajo, n), JSON.stringify(v))
    writeFileSync(join(o.salida, 'entorno.json'), JSON.stringify({ motor, outSha256: app.outSha256, piezas, perfil: 'temporal (borrado al terminar)' }, null, 2))
    cierre = await supervisar({
      comando: process.execPath,
      args: [fileURLToPath(import.meta.url), '--trabajador', '--trabajo', trabajo, ...o.argv],
      env: { PATH: [dirname(process.execPath), '/usr/bin', '/bin'].join(':'), HOME: perfil.home, TMPDIR: perfil.tmp },
      limiteSeg: o.limiteSeg * (o.despues ? 2 : 1) + 120,
      graciaSeg: 60
    })
  } finally {
    matarRestos([trabajo, ...(perfil ? [perfil.raiz] : [])])
    if (!o.conservar) {
      rmSync(trabajo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
      if (perfil) rmSync(perfil.raiz, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
    }
  }
  const ffprobe = join(PIEZAS, 'video/ffprobe-9.0.2/ffprobe')
  const ffmpeg = join(PIEZAS, 'video/ffmpeg-9.0.2/ffmpeg')
  let evaluacion = null
  let errorEval = null
  try {
    // La misma lectura del pedido que hace la app: silencio, pista obligatoria o lo que elija el modelo.
    const audio = expectedAudio(o.pedido)
    evaluacion = await evaluateRun(o.salida, { seconds: o.segundos, size: o.tamano, audio, ffprobe, freeOnly: !o.motorFalso })
    writeFileSync(join(o.salida, 'evaluacion.json'), JSON.stringify(evaluacion, null, 2))
  } catch (e) {
    errorEval = String(e)
  }
  const texto = existsSync(join(o.salida, 'actividad.jsonl')) ? readFileSync(join(o.salida, 'actividad.jsonl'), 'utf8') : ''
  const act = texto ? resumenActividad(texto) : null
  const lineas = texto.split('\n').filter(Boolean).map((l) => JSON.parse(l))
  const ev = (n) => lineas.filter((l) => l.event === n).map((l) => l.value)
  const mp4 = evaluacion?.mp4 ? join(o.salida, evaluacion.mp4.archivo) : ev('mp4')[0] ? join(o.salida, ev('mp4')[0].name) : null
  let hoja = null
  if (mp4 && existsSync(ffmpeg)) {
    const seg = evaluacion?.tecnica?.segundos > 0 ? evaluacion.tecnica.segundos : 15
    const r = spawnSync(ffmpeg, ['-v', 'error', '-y', '-i', mp4, '-vf', `fps=10/${seg},scale='if(gt(iw,ih),-2,180)':'if(gt(iw,ih),180,-2)',tile=5x2:padding=6:color=0x222222`, '-frames:v', '1', join(o.salida, 'hoja-de-contacto.png')], { timeout: 120000 })
    if (r.status === 0) hoja = 'hoja-de-contacto.png'
  }
  const clasif = clasificar({ codigo: cierre?.codigo ?? 1, act, evaluacion, errorEval, cierre })
  const motorEnUso = ev('motor-en-uso').at(-1)
  // Pared por fases: preparación (t0 → ventana), ventana supervisada y evaluación (ventana → fin). Solo advierte; no reclasifica.
  const fases = calcularFases({
    inicioEnsayoMs: t0,
    ventana: cierre?.inicioISO ? { inicioMs: Date.parse(cierre.inicioISO), finMs: Date.parse(cierre.finISO) } : null,
    finEnsayoMs: Date.now()
  })
  const resultado = {
    etiqueta: o.etiqueta ?? null,
    fecha: new Date().toISOString(),
    pedido: o.pedido,
    pedidoId: o.pedidoId ?? null,
    esperado: { segundos: o.segundos, tamano: o.tamano },
    modo: o.modo,
    fidelidadModo: fidelidadModo(o.modo, { motorFalso: o.motorFalso, aislamiento: aislamientoOverdrive(o.salida) }),
    modelo: (o.motorFalso ? 'fake/' : 'opencode/') + (o.motorFalso ? 'fake-model' : o.modelo),
    modelosObservados: evaluacion?.modelosObservados ?? act?.modelos ?? [],
    duracionEnsayoSeg: Math.round((Date.now() - t0) / 100) / 10,
    costeInformadoUSD: evaluacion?.costoReportadoUSD ?? act?.coste ?? null,
    tarifaCompletaCero: evaluacion?.tarifaCompletaCero ?? null,
    turnosIA: act?.turnos ?? 0,
    llamadasHerramientas: act?.herramientas ?? {},
    errores: act?.errores ?? [],
    reintentosMotor: act?.reintentosMotor ?? 0,
    recordatorioApp: { enviados: ev('recordatorio').length, pasosAntes: ev('recordatorio').map((r) => r.pasosAntes) },
    aprobacionesUI: ev('aprobacion-ui').map((a) => a.boton),
    vistasPrevias: evaluacion?.vistasPrevias ?? act?.vistasPrevias ?? 0,
    vistasPreviasValidas: evaluacion?.vistasPreviasValidas ?? null,
    intentosExportacion: evaluacion?.intentosRender ?? act?.exportaciones ?? 0,
    avisosSinCorregir: evaluacion?.avisosSinCorregir ?? null,
    mp4: evaluacion?.mp4 ? { ruta: evaluacion.mp4.archivo, sha256: evaluacion.mp4.sha256, bytes: evaluacion.mp4.bytes } : ev('mp4')[0] ? { ruta: ev('mp4')[0].name, sha256: ev('mp4')[0].sha256, bytes: ev('mp4')[0].bytes, nota: 'MP4 presente pero el evaluador no lo acreditó' } : null,
    tecnica: evaluacion?.tecnica ?? null,
    hojaDeContacto: hoja,
    capturas: readdirSync(o.salida).filter((n) => /^pantalla-.*\.png$/.test(n)),
    revisionVisual: mp4 ? 'PENDIENTE: ver el video y la hoja de contacto' : 'sin MP4',
    evaluador: evaluacion ? { estado: evaluacion.estado, entregaAutonoma: evaluacion.entregaAutonoma, fallosEntrega: evaluacion.fallosEntrega } : { error: errorEval },
    clasificacion: clasif.clasificacion,
    detalleClasificacion: clasif.detalle,
    codigoSalida: cierre?.codigo ?? null,
    limiteSeg: o.limiteSeg,
    cierre: cierre
      ? {
          causa: cierre.causa,
          duracionSeg: cierre.duracionSeg,
          suspensionSeg: cierre.suspensionSeg,
          plazoSeg: cierre.plazoSeg,
          inicioISO: cierre.inicioISO,
          finISO: cierre.finISO,
          paredSeg: cierre.paredSeg,
          congelado: cierre.congelado
        }
      : null,
    motor: motor ? { tag: motor.tag, zipSha256: motor.zipSha256, binarioSha256: motor.binSha256, procesosObservados: motorEnUso?.procesos?.length ?? 0 } : null,
    appOutSha256: app?.outSha256 ?? null,
    appIndexSha256: app?.indexSha256 ?? null,
    appCompiladaEn: app?.compiladoEn ?? null,
    fases,
    perfilRealCambiado: diferenciasPerfilReal(fotoAntes, fotoPerfilReal())
  }
  writeFileSync(join(o.salida, 'resultado.json'), JSON.stringify(resultado, null, 2))
  console.log(JSON.stringify({ clasificacion: resultado.clasificacion, detalle: resultado.detalleClasificacion, mp4: resultado.mp4?.ruta ?? null, recordatorio: resultado.recordatorioApp }, null, 2))
  return resultado
}

/** Aislamiento con el que la app arrancó el servidor de Overdrive, según su propio registro («[tasks] servidor listo … sandbox=true»). */
function aislamientoOverdrive(salida) {
  const log = existsSync(join(salida, 'main.log')) ? readFileSync(join(salida, 'main.log'), 'utf8') : ''
  const m = [...log.matchAll(/\[tasks\] servidor listo \S+ sandbox=(true|false) fullAccess=(true|false)/g)].at(-1)
  if (!m) return 'sin-servidor-de-overdrive-en-el-registro'
  return (m[1] === 'true' ? 'seatbelt' : 'sin-sandbox') + (m[2] === 'true' ? '-acceso-total' : '')
}

/** Una vez: la app (perfil temporal) instala Node y uv por su propio camino (`runtimes:install`) y se guardan en la caché del arnés. */
async function preparar() {
  if (existsSync(CACHE_RUNTIMES)) return console.log('Caché de runtimes ya existe: ' + CACHE_RUNTIMES)
  const trabajo = carpetaTrabajo()
  const perfil = crearPerfil()
  try {
    const motor = await prepararMotor(trabajo, { falso: true })
    const app = await instantaneaApp(trabajo)
    sembrarAjustes(perfil, { providerID: 'fake', modelID: 'fake-model' })
    const ea = await lanzarApp(app.dir, perfil, { PATH: [dirname(process.execPath), '/usr/bin', '/bin'].join(':'), HOME: perfil.home, TMPDIR: perfil.tmp, OPENCODE_BIN: motor.bin, LAZUNOX_E2E_HEADLESS: '1', FAKE_OPENCODE_HEARTBEAT_MS: '0' }, (i, e) => console.log('reintento', i, e))
    try {
      let page
      for (let i = 0; i < 300 && !page; i++) {
        page = ea.windows().find((w) => w.url().startsWith('lazunox://app/index.html'))
        if (!page) await dormir(200)
      }
      await page.locator('nav[aria-label="Modo"]').first().waitFor({ timeout: 90_000 })
      const r = await page.evaluate(() => (window).api.tasks.invoke('runtimes:install'))
      console.log('runtimes:install', JSON.stringify(r))
      if (!r?.ok || !r.data?.ok) throw Error('La app no pudo instalar los runtimes')
    } finally {
      await Promise.race([ea.close().catch(() => undefined), dormir(15_000)])
    }
    mkdirSync(dirname(CACHE_RUNTIMES), { recursive: true })
    const c = spawnSync('/bin/cp', ['-c', '-R', join(perfil.userData, 'runtimes'), CACHE_RUNTIMES])
    if (c.status !== 0) throw Error('No se pudo guardar la caché')
    console.log('Caché lista: ' + CACHE_RUNTIMES)
  } finally {
    matarRestos([trabajo, perfil.raiz])
    rmSync(trabajo, { recursive: true, force: true })
    rmSync(perfil.raiz, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      modo: { type: 'string', default: 'chat' },
      modelo: { type: 'string', default: 'muse-ember-1.1-free' },
      'pedido-id': { type: 'string' },
      pedido: { type: 'string' },
      salida: { type: 'string' },
      'limite-seg': { type: 'string', default: '900' },
      'quieto-seg': { type: 'string', default: '25' },
      etiqueta: { type: 'string' },
      despues: { type: 'string' },
      'motor-falso': { type: 'boolean' },
      conservar: { type: 'boolean' },
      preparar: { type: 'boolean' },
      trabajador: { type: 'boolean' },
      trabajo: { type: 'string' }
    }
  })
  try {
    if (values.preparar) await preparar()
    else {
      if (!['chat', 'code', 'tasks'].includes(values.modo)) throw Error('Modo inválido')
      const elegido = values['pedido-id'] ? pedidoVariado(values['pedido-id']) : null
      const pedido = elegido?.texto ?? values.pedido
      if (!pedido || !values.salida) throw Error('Faltan --pedido-id (o --pedido) y --salida')
      const o = {
        modo: values.modo,
        modelo: values.modelo,
        pedido,
        pedidoId: elegido?.id,
        segundos: elegido ? elegido.segundos : 'libre',
        tamano: elegido ? elegido.tamano : 'libre',
        salida: resolve(values.salida),
        limiteSeg: Number(values['limite-seg']),
        quietoMs: Number(values['quieto-seg']) * 1000,
        etiqueta: values.etiqueta,
        despues: values.despues,
        motorFalso: !!values['motor-falso'],
        conservar: !!values.conservar,
        trabajo: values.trabajo,
        argv: process.argv.slice(2).filter((a) => a !== '--trabajador')
      }
      if (values.trabajador) await trabajador(o)
      else {
        const r = await ensayo(o)
        process.exitCode = r.clasificacion === 'automático completo' ? 0 : 2
      }
    }
  } catch (e) {
    console.error(String(e?.stack ?? e))
    process.exitCode = 1
  }
}
void statSync
void here

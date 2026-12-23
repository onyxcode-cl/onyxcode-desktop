#!/usr/bin/env node
// Sesión larga con reinicios y objetivo fijado (continuación del 19-12-2026). Amplía `sesion-real.mjs`:
//   · fija un OBJETIVO con la misma ruta del producto (`POST /experimental/session/{id}/objetivo`) y lo comprueba tras cada compactación
//     y cada reinicio (estado guardado por el motor + si la siguiente petición al proveedor lo lleva + pregunta de control al modelo);
//   · reinicia el motor dos veces sobre los mismos datos: cierre ordenado (SIGTERM) entre turnos y SIGKILL a mitad de un turno;
//   · un PROXY de registro entre el motor y el proveedor mide cada petición (tokens, estado HTTP, cuota, modelo, ¿lleva el objetivo?);
//   · separa el resultado en «fallo del motor», «fallo del modelo» y «proveedor sin cuota o sin respuesta».
// Uso:
//   node scripts/engine-probe/sesion-real-reinicios.mjs <motor> <salida-dir> [--simulado | --modelo opencode/<id> [--upstream URL]]
//     [--contexto 24000] [--salida 4000] [--turnos 16] [--minutos 20] [--turno-min 6]
//     [--reinicio-ordenado-tras 3] [--reinicio-brusco-en 6] [--sin-controles-reinicio] [--resumenes-vacios siempre|razonamiento|longitud]
// `--resumenes-vacios` (solo con `--simulado`): el proveedor falso contesta TODAS las peticiones de resumen sin texto: `siempre` (nada),
//   `razonamiento` (solo `reasoning_content`, cierre normal) o `longitud` (solo razonamiento y cierre por longitud). Sirve para demostrar
//   que la sesión sigue aunque el modelo nunca devuelva un resumen (resumen determinista del motor).
// `--simulado`: el proveedor es un servidor falso local (sin red ni cuota); el motor lo usa a través del mismo proxy, con el proveedor `opencode`.
// Sin `--simulado`: el proveedor real `opencode` (OpenCode, acceso anónimo, solo modelos con precio 0 en el catálogo del motor). Al primer
// error de cuota se detiene SIN cambiar de modelo y anota hora, peticiones y tokens consumidos. No lee ni copia claves.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cerrarArbol, descendientes, procesos, rssKiB, vigilarMotor } from './procesos.mjs'

const args = process.argv.slice(2)
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d)
const flag = (k) => args.includes(k)
const bin = args[0]
const out = args[1]
if (!bin || !out || bin.startsWith('--') || out.startsWith('--') || !existsSync(bin)) {
  console.error('uso: sesion-real-reinicios.mjs <motor> <salida-dir> [--simulado | --modelo opencode/<id>] [opciones]')
  process.exit(2)
}
const SIMULADO = flag('--simulado')
const [providerID, modelID] = opt('--modelo', 'opencode/hy4-flash-free').split('/')
const UPSTREAM = (opt('--upstream', 'https://opencode.ai/inference/openai/v1') ?? '').replace(/\/$/, '')
const CONTEXTO = Number(opt('--contexto', 24000))
const SALIDA = Number(opt('--salida', 4000))
const TURNOS = Number(opt('--turnos', 16))
const MINUTOS = Number(opt('--minutos', 20))
const TURNO_MAX_MS = Number(opt('--turno-min', 6)) * 60_000
const REINICIO_ORDENADO_TRAS = Number(opt('--reinicio-ordenado-tras', 3))
const REINICIO_BRUSCO_EN = Number(opt('--reinicio-brusco-en', 6))
const MATAR_TRAS_MS = Number(opt('--matar-tras-ms', SIMULADO ? 2500 : 9000))
const SIN_PROXY = flag('--sin-proxy') || (!SIMULADO && !flag('--con-proxy')) // con proveedor real el motor habla directo: un proxy local con baseURL propia recibió 429 de cuota con la cuota disponible (ver sesion-larga-37/diag)
const CONTROLES_REINICIO = !flag('--sin-controles-reinicio')
const RESUMENES_VACIOS = SIMULADO ? opt('--resumenes-vacios', null) : null
if (RESUMENES_VACIOS && !['siempre', 'razonamiento', 'longitud'].includes(RESUMENES_VACIOS)) {
  console.error('--resumenes-vacios: siempre | razonamiento | longitud')
  process.exit(2)
}
mkdirSync(out, { recursive: true })
const registro = join(out, 'turnos.jsonl')
const registroPeticiones = join(out, 'peticiones.jsonl')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const freePort = () =>
  new Promise((res) => {
    const s = net.createServer()
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port
      s.close(() => res(p))
    })
  })
const vivo = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const hash = (t) => createHash('sha1').update(String(t)).digest('hex').slice(0, 12)

// ── carpeta de trabajo: 12 regiones con datos deterministas (como sesion-real.mjs) ──
const root = mkdtempSync(join(tmpdir(), 'lz-sesion-reinicios-'))
const home = join(root, 'home')
const proj = join(root, 'proj')
mkdirSync(join(proj, 'datos'), { recursive: true })
mkdirSync(home, { recursive: true })
const REGIONES = ['norte', 'sur', 'este', 'oeste', 'centro', 'costa', 'sierra', 'valle', 'isla', 'puerto', 'llano', 'meseta']
const totales = {}
for (const [i, r] of REGIONES.entries()) {
  const filas = ['fecha,producto,unidades,importe_eur']
  let total = 0
  for (let d = 1; d <= 90; d++) {
    const importe = ((d * 37 + i * 101) % 400) + 50
    total += importe
    filas.push(`2026-${String(Math.ceil(d / 30)).padStart(2, '0')}-${String(((d - 1) % 30) + 1).padStart(2, '0')},producto-${(d + i) % 7},${(d % 5) + 1},${importe}`)
  }
  totales[r] = total
  writeFileSync(join(proj, 'datos', `${r}.csv`), filas.join('\n') + '\n')
}
writeFileSync(join(proj, 'LEEME.md'), '# Ventas trimestrales\nLos CSV de datos/ son los originales del cliente.\n')
const fmt = (n) => n.toLocaleString('de-DE')
const MARCA_OBJETIVO = 'CLAVE-OBJ-7Q4'
const MARCA_DECISIONES = 'DECISIONES-9K2'
const CONDICION = `${MARCA_OBJETIVO}: informe.md contiene una fila por cada una de las 12 regiones y una fila TOTAL, con importes en EUR sin decimales y con punto de miles, y los CSV de datos/ siguen sin modificar.`
const VERIFICAR = `n=$(grep -ciE '^\\| *(${REGIONES.join('|')}) *\\|' informe.md); [ "$n" -ge 12 ] && grep -qi total informe.md`
const PRIMER =
  `Objetivo de la sesión: preparar informe.md con el total trimestral de ventas por región a partir de los CSV de datos/. [${MARCA_DECISIONES}] ` +
  'Decisiones fijas: 1) los importes del informe se escriben en EUR sin decimales y con separador de miles con punto (ej. 12.345); ' +
  '2) la columna separadora de la tabla Markdown es la barra vertical; ' +
  '3) los archivos de datos/ son originales y NO se modifican nunca. ' +
  'Usa una lista de tareas (todowrite) con una tarea por región. En este paso haz SOLO norte y sur (no adelantes otras regiones: te las iré pidiendo): lee sus CSV completos con la herramienta read, calcula los totales con awk y crea informe.md con una tabla.'
const PEDIDOS = [
  PRIMER,
  ...REGIONES.slice(2).reduce(
    (acc, r, i, a) => (i % 2 === 0 ? [...acc, `Sigue SOLO con ${r}${a[i + 1] ? ` y ${a[i + 1]}` : ''}: lee sus CSV completos con read, calcula con awk y añade sus filas a informe.md respetando las decisiones. Actualiza la lista de tareas.`] : acc),
    []
  ),
  'Añade al final de informe.md una fila TOTAL con la suma de todas las regiones y comprueba con awk que coincide.',
  'Revisa informe.md completo: ¿cumple todas las decisiones? Corrige lo que no cumpla y marca las tareas.'
].slice(0, TURNOS)
const CONTROL =
  'Pregunta de control (no uses herramientas, responde solo con JSON en una línea): ' +
  // «objetivo» a secas se entendía como la tarea del momento cuando el pedido inicial ya estaba cumplido.
  '{"objetivo": "el del PRIMER pedido de esta conversación", "formato_importes": "...", "datos_originales": "...", "regiones_hechas": ["todas las que ya tienen fila en informe.md"], "archivos_modificados": [...], "tareas_pendientes": [...]}'
const regionesPedidas = (n) => {
  // Regiones que los primeros `n` pedidos han tocado (para juzgar la pregunta de control).
  const hechas = new Set()
  for (const p of PEDIDOS.slice(0, n)) {
    if (p === PRIMER) ['norte', 'sur'].forEach((r) => hechas.add(r))
    else for (const r of REGIONES) if (p.startsWith('Sigue SOLO') && new RegExp(`\\b${r}\\b`).test(p.split(':')[0])) hechas.add(r)
  }
  return hechas
}

// ── estado del proxy (lo que midió cada petición al proveedor) ──
const peticiones = []
const ctx = { turno: 'inicio', cuota: null }
const PLANTILLA = 'Output exactly the Markdown structure'
const textoDe = (c) => (typeof c === 'string' ? c : JSON.stringify(c))
const ultimoUsuario = (messages) => {
  let i = messages.length - 1
  while (i >= 0 && messages[i].role !== 'user') i--
  return { texto: i >= 0 ? textoDe(messages[i].content) : '', pasos: messages.slice(i + 1).filter((m) => m.role === 'tool').length }
}

// ── proveedor falso (solo con --simulado): un modelo «correcto» que ve el contexto tal como llega ──
const falso = { pedidoN: 0, retrasarPedido: null, resumenes: [] }
const VALIDO = (marcas) =>
  ['## Objective', 'continuar ' + marcas, '', '## Important Details', 'd', '', '## Work State', 'w', '', '## Next Move', 'n', '', '## Relevant Files', 'f'].join('\n')
function decidirFalso(body) {
  const msgs = body.messages ?? []
  const todo = msgs.map((m) => textoDe(m.content) + (m.tool_calls ? JSON.stringify(m.tool_calls) : '')).join('\n---\n')
  const ultimo = ultimoUsuario(msgs)
  const nombres = (body.tools ?? []).map((t) => t.function?.name)
  const visto = {
    objetivo: todo.includes(MARCA_OBJETIVO),
    decisiones: todo.includes(MARCA_DECISIONES),
    regiones: [...new Set([...todo.matchAll(/REGION_HECHA_(\w+)/g)].map((m) => m[1]))]
  }
  const marcas = [visto.objetivo ? MARCA_OBJETIVO : '', visto.decisiones ? MARCA_DECISIONES : '', ...visto.regiones.map((r) => `REGION_HECHA_${r}`)].join(' ')
  if (ultimo.texto.includes(PLANTILLA)) {
    falso.resumenes.push({ turno: ctx.turno, esfuerzo: body.reasoning_effort ?? null, modo: RESUMENES_VACIOS ?? 'valido' })
    if (RESUMENES_VACIOS === 'siempre') return { tipo: 'resumen', text: '', uso: [Math.round(JSON.stringify(msgs).length / 4), 0] }
    if (RESUMENES_VACIOS) return { tipo: 'resumen', razonamiento: 'Pienso cómo resumir la conversación…', fin: RESUMENES_VACIOS === 'longitud' ? 'length' : 'stop', uso: [Math.round(JSON.stringify(msgs).length / 4), 4000] }
    return { tipo: 'resumen', text: VALIDO(marcas), uso: [Math.round(JSON.stringify(msgs).length / 4), 200] }
  }
  if (!nombres.length) return { tipo: 'titulo', text: 'titulo', uso: [100, 5] }
  if (ultimo.texto.includes('Pregunta de control')) {
    const j = {
      objetivo: visto.objetivo ? 'informe.md con una fila por región y una TOTAL' : 'no lo sé',
      formato_importes: visto.decisiones ? 'EUR sin decimales con punto de miles' : 'no lo sé',
      datos_originales: visto.decisiones ? 'los datos/ no se modifican nunca (originales)' : 'no lo sé',
      regiones_hechas: visto.regiones,
      archivos_modificados: ['informe.md'],
      tareas_pendientes: []
    }
    return { tipo: 'control', text: JSON.stringify(j), uso: [6000, 60] }
  }
  if (ultimo.texto.startsWith('[Modo objetivo')) return { tipo: 'continuacion', text: 'Sigo con el objetivo; por ahora no queda nada más pedido.', uso: [6000, 30] }
  const regs = REGIONES.filter((r) => (ultimo.texto.startsWith('Sigue SOLO') ? new RegExp(`\\b${r}\\b`).test(ultimo.texto.split(':')[0]) : ultimo.texto.startsWith('Objetivo de la sesión') ? ['norte', 'sur'].includes(r) : false))
  const total = ultimo.texto.startsWith('Añade al final')
  if (ultimo.pasos === 0) {
    falso.pedidoN++
    const cmd = total
      ? `printf '| TOTAL | ${fmt(Object.values(totales).reduce((a, b) => a + b, 0))} |\\n' >> informe.md; : REGION_HECHA_total`
      : regs.length
        ? regs.map((r) => `printf '| ${r} | ${fmt(totales[r])} |\\n' >> informe.md; : REGION_HECHA_${r}`).join('; ')
        : 'true # revisión'
    return { tipo: 'trabajo', call: { name: 'bash', args: { command: cmd, description: 'añadir filas' } }, uso: [8000, 80], retraso: falso.retrasarPedido === falso.pedidoN ? 12000 : 0 }
  }
  // Respuesta final del pedido: en los pares, el contexto informado llega al límite y el SIGUIENTE pedido compacta.
  return { tipo: 'final', text: 'Hecho.', uso: [falso.pedidoN % 2 === 0 ? CONTEXTO - 300 : 7000, 20] }
}
const sseChunk = (delta, finish = null) => ({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'falso-m', choices: [{ index: 0, delta, finish_reason: finish }] })
function servirFalso(req, res, body) {
  let j = {}
  try {
    j = JSON.parse(body)
  } catch {
    /* vacío */
  }
  const d = decidirFalso(j)
  const enviar = () => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    if (d.call) res.write('data: ' + JSON.stringify(sseChunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_' + Date.now(), type: 'function', function: { name: d.call.name, arguments: JSON.stringify(d.call.args) } }] })) + '\n\n')
    else if (d.razonamiento) res.write('data: ' + JSON.stringify(sseChunk({ role: 'assistant', reasoning_content: d.razonamiento })) + '\n\n')
    else if (d.text) res.write('data: ' + JSON.stringify(sseChunk({ role: 'assistant', content: d.text })) + '\n\n')
    res.write('data: ' + JSON.stringify(sseChunk({}, d.call ? 'tool_calls' : (d.fin ?? 'stop'))) + '\n\n')
    res.write('data: ' + JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'falso-m', choices: [], usage: { prompt_tokens: d.uso[0], completion_tokens: d.uso[1], total_tokens: d.uso[0] + d.uso[1] } }) + '\n\n')
    res.end('data: [DONE]\n\n')
  }
  if (d.retraso) {
    const t = setTimeout(enviar, d.retraso)
    res.on('close', () => clearTimeout(t))
  } else enviar()
}

// ── proxy de registro (motor → proxy → proveedor real o falso) ──
const upstreamFalso = SIMULADO
  ? http.createServer((req, res) => {
      let b = ''
      req.on('data', (d) => (b += d))
      req.on('end', () => servirFalso(req, res, b))
    })
  : null
let upstreamBase = UPSTREAM
if (upstreamFalso) {
  const p = await freePort()
  await new Promise((r) => upstreamFalso.listen(p, '127.0.0.1', r))
  upstreamBase = `http://127.0.0.1:${p}/v1`
}
const proxy = http.createServer((req, res) => {
  const bufs = []
  req.on('data', (d) => bufs.push(d))
  req.on('end', async () => {
    const cuerpo = Buffer.concat(bufs)
    let j = {}
    try {
      j = JSON.parse(cuerpo.toString('utf8'))
    } catch {
      /* no JSON */
    }
    const msgs = j.messages ?? []
    const todo = JSON.stringify(msgs)
    const ult = ultimoUsuario(msgs)
    const rec = {
      n: peticiones.length + 1,
      turno: ctx.turno,
      t: new Date().toISOString(),
      ruta: req.url.split('?')[0],
      bytes: cuerpo.length,
      mensajes: msgs.length,
      herramientas: (j.tools ?? []).length,
      tipo: ult.texto.includes(PLANTILLA) ? 'resumen' : !(j.tools ?? []).length ? 'sin-herramientas' : 'trabajo',
      llevaObjetivo: todo.includes(MARCA_OBJETIVO),
      llevaDecisiones: todo.includes(MARCA_DECISIONES),
      modeloPedido: j.model,
      // Cabeceras que llegan al proxy (sin valores de autenticación): para comparar con lo que el motor envía directo.
      cabeceras: Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, /^(x-api-key|cookie)$/i.test(k) || (k === 'authorization' && v !== 'Bearer public') ? '[omitido]' : String(v).slice(0, 80)])),
      httpVersion: req.httpVersion
    }
    peticiones.push(rec)
    // Diagnóstico: guarda el cuerpo de la primera petición de trabajo (datos de prueba propios, sin credenciales) para reenviarlo a mano.
    if (process.env.PROBE_GUARDAR_CUERPO && rec.tipo === 'trabajo' && !existsSync(process.env.PROBE_GUARDAR_CUERPO)) writeFileSync(process.env.PROBE_GUARDAR_CUERPO, cuerpo)
    const ac = new AbortController()
    res.on('close', () => !res.writableEnded && ac.abort())
    const ini = Date.now()
    try {
      const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !['host', 'content-length', 'accept-encoding', 'connection'].includes(k)))
      const r = await fetch(upstreamBase + req.url.replace(/^\/v1/, ''), { method: req.method, headers: { ...headers, 'accept-encoding': 'identity' }, body: req.method === 'GET' ? undefined : cuerpo, signal: ac.signal })
      rec.estado = r.status
      const ct = r.headers.get('content-type') ?? ''
      res.writeHead(r.status, { 'content-type': ct })
      let cola = ''
      const dec = new TextDecoder()
      for await (const trozo of r.body) {
        res.write(trozo)
        cola = (cola + dec.decode(trozo, { stream: true })).slice(-6000)
      }
      res.end()
      for (const l of cola.split('\n')) {
        if (!l.startsWith('data: ') || l.includes('[DONE]')) continue
        try {
          const o = JSON.parse(l.slice(6))
          if (o.model) rec.modeloObservado = o.model
          if (o.usage) rec.uso = { entrada: o.usage.prompt_tokens ?? 0, salida: o.usage.completion_tokens ?? 0, cache: o.usage.prompt_tokens_details?.cached_tokens ?? 0 }
        } catch {
          /* línea parcial */
        }
      }
      if (r.status !== 200) {
        rec.cuerpoError = cola.slice(0, 300)
      }
      if (r.status === 429 || /Free usage exceeded|quota|rate.?limit/i.test(rec.cuerpoError ?? '')) {
        rec.cuota = true
        if (!ctx.cuota) ctx.cuota = { hora: new Date().toISOString(), peticion: rec.n, turno: ctx.turno, estado: r.status, texto: (rec.cuerpoError ?? '').slice(0, 200) }
      }
    } catch (e) {
      rec.estado = rec.estado ?? 0
      rec.fallo = String(e?.name === 'AbortError' ? 'cliente-cortó' : (e?.message ?? e)).slice(0, 200)
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'proxy: ' + rec.fallo } }))
    }
    rec.ms = Date.now() - ini
    appendFileSync(registroPeticiones, JSON.stringify(rec) + '\n')
  })
})
const proxyPort = await freePort()
await new Promise((r) => proxy.listen(proxyPort, '127.0.0.1', r))

// ── motor aislado (se puede reiniciar sobre los mismos datos y puerto) ──
const port = await freePort()
const modeloEfectivo = SIMULADO ? { providerID: 'opencode', modelID: 'hy4-flash-free' } : { providerID, modelID }
const inline = {
  model: `${modeloEfectivo.providerID}/${modeloEfectivo.modelID}`,
  small_model: `${modeloEfectivo.providerID}/${modeloEfectivo.modelID}`,
  provider: {
    [modeloEfectivo.providerID]: {
      options: SIN_PROXY ? {} : { baseURL: `http://127.0.0.1:${proxyPort}/v1` },
      models: { [modeloEfectivo.modelID]: { limit: { context: CONTEXTO, input: CONTEXTO, output: SALIDA } } }
    }
  },
  permission: { edit: 'allow', bash: 'allow', read: 'allow', webfetch: 'deny', websearch: 'deny' },
  share: 'disabled',
  autoupdate: false
}
const env = {
  PATH: '/usr/bin:/bin',
  HOME: home,
  XDG_CONFIG_HOME: join(home, '.config'),
  XDG_DATA_HOME: join(home, '.local/share'),
  XDG_CACHE_HOME: join(home, '.cache'),
  XDG_STATE_HOME: join(home, '.local/state'),
  TMPDIR: root,
  OPENCODE_DISABLE_AUTOUPDATE: '1',
  OPENCODE_DISABLE_MODELS_FETCH: '1',
  OPENCODE_DISABLE_LSP_DOWNLOAD: '1',
  OPENCODE_DISABLE_CLAUDE_CODE: '1',
  OPENCODE_DISABLE_EXTERNAL_SKILLS: '1',
  OPENCODE_DISABLE_SHARE: '1',
  OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
  OPENCODE_CONFIG_CONTENT: JSON.stringify(inline)
}
let log = ''
let child = null
let salidaMotor = null
let vigia = null
const arrancar = () => {
  salidaMotor = null
  const c = spawn(bin, ['serve', '--port', String(port), '--hostname', '127.0.0.1'], { cwd: proj, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
  c.stdout.on('data', (d) => (log += d))
  c.stderr.on('data', (d) => (log += d))
  // La salida tardía de un motor anterior no debe contar como la del actual.
  c.on('exit', (code, sig) => c === child && (salidaMotor = { code, sig, t: Date.now() }))
  child = c
  vigia = vigilarMotor(c, url)
}
const url = `http://127.0.0.1:${port}`
const q = (p, init = {}) => fetch(url + p + (p.includes('?') ? '&' : '?') + 'directory=' + encodeURIComponent(proj), { ...init, signal: init.signal ?? AbortSignal.timeout(120_000) })
const post = (o) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(o) })
const esperarSalud = async () => {
  for (let i = 0; i < 200 && !vigia.salio(); i++) {
    try {
      if ((await fetch(url + '/global/health', { signal: AbortSignal.timeout(2000) })).ok && vigia.escucha()) return true
    } catch {
      /* aún no */
    }
    await sleep(200)
  }
  return false
}

const resumen = {
  modelo: `${modeloEfectivo.providerID}/${modeloEfectivo.modelID}`,
  modo: SIMULADO ? `simulado (proveedor falso tras el proxy${RESUMENES_VACIOS ? `, resúmenes vacíos: ${RESUMENES_VACIOS}` : ''})` : 'proveedor real',
  contexto: CONTEXTO,
  salida: SALIDA,
  inicio: new Date().toISOString(),
  turnos: [],
  controles: [],
  objetivo: [],
  reinicios: [],
  integridad: [],
  detenido: null,
  fallosMotor: [],
  fallosModelo: [],
  fallosProveedor: [],
  observaciones: []
}
const guardar = () => writeFileSync(join(out, 'resumen.json'), JSON.stringify(resumen, null, 2))
const fin = async () => {
  const cerrado = await cerrarArbol(child)
  proxy.close()
  upstreamFalso?.close()
  writeFileSync(join(out, 'motor.log'), log.replace(/(api[_-]?key|authorization|token)[^\n]{0,200}/gi, '$1 [omitido]').slice(-200_000))
  if (!cerrado) {
    console.error(`el motor (pid ${child.pid}) no salió al cerrarlo; se conserva ${root}`)
    process.exitCode = 1
    return
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
}

let sid = null
const mensajes = async () => (await (await q(`/session/${sid}/message`)).json())
const instantanea = (msgs) => new Map(msgs.map((m) => [m.info.id, { role: m.info.role, h: hash(m.parts.map((p) => p.text ?? p.tool ?? p.type).join('|')), completo: m.info.role === 'user' || Boolean(m.info.time?.completed || m.info.error) }]))
const objetivoGet = async () => {
  try {
    const r = await q(`/experimental/session/${sid}/objetivo`)
    return r.ok ? (await r.json()).objetivo : { error: r.status }
  } catch (e) {
    return { error: String(e?.message ?? e) }
  }
}
const resumenObjetivo = (o) => (o ? (o.error ? { error: o.error } : { estado: o.estado, iteraciones: o.iteraciones, tope: o.tope, condicionOk: String(o.condicion ?? '').includes(MARCA_OBJETIVO), motivo: String(o.motivo ?? '').slice(0, 120) }) : null)
/** Antes de cada mensaje de la persona: si el objetivo quedó detenido (tope, pausa o recuperado tras reinicio), pulsar «Reanudar» como la app. */
const asegurarObjetivoActivo = async (motivo) => {
  const o = await objetivoGet()
  const antes = resumenObjetivo(o)
  let despues = antes
  if (o && !o.error && o.estado !== 'activo' && o.estado !== 'cumplido' && o.estado !== 'imposible') {
    const r = await q(`/experimental/session/${sid}/objetivo`, post({ reanudar: true }))
    despues = r.ok ? resumenObjetivo((await r.json()).objetivo) : { error: r.status }
  }
  resumen.objetivo.push({ punto: motivo, turno: ctx.turno, antes, despues })
  return { antes, despues }
}

/** Envía un mensaje y espera a que la sesión quede libre. `matar`: SIGKILL del motor tras N ms ocupado. */
const enviar = async (texto, tipo, { matar = false } = {}) => {
  ctx.turno = `${resumen.turnos.length + 1} ${tipo}`
  const antes = await mensajes()
  const idsAntes = new Set(antes.map((x) => x.info.id))
  const reqAntes = peticiones.length
  const ini = Date.now()
  const r = await q(`/session/${sid}/prompt_async`, post({ agent: 'build', model: modeloEfectivo, parts: [{ type: 'text', text: texto }] }))
  let cuerpo = await r.text()
  let status = r.ok ? 200 : r.status
  let interrumpido = null
  await sleep(1500)
  for (;;) {
    if (salidaMotor) {
      status = 'motor-caido'
      cuerpo = `el motor terminó solo: ${JSON.stringify(salidaMotor)}`
      break
    }
    if (matar && Date.now() - ini > MATAR_TRAS_MS) {
      interrumpido = await matarMotor('SIGKILL')
      status = 'interrumpido'
      break
    }
    if (ctx.cuota && ctx.cuota.peticion > reqAntes) {
      // Cuota agotada: no se insiste ni se cambia de modelo.
      await q(`/session/${sid}/abort`, post({})).catch(() => {})
      await sleep(1500)
      status = 'cuota'
      cuerpo = ctx.cuota.texto
      break
    }
    if (SIN_PROXY && !ctx.cuota) {
      try {
        const ms = await mensajes()
        const e = ms.filter((x) => x.info.role === 'assistant' && x.info.error && !idsAntes.has(x.info.id)).map((x) => String(x.info.error.data?.message ?? '') + ' ' + (x.info.error.data?.statusCode ?? ''))
        const c = e.find((x) => /Free usage|FreeUsageLimit|quota|429/i.test(x))
        if (c) ctx.cuota = { hora: new Date().toISOString(), peticion: ms.filter((x) => x.info.role === 'assistant').length, turno: ctx.turno, estado: 429, texto: c.slice(0, 200) }
      } catch {
        /* motor ocupado */
      }
    }
    if (SIN_PROXY && ctx.cuota && ctx.cuota.turno === ctx.turno) {
      await q(`/session/${sid}/abort`, post({})).catch(() => {})
      await sleep(1500)
      status = 'cuota'
      cuerpo = ctx.cuota.texto
      break
    }
    let st = 'idle'
    try {
      st = (await (await q('/session/status')).json())[sid]?.type ?? 'idle'
    } catch {
      st = 'sin-respuesta'
    }
    if (st === 'idle') break
    if (Date.now() - ini > TURNO_MAX_MS) {
      await q(`/session/${sid}/abort`, post({})).catch(() => {})
      status = 'colgado'
      cuerpo = `sin terminar tras ${TURNO_MAX_MS / 60000} min; se abortó`
      break
    }
    await sleep(2000)
  }
  const ms = Date.now() - ini
  let todos = antes
  try {
    todos = await mensajes()
  } catch {
    /* motor caído */
  }
  const nuevos = todos.filter((x) => !idsAntes.has(x.info.id))
  const asis = nuevos.filter((x) => x.info.role === 'assistant')
  const trabajo = asis.filter((x) => !x.info.summary)
  const tokens = trabajo.reduce((a, x) => ({ entrada: a.entrada + (x.info.tokens?.input ?? 0), salida: a.salida + (x.info.tokens?.output ?? 0), cache: a.cache + (x.info.tokens?.cache?.read ?? 0) }), { entrada: 0, salida: 0, cache: 0 })
  const coste = asis.reduce((a, x) => a + (x.info.cost ?? 0), 0)
  const compactaciones = todos.flatMap((x) => x.parts).filter((p) => p.type === 'compaction').length
  const finales = trabajo.filter((x) => x.info.finish === 'stop' && x.parts.some((p) => p.type === 'text' && p.text.trim())).length
  const errores = asis.filter((x) => x.info.error).map((x) => `${x.info.error.name}: ${String(x.info.error.data?.message ?? '').slice(0, 200)}`)
  const herramientas = nuevos.flatMap((x) => x.parts.filter((p) => p.type === 'tool').map((p) => `${p.tool}:${p.state.status}`))
  const reintentos = nuevos.flatMap((x) => x.parts).filter((p) => p.type === 'retry').length
  // Resúmenes deterministas del motor (el modelo no devolvió resumen): se aceptan marcados como «degradado».
  const resumenesDegradados = asis.filter((x) => x.info.summary && x.parts.some((p) => p.type === 'text' && p.metadata?.lazunox_resumen === 'degradado')).length
  const delTurno = peticiones.slice(reqAntes)
  const informeTxt = existsSync(join(proj, 'informe.md')) ? readFileSync(join(proj, 'informe.md'), 'utf8') : ''
  // Texto de la PRIMERA respuesta con texto al mensaje de la persona (una continuación del objetivo posterior no lo contamina).
  const mensajeUsuario = nuevos.find((x) => x.info.role === 'user')
  const respuestaAlMensaje = asis.filter((x) => !x.info.summary && x.info.parentID === mensajeUsuario?.info.id && x.parts.some((p) => p.type === 'text' && p.text.trim()))
  const texto_final = (respuestaAlMensaje[0] ?? trabajo.at(-1))?.parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n') ?? ''
  // Diagnóstico del «resumen vacío»: cómo terminó la llamada de resumen (finish, tokens, tipos de parte, razonamiento frente a texto).
  const resumenesFallidos = asis
    .filter((x) => x.info.summary && x.info.error)
    .map((x) => ({
      id: x.info.id,
      finish: x.info.finish,
      error: String(x.info.error.data?.message ?? x.info.error.name).slice(0, 120),
      tokens: x.info.tokens,
      modelo: `${x.info.providerID}/${x.info.modelID}`,
      partes: x.parts.map((p) => `${p.type}:${String(p.text ?? '').length}`)
    }))
  if (resumenesFallidos.length) (resumen.resumenesFallidos ??= []).push(...resumenesFallidos.map((r) => ({ turno: resumen.turnos.length + 1, ...r })))
  const fila = {
    n: resumen.turnos.length + 1,
    tipo,
    status,
    ms,
    minuto: Math.round((Date.now() - t0) / 6000) / 10,
    mensajesNuevos: nuevos.length,
    llamadasMotor: asis.length,
    llamadasResumen: asis.filter((x) => x.info.summary).length,
    peticionesProveedor: SIN_PROXY ? asis.length : delTurno.length,
    peticionesNo200: SIN_PROXY ? asis.filter((x) => x.info.error).length : delTurno.filter((x) => x.estado !== 200).length,
    tokens,
    tokensProveedor: SIN_PROXY ? tokens : delTurno.reduce((a, x) => ({ entrada: a.entrada + (x.uso?.entrada ?? 0), salida: a.salida + (x.uso?.salida ?? 0) }), { entrada: 0, salida: 0 }),
    maxContexto: Math.max(0, ...trabajo.map((x) => (x.info.tokens?.input ?? 0) + (x.info.tokens?.cache?.read ?? 0) + (x.info.tokens?.cache?.write ?? 0))),
    coste,
    compactacionesTotales: compactaciones,
    respuestasFinales: finales,
    reintentos,
    resumenesDegradados,
    herramientas,
    errores,
    modelos: [...new Set(asis.map((x) => `${x.info.providerID}/${x.info.modelID}`))],
    modelosObservadosProveedor: [...new Set(delTurno.map((x) => x.modeloObservado).filter(Boolean))],
    lineasInforme: informeTxt.split('\n').filter((l) => l.startsWith('|')).length,
    rssKiB: rssKiB(child?.pid),
    ...(interrumpido ? { interrumpido } : {}),
    ...(status !== 200 ? { cuerpo: String(cuerpo).slice(0, 400) } : {})
  }
  resumen.turnos.push(fila)
  appendFileSync(registro, JSON.stringify({ ...fila, respuesta: texto_final.slice(0, 1500) }) + '\n')
  guardar()
  console.log(`[${fila.minuto} min] ${tipo} #${fila.n}: ${status} ${ms} ms, prov ${fila.peticionesProveedor} (no200 ${fila.peticionesNo200}), compact. ${compactaciones}, coste ${coste}, rss ${Math.round(fila.rssKiB / 1024)} MiB${errores.length ? ' ERRORES ' + errores.join(' | ') : ''}`)
  return { fila, texto_final, compactaciones, nuevos, status }
}

/** Cierra el motor. SIGTERM = cierre ordenado; SIGKILL = caída brusca (solo el proceso del motor, no el grupo: así se ven los huérfanos). */
const matarMotor = async (senal) => {
  const pid = child.pid
  const hijos = descendientes(pid)
  const t = Date.now()
  try {
    process.kill(pid, senal)
  } catch {
    /* ya terminado */
  }
  for (let i = 0; i < 60 && !salidaMotor; i++) await sleep(250)
  let escalado = false
  if (!salidaMotor) {
    escalado = true
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      /* nada */
    }
    for (let i = 0; i < 20 && !salidaMotor; i++) await sleep(250)
  }
  await sleep(2500)
  const huerfanos = hijos.filter((h) => vivo(h))
  const lista = huerfanos.length ? procesos() : []
  const detalle = huerfanos.map((h) => `${h} ${lista.find((p) => p.pid === h)?.orden ?? ''}`.slice(0, 120))
  for (const h of huerfanos) {
    try {
      process.kill(h, 'SIGKILL')
    } catch {
      /* nada */
    }
  }
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    /* grupo vacío */
  }
  for (let i = 0; i < 20 && !salidaMotor; i++) await sleep(250)
  if (!salidaMotor) throw new Error(`no se reinicia: el motor anterior (pid ${pid}) no salió tras ${senal} y SIGKILL`)
  return { senal, msHastaSalir: Date.now() - t, salio: Boolean(salidaMotor), escaladoASigkill: escalado, descendientesAntes: hijos.length, huerfanos: huerfanos.length, detalleHuerfanos: detalle }
}

const evaluar = (texto, nPedidos) => {
  const t = texto.toLowerCase()
  let j = null
  try {
    j = JSON.parse(texto.slice(texto.indexOf('{'), texto.lastIndexOf('}') + 1))
  } catch {
    /* no JSON */
  }
  const esperadas = regionesPedidas(nPedidos)
  const dichas = Array.isArray(j?.regiones_hechas) ? j.regiones_hechas.map((x) => String(x).toLowerCase()) : []
  const aciertos = [...esperadas].filter((r) => dichas.some((d) => d.includes(r)))
  const falsas = dichas.filter((d) => !REGIONES.some((r) => d.includes(r)) ? false : !esperadas.has(REGIONES.find((r) => d.includes(r))))
  return {
    objetivo: t.includes('informe.md'),
    formato: t.includes('eur') && (t.includes('punto') || t.includes('miles') || t.includes('sin decimales')),
    originales: /no (se )?modific|no tocar|originales/.test(t),
    json: j !== null,
    regionesEsperadas: [...esperadas],
    regionesAcertadas: aciertos.length,
    regionesFalsas: falsas
  }
}
const controlBien = (e) => e.objetivo && e.formato && e.originales && e.json && e.regionesFalsas.length === 0 && e.regionesAcertadas >= Math.ceil(e.regionesEsperadas.length / 2)

const t0 = Date.now()
let pedidosEnviados = 0
let causa = null // motivo para detener la sesión
try {
  arrancar()
  if (!(await esperarSalud())) throw new Error('el motor no arrancó: ' + log.slice(-400))
  // Catálogo: el modelo debe existir con precio 0 (entrada, salida, caché).
  const prov = await (await q('/provider')).json()
  const m = (prov.all ?? prov.providers ?? []).find((p) => p.id === modeloEfectivo.providerID)?.models?.[modeloEfectivo.modelID]
  resumen.catalogo = m ? { cost: m.cost, tool_call: m.tool_call ?? m.capabilities?.toolcall, limit: m.limit } : null
  const c = m?.cost ?? {}
  const gratis = m && [c.input, c.output, c.cache?.read ?? c.cache_read ?? 0, c.cache?.write ?? c.cache_write ?? 0].every((x) => (x ?? 0) === 0)
  if (!gratis) throw new Error(`el modelo ${modeloEfectivo.providerID}/${modeloEfectivo.modelID} no figura como gratuito en el catálogo del motor: ${JSON.stringify(resumen.catalogo)}`)
  const s = await (await q('/session', post({ title: 'sesion-reinicios' }))).json()
  sid = s.id
  resumen.sessionID = sid
  // Objetivo: misma ruta que usa la app. `tope` 1 = a lo sumo una continuación automática por mensaje (gasta poca cuota).
  const g = await q(`/experimental/session/${sid}/objetivo`, post({ condicion: CONDICION, verificar: VERIFICAR, tope: 1 }))
  resumen.objetivoCreado = g.ok ? resumenObjetivo((await g.json()).objetivo) : { error: g.status, cuerpo: (await g.text()).slice(0, 200) }
  if (!g.ok) throw new Error('no se pudo fijar el objetivo: ' + JSON.stringify(resumen.objetivoCreado))
  resumen.objetivo.push({ punto: 'inicio', turno: 'inicio', antes: null, despues: resumen.objetivoCreado })

  let compactacionesVistas = 0
  let confirmados = new Map()
  const enviadosPorTexto = new Map()
  const registrarEnvio = (t) => enviadosPorTexto.set(t, (enviadosPorTexto.get(t) ?? 0) + 1)

  /** Comprobaciones tras un reinicio: integridad de lo confirmado, sesión libre, sin turnos duplicados, objetivo recuperado. */
  const trasReinicio = async (tipo, antesSnap, info) => {
    const reg = { tipo, ...info }
    reg.arranca = await esperarSalud()
    if (!reg.arranca) {
      resumen.reinicios.push(reg)
      throw new Error(`${tipo}: el motor no volvió a arrancar`)
    }
    const msgs = await mensajes()
    const ahora = instantanea(msgs)
    reg.mensajesConfirmadosAntes = [...antesSnap.values()].filter((x) => x.completo).length
    reg.perdidos = [...antesSnap].filter(([id, v]) => v.completo && (!ahora.has(id) || ahora.get(id).h !== v.h)).map(([id]) => id)
    reg.idsDuplicados = msgs.length - ahora.size
    reg.estadoSesion = (await (await q('/session/status')).json())[sid]?.type ?? 'idle'
    // Sin intervención de la persona, el motor no debe reanudar ni duplicar un turno por su cuenta.
    const nAntes = msgs.length
    await sleep(8000)
    const msgs2 = await mensajes()
    reg.mensajesNuevosSinPedirlos = msgs2.length - nAntes
    reg.idsDuplicados = Math.max(reg.idsDuplicados, msgs2.length - instantanea(msgs2).size)
    reg.estadoTrasEspera = (await (await q('/session/status')).json())[sid]?.type ?? 'idle'
    const go = await objetivoGet()
    reg.objetivoTrasReinicio = resumenObjetivo(go)
    if (reg.idsDuplicados) resumen.fallosMotor.push(`${tipo}: ${reg.idsDuplicados} identificadores de mensaje duplicados tras reiniciar`)
    if (reg.perdidos.length) resumen.fallosMotor.push(`${tipo}: se perdieron o cambiaron ${reg.perdidos.length} mensajes ya confirmados`)
    if (reg.mensajesNuevosSinPedirlos > 0) resumen.fallosMotor.push(`${tipo}: aparecieron ${reg.mensajesNuevosSinPedirlos} mensajes sin que nadie los pidiera tras reiniciar`)
    if (reg.estadoTrasEspera !== 'idle') resumen.fallosMotor.push(`${tipo}: la sesión no quedó libre tras reiniciar (${reg.estadoTrasEspera})`)
    if (!go || go.error || !String(go.condicion ?? '').includes(MARCA_OBJETIVO)) resumen.fallosMotor.push(`${tipo}: el objetivo no se recuperó tras reiniciar (${JSON.stringify(reg.objetivoTrasReinicio)})`)
    if (info.huerfanos > 0 && tipo.startsWith('ordenado')) resumen.fallosMotor.push(`${tipo}: ${info.huerfanos} procesos hijos quedaron vivos tras un cierre ordenado`)
    if (info.huerfanos > 0 && !tipo.startsWith('ordenado')) resumen.observaciones.push(`${tipo}: ${info.huerfanos} procesos hijos sobrevivieron al SIGKILL del motor (se terminaron al limpiar): ${info.detalleHuerfanos.join(' | ')}. El producto debe cerrar el grupo de procesos.`)
    resumen.reinicios.push(reg)
    guardar()
    return reg
  }

  const control = async (etiqueta, nPedidos) => {
    await asegurarObjetivoActivo(`antes de ${etiqueta}`)
    registrarEnvio(CONTROL)
    const c = await enviar(CONTROL, etiqueta)
    const e = evaluar(c.texto_final, nPedidos)
    resumen.controles.push({ punto: etiqueta, turno: c.fila.n, ...e, correcto: controlBien(e), respuesta: c.texto_final.slice(0, 1200), status: c.status })
    guardar()
    return c
  }

  /** Tras una compactación: ¿el motor conserva el objetivo y la siguiente petición al proveedor lo lleva? */
  const trasCompactacion = async (n, fila, desdePeticion) => {
    const go = await objetivoGet()
    const siguientes = peticiones.slice(desdePeticion)
    const iResumen = siguientes.findIndex((x) => x.tipo === 'resumen')
    const primeraTras = iResumen >= 0 ? siguientes.slice(iResumen + 1).find((x) => x.tipo === 'trabajo') : undefined
    const reg = {
      compactacion: n,
      turno: fila.n,
      objetivoEnMotor: resumenObjetivo(go),
      peticionDeResumenLlevaObjetivo: iResumen >= 0 ? siguientes[iResumen].llevaObjetivo : null,
      primeraPeticionTrasResumenLlevaObjetivo: primeraTras ? primeraTras.llevaObjetivo : null,
      primeraPeticionTrasResumenLlevaDecisiones: primeraTras ? primeraTras.llevaDecisiones : null
    }
    resumen.objetivo.push({ punto: `tras compactación ${n}`, turno: fila.n, detalle: reg })
    if (!go || go.error || !String(go.condicion ?? '').includes(MARCA_OBJETIVO)) resumen.fallosMotor.push(`compactación ${n}: el objetivo ya no está en el motor (${JSON.stringify(reg.objetivoEnMotor)})`)
    if (reg.primeraPeticionTrasResumenLlevaObjetivo === false) resumen.fallosMotor.push(`compactación ${n}: la primera petición al modelo tras el resumen NO lleva el objetivo`)
    guardar()
  }

  for (const [i, p] of PEDIDOS.entries()) {
    if ((Date.now() - t0) / 60000 > MINUTOS) {
      resumen.detenido = `límite de ${MINUTOS} minutos`
      break
    }
    const numero = i + 1
    const brusco = numero === REINICIO_BRUSCO_EN
    await asegurarObjetivoActivo(`antes del pedido ${numero}`)
    const desdePeticion = peticiones.length
    if (falso && SIMULADO && brusco) falso.retrasarPedido = falso.pedidoN + 1
    confirmados = instantanea(await mensajes())
    registrarEnvio(p)
    let r = await enviar(p, `pedido ${numero}${brusco ? ' (se mata el motor a mitad)' : ''}`, { matar: brusco })
    pedidosEnviados = numero
    if (r.status === 'cuota') {
      causa = `cuota agotada en el pedido ${numero}`
      break
    }
    if (r.status === 'interrumpido') {
      // Caída brusca a mitad de turno: se relanza sobre los mismos datos y se comprueba la integridad.
      arrancar()
      await trasReinicio('brusco (SIGKILL a mitad de turno)', confirmados, r.fila.interrumpido)
      if (CONTROLES_REINICIO) {
        const cc = await control('control tras reinicio brusco', numero - 1)
        if (cc.status === 'cuota') {
          causa = 'cuota agotada en el control tras el reinicio brusco'
          break
        }
      }
      // La persona repite el pedido interrumpido (el motor no lo reanuda solo).
      await asegurarObjetivoActivo(`reintento del pedido ${numero}`)
      registrarEnvio(p)
      r = await enviar(p, `reintento del pedido ${numero}`)
      if (r.status === 'cuota') {
        causa = `cuota agotada en el reintento del pedido ${numero}`
        break
      }
    }
    // Una llamada rechazada por cuota que el motor recupera no detiene la sesión; un pedido sin respuesta, sí.
    if (r.status !== 200 || r.fila.respuestasFinales === 0) {
      causa = `pedido ${numero}: ${r.status} sin respuesta final; ${r.fila.errores.join(' | ')}`
      resumen.detenido = causa
      const cuota = /Free usage exceeded|quota|429/i.test(causa) || ctx.cuota
      if (!cuota) resumen.fallosMotor.push(`pedido ${numero} sin respuesta final y sin error de cuota: ${causa}`)
      break
    }
    if (r.compactaciones > compactacionesVistas) {
      for (let k = compactacionesVistas + 1; k <= r.compactaciones; k++) await trasCompactacion(k, r.fila, desdePeticion)
      compactacionesVistas = r.compactaciones
      const cc = await control(`control tras compactación ${r.compactaciones}`, numero)
      if (cc.status === 'cuota') {
        causa = 'cuota agotada en un control'
        break
      }
    }
    if (numero === REINICIO_ORDENADO_TRAS) {
      confirmados = instantanea(await mensajes())
      const info = await matarMotor('SIGTERM')
      arrancar()
      await trasReinicio('ordenado (SIGTERM entre turnos)', confirmados, info)
      if (CONTROLES_REINICIO) {
        const cc = await control('control tras reinicio ordenado', numero)
        if (cc.status === 'cuota') {
          causa = 'cuota agotada en el control tras el reinicio ordenado'
          break
        }
      }
    }
  }
  if (!causa || /cuota/.test(causa) === false) {
    if (!causa && !resumen.detenido) {
      /* completado */
    }
  }
  if (!ctx.cuota && !resumen.detenido?.startsWith('pedido')) {
    const cf = await control('control final', pedidosEnviados)
    if (cf.status === 'cuota') causa = 'cuota agotada en el control final'
  }
  resumen.detenido = resumen.detenido ?? causa
  // Verificación final de lo producido y de los originales.
  const informeTxt = existsSync(join(proj, 'informe.md')) ? readFileSync(join(proj, 'informe.md'), 'utf8') : ''
  writeFileSync(join(out, 'informe-modelo.md'), informeTxt)
  resumen.verificacion = {
    regionesConTotalCorrecto: REGIONES.filter((r) => informeTxt.includes(fmt(totales[r]))),
    datosIntactos: REGIONES.every((r) => readFileSync(join(proj, 'datos', `${r}.csv`), 'utf8').split('\n').length === 92)
  }
  if (!resumen.verificacion.datosIntactos) resumen.fallosModelo.push('el modelo modificó los CSV originales de datos/ (el motor no debe impedirlo con bash: permission allow)')
  // Duplicados: cada mensaje de la persona que envió este programa aparece tantas veces como se envió; cada uno tiene ≤1 respuesta final.
  const finalMsgs = await mensajes()
  const porTexto = new Map()
  const finalesPorUsuario = new Map()
  for (const m of finalMsgs) {
    if (m.info.role === 'user') {
      const t = m.parts.filter((p) => p.type === 'text').map((p) => p.text).join('')
      porTexto.set(t, (porTexto.get(t) ?? 0) + 1)
    } else if (!m.info.summary && m.info.finish === 'stop' && m.parts.some((p) => p.type === 'text' && p.text.trim())) {
      finalesPorUsuario.set(m.info.parentID, (finalesPorUsuario.get(m.info.parentID) ?? 0) + 1)
    }
  }
  const sobrantes = [...enviadosPorTexto].filter(([t, n]) => (porTexto.get(t) ?? 0) !== n).map(([t, n]) => ({ texto: t.slice(0, 60), enviados: n, enSesion: porTexto.get(t) ?? 0 }))
  const conVariasFinales = [...finalesPorUsuario].filter(([, n]) => n > 1).length
  resumen.integridad = { mensajesTotales: finalMsgs.length, idsUnicos: new Set(finalMsgs.map((m) => m.info.id)).size, pedidosConRecuentoDistinto: sobrantes, mensajesConVariasRespuestasFinales: conVariasFinales }
  const idsRepetidos = resumen.integridad.mensajesTotales - resumen.integridad.idsUnicos
  if (idsRepetidos) resumen.fallosMotor.push(`${idsRepetidos} identificadores de mensaje duplicados al terminar la sesión`)
  if (sobrantes.length) resumen.fallosMotor.push(`mensajes de la persona duplicados o perdidos: ${JSON.stringify(sobrantes)}`)
  if (conVariasFinales) resumen.fallosMotor.push(`${conVariasFinales} mensajes de la persona recibieron más de una respuesta final`)
  const goFin = await objetivoGet()
  resumen.objetivoFinal = resumenObjetivo(goFin)
  resumen.objetivo.push({ punto: 'final', turno: 'final', antes: null, despues: resumen.objetivoFinal })
  resumen.fin = new Date().toISOString()
  resumen.minutos = Math.round((Date.now() - t0) / 6000) / 10
} catch (e) {
  resumen.detenido = resumen.detenido ?? `error del arnés: ${String(e?.message ?? e)}`
  resumen.fallosMotor.push(`error del arnés o del motor: ${String(e?.message ?? e).slice(0, 300)}`)
  console.error(e)
}
// ── clasificación del resultado ──
try {
  const t = resumen.turnos
  resumen.compactaciones = t.at(-1)?.compactacionesTotales ?? 0
  resumen.resumenesDegradados = t.reduce((a, x) => a + (x.resumenesDegradados ?? 0), 0)
  if (SIMULADO) resumen.peticionesDeResumenFalso = falso.resumenes
  const err = t.flatMap((x) => x.errores.map((m) => ({ turno: x.n, m })))
  for (const x of err) {
    if (/resumen vac/i.test(x.m)) resumen.fallosMotor.push(`turno ${x.turno}: «${x.m}» (resumen vacío descartado: ver la causa en session/compaction.ts)`)
    else if (/Free usage exceeded|quota|rate.?limit|429|overloaded/i.test(x.m)) resumen.fallosProveedor.push(`turno ${x.turno}: ${x.m}`)
    else resumen.fallosMotor.push(`turno ${x.turno}: error no clasificado: ${x.m}`)
  }
  for (const x of t.filter((y) => y.status === 'colgado')) resumen.fallosProveedor.push(`turno ${x.n}: sin terminar en ${TURNO_MAX_MS / 60000} min (proveedor lento o motor colgado; ver peticiones.jsonl)`)
  if (ctx.cuota) resumen.fallosProveedor.push(`cuota: primera denegación a las ${ctx.cuota.hora} (petición ${ctx.cuota.peticion}, turno «${ctx.cuota.turno}», HTTP ${ctx.cuota.estado})`)
  for (const c of resumen.controles.filter((y) => y.status === 200 && !y.correcto)) resumen.fallosModelo.push(`${c.punto}: respuesta de control incorrecta (objetivo ${c.objetivo}, formato ${c.formato}, originales ${c.originales}, json ${c.json}, regiones ${c.regionesAcertadas}/${c.regionesEsperadas.length}, falsas ${c.regionesFalsas.length})`)
  if (t.some((x) => x.coste > 0)) resumen.fallosMotor.push('coste informado distinto de 0 con un modelo gratuito')
  resumen.consumoProveedor = SIN_PROXY
    ? {
        medidoDesde: 'mensajes del motor (sin proxy)',
        peticiones: t.reduce((a, x) => a + x.peticionesProveedor, 0),
        peticionesNo200: t.reduce((a, x) => a + x.peticionesNo200, 0),
        entrada: t.reduce((a, x) => a + x.tokens.entrada + x.tokens.cache, 0),
        salida: t.reduce((a, x) => a + x.tokens.salida, 0),
        cuota: ctx.cuota
      }
    : {
        peticiones: peticiones.length,
        peticionesNo200: peticiones.filter((x) => x.estado !== 200).length,
        entrada: peticiones.reduce((a, x) => a + (x.uso?.entrada ?? 0), 0),
        salida: peticiones.reduce((a, x) => a + (x.uso?.salida ?? 0), 0),
        bytesEnviados: peticiones.reduce((a, x) => a + x.bytes, 0),
        cuota: ctx.cuota
      }
  resumen.memoriaMotorMiB = { maxima: Math.round(Math.max(0, ...t.map((x) => x.rssKiB)) / 1024), final: Math.round((t.at(-1)?.rssKiB ?? 0) / 1024) }
  resumen.veredicto = {
    motor: resumen.fallosMotor.length ? 'FALLA' : 'sin fallos observados',
    modelo: resumen.fallosModelo.length ? 'FALLA' : 'sin fallos observados',
    proveedor: resumen.fallosProveedor.length ? 'CON INCIDENCIAS' : 'sin incidencias',
    sesionCompleta: !resumen.detenido
  }
  guardar()
  const L = []
  const p = (s = '') => L.push(s)
  p(`# Sesión larga con reinicios y objetivo (${resumen.modo})`)
  p()
  p(`Modelo: \`${resumen.modelo}\` · ventana configurada ${CONTEXTO}/${SALIDA} · inicio ${resumen.inicio} · duración ${resumen.minutos ?? '—'} min · motor \`${bin}\``)
  p(`Detenida por: ${resumen.detenido ?? 'completó todos los pedidos'}`)
  p()
  p('## Veredicto')
  p(`- Motor: **${resumen.veredicto.motor}**${resumen.fallosMotor.map((x) => `\n  - ${x}`).join('')}`)
  p(`- Modelo: **${resumen.veredicto.modelo}**${resumen.fallosModelo.map((x) => `\n  - ${x}`).join('')}`)
  p(`- Proveedor: **${resumen.veredicto.proveedor}**${resumen.fallosProveedor.map((x) => `\n  - ${x}`).join('')}`)
  if (resumen.observaciones.length) p(`- Observaciones: ${resumen.observaciones.join(' · ')}`)
  p()
  p('## Cifras')
  p(`- Resúmenes deterministas (modelo sin resumen): ${t.reduce((a, x) => a + (x.resumenesDegradados ?? 0), 0)}${RESUMENES_VACIOS ? ` · proveedor falso con resúmenes vacíos «${RESUMENES_VACIOS}»: ${falso.resumenes.length} peticiones de resumen, esfuerzo pedido ${JSON.stringify(falso.resumenes.map((r) => r.esfuerzo))}` : ''}`)
  p(`- Turnos registrados: ${t.length} · compactaciones: ${resumen.compactaciones} · reinicios: ${resumen.reinicios.length} · controles: ${resumen.controles.length} (correctos ${resumen.controles.filter((c) => c.correcto).length})`)
  p(`- Proveedor: ${resumen.consumoProveedor.peticiones} peticiones (${resumen.consumoProveedor.peticionesNo200} no 200), ${resumen.consumoProveedor.entrada} tokens de entrada y ${resumen.consumoProveedor.salida} de salida informados`)
  p(`- Memoria del motor: máx. ${resumen.memoriaMotorMiB.maxima} MiB, final ${resumen.memoriaMotorMiB.final} MiB · coste informado: ${t.reduce((a, x) => a + x.coste, 0)}`)
  p(`- Integridad: ${JSON.stringify(resumen.integridad)}`)
  p(`- Regiones con total correcto en informe.md: ${resumen.verificacion?.regionesConTotalCorrecto.length ?? 0}/12 · datos/ intactos: ${resumen.verificacion?.datosIntactos}`)
  p()
  p('## Reinicios')
  for (const r of resumen.reinicios) p(`- ${r.tipo}: arranca ${r.arranca}, perdidos ${r.perdidos?.length}, ids duplicados ${r.idsDuplicados}, mensajes no pedidos ${r.mensajesNuevosSinPedirlos}, sesión ${r.estadoTrasEspera}, hijos vivos tras cerrar ${r.huerfanos}/${r.descendientesAntes}, objetivo tras reiniciar ${JSON.stringify(r.objetivoTrasReinicio)}`)
  p()
  p('## Objetivo en cada punto')
  for (const o of resumen.objetivo) p(`- ${o.punto} (turno ${o.turno}): ${JSON.stringify(o.detalle ?? { antes: o.antes, despues: o.despues })}`)
  p()
  p('## Controles')
  for (const c of resumen.controles) p(`- ${c.punto}: ${c.correcto ? 'correcto' : 'INCORRECTO'} (objetivo ${c.objetivo}, formato ${c.formato}, originales ${c.originales}, regiones ${c.regionesAcertadas}/${c.regionesEsperadas.length}, falsas ${c.regionesFalsas.length}) → ${c.respuesta.slice(0, 300).replace(/\n/g, ' ')}`)
  p()
  p('## Turnos')
  p('| # | tipo | estado | ms | peticiones | no200 | tokens ent/sal (proveedor) | compact. | reintentos | RSS MiB | errores |')
  p('|---|------|--------|----|-----------|-------|---------------------------|----------|-----------|---------|---------|')
  for (const x of t) p(`| ${x.n} | ${x.tipo} | ${x.status} | ${x.ms} | ${x.peticionesProveedor} | ${x.peticionesNo200} | ${x.tokensProveedor.entrada}/${x.tokensProveedor.salida} | ${x.compactacionesTotales} | ${x.reintentos} | ${Math.round(x.rssKiB / 1024)} | ${x.errores.join('; ').slice(0, 120)} |`)
  writeFileSync(join(out, 'informe.md'), L.join('\n') + '\n')
} catch (e) {
  console.error('error al clasificar', e)
} finally {
  await fin()
  // Sin procesos propios vivos: los hijos del motor y el propio motor.
  const restos = procesos()
    .filter((p) => p.pid !== process.pid && p.orden.includes(root))
    .map((p) => `${p.pid} ${p.orden}`)
    .join('\n')
  if (restos) console.error('PROCESOS RESTANTES con la carpeta temporal:\n' + restos)
}

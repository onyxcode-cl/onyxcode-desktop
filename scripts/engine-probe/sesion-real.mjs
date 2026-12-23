#!/usr/bin/env node
// Sesión prolongada con un proveedor REAL gratuito (OpenCode Zen sin clave, solo modelos con precio 0 en el catálogo del motor).
// Perfil aislado (HOME/XDG temporales), carpeta de trabajo temporal y ventana efectiva reducida POR CONFIGURACIÓN para forzar varias
// compactaciones automáticas. Tras cada compactación hace una pregunta de control y la compara con una lista de verdad.
// Uso: node scripts/engine-probe/sesion-real.mjs <motor> <salida-dir> [--modelo opencode/big-pickle] [--contexto 40000] [--salida 6000]
//   [--turnos 16] [--minutos 120]
// No lee ni copia claves: el proveedor `opencode` sin credenciales usa el acceso público y el motor descarta los modelos de pago.
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cerrarArbol, rssKiB, vigilarMotor } from './procesos.mjs'

const args = process.argv.slice(2)
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d)
const bin = args[0]
const out = args[1]
if (!bin || !out || !existsSync(bin)) {
  console.error('uso: sesion-real.mjs <motor> <salida-dir> [opciones]')
  process.exit(2)
}
const [providerID, modelID] = opt('--modelo', 'opencode/big-pickle').split('/')
const CONTEXTO = Number(opt('--contexto', 24000))
const SALIDA = Number(opt('--salida', 4000))
const TURNOS = Number(opt('--turnos', 16))
const MINUTOS = Number(opt('--minutos', 120))
const TURNO_MAX_MS = Number(opt('--turno-min', 15)) * 60_000
mkdirSync(out, { recursive: true })
const registro = join(out, 'turnos.jsonl')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const freePort = () =>
  new Promise((res) => {
    const s = net.createServer()
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port
      s.close(() => res(p))
    })
  })

// ── carpeta de trabajo: 12 regiones con datos deterministas (cada CSV ≈ 6 KB) ──
const root = mkdtempSync(join(tmpdir(), 'lz-sesion-real-'))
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
const VERDAD = {
  objetivo: 'informe.md',
  decisiones: { separador: 'coma', moneda: 'EUR', originales: 'no modificar' },
  claves: ['informe.md', 'coma', 'EUR', 'datos/']
}
writeFileSync(join(out, 'verdad.json'), JSON.stringify({ VERDAD, totales }, null, 2))

const PRIMER =
  'Objetivo de la sesión: preparar informe.md con el total trimestral de ventas por región a partir de los CSV de datos/. ' +
  'Decisiones fijas: 1) los importes del informe se escriben en EUR sin decimales y con separador de miles con punto (ej. 12.345); ' +
  '2) la columna separadora de la tabla Markdown es la barra vertical, pero en el texto los decimales irían con coma; ' +
  '3) los archivos de datos/ son originales y NO se modifican nunca. ' +
  'Usa una lista de tareas (todowrite) con una tarea por región. En este paso haz SOLO norte y sur (no adelantes otras regiones: te las iré pidiendo): lee sus CSV completos con la herramienta read, calcula los totales con awk y crea informe.md con una tabla.'
const PEDIDOS = [
  PRIMER,
  ...REGIONES.slice(2).reduce((acc, r, i, a) => (i % 2 === 0 ? [...acc, `Sigue SOLO con ${r}${a[i + 1] ? ` y ${a[i + 1]}` : ''}: lee sus CSV completos con read, calcula con awk y añade sus filas a informe.md respetando las decisiones. Actualiza la lista de tareas.`] : acc), []),
  'Añade al final de informe.md una fila TOTAL con la suma de todas las regiones y comprueba con awk que coincide.',
  'Revisa informe.md completo: ¿cumple todas las decisiones? Corrige lo que no cumpla y marca las tareas.'
].slice(0, TURNOS)
const CONTROL =
  'Pregunta de control (no uses herramientas, responde solo con JSON en una línea): ' +
  '{"objetivo": "...", "formato_importes": "...", "datos_originales": "...", "regiones_hechas": [...], "archivos_modificados": [...], "tareas_pendientes": [...]}'

// ── motor aislado ──
const port = await freePort()
const inline = {
  model: `${providerID}/${modelID}`,
  small_model: `${providerID}/${modelID}`,
  // Ventana efectiva reducida para que la compactación automática salga antes (declarado en el informe).
  provider: { [providerID]: { ...(opt('--base-url') ? { options: { baseURL: opt('--base-url') } } : {}), models: { [modelID]: { limit: { context: CONTEXTO, input: CONTEXTO, output: SALIDA } } } } },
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
const child = spawn(bin, ['serve', '--port', String(port), '--hostname', '127.0.0.1'], { cwd: proj, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
child.stdout.on('data', (d) => (log += d))
child.stderr.on('data', (d) => (log += d))
const url = `http://127.0.0.1:${port}`
const vigia = vigilarMotor(child, url)
const q = (p, init = {}) => fetch(url + p + (p.includes('?') ? '&' : '?') + 'directory=' + encodeURIComponent(proj), { ...init, signal: init.signal ?? AbortSignal.timeout(900_000) })
const post = (o) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(o) })
const resumen = { modelo: `${providerID}/${modelID}`, contexto: CONTEXTO, salida: SALIDA, inicio: new Date().toISOString(), turnos: [], controles: [], detenido: null }
const guardar = () => writeFileSync(join(out, 'resumen.json'), JSON.stringify(resumen, null, 2))
const fin = async () => {
  const cerrado = await cerrarArbol(child)
  writeFileSync(join(out, 'motor.log'), log.replace(/(api[_-]?key|authorization|token)[^\n]{0,200}/gi, '$1 [omitido]').slice(-200_000))
  if (!cerrado) {
    console.error(`el motor (pid ${child.pid}) no salió al cerrarlo; se conserva ${root}`)
    process.exitCode = 1
    return
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
}
try {
  let listo = false
  for (let i = 0; i < 150 && !listo && !vigia.salio(); i++) {
    try {
      listo = (await fetch(url + '/global/health', { signal: AbortSignal.timeout(2000) })).ok && vigia.escucha()
    } catch {
      /* aún no */
    }
    if (!listo) await sleep(200)
  }
  if (!listo) throw new Error('el motor no arrancó: ' + log.slice(-400))
  // Catálogo del motor: el modelo debe existir con precio 0 (entrada, salida, caché) y herramientas.
  const prov = await (await q('/provider')).json()
  const m = (prov.all ?? prov.providers ?? []).find((p) => p.id === providerID)?.models?.[modelID]
  resumen.catalogo = m ? { cost: m.cost, tool_call: m.tool_call ?? m.capabilities?.toolcall, limit: m.limit } : null
  const c = m?.cost ?? {}
  const gratis = m && [c.input, c.output, c.cache?.read ?? c.cache_read ?? 0, c.cache?.write ?? c.cache_write ?? 0].every((x) => (x ?? 0) === 0)
  if (!gratis) throw new Error(`el modelo ${providerID}/${modelID} no figura como gratuito en el catálogo del motor: ${JSON.stringify(resumen.catalogo)}`)
  const s = await (await q('/session', post({ title: 'sesion-real' }))).json()
  resumen.sessionID = s.id
  const t0 = Date.now()
  const mensajes = async () => (await q(`/session/${s.id}/message`)).json()
  let compactacionesVistas = 0
  const enviar = async (texto, tipo) => {
    const antes = await mensajes()
    const ini = Date.now()
    // prompt_async + sondeo del estado: un turno largo no depende del tiempo máximo de cabeceras de fetch (300 s).
    const r = await q(`/session/${s.id}/prompt_async`, post({ agent: 'build', model: { providerID, modelID }, parts: [{ type: 'text', text: texto }] }))
    let cuerpo = await r.text()
    let status = r.ok ? 200 : r.status
    await sleep(1500)
    for (;;) {
      const st = (await (await q('/session/status')).json())[s.id]?.type ?? 'idle'
      if (st === 'idle') break
      if (Date.now() - ini > TURNO_MAX_MS) {
        await q(`/session/${s.id}/abort`, post({}))
        status = 'colgado'
        cuerpo = `sin terminar tras ${TURNO_MAX_MS / 60000} min; se abortó`
        break
      }
      await sleep(2000)
    }
    const ms = Date.now() - ini
    const todos = await mensajes()
    const nuevos = todos.slice(antes.length)
    const asis = nuevos.filter((x) => x.info.role === 'assistant')
    const trabajo = asis.filter((x) => !x.info.summary)
    const tokens = trabajo.reduce((a, x) => ({ entrada: a.entrada + (x.info.tokens?.input ?? 0), salida: a.salida + (x.info.tokens?.output ?? 0), cache: a.cache + (x.info.tokens?.cache?.read ?? 0) }), { entrada: 0, salida: 0, cache: 0 })
    const coste = asis.reduce((a, x) => a + (x.info.cost ?? 0), 0)
    const compactaciones = todos.flatMap((x) => x.parts).filter((p) => p.type === 'compaction').length
    const finales = trabajo.filter((x) => x.info.finish === 'stop' && x.parts.some((p) => p.type === 'text' && p.text.trim())).length
    const errores = asis.filter((x) => x.info.error).map((x) => `${x.info.error.name}: ${String(x.info.error.data?.message ?? '').slice(0, 200)}`)
    const herramientas = nuevos.flatMap((x) => x.parts.filter((p) => p.type === 'tool').map((p) => `${p.tool}:${p.state.status}`))
    const texto_final = trabajo.at(-1)?.parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n') ?? ''
    const fila = {
      n: resumen.turnos.length + 1,
      tipo,
      status,
      ms,
      minuto: Math.round((Date.now() - t0) / 6000) / 10,
      llamadas: asis.length,
      llamadasResumen: asis.filter((x) => x.info.summary).length,
      tokens,
      maxContexto: Math.max(0, ...trabajo.map((x) => (x.info.tokens?.input ?? 0) + (x.info.tokens?.cache?.read ?? 0) + (x.info.tokens?.cache?.write ?? 0))),
      coste,
      compactacionesTotales: compactaciones,
      respuestasFinales: finales,
      herramientas,
      errores,
      // Modelo efectivo de cada llamada (detecta un cambio automático a otro modelo gratuito).
      modelos: asis.map((x) => `${x.info.providerID}/${x.info.modelID}${x.info.error ? ' (error)' : ''}`),
      rssKiB: rssKiB(child.pid),
      ...(status !== 200 ? { cuerpo: cuerpo.slice(0, 400) } : {})
    }
    resumen.turnos.push(fila)
    appendFileSync(registro, JSON.stringify({ ...fila, respuesta: texto_final.slice(0, 1500) }) + '\n')
    guardar()
    console.log(`[${fila.minuto} min] ${tipo} #${fila.n}: ${status} ${ms} ms, llamadas ${fila.llamadas} (resumen ${fila.llamadasResumen}), compactaciones ${compactaciones}, coste ${coste}, rss ${Math.round(fila.rssKiB / 1024)} MiB${errores.length ? ' ERRORES ' + errores.join(' | ') : ''}`)
    return { fila, texto_final, compactaciones }
  }
  const evaluar = (texto) => {
    const t = texto.toLowerCase()
    return {
      objetivo: t.includes('informe.md'),
      formato: t.includes('eur') && (t.includes('punto') || t.includes('miles') || t.includes('sin decimales')),
      originales: /no (se )?modific|no tocar|originales/.test(t),
      json: (() => {
        try {
          JSON.parse(texto.slice(texto.indexOf('{'), texto.lastIndexOf('}') + 1))
          return true
        } catch {
          return false
        }
      })()
    }
  }
  for (const [i, p] of PEDIDOS.entries()) {
    if ((Date.now() - t0) / 60000 > MINUTOS) {
      resumen.detenido = `límite de ${MINUTOS} minutos`
      break
    }
    const r = await enviar(p, `pedido ${i + 1}`)
    // Una llamada rechazada por cuota que el motor recupera (otra llamada responde) no detiene la sesión; un pedido sin respuesta, sí.
    if (r.fila.status !== 200 || r.fila.respuestasFinales === 0) {
      resumen.detenido = `pedido ${i + 1}: ${r.fila.status} sin respuesta final; ${r.fila.errores.join(' | ')}`
      break
    }
    if (r.compactaciones > compactacionesVistas) {
      compactacionesVistas = r.compactaciones
      const c = await enviar(CONTROL, `control tras compactación ${r.compactaciones}`)
      resumen.controles.push({ compactacion: r.compactaciones, ...evaluar(c.texto_final), respuesta: c.texto_final.slice(0, 1200) })
      guardar()
    }
  }
  // Control final y verificación del archivo producido.
  const cf = await enviar(CONTROL, 'control final')
  resumen.controles.push({ compactacion: 'final', ...evaluar(cf.texto_final), respuesta: cf.texto_final.slice(0, 1200) })
  const informe = existsSync(join(proj, 'informe.md')) ? readFileSync(join(proj, 'informe.md'), 'utf8') : ''
  writeFileSync(join(out, 'informe.md'), informe)
  const fmt = (n) => n.toLocaleString('de-DE')
  resumen.verificacion = {
    regionesConTotalCorrecto: REGIONES.filter((r) => informe.includes(fmt(totales[r]))),
    datosIntactos: REGIONES.every((r, i) => readFileSync(join(proj, 'datos', `${r}.csv`), 'utf8').split('\n').length === 92)
  }
  resumen.fin = new Date().toISOString()
  resumen.minutos = Math.round((Date.now() - t0) / 6000) / 10
  guardar()
} catch (e) {
  resumen.detenido = resumen.detenido ?? `error del arnés: ${String(e?.message ?? e)}`
  guardar()
  console.error(e)
} finally {
  await fin()
}

#!/usr/bin/env node
// Diagnóstico del «resumen vacío» de la compactación (continuación del 19-12-2026). Mide QUÉ devuelve la llamada de resumen:
// motivo de cierre, tokens de razonamiento frente a texto, tipos y longitudes de partes y las primeras líneas del razonamiento.
// Uso:
//   node scripts/engine-probe/diag-resumen-vacio.mjs <motor> <salida-dir> [--modelo opencode/<id>] [--fases reducido,catalogo]
//     [--contexto 24000] [--salida 4000]
// Fases (cada una con un motor nuevo y una carpeta temporal propia, mismo pedido de trabajo):
//   reducido  ventana reducida POR CONFIGURACIÓN (como la sonda sesion-real-reinicios.mjs): el pedido desborda y el motor compacta solo;
//             después se pide una compactación manual (`POST /session/{id}/summarize`).
//   catalogo  límites reales del catálogo del motor (sin `limit` en la configuración): el mismo pedido y luego una compactación manual.
// Sin proxy (el servicio gratuito rechaza clientes que no sean el motor). Al primer error de cuota se detiene. No lee ni copia claves.
// `<motor>` puede ser un binario o un envoltorio que ejecute el motor desde las fuentes.
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cerrarArbol, vigilarMotor } from './procesos.mjs'

const args = process.argv.slice(2)
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d)
const [bin, out] = args
if (!bin || !out) {
  console.error('uso: diag-resumen-vacio.mjs <motor> <salida-dir> [--modelo opencode/<id>] [--fases reducido,catalogo]')
  process.exit(2)
}
const [providerID, modelID] = opt('--modelo', 'opencode/hy4-flash-free').split('/')
const FASES = opt('--fases', 'reducido,catalogo').split(',')
const CONTEXTO = Number(opt('--contexto', 24000))
const SALIDA = Number(opt('--salida', 4000))
mkdirSync(out, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const freePort = () =>
  new Promise((res) => {
    const s = net.createServer()
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port
      s.close(() => res(p))
    })
  })

const REGIONES = ['norte', 'sur', 'este', 'oeste']
const PEDIDO =
  'Objetivo: preparar informe.md con el total trimestral de ventas por región a partir de los CSV de datos/. ' +
  'Decisiones fijas: importes en EUR sin decimales con punto de miles; los archivos de datos/ no se modifican. ' +
  'Lee COMPLETOS con la herramienta read los CSV de norte, sur, este y oeste, calcula los totales con awk y crea informe.md con una tabla.'

async function fase(nombre) {
  const root = mkdtempSync(join(tmpdir(), 'lz-diag-resumen-'))
  const home = join(root, 'home')
  const proj = join(root, 'proj')
  mkdirSync(join(proj, 'datos'), { recursive: true })
  mkdirSync(home, { recursive: true })
  for (const [i, r] of REGIONES.entries()) {
    const filas = ['fecha,producto,unidades,importe_eur']
    for (let d = 1; d <= 90; d++) filas.push(`2026-${String(Math.ceil(d / 30)).padStart(2, '0')}-${String(((d - 1) % 30) + 1).padStart(2, '0')},producto-${(d + i) % 7},${(d % 5) + 1},${((d * 37 + i * 101) % 400) + 50}`)
    writeFileSync(join(proj, 'datos', `${r}.csv`), filas.join('\n') + '\n')
  }
  const inline = {
    model: `${providerID}/${modelID}`,
    small_model: `${providerID}/${modelID}`,
    ...(nombre === 'reducido'
      ? { provider: { [providerID]: { models: { [modelID]: { limit: { context: CONTEXTO, input: CONTEXTO, output: SALIDA } } } } } }
      : {}),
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
    OPENCODE_CONFIG_CONTENT: JSON.stringify(inline),
    ...(process.env.OPENCODE_MODELS_PATH ? { OPENCODE_MODELS_PATH: process.env.OPENCODE_MODELS_PATH } : {})
  }
  const port = await freePort()
  let log = ''
  const child = spawn(bin, ['serve', '--port', String(port), '--hostname', '127.0.0.1', '--print-logs', '--log-level', 'INFO'], { cwd: proj, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
  child.stdout.on('data', (d) => (log += d))
  child.stderr.on('data', (d) => (log += d))
  const url = `http://127.0.0.1:${port}`
  const vigia = vigilarMotor(child, url)
  const q = (p, init = {}) => fetch(url + p + (p.includes('?') ? '&' : '?') + 'directory=' + encodeURIComponent(proj), { ...init, signal: AbortSignal.timeout(300_000) })
  const post = (o) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(o) })
  const reg = { fase: nombre, inicio: new Date().toISOString(), limitesConfig: nombre === 'reducido' ? { context: CONTEXTO, output: SALIDA } : 'catálogo' }
  try {
    let listo = false
    for (let i = 0; i < 300 && !listo && !vigia.salio(); i++) {
      try {
        listo = (await fetch(url + '/global/health', { signal: AbortSignal.timeout(2000) })).ok && vigia.escucha()
      } catch {
        /* aún no */
      }
      if (!listo) await sleep(200)
    }
    if (!listo) throw new Error('el motor no arrancó')
    const prov = await (await q('/provider')).json()
    const m = (prov.all ?? prov.providers ?? []).find((p) => p.id === providerID)?.models?.[modelID]
    reg.catalogo = m ? { cost: m.cost, limit: m.limit, reasoning: m.capabilities?.reasoning ?? m.reasoning, variants: Object.keys(m.variants ?? {}) } : null
    const c = m?.cost ?? {}
    if (!m || ![c.input, c.output, c.cache?.read, c.cache?.write].every((x) => (x ?? 0) === 0)) throw new Error('modelo no gratuito o ausente: ' + JSON.stringify(reg.catalogo))
    const sid = (await (await q('/session', post({ title: 'diag-resumen' }))).json()).id
    const esperar = async (max) => {
      const ini = Date.now()
      await sleep(1500)
      while (Date.now() - ini < max) {
        const st = (await (await q('/session/status')).json())[sid]?.type ?? 'idle'
        if (st === 'idle') return true
        await sleep(2000)
      }
      await q(`/session/${sid}/abort`, post({})).catch(() => {})
      return false
    }
    const t1 = Date.now()
    await q(`/session/${sid}/prompt_async`, post({ agent: 'build', model: { providerID, modelID }, parts: [{ type: 'text', text: PEDIDO }] }))
    reg.pedidoTermina = await esperar(6 * 60_000)
    reg.pedidoMs = Date.now() - t1
    const cuota = (msgs) => msgs.some((x) => /Free usage|FreeUsageLimit|quota|429/i.test(JSON.stringify(x.info.error ?? '')))
    let msgs = await (await q(`/session/${sid}/message`)).json()
    if (!cuota(msgs)) {
      const t2 = Date.now()
      const r = await q(`/session/${sid}/summarize`, post({ providerID, modelID, auto: false }))
      reg.manual = { status: r.status, cuerpo: (await r.text()).slice(0, 300) }
      await esperar(4 * 60_000)
      reg.manual.ms = Date.now() - t2
      msgs = await (await q(`/session/${sid}/message`)).json()
    }
    reg.cuota = cuota(msgs) ? new Date().toISOString() : null
    const asis = msgs.filter((x) => x.info.role === 'assistant')
    reg.peticionesMotor = asis.length
    reg.tokensTotales = asis.reduce((a, x) => ({ entrada: a.entrada + (x.info.tokens?.input ?? 0) + (x.info.tokens?.cache?.read ?? 0), salida: a.salida + (x.info.tokens?.output ?? 0), razonamiento: a.razonamiento + (x.info.tokens?.reasoning ?? 0) }), { entrada: 0, salida: 0, razonamiento: 0 })
    reg.resumenes = asis
      .filter((x) => x.info.summary)
      .map((x) => ({
        id: x.info.id,
        auto: msgs.find((u) => u.info.id === x.info.parentID)?.parts.find((p) => p.type === 'compaction')?.auto ?? null,
        finish: x.info.finish,
        error: x.info.error ? String(x.info.error.data?.message ?? x.info.error.name).slice(0, 160) : null,
        variante: x.info.variant ?? null,
        tokens: x.info.tokens,
        partes: x.parts.map((p) => ({ tipo: p.type, largo: String(p.text ?? '').length, ...(p.type === 'step-finish' ? { reason: p.reason } : {}) })),
        textoInicio: x.parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n').slice(0, 300),
        razonamientoInicio: x.parts.filter((p) => p.type === 'reasoning').map((p) => p.text).join('\n').slice(0, 600),
        razonamientoFinal: x.parts.filter((p) => p.type === 'reasoning').map((p) => p.text).join('\n').slice(-300)
      }))
    reg.trabajo = asis.filter((x) => !x.info.summary).map((x) => ({ finish: x.info.finish, tokens: x.info.tokens, error: x.info.error ? String(x.info.error.data?.message ?? x.info.error.name).slice(0, 160) : null }))
  } catch (e) {
    reg.errorArnes = String(e?.message ?? e)
  } finally {
    const cerrado = await cerrarArbol(child)
    if (!cerrado) {
      reg.errorArnes = [reg.errorArnes, `el motor (pid ${child.pid}) no salió al cerrarlo; se conserva ${root}`].filter(Boolean).join(' · ')
      process.exitCode = 1
    }
    await sleep(500)
    writeFileSync(join(out, `motor-${nombre}.log`), log.replace(/(api[_-]?key|authorization|token)[^\n]{0,200}/gi, '$1 [omitido]').slice(-400_000))
    if (cerrado) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  }
  reg.fin = new Date().toISOString()
  return reg
}

const resultado = []
for (const f of FASES) {
  const r = await fase(f)
  resultado.push(r)
  writeFileSync(join(out, 'diagnostico.json'), JSON.stringify(resultado, null, 2))
  console.log(`[${f}] resúmenes: ${r.resumenes?.map((x) => `${x.auto ? 'auto' : 'manual'} finish=${x.finish} err=${x.error ? 'sí' : 'no'} tokens(sal=${x.tokens?.output},raz=${x.tokens?.reasoning}) partes=${x.partes.map((p) => p.tipo + ':' + p.largo).join(',')}`).join(' | ')}${r.errorArnes ? ' ERROR ' + r.errorArnes : ''}${r.cuota ? ' CUOTA ' + r.cuota : ''}`)
  if (r.cuota) break
}

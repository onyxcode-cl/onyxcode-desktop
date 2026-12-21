// Continuidad del motor en sesiones largas (continuación del 18-12-2026): varias compactaciones seguidas, reinicios del proceso,
// pausa y envío, cancelación, cortes de red a mitad del resumen, sesiones concurrentes y eficiencia. Proveedor FALSO en 127.0.0.1.
//   PROBE_ONLY=continuidad   todas las comprobaciones de este archivo.
//   PROBE_CONTINUIDAD_SALIDA=<archivo.json>   guarda las mediciones (qué marcas llegan tras cada compactación, llamadas, tiempos, memoria).
//   PROBE_CONTINUIDAD_TURNOS=<n>   turnos del escenario de memoria con historial largo (defecto 40).
// El resumen falso puede ser «fiel» (repite las marcas que el motor le entrega: simula un modelo bueno) o «pobre» (solo encabezados):
// así se separa lo que conserva el MOTOR de lo que depende de la calidad del modelo.
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { esResumen } from './checks-ola2.mjs'

export const FAMILIAS = ['continuidad']
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const exige = (cond, msg, extra) => {
  if (!cond) throw new Error(extra === undefined ? msg : `${msg} → ${typeof extra === 'string' ? extra : JSON.stringify(extra).slice(0, 2500)}`)
}
const J = async (r) => {
  const texto = await r.text()
  try {
    return { status: r.status, body: JSON.parse(texto) }
  } catch {
    return { status: r.status, body: texto }
  }
}
const str = (c) => (typeof c === 'string' ? c : JSON.stringify(c))
const textoDe = (body) => (body?.messages ?? []).map((m) => str(m.content)).join('\n---\n')
const tokensAprox = (body) => Math.round(JSON.stringify(body?.messages ?? []).length / 4)
const LIM = { context: 100_000, output: 32_000 } // usable ≈ 68 000
const ALTO = 70_000
const rssKiB = (pid) => Number(spawnSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim()) || 0

// Marcas de lo que debe sobrevivir. `fuente`: de dónde puede salir tras compactar si el resumen es pobre.
const MARCAS = {
  objetivo: 'OBJETIVO_ORO_4411',
  decision: 'DECISION_PUNTOYCOMA_5522',
  tareas: 'TAREA_ESCRIBIR_6633',
  dependencias: 'depende de a',
  archivo: 'informe-ventas.csv',
  herramienta: 'CODIGO_DATOS_7731'
}
const VALIDO = (extra = '') =>
  ['## Objective', 'continuar' + extra, '', '## Important Details', 'd', '', '## Work State', 'w', '', '## Next Move', 'n', '', '## Relevant Files', 'f'].join('\n')
const resumenFiel = (body) => {
  const t = textoDe(body)
  return VALIDO(' ' + Object.values(MARCAS).filter((m) => t.includes(m)).join(' '))
}
const presentes = (body) => Object.fromEntries(Object.entries(MARCAS).map(([k, m]) => [k, textoDe(body).includes(m)]))
/** Número del pedido más reciente que aparece en la petición (marca `PEDIDO_07_`). */
const pedidoDe = (body) => Math.max(0, ...[...textoDe(body).matchAll(/PEDIDO_(\d\d)_/g)].map((m) => Number(m[1])))
/** Resultados de herramienta posteriores al último mensaje de la persona. */
const pasoDe = (body) => {
  const ms = body.messages ?? []
  let i = ms.length - 1
  while (i >= 0 && ms[i].role !== 'user') i--
  return ms.slice(i + 1).filter((m) => m.role === 'tool').length
}
const pedido = (k, texto = '') => `PEDIDO_${String(k).padStart(2, '0')}_ ${texto}`.trim()

export function registrarContinuidad({ bin, checkRun: registrar, runEngine }) {
  const checkRun = (name, run) => registrar(name, run, 'continuidad')
  const salida = process.env.PROBE_CONTINUIDAD_SALIDA
  const medidas = {}
  const guardar = (clave, valor) => {
    medidas[clave] = valor
    if (salida) writeFileSync(salida, JSON.stringify(medidas, null, 2))
  }
  const motor = async (sc) => {
    const r = await runEngine(bin, sc)
    if (r.error) throw new Error(`el escenario falló: ${r.error}${r.log ? '\n' + r.log.slice(-1500) : ''}`)
    return r
  }
  const cuerpo = (texto) => ({ agent: 'build', model: { providerID: 'fake', modelID: 'm' }, parts: [{ type: 'text', text: texto }] })

  /**
   * Proveedor con registro: cada petición queda en `est.reg` ({ n, tipo, pedido, paso, at, tokens, sesion }).
   * `plan(k, paso, body)` decide el paso de TRABAJO; `resumen(body, i)` la respuesta de la i-ésima petición de resumen.
   */
  const proveedor = (est, plan, resumen) => ({
    usage: ({ body }) => {
      // El cierre del plan es la última llamada del turno: informa el mismo uso que la respuesta final.
      if ((body.tools ?? []).length === 1 && body.tools[0].function?.name === 'todowrite') return { prompt_tokens: est.usoCierre ?? ALTO, completion_tokens: 20, total_tokens: (est.usoCierre ?? ALTO) + 20 }
      if (esResumen(body)) return { prompt_tokens: tokensAprox(body), completion_tokens: 200, total_tokens: tokensAprox(body) + 200 }
      const p = est.uso(body)
      return { prompt_tokens: p, completion_tokens: 50, total_tokens: p + 50 }
    },
    decide: ({ body }) => {
      const at = Date.now()
      if (esResumen(body)) {
        const i = est.reg.filter((x) => x.tipo === 'resumen').length
        est.reg.push({ tipo: 'resumen', at, tokens: tokensAprox(body), marcas: presentes(body), pedido: pedidoDe(body), body })
        return resumen(body, i)
      }
      if (!(body.tools ?? []).length) {
        est.reg.push({ tipo: 'titulo', at })
        return { text: 'titulo' }
      }
      const k = pedidoDe(body)
      // Turno de cierre del plan (solo se ofrece todowrite): el motor lo pide cuando quedan tareas abiertas al terminar.
      const nombres = (body.tools ?? []).map((t) => t.function?.name)
      if (nombres.length === 1 && nombres[0] === 'todowrite') {
        est.reg.push({ tipo: 'cierre', at, pedido: k, tokens: tokensAprox(body), marcas: presentes(body), body })
        return { text: 'Plan sin cambios.' }
      }
      const paso = pasoDe(body)
      est.reg.push({ tipo: 'trabajo', at, pedido: k, paso, tokens: tokensAprox(body), marcas: presentes(body), body })
      return plan(k, paso, body)
    }
  })
  const responde = (texto) => ({ text: texto })

  // ═══ (a) cinco compactaciones con reinicios: qué se conserva en la 1.ª, 3.ª y 5.ª ═══════════════════════════════════════
  const largo = async (modo) => {
    const est = { reg: [], uso: () => 0 }
    const datos = `ventas: norte 10; sur 20. ${MARCAS.herramienta}`
    // El último paso de cada turno informa un contexto por encima de lo usable: el SIGUIENTE pedido compacta antes de responder.
    est.uso = (body) => (pasoDe(body) >= (pedidoDe(body) === 1 ? 3 : 1) ? ALTO : 8000)
    const plan = (k, paso, body) => {
      if (k === 1) {
        const p = [
          {
            name: 'todowrite',
            args: {
              todos: [
                { id: 'a', content: 'TAREA_LEER_datos', status: 'completed', priority: 'high' },
                { id: 'b', content: `${MARCAS.tareas} informe`, status: 'pending', priority: 'high', depende_de: ['a'] },
                { content: 'TAREA_REVISAR_final', status: 'pending', priority: 'medium', depende_de: ['b'] }
              ]
            }
          },
          { name: 'read', args: { filePath: join(est.proj, 'datos.txt') } },
          { name: 'write', args: { filePath: join(est.proj, MARCAS.archivo), content: 'zona;ventas\nnorte;10\nsur;20\n' } }
        ][paso]
        return p ?? responde('Hecho el paso 1.')
      }
      return paso === 0 ? { name: 'bash', args: { command: `echo turno${k} >> bitacora.txt`, description: 'bitácora' } } : responde(`Hecho el paso ${k}.`)
    }
    const res = (body) => (modo === 'fiel' ? { text: resumenFiel(body) } : { text: VALIDO() })
    const memoria = []
    const r = await motor({
      git: true,
      skipFirst: true,
      modelLimit: LIM,
      projectFiles: { 'datos.txt': datos },
      inline: { permission: { bash: 'allow', edit: 'allow', read: 'allow' } },
      ...proveedor(est, plan, res),
      http: async ({ prompt, restart, proj, pid, q, sessionID }) => {
        est.proj = proj
        const turnos = []
        for (let k = 1; k <= 6; k++) {
          const texto =
            k === 1
              ? pedido(1, `${MARCAS.objetivo}: crear el informe de ventas a partir de datos.txt. ${MARCAS.decision}: separar columnas con punto y coma.`)
              : pedido(k, 'sigue con el siguiente paso')
          const t0 = Date.now()
          const st = await prompt(texto, { timeoutMs: 60_000 })
          turnos.push({ k, status: st, ms: Date.now() - t0 })
          memoria.push({ k, rssKiB: rssKiB(pid()) })
          // Reinicio brusco del proceso tras la 1.ª y la 3.ª compactación (turnos 2 y 4).
          if (k === 2 || k === 4) await restart()
        }
        const msgs = (await J(await q(`/session/${sessionID}/message`))).body
        return { turnos, msgs }
      }
    })
    const resumenes = est.reg.filter((x) => x.tipo === 'resumen')
    const trabajo = est.reg.filter((x) => x.tipo === 'trabajo')
    const porCompactacion = resumenes.map((s, i) => {
      const despues = trabajo.find((w) => w.at >= s.at)
      return {
        compactacion: i + 1,
        enPeticionDeResumen: s.marcas,
        trasCompactar: despues?.marcas,
        tokensResumen: s.tokens,
        msHastaTrabajo: despues ? despues.at - s.at : null
      }
    })
    // Exactamente una vez: cada pedido k tiene una sola respuesta final (paso final) y ninguna petición de trabajo sin pedido nuevo.
    const finales = Object.fromEntries([1, 2, 3, 4, 5, 6].map((k) => [k, trabajo.filter((w) => w.pedido === k && w.paso === (k === 1 ? 3 : 1)).length]))
    const llamadas = Object.fromEntries([1, 2, 3, 4, 5, 6].map((k) => [k, trabajo.filter((w) => w.pedido === k).length]))
    const partes = r.http.msgs.flatMap((m) => m.parts)
    const compactaciones = partes.filter((p) => p.type === 'compaction').length
    const resumenesGuardados = r.http.msgs.filter((m) => m.info.role === 'assistant' && m.info.summary && !m.info.error).length
    const textosFinales = partes.filter((p) => p.type === 'text' && /^Hecho el paso \d\.$/.test(p.text)).map((p) => p.text)
    return { est, porCompactacion, finales, llamadas, turnos: r.http.turnos, memoria, compactaciones, resumenesGuardados, textosFinales, partes }
  }

  for (const modo of ['fiel', 'pobre']) {
    checkRun(`continuidad (a-${modo}): 6 pedidos con 5 compactaciones y 2 reinicios bruscos; cada pedido se responde una sola vez y se mide qué marcas llegan al modelo tras la 1.ª, 3.ª y 5.ª`, async () => {
      const x = await largo(modo)
      guardar(`largo-${modo}`, {
        porCompactacion: x.porCompactacion,
        finales: x.finales,
        llamadasPorPedido: x.llamadas,
        turnos: x.turnos,
        memoria: x.memoria,
        compactaciones: x.compactaciones,
        resumenesGuardados: x.resumenesGuardados,
        ...(process.env.PROBE_CONTINUIDAD_DEBUG ? { reg: x.est.reg.map((w) => ({ tipo: w.tipo, pedido: w.pedido, paso: w.paso, n: w.body?.messages?.length, tools: (w.body?.tools ?? []).length, ultimo: String(str(w.body?.messages?.at(-1)?.content)).slice(0, 300) })) } : {})
      })
      exige(x.turnos.every((t) => t.status === 200), 'algún pedido no terminó', x.turnos)
      exige(Object.values(x.finales).every((n) => n === 1), 'algún pedido no se respondió exactamente una vez', { finales: x.finales, llamadas: x.llamadas })
      exige(x.textosFinales.length === 6, 'respuestas finales guardadas ≠ 6 (duplicada o perdida)', x.textosFinales)
      exige(x.porCompactacion.length === 5 && x.compactaciones === 5 && x.resumenesGuardados === 5, 'se esperaban 5 compactaciones', {
        peticiones: x.porCompactacion.length,
        partes: x.compactaciones,
        guardados: x.resumenesGuardados
      })
      // Lo que el MOTOR garantiza aunque el resumen sea pobre: la lista de tareas con sus dependencias.
      for (const c of x.porCompactacion) exige(c.trasCompactar?.tareas && c.trasCompactar?.dependencias, `la lista de tareas no llegó tras la compactación ${c.compactacion}`, c)
      // El primer pedido (objetivo y decisiones) debe llegar aunque el resumen lo omita (motor posterior a la .36).
      for (const c of x.porCompactacion)
        exige(c.trasCompactar?.objetivo && c.trasCompactar?.decision, `el objetivo o la decisión del primer pedido no llegaron tras la compactación ${c.compactacion}`, c)
      if (modo === 'fiel')
        for (const c of x.porCompactacion)
          exige(Object.values(c.trasCompactar ?? {}).every(Boolean), `con un resumen fiel se perdió algo en la compactación ${c.compactacion}`, c)
      return true
    })
  }

  // ═══ (b) permiso pendiente: durante la compactación y tras un reinicio ═══════════════════════════════════════════════════
  checkRun('continuidad (b): un permiso contestado después de un contexto lleno se ejecuta una vez, se compacta y el resultado llega al modelo; tras un reinicio con un permiso pendiente la sesión queda libre y el pedido siguiente se responde una vez', async () => {
    const est = { reg: [], uso: () => 0 }
    // Uso realista: solo la petición anterior al primer resumen informa el contexto lleno.
    est.uso = (body) => (pedidoDe(body) === 1 && pasoDe(body) === 0 && !est.reg.some((x) => x.tipo === 'resumen') ? ALTO : 8000)
    const plan = (k, paso, body) => {
      // La salida (PERMISO_OK_9001) no aparece en el texto del comando: si el modelo ya la ve (en la cola o en el resumen), termina.
      if (k === 1) return textoDe(body).includes('PERMISO_OK_9001') ? responde('fin 1') : { name: 'bash', args: { command: 'echo PERMISO_OK_$((4500+4501))', description: 'preguntar' } }
      if (k === 2) return paso === 0 ? { name: 'bash', args: { command: 'echo NUNCA_9002', description: 'preguntar' } } : responde('fin 2')
      return responde(`fin ${k}`)
    }
    let contestar = 'once'
    const r = await motor({
      git: true,
      skipFirst: true,
      modelLimit: LIM,
      inline: { permission: { bash: 'ask' } },
      reply: () => contestar,
      // Resumen fiel: repite la salida del comando si el motor se la entregó al resumidor.
      ...proveedor(est, plan, (body) => ({ text: VALIDO(textoDe(body).includes('PERMISO_OK_9001') ? ' salida PERMISO_OK_9001' : '') })),
      http: async ({ prompt, restart, q, post, sessionID }) => {
        const p1 = await prompt(pedido(1, 'usa bash'), { timeoutMs: 60_000 })
        contestar = 'ninguna'
        const enVuelo = q(`/session/${sessionID}/message`, post(cuerpo(pedido(2, 'otra vez bash')))).catch(() => null)
        for (let i = 0; i < 60 && !(await J(await q('/permission'))).body?.length; i++) await sleep(250)
        const pendientesAntes = (await J(await q('/permission'))).body?.length ?? 0
        await restart()
        void enVuelo
        const pendientesDespues = (await J(await q('/permission'))).body?.length ?? 0
        const estado = (await J(await q('/session/status'))).body?.[sessionID]?.type ?? 'idle'
        const p3 = await prompt(pedido(3, 'responde'), { timeoutMs: 60_000 })
        const msgs = (await J(await q(`/session/${sessionID}/message`))).body
        return { p1, p3, pendientesAntes, pendientesDespues, estado, msgs }
      }
    })
    const h = r.http
    const tools = h.msgs.flatMap((m) => m.parts.filter((p) => p.type === 'tool').map((p) => ({ cmd: p.state.input?.command, status: p.state.status, out: String(p.state.output ?? p.state.error ?? '') })))
    const trabajo = est.reg.filter((x) => x.tipo === 'trabajo')
    const resumenes = est.reg.filter((x) => x.tipo === 'resumen')
    const tras = trabajo.find((w) => resumenes[0] && w.at > resumenes[0].at && w.pedido === 1)
    const finales3 = trabajo.filter((w) => w.pedido === 3).length
    guardar('permiso', { tools, pendientesAntes: h.pendientesAntes, pendientesDespues: h.pendientesDespues, estadoTrasReinicio: h.estado, resumenes: resumenes.length, llamadas: est.reg.map((x) => `${x.tipo}:${x.pedido ?? ''}:${x.paso ?? ''}`) })
    exige(h.p1 === 200 && h.p3 === 200, 'algún pedido no terminó', { p1: h.p1, p3: h.p3 })
    const ok1 = tools.filter((t) => t.cmd === 'echo PERMISO_OK_$((4500+4501))')
    exige(ok1.length === 1 && ok1[0].status === 'completed' && ok1[0].out.includes('PERMISO_OK_9001'), 'el comando aprobado no se ejecutó exactamente una vez', tools)
    exige(resumenes.length >= 1, 'no hubo compactación tras el contexto lleno')
    exige(tras && textoDe(tras.body).includes('PERMISO_OK_9001'), 'el resultado del comando aprobado no llegó al modelo tras compactar', tras && textoDe(tras.body).slice(-1500))
    exige(h.pendientesAntes === 1, 'no quedó un permiso pendiente antes del reinicio', h.pendientesAntes)
    exige(h.estado === 'idle', 'tras el reinicio la sesión no quedó libre', h.estado)
    exige(!tools.some((t) => t.cmd === 'echo NUNCA_9002' && t.status === 'completed'), 'el comando sin aprobar se ejecutó tras el reinicio', tools)
    exige(finales3 === 1, 'el pedido tras el reinicio no se procesó exactamente una vez', finales3)
    return true
  })

  // ═══ (c) pausa y envío por HTTP ═══════════════════════════════════════════════════════════════════════════════════════
  checkRun('continuidad (c): pausar la compactación → enviar da 409; al soltar el resumen sigue pausada; «enviar» reanuda, termina el resumen y el mensaje nuevo se procesa UNA vez', async () => {
    const est = { reg: [], uso: (body) => (pedidoDe(body) === 1 ? ALTO : 8000) }
    let soltar
    const retenido = new Promise((r) => (soltar = r))
    const r = await motor({
      git: true,
      skipFirst: true,
      modelLimit: LIM,
      ...proveedor(est, (k) => responde(`respuesta ${k}`), () => ({ text: VALIDO(), until: retenido })),
      http: async ({ prompt, q, post, sessionID }) => {
        await prompt(pedido(1, 'primero'))
        const control = (b) => q(`/experimental/session/${sessionID}/compactacion`, post(b)).then(J)
        const segundo = q(`/session/${sessionID}/message`, post(cuerpo(pedido(2, 'segundo')))).then((x) => x.status)
        let e
        for (let i = 0; i < 80; i++) {
          e = (await control({ accion: 'estado' })).body
          if (e?.estado === 'activa' && est.reg.some((x) => x.tipo === 'resumen')) break
          await sleep(100)
        }
        const pausa = (await control({ accion: 'pausar', messageID: e?.messageID })).body
        const conflicto = await q(`/session/${sessionID}/message`, post(cuerpo(pedido(3, 'ATAJO_DURANTE_PAUSA')))).then(J)
        soltar()
        await sleep(1500)
        const sigue = (await control({ accion: 'estado' })).body
        const antesDeEnviar = est.reg.filter((x) => x.tipo === 'trabajo' && x.pedido >= 2).length
        const t0 = Date.now()
        const enviar = (await control({ accion: 'enviar', messageID: e?.messageID })).body
        const msEnviar = Date.now() - t0
        const st2 = await segundo
        const st3 = await prompt(pedido(3, 'MENSAJE_TRAS_PAUSA'))
        const reenviar = (await control({ accion: 'enviar', messageID: e?.messageID })).body
        const msgs = (await J(await q(`/session/${sessionID}/message`))).body
        return { e, pausa, conflicto, sigue, antesDeEnviar, enviar, msEnviar, st2, st3, reenviar, msgs }
      }
    })
    const h = r.http
    const trabajo = est.reg.filter((x) => x.tipo === 'trabajo')
    const con3 = trabajo.filter((w) => textoDe(w.body).includes('MENSAJE_TRAS_PAUSA'))
    const resumenes = est.reg.filter((x) => x.tipo === 'resumen')
    const atajo = JSON.stringify(h.msgs).includes('ATAJO_DURANTE_PAUSA')
    const respuestas = h.msgs.flatMap((m) => m.parts).filter((p) => p.type === 'text' && /^respuesta \d$/.test(p.text)).map((p) => p.text)
    guardar('pausa', { estado: h.e, pausa: h.pausa, conflicto: h.conflicto.status, motivo: h.conflicto.body?.motivo ?? h.conflicto.body?.data?.motivo, sigue: h.sigue, enviar: h.enviar, msEnviar: h.msEnviar, st2: h.st2, st3: h.st3, reenviar: h.reenviar, resumenes: resumenes.length, respuestas, llamadas: est.reg.map((x) => `${x.tipo}:${x.pedido ?? ''}`) })
    exige(h.e?.estado === 'activa' && h.e?.messageID, 'no se vio la compactación activa con su marcador', h.e)
    exige(h.pausa?.estado === 'pausada', 'no se pudo pausar', h.pausa)
    exige(h.conflicto.status === 409 && !atajo, 'enviar durante la pausa no dio 409 o el texto entró al historial', { status: h.conflicto.status, atajo })
    exige(h.sigue?.estado === 'pausada' && h.antesDeEnviar === 0, 'el resumen terminó la pausa por su cuenta o el turno siguió', { sigue: h.sigue, antesDeEnviar: h.antesDeEnviar })
    exige(h.enviar?.estado === 'finalizada', '«enviar» no terminó la compactación', h.enviar)
    exige(h.reenviar?.estado === 'error', 'el mismo marcador se aceptó dos veces', h.reenviar)
    exige(resumenes.length === 1, 'se pidió más de un resumen', resumenes.length)
    exige(con3.length === 1, 'el mensaje enviado tras la pausa no se procesó exactamente una vez', con3.length)
    exige(textoDe(con3[0].body).split('MENSAJE_TRAS_PAUSA').length === 2, 'el mensaje aparece duplicado dentro de la petición')
    return true
  })

  // ═══ (d) cancelación a mitad del resumen ══════════════════════════════════════════════════════════════════════════════
  checkRun('continuidad (d): abortar con el resumen en curso libera la sesión sin dejar un resumen a medias; el pedido siguiente compacta y se responde una vez', async () => {
    const est = { reg: [], uso: (body) => (pedidoDe(body) === 1 ? ALTO : 8000) }
    const r = await motor({
      git: true,
      skipFirst: true,
      modelLimit: LIM,
      ...proveedor(est, (k) => responde(`respuesta ${k}`), (_b, i) => (i === 0 ? { hang: true } : { text: VALIDO() })),
      http: async ({ prompt, q, post, sessionID }) => {
        await prompt(pedido(1, 'primero'))
        const segundo = q(`/session/${sessionID}/message`, post(cuerpo(pedido(2, 'segundo')))).then((x) => x.status).catch((e) => String(e))
        for (let i = 0; i < 80 && !est.reg.some((x) => x.tipo === 'resumen'); i++) await sleep(100)
        const t0 = Date.now()
        const abort = (await q(`/session/${sessionID}/abort`, post({}))).status
        const st2 = await Promise.race([segundo, sleep(15_000).then(() => 'timeout')])
        const msAbort = Date.now() - t0
        let estado
        for (let i = 0; i < 40; i++) {
          estado = (await J(await q('/session/status'))).body?.[sessionID]?.type ?? 'idle'
          if (estado === 'idle') break
          await sleep(100)
        }
        const control = (await J(await q(`/experimental/session/${sessionID}/compactacion`, post({ accion: 'estado' })))).body
        const st3 = await prompt(pedido(3, 'MENSAJE_TRAS_ABORTAR'))
        const msgs = (await J(await q(`/session/${sessionID}/message`))).body
        return { abort, st2, msAbort, estado, control, st3, msgs }
      }
    })
    const h = r.http
    const trabajo = est.reg.filter((x) => x.tipo === 'trabajo')
    const con3 = trabajo.filter((w) => w.pedido === 3)
    const resumenes = h.msgs.filter((m) => m.info.role === 'assistant' && m.info.summary)
    const respuestas = h.msgs.flatMap((m) => m.parts).filter((p) => p.type === 'text' && /^respuesta \d$/.test(p.text)).map((p) => p.text)
    guardar('cancelacion', { abort: h.abort, st2: h.st2, msAbort: h.msAbort, estado: h.estado, control: h.control, st3: h.st3, resumenes: resumenes.map((m) => ({ error: m.info.error?.name, finish: m.info.finish })), respuestas, llamadas: est.reg.map((x) => `${x.tipo}:${x.pedido ?? ''}`) })
    exige(h.abort === 200 && h.st2 !== 'timeout', 'abortar no cortó el turno con el resumen colgado', { abort: h.abort, st2: h.st2 })
    exige(h.estado === 'idle' && h.control?.estado === 'inactiva', 'la sesión o el control de compactación no quedaron libres', { estado: h.estado, control: h.control })
    exige(h.st3 === 200 && con3.length === 1, 'el pedido tras abortar no se respondió exactamente una vez', { st3: h.st3, n: con3.length })
    exige(!respuestas.includes('respuesta 2'), 'el pedido abortado se respondió igualmente', respuestas)
    exige(resumenes.filter((m) => !m.info.error).length === 1, 'se esperaba un único resumen válido (el del pedido siguiente)', resumenes.map((m) => m.info))
    return true
  })

  // ═══ (e) corte de red a mitad del resumen y a mitad de la respuesta ═════════════════════════════════════════════════
  checkRun('continuidad (e): un corte de red a mitad del resumen se recupera con un solo resumen guardado; un corte a mitad de la respuesta posterior no duplica la respuesta', async () => {
    const est = { reg: [], uso: (body) => (pedidoDe(body) === 1 ? ALTO : 8000) }
    let cortesTrabajo = 0
    const plan = (k) => {
      if (k === 2 && cortesTrabajo++ === 0) return { cut: 'respuesta 2 a med' }
      return responde(`respuesta ${k}`)
    }
    const r = await motor({
      git: true,
      skipFirst: true,
      modelLimit: LIM,
      ...proveedor(est, plan, (_b, i) => (i === 0 ? { cut: '## Objective\nmedio resum' } : { text: VALIDO() })),
      http: async ({ prompt, q, sessionID }) => {
        await prompt(pedido(1, 'primero'))
        const t0 = Date.now()
        const st2 = await prompt(pedido(2, 'segundo'), { timeoutMs: 90_000 })
        const ms2 = Date.now() - t0
        const st3 = await prompt(pedido(3, 'tercero'))
        const msgs = (await J(await q(`/session/${sessionID}/message`))).body
        return { st2, ms2, st3, msgs }
      }
    })
    const h = r.http
    const resumenes = h.msgs.filter((m) => m.info.role === 'assistant' && m.info.summary)
    const textos = h.msgs.flatMap((m) => m.parts).filter((p) => p.type === 'text' && /^respuesta/.test(p.text)).map((p) => p.text)
    const errores = h.msgs.filter((m) => m.info.role === 'assistant' && m.info.error).map((m) => ({ summary: !!m.info.summary, error: m.info.error?.name, msg: String(m.info.error?.data?.message ?? '').slice(0, 160) }))
    guardar('corte-red', { st2: h.st2, ms2: h.ms2, st3: h.st3, resumenes: resumenes.map((m) => ({ error: m.info.error?.name, texto: m.parts.filter((p) => p.type === 'text').map((p) => p.text.slice(0, 40)) })), textos, errores, llamadas: est.reg.map((x) => `${x.tipo}:${x.pedido ?? ''}`) })
    exige(h.st2 === 200 && h.st3 === 200, 'algún pedido no terminó', { st2: h.st2, st3: h.st3, errores })
    exige(est.reg.filter((x) => x.tipo === 'resumen').length === 2, 'el resumen cortado no se reintentó exactamente una vez', est.reg.map((x) => x.tipo))
    exige(resumenes.filter((m) => !m.info.error).length === 1 && !resumenes.some((m) => JSON.stringify(m.parts).includes('medio resum')), 'quedó guardado un resumen cortado o más de uno', resumenes.map((m) => m.parts))
    exige(textos.filter((t) => t === 'respuesta 2').length === 1 && !textos.some((t) => t === 'respuesta 2 a med'), 'la respuesta cortada quedó guardada o se duplicó', textos)
    exige(textos.filter((t) => t === 'respuesta 3').length === 1, 'el pedido siguiente no se respondió una vez', textos)
    return true
  })

  // ═══ (f) sesiones concurrentes compactando a la vez ═══════════════════════════════════════════════════════════════════
  checkRun('continuidad (f): tres sesiones compactan a la vez en el mismo proceso; cada una conserva lo suyo, sin mezclar, y cada pedido se responde una vez', async () => {
    const N = 3
    const est = { reg: [], uso: (body) => (pedidoDe(body) === 1 ? ALTO : 8000) }
    const marcaDe = (body) => (textoDe(body).match(/SESION_MARCA_(\d)/) ?? [])[1]
    const r = await motor({
      git: true,
      skipFirst: true,
      modelLimit: LIM,
      ...proveedor(est, (k, _p, body) => responde(`respuesta ${k} de ${marcaDe(body)}`), (body) => ({ text: VALIDO(' ' + (textoDe(body).match(/SESION_MARCA_\d/g) ?? []).join(' ')), delayMs: 1500 })),
      http: async ({ q, post, sessionID }) => {
        const ids = [sessionID]
        for (let i = 1; i < N; i++) ids.push((await J(await q('/session', post({})))).body.id)
        const enviar = (id, k, i) => q(`/session/${id}/message`, post(cuerpo(pedido(k, `SESION_MARCA_${i}`)))).then((x) => x.status)
        const p1 = await Promise.all(ids.map((id, i) => enviar(id, 1, i)))
        const t0 = Date.now()
        const p2 = await Promise.all(ids.map((id, i) => enviar(id, 2, i)))
        const ms = Date.now() - t0
        const msgs = await Promise.all(ids.map(async (id) => (await J(await q(`/session/${id}/message`))).body))
        return { p1, p2, ms, msgs }
      }
    })
    const h = r.http
    const resumenes = est.reg.filter((x) => x.tipo === 'resumen')
    const solapados = resumenes.filter((a) => resumenes.some((b) => b !== a && Math.abs(b.at - a.at) < 1400)).length
    const porSesion = h.msgs.map((msgs, i) => {
      const textos = msgs.flatMap((m) => m.parts).filter((p) => p.type === 'text' && p.text.startsWith('respuesta')).map((p) => p.text)
      const sums = msgs.filter((m) => m.info.role === 'assistant' && m.info.summary && !m.info.error)
      const ajenas = [0, 1, 2].filter((j) => j !== i && JSON.stringify(msgs).includes(`SESION_MARCA_${j}`))
      return { textos, resumenes: sums.length, ajenas }
    })
    const trabajo2 = est.reg.filter((x) => x.tipo === 'trabajo' && x.pedido === 2)
    const mezclas = trabajo2.filter((w) => new Set(textoDe(w.body).match(/SESION_MARCA_\d/g)).size !== 1).length
    guardar('concurrentes', { p1: h.p1, p2: h.p2, msParalelo: h.ms, solapados, porSesion, mezclas, llamadas: est.reg.map((x) => x.tipo) })
    exige(h.p1.every((s) => s === 200) && h.p2.every((s) => s === 200), 'algún pedido no terminó', h)
    exige(resumenes.length === N && solapados >= 2, 'los resúmenes no corrieron a la vez', { n: resumenes.length, solapados })
    exige(mezclas === 0, 'una petición mezcló datos de otra sesión', mezclas)
    for (const [i, s] of porSesion.entries()) {
      exige(s.resumenes === 1 && s.ajenas.length === 0, `la sesión ${i} tiene resúmenes ≠ 1 o datos ajenos`, s)
      exige(s.textos.length === 2 && s.textos[1] === `respuesta 2 de ${i}`, `la sesión ${i} no respondió cada pedido una vez`, s.textos)
    }
    return true
  })

  // ═══ (i) cuota agotada justo en la petición de resumen (visto con hy4-flash-free real) ════════════════════════════════
  checkRun('continuidad (i): si el resumen recibe 429 de cuota gratuita, el error dice que es la cuota (no «resumen vacío»), la conversación queda intacta y el pedido siguiente compacta y responde una vez', async () => {
    const est = { reg: [], uso: (body) => (pedidoDe(body) === 1 ? ALTO : 8000) }
    const cuota = { status: 429, rawBody: { type: 'error', error: { type: 'FreeUsageLimitError', message: 'Free usage limit reached. Subscribe to keep going.' } } }
    const r = await motor({
      git: true,
      skipFirst: true,
      modelLimit: LIM,
      ...proveedor(est, (k) => responde(`respuesta ${k}`), (_b, i) => (i === 0 ? cuota : { text: VALIDO() })),
      http: async ({ prompt, q, sessionID }) => {
        await prompt(pedido(1, 'primero'))
        const st2 = await prompt(pedido(2, 'segundo'), { timeoutMs: 60_000 })
        const tras2 = (await J(await q(`/session/${sessionID}/message`))).body
        const st3 = await prompt(pedido(3, 'tercero'), { timeoutMs: 60_000 })
        const msgs = (await J(await q(`/session/${sessionID}/message`))).body
        return { st2, st3, tras2, msgs }
      }
    })
    const h = r.http
    const errores = h.tras2.filter((m) => m.info.role === 'assistant' && m.info.error).map((m) => ({ resumen: !!m.info.summary, nombre: m.info.error?.name, mensaje: String(m.info.error?.data?.message ?? '').slice(0, 200) }))
    const textos = h.msgs.flatMap((m) => m.parts).filter((p) => p.type === 'text' && /^respuesta \d$/.test(p.text)).map((p) => p.text)
    const resumenes = est.reg.filter((x) => x.tipo === 'resumen').length
    guardar('cuota-en-resumen', { st2: h.st2, st3: h.st3, errores, textos, resumenes, llamadas: est.reg.map((x) => `${x.tipo}:${x.pedido ?? ''}`) })
    exige(h.st2 === 200 && h.st3 === 200, 'algún pedido quedó colgado', { st2: h.st2, st3: h.st3 })
    exige(errores.length >= 1 && errores.every((e) => !/vac[ií]o/i.test(e.mensaje)) && errores.some((e) => /cuota|FreeUsage|free usage|limit/i.test(e.nombre + ' ' + e.mensaje)), 'el error de cuota del resumen se informa como otra cosa', errores)
    exige(textos.filter((t) => t === 'respuesta 3').length === 1, 'el pedido siguiente no se respondió una vez', textos)
    return true
  })

  // ═══ (h) contexto irreducible: el resumen no basta y el modelo repite la misma acción ═════════════════════════════════
  checkRun('continuidad (h): si tras cada resumen el modelo repite la misma herramienta y el contexto vuelve a llenarse, el motor se detiene con un aviso (sin bucle de resúmenes)', async () => {
    const est = { reg: [], uso: () => ALTO }
    let fin = null
    const r = await motor({
      git: true,
      skipFirst: true,
      modelLimit: LIM,
      inline: { permission: { bash: 'allow' } },
      ...proveedor(est, () => ({ name: 'bash', args: { command: 'echo MISMA_ACCION_7001', description: 'repetir' } }), () => ({ text: VALIDO() })),
      http: async ({ prompt, q, post, sessionID }) => {
        const t0 = Date.now()
        const st = await prompt(pedido(1, 'haz algo'), { timeoutMs: 30_000 })
        fin = Date.now() - t0
        if (st === 'timeout') await q(`/session/${sessionID}/abort`, post({}))
        await sleep(500)
        const msgs = (await J(await q(`/session/${sessionID}/message`))).body
        return { st, msgs }
      }
    })
    const resumenes = est.reg.filter((x) => x.tipo === 'resumen').length
    const trabajo = est.reg.filter((x) => x.tipo === 'trabajo').length
    const ejecuciones = r.http.msgs.flatMap((m) => m.parts).filter((p) => p.type === 'tool' && p.state.input?.command === 'echo MISMA_ACCION_7001').length
    const errores = r.http.msgs.filter((m) => m.info.role === 'assistant' && m.info.error).map((m) => String(m.info.error?.data?.message ?? m.info.error?.name).slice(0, 120))
    guardar('bucle', { estado: r.http.st, ms: fin, resumenes, trabajo, ejecuciones, errores })
    exige(r.http.st === 200, `el turno no terminó en 30 s: ${resumenes} resúmenes y ${ejecuciones} ejecuciones repetidas`, { resumenes, trabajo, ejecuciones })
    exige(resumenes <= 1 && ejecuciones <= 2, 'se repitieron resúmenes o herramientas', { resumenes, ejecuciones })
    exige(errores.some((e) => e.includes('no avanza')), 'no se avisó por qué se detuvo', errores)
    return true
  })

  // ═══ (g) eficiencia y memoria con un historial largo ═════════════════════════════════════════════════════════════════
  checkRun('continuidad (g): historial largo (N pedidos con salidas de ~17 KB): llamadas por pedido, tamaño de las peticiones, tiempo de compactación y memoria del proceso', async () => {
    const N = Number(process.env.PROBE_CONTINUIDAD_TURNOS ?? 40)
    const est = { reg: [], uso: () => 0 }
    // El proveedor informa el tamaño real aproximado; la compactación se dispara por tamaño, como con un modelo real.
    est.uso = (body) => tokensAprox(body) + 6000
    const plan = (k, _paso, body) => {
      // Tras compactar, la indicación de continuar también lleva rol user. El proveedor de prueba
      // debe buscar la salida de la herramienta desde el último pedido real, incluso antes del aviso.
      const mensajes = body.messages ?? []
      const inicio = mensajes.findLastIndex((m) => m.role === 'user' && str(m.content)?.includes(pedido(k, 'sigue')))
      exige(inicio >= 0, 'la petición perdió la marca del pedido', k)
      if (mensajes.slice(inicio + 1).some((m) => m.role === 'tool')) return responde(`ok ${k}`)
      return { name: 'bash', args: { command: `seq -f 'linea %g de la salida ${k}' 1 700; echo FIN_${k}`, description: 'salida grande' } }
    }
    const memoria = []
    const r = await motor({
      git: true,
      skipFirst: true,
      modelLimit: { context: 48_000, output: 8_000 },
      inline: { permission: { bash: 'allow' } },
      ...proveedor(est, plan, () => ({ text: VALIDO() })),
      http: async ({ prompt, pid, q, sessionID }) => {
        const turnos = []
        for (let k = 1; k <= N; k++) {
          const t0 = Date.now()
          turnos.push({ k, status: await prompt(pedido(k % 100, 'sigue')), ms: Date.now() - t0 })
          if (k === 1 || k % 10 === 0) memoria.push({ k, rssKiB: rssKiB(pid()) })
        }
        const msgs = (await J(await q(`/session/${sessionID}/message`))).body
        return { turnos, msgs }
      }
    })
    const h = r.http
    const trabajo = est.reg.filter((x) => x.tipo === 'trabajo')
    const resumenes = est.reg.filter((x) => x.tipo === 'resumen')
    const llamadasPorPedido = trabajo.length / N
    const ms = h.turnos.map((t) => t.ms).sort((a, b) => a - b)
    const durCompact = resumenes.map((s) => (trabajo.find((w) => w.at >= s.at)?.at ?? s.at) - s.at)
    const finales = h.msgs.flatMap((m) => m.parts).filter((p) => p.type === 'text' && /^ok \d+$/.test(p.text)).length
    const m = {
      pedidos: N,
      llamadasTrabajo: trabajo.length,
      llamadasResumen: resumenes.length,
      llamadasPorPedido,
      maxTokensPeticion: Math.max(...trabajo.map((w) => w.tokens)),
      tokensResumenMedio: Math.round(resumenes.reduce((a, s) => a + s.tokens, 0) / Math.max(1, resumenes.length)),
      msCompactacion: durCompact,
      msPedidoP50: ms[Math.floor(ms.length / 2)],
      msPedidoMax: ms.at(-1),
      memoria,
      finales
    }
    guardar('historial-largo', m)
    exige(h.turnos.every((t) => t.status === 200), 'algún pedido no terminó', h.turnos.filter((t) => t.status !== 200))
    exige(finales === N, 'respuestas finales ≠ pedidos (duplicadas o perdidas)', { finales, N })
    exige(resumenes.length >= 2, 'el historial largo no compactó', resumenes.length)
    exige(m.maxTokensPeticion < 48_000, 'una petición superó la ventana del modelo', m.maxTokensPeticion)
    exige(llamadasPorPedido <= 2.05, 'más llamadas de trabajo por pedido que las del guion (2)', llamadasPorPedido)
    return true
  })
}

/** Para leer `PROBE_CONTINUIDAD_SALIDA` desde otra herramienta. */
export const leerMedidas = (archivo) => JSON.parse(readFileSync(archivo, 'utf8'))

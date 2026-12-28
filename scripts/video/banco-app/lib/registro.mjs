/**
 * Lógica pura del arnés de ensayos desde la app real (sin disco, red ni Electron): convierte lo que el motor guarda de una
 * conversación (`GET /session/:id/message`) en los mismos eventos de `actividad.jsonl` que escribe el banco
 * (`scripts/video/banco/entrada.ts`), para que `clasificar.mjs`, `evaluate-run.mjs` y `resumen.mjs` sirvan sin cambios.
 *
 * Diferencia de fondo con el banco: aquí el pedido lo escribe el arnés en el compositor de la app y es la APP la que habla con
 * el motor. Si la app manda su recordatorio automático de video, aparece como un segundo mensaje de usuario marcado
 * (`metadata.lazunox = 'video-turn-reminder'`); no es un mensaje de la persona y se registra aparte (evento `recordatorio`).
 */

// Mismos valores que `src/shared/video-intent.ts` (VIDEO_REMINDER_KEY / VIDEO_REMINDER_HEAD). Una prueba compara ambos archivos.
export const RECORDATORIO_CLAVE = 'video-turn-reminder'
export const RECORDATORIO_CABECERA = '[Recordatorio automático de Lazunox, no lo escribió la persona]'

// Los mismos patrones que usa el banco para cortar por cuota (entrada.ts) y que lee clasificar.mjs.
export const CUOTA = /quota|usage (?:limit|exceeded)|rate.?limit|429|budget|free ?tier|too many/i

const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null)

/** Igual que `videoReminderOf` de la app: primer texto no sintético marcado como recordatorio. */
export function esRecordatorio(parts = []) {
  const first = parts.find((p) => p?.type === 'text' && p.synthetic !== true && typeof p.text === 'string' && p.text.length > 0)
  if (!first) return false
  return obj(first.metadata)?.lazunox === RECORDATORIO_CLAVE || first.text.startsWith(RECORDATORIO_CABECERA)
}

/** Separa los mensajes de usuario en los que escribió la persona y los recordatorios automáticos de la app. */
export function mensajesDeUsuario(msgs = []) {
  const humanos = []
  const recordatorios = []
  for (const m of msgs) {
    if (m?.info?.role !== 'user') continue
    const parts = m.parts ?? []
    if (esRecordatorio(parts)) {
      recordatorios.push({ id: m.info.id, creado: m.info.time?.created ?? null })
      continue
    }
    const textos = parts.filter((p) => p?.type === 'text' && !p.synthetic && typeof p.text === 'string')
    if (!textos.length) continue
    humanos.push({
      id: m.info.id,
      texto: textos.map((p) => p.text).join(''),
      soloGratis: textos.some((p) => obj(p.metadata)?.lazunox_free_only === true)
    })
  }
  return { humanos, recordatorios }
}

/** Valor del evento `turno` (mismo formato que `logTurn` del banco). */
export function turnoDe(msg) {
  const i = msg.info
  return {
    provider: i.providerID,
    model: i.modelID,
    tokens: i.tokens,
    cost: i.cost,
    finish: i.finish,
    tiempoMs: i.time?.completed && i.time?.created ? i.time.completed - i.time.created : undefined,
    error: i.error?.data?.message,
    status: i.error?.data?.statusCode,
    retryAfter: i.error?.data?.responseHeaders?.['retry-after'],
    reason: i.error?.data?.action?.reason,
    respaldo: cambioDeModelo(msg)
  }
}

/** Por qué respondió otro modelo que el pedido (`cuota`, `sobrecarga` o `sin-respuesta`), según la nota que deja el motor. */
function cambioDeModelo(msg) {
  for (const p of msg.parts ?? []) {
    const r = obj(obj(p.metadata)?.lazunox_respaldo)
    if (r) return { de: r.de, a: r.a, motivo: r.motivo }
  }
}

/** El texto de una salida de herramienta como JSON si lo es (primer `{` … último `}`), si no el texto tal cual. */
export function resultadoHerramienta(state) {
  const raw = state?.status === 'error' ? state.error : state?.output
  if (typeof raw !== 'string') return raw ?? null
  const a = raw.indexOf('{')
  const b = raw.lastIndexOf('}')
  if (a >= 0 && b > a) {
    try {
      JSON.parse(raw.slice(a, b + 1))
      return raw.slice(a, b + 1)
    } catch {
      /* no era JSON */
    }
  }
  return raw
}

/**
 * Operaciones de video archivadas como las deja el banco (`<ms>-cuadros.json`, `<ms>-render.json` con `{args, result}`), sacadas de las
 * partes de herramienta del motor. Solo llamadas terminadas (completada o error) que llegaron a ejecutarse.
 */
export function operacionesVideo(msgs = [], t0 = 0) {
  const ops = []
  const vistos = new Set()
  for (const m of msgs) {
    if (m?.info?.role !== 'assistant') continue
    for (const p of m.parts ?? []) {
      if (p?.type !== 'tool' || !['video_cuadros', 'video_render'].includes(p.tool)) continue
      const st = p.state ?? {}
      if (!['completed', 'error'].includes(st.status)) continue
      if (st.status === 'error' && /^La llamada a video_\w+ NO se ejecutó/.test(String(st.error ?? ''))) continue
      const key = p.id || p.callID
      if (vistos.has(key)) continue
      vistos.add(key)
      const inicio = Number(st.time?.start) || Number(st.time?.end) || 0
      ops.push({ ms: Math.max(0, inicio - t0), nombre: p.tool === 'video_cuadros' ? 'cuadros' : 'render', args: st.input ?? {}, result: resultadoHerramienta(st) })
    }
  }
  ops.sort((a, b) => a.ms - b.ms)
  // Nombres únicos aunque dos operaciones empiecen en el mismo milisegundo.
  const usados = new Set()
  for (const o of ops) {
    while (usados.has(o.ms)) o.ms++
    usados.add(o.ms)
    o.archivo = `${o.ms}-${o.nombre}.json`
  }
  return ops
}

/**
 * Observa la conversación sondeo a sondeo y emite los eventos del banco: `tool` (cada cambio de estado de una llamada),
 * `avance` (cambia el número de pasos del modelo), `recordatorio` (la app mandó su recordatorio automático) y `reintento-motor`.
 */
export class Observador {
  constructor(log) {
    this.log = log
    this.estados = new Map()
    this.pasos = 0
    this.recordatorios = 0
    this.maxIntento = 0
  }

  actualizar(msgs = [], estado = { type: 'idle' }) {
    const respuestas = msgs.filter((m) => m?.info?.role === 'assistant')
    for (const m of respuestas)
      for (const p of m.parts ?? []) {
        if (p?.type !== 'tool' || !p.state?.status) continue
        const key = p.id || p.callID
        if (this.estados.get(key) === p.state.status) continue
        this.estados.set(key, p.state.status)
        const { status, input, output, error } = p.state
        this.log('tool', { tool: p.tool, id: key, status, input, output, error })
      }
    const { recordatorios } = mensajesDeUsuario(msgs)
    for (const r of recordatorios.slice(this.recordatorios)) {
      const i = msgs.findIndex((m) => m?.info?.id === r.id)
      this.log('recordatorio', { id: r.id, enviadoPor: 'app', pasosAntes: msgs.slice(0, i).filter((m) => m?.info?.role === 'assistant').length })
    }
    this.recordatorios = recordatorios.length
    if (estado?.type === 'retry') {
      const intento = Number(estado.attempt ?? 0)
      if (intento > this.maxIntento) {
        this.maxIntento = intento
        this.log('reintento-motor', { intento, mensaje: String(estado.message ?? '').slice(0, 200) })
      }
    }
    if (respuestas.length !== this.pasos) {
      this.pasos = respuestas.length
      this.log('avance', { steps: this.pasos, status: estado?.type ?? 'idle', modelo: respuestas.at(-1)?.info?.modelID, anterior: respuestas.at(-2)?.info?.finish })
    }
    return { pasos: this.pasos, ultimo: respuestas.at(-1) ?? null, recordatorios: this.recordatorios }
  }
}

/**
 * Decide si la conversación terminó desde el punto de vista de la persona: el motor está en reposo, el último paso del modelo está
 * completo (o con error) y no llegó nada nuevo durante `quietoMs` (la app espera ~1,5 s y comprueba antes de mandar su recordatorio:
 * si lo manda, la conversación sigue). Devuelve 'seguir' | 'terminado'.
 */
export function decidirCierre({ estado, ultimo, ultimoCambioMs, ahoraMs, quietoMs = 25000 }) {
  if (!ultimo) return 'seguir'
  const enReposo = (estado?.type ?? 'idle') === 'idle'
  const cerrado = !!ultimo.info?.error || !!ultimo.info?.time?.completed
  if (!enReposo || !cerrado) return 'seguir'
  return ahoraMs - ultimoCambioMs >= quietoMs ? 'terminado' : 'seguir'
}

/**
 * Cuota agotada según el estado de reintento del motor. Un rechazo por cuota no basta: el motor puede pasar solo a otro modelo gratuito, y
 * eso es lo que vería la persona. Solo se corta si la espera por cuota lleva `CUOTA_ESPERA_MS` seguidos sin que ningún modelo avance.
 * Un modelo caído nunca corta el ensayo. `esperaMs`: tiempo continuo en ese estado (lo mide el bucle del arnés).
 */
export const CUOTA_ESPERA_MS = 120_000
export const enEsperaDeCuota = (estado) => estado?.type === 'retry' && CUOTA.test(String(estado.message ?? ''))
export function bloqueoPorReintento(estado, esperaMs = 0) {
  if (!enEsperaDeCuota(estado) || esperaMs < CUOTA_ESPERA_MS) return null
  return { tipo: 'cuota', detalle: String(estado.message).slice(0, 180) }
}

/** «Free usage exceeded» (o equivalente) en cualquier turno: la cuota gratuita compartida se agotó; no hay que lanzar más ensayos. */
export function cuotaAgotada(lineas = []) {
  return lineas.some(
    (l) =>
      (l.event === 'cuota') ||
      (l.event === 'turno' && (l.value?.status === 429 || /free usage exceeded/i.test(String(l.value?.error ?? '')))) ||
      (l.event === 'reintento-motor' && /free usage exceeded/i.test(String(l.value?.mensaje ?? '')))
  )
}

/** Qué se reprodujo de verdad en cada modo (se escribe en resultado.json). */
export function fidelidadModo(modo, { motorFalso = false, aislamiento = null } = {}) {
  const base = motorFalso ? 'app-real-con-motor-falso' : 'app-real'
  if (modo === 'tasks') return `${base}:overdrive-${aislamiento ?? 'desconocido'}`
  return `${base}:${modo}`
}

/**
 * Resumen de `actividad.jsonl` y clasificación de un ensayo. Funciones puras (sin disco ni red): se prueban con registros reales.
 * Clasificaciones: «automático completo», «bloqueado por cuota/disponibilidad», «sin respuesta del proveedor»,
 * «falla de generación», «falla de render» y «falla del banco» (infraestructura de la prueba: no cuenta como muestra del modelo ni del producto).
 * «sin respuesta del proveedor»: el proveedor no dio ninguna operación del modelo (guardas de 100 s / cuatro minutos). No hay muestra
 * del modelo, pero la persona se queda sin video: cuenta en la tasa estricta y se excluye de la tasa «con respuesta del modelo».
 */
const QUOTA = /quota|usage (?:limit|exceeded)|rate.?limit|too many requests|\b429\b|free ?tier|budget|insufficient|credit/i
const AVAILABILITY = /overloaded|unavailable|\b50[234]\b|timeout|timed out|econn|fetch failed|network|no respondi|proveedor no disponible|temporarily|capacity/i
// Fallas de la infraestructura de render (no de la composición): ver render-errors.ts (fallo_render, tiempo_agotado, sin_espacio).
// Textos de las guardas de «sin respuesta» (ensayos antiguos no tenían el evento «sin-respuesta»).
const SIN_RESPUESTA = /Proveedor sin operaciones tras cuatro minutos|El proveedor no respondi[oó] en 100 s/i
const RENDER_INFRA = /Fall[oó] el render de video|Se agot[oó] el tiempo del render|Falta espacio en disco|fallo_render|tiempo_agotado|sin_espacio/i

export function resumenActividad(texto) {
  const lines = texto
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l)
      } catch {
        return null
      }
    })
    .filter(Boolean)
  const ev = (name) => lines.filter((l) => l.event === name).map((l) => l.value)
  const turnos = ev('turno')
  const finalPorId = new Map()
  for (const t of ev('tool')) finalPorId.set(t.id, t) // el último estado de cada llamada
  const herramientas = {}
  const render = []
  const cuadros = []
  for (const t of finalPorId.values()) {
    herramientas[t.tool] = (herramientas[t.tool] ?? 0) + 1
    if (t.tool === 'video_render') render.push(t)
    if (t.tool === 'video_cuadros') cuadros.push(t)
  }
  const errores = []
  for (const t of finalPorId.values()) if (t.status === 'error') errores.push({ herramienta: t.tool, error: String(t.error ?? '').slice(0, 240) })
  for (const t of turnos) if (t.error) errores.push({ turno: true, estado: t.status, error: String(t.error).slice(0, 240) })
  for (const e of ev('error')) errores.push({ banco: true, error: String(e).slice(0, 240) })
  const modelos = [...new Set(turnos.map((t) => t.provider + '/' + t.model))]
  const costes = turnos.map((t) => t.cost)
  return {
    turnos: turnos.length,
    // Pasos del modelo vistos por el sondeo (evento «avance»): en ensayos cortados antes de registrar los turnos, turnos=0 pero hubo pasos.
    pasosObservados: Math.max(0, ...ev('avance').map((a) => Number(a?.steps) || 0)),
    sinRespuesta: ev('sin-respuesta'),
    modelos,
    coste: costes.length && costes.every((c) => Number.isFinite(c)) ? Number(costes.reduce((a, b) => a + b, 0).toPrecision(12)) : null,
    herramientas,
    errores,
    reintentosMotor: ev('reintento-motor').length,
    vistasPrevias: cuadros.length,
    exportaciones: render.length,
    renders: render,
    cuadros,
    turnosConError: turnos.filter((t) => t.error),
    cuota: ev('cuota'),
    bloqueos: ev('bloqueo'),
    errorBanco: ev('error'),
    fin: ev('fin').at(-1) ?? null,
    pedidoEnviado: ev('pedido-enviado').length > 0,
    mp4: ev('mp4'),
    permisos: { aprobados: ev('permiso').filter((p) => p.respuesta === 'once').length, rechazados: ev('permiso').filter((p) => p.respuesta === 'reject').length }
  }
}

function textoRender(t) {
  return String(t.error ?? '') + ' ' + String(t.output ?? '')
}

/** @returns {{clasificacion: string, detalle: string}} */
export function clasificar({ codigo, act, evaluacion, errorEval, cierre }) {
  // 0) Congelamiento no explicado por la suspensión: el equipo se detuvo y el ensayo no es muestra del modelo ni del producto.
  if (cierre?.congelado)
    return {
      clasificacion: 'falla del banco',
      detalle: `El reloj de pared pasó ${cierre.paredSeg} s para un plazo de ${cierre.plazoSeg} s: el equipo estuvo congelado o suspendido`
    }
  if (!act) return { clasificacion: 'falla del banco', detalle: 'Sin actividad registrada (el banco no llegó a iniciar). ' + (errorEval ?? '') }
  // 1) Cuota o disponibilidad del proveedor: siempre antes que cualquier juicio sobre el modelo.
  if (act.cuota.length) return { clasificacion: 'bloqueado por cuota/disponibilidad', detalle: 'Cuota o límite de velocidad: ' + (act.cuota[0].reason ?? '') }
  const bloqueo = act.bloqueos.at(-1)
  if (bloqueo && SIN_RESPUESTA.test(bloqueo.detalle ?? '')) return { clasificacion: 'sin respuesta del proveedor', detalle: String(bloqueo.detalle) }
  if (bloqueo) return { clasificacion: 'bloqueado por cuota/disponibilidad', detalle: `${bloqueo.tipo}: ${bloqueo.detalle}` }
  const turnoCuota = act.turnosConError.find((t) => t.status === 429 || QUOTA.test(t.error ?? '') || t.retryAfter)
  if (turnoCuota) return { clasificacion: 'bloqueado por cuota/disponibilidad', detalle: 'Cuota: ' + String(turnoCuota.error).slice(0, 160) }
  const turnoDisp = act.turnosConError.find((t) => [500, 502, 503, 504, 529].includes(t.status) || AVAILABILITY.test(t.error ?? ''))
  if (turnoDisp) return { clasificacion: 'bloqueado por cuota/disponibilidad', detalle: 'Disponibilidad: ' + String(turnoDisp.error).slice(0, 160) }
  // 2) Éxito acreditado: entrega autónoma y comprobaciones técnicas.
  if (evaluacion?.entregaAutonoma && evaluacion.tecnica?.cumple && codigo === 0)
    return { clasificacion: 'automático completo', detalle: 'Entrega autónoma y verificación técnica superadas (la calidad visual requiere revisión humana del video).' }
  if (act.sinRespuesta.length || act.errorBanco.some((e) => SIN_RESPUESTA.test(String(e))))
    return { clasificacion: 'sin respuesta del proveedor', detalle: 'El proveedor no dio ninguna operación del modelo antes de la guarda (' + (act.sinRespuesta[0]?.guarda ?? 'ver error') + ')' }
  // 2b) El equipo se suspendió y eso agotó el plazo: no es muestra del modelo ni del producto.
  if (cierre?.suspensionSeg > 60 && (cierre.causa === 'tiempo-agotado' || codigo === 124))
    return { clasificacion: 'falla del banco', detalle: `El equipo estuvo suspendido ${cierre.suspensionSeg} s y se agotó el plazo (${cierre.plazoSeg} s)` }
  // 3) Infraestructura de la prueba (no es muestra del modelo): arranque, perfil, huella, piezas, MCP.
  if (!act.pedidoEnviado) return { clasificacion: 'falla del banco', detalle: 'El pedido no llegó a enviarse: ' + (act.errorBanco[0] ?? 'sin detalle') }
  // 4) Render: la exportación se pidió y falló por la infraestructura, o el MP4 existe pero no pasa ffprobe.
  const infra = act.renders.find((t) => RENDER_INFRA.test(textoRender(t)))
  if (infra) return { clasificacion: 'falla de render', detalle: 'El renderizador falló: ' + textoRender(infra).slice(0, 200) }
  if (evaluacion?.mp4 && evaluacion.tecnica && !evaluacion.tecnica.cumple)
    return { clasificacion: 'falla de render', detalle: 'MP4 generado que no cumple ffprobe: ' + evaluacion.tecnica.fallos.join('; ') }
  if (act.renders.some((t) => t.status === 'completed') && !act.mp4.length)
    return { clasificacion: 'falla de render', detalle: 'video_render informó éxito pero no apareció un MP4 válido en la carpeta' }
  // 5) Todo lo demás es del modelo: no actuó, composiciones rechazadas por avisos, sin vista previa, tope de pasos o de tiempo.
  const motivos = []
  if (!act.vistasPrevias) motivos.push('sin vista previa (video_cuadros)')
  else if (!act.exportaciones) motivos.push('nunca llegó a exportar')
  if (act.exportaciones && !act.mp4.length) motivos.push('exportaciones rechazadas por avisos o composición inválida: ' + textoRender(act.renders.at(-1)).slice(0, 160))
  if (act.errorBanco.length) motivos.push(String(act.errorBanco.at(-1)).slice(0, 120))
  if (evaluacion?.fallosEntrega?.length) motivos.push(...evaluacion.fallosEntrega)
  if (cierre?.causa === 'tiempo-agotado') motivos.unshift('cerrado por el supervisor al vencer el plazo de ' + cierre.plazoSeg + ' s')
  return { clasificacion: 'falla de generación', detalle: motivos.join(' | ') || 'Sin MP4 y sin causa de infraestructura' }
}

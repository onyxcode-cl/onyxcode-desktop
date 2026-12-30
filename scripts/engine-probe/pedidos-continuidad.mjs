import assert from 'node:assert/strict'

// Los turnos del guion son crecientes. El ancho de dos cifras es un mínimo, no un límite.
export const pedido = (k, texto = '') => `PEDIDO_${String(k).padStart(2, '0')}_ ${texto}`.trim()

export function numeroDePedido(texto) {
  let mayor = 0
  for (const marca of texto.matchAll(/PEDIDO_(\d{2,})_/g)) {
    const k = Number(marca[1])
    assert.ok(Number.isSafeInteger(k), 'identificador de pedido fuera de rango')
    mayor = Math.max(mayor, k)
  }
  return mayor
}

// El total por sí solo ocultaba herramientas omitidas, pedidos repetidos y respuestas asignadas a otro turno.
export function comprobarHistorial(n, trabajo, mensajes) {
  const pedidos = Array.from({ length: n }, (_, i) => i + 1)
  const partes = mensajes.flatMap((m) => m.parts)
  const respuestas = partes.filter((p) => p.type === 'text' && /^ok \d+$/.test(p.text)).map((p) => p.text)
  const herramientas = partes.filter((p) => p.type === 'tool' && p.tool === 'bash')
  const comandos = herramientas.map((p) => {
    assert.equal(p.state.status, 'completed', 'herramienta sin terminar en el historial largo')
    return Number(/echo FIN_(\d+)$/.exec(p.state.input.command)?.[1])
  })
  assert.deepEqual(
    respuestas,
    pedidos.map((k) => `ok ${k}`),
    'respuestas finales omitidas, desordenadas o duplicadas'
  )
  assert.deepEqual(comandos, pedidos, 'comandos omitidos, desordenados o duplicados')
  assert.deepEqual(
    trabajo.map((w) => w.pedido),
    pedidos.flatMap((k) => [k, k]),
    'se requieren dos llamadas de trabajo por pedido'
  )
}

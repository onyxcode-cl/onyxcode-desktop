import { test } from 'node:test'
import assert from 'node:assert/strict'
import { comprobarHistorial, numeroDePedido, pedido } from './engine-probe/pedidos-continuidad.mjs'

test('El pedido más reciente no se confunde con citas anteriores al pasar de 99 y 999', () => {
  assert.equal(pedido(7, 'sigue'), 'PEDIDO_07_ sigue')
  assert.equal(pedido(100, 'sigue'), 'PEDIDO_100_ sigue')
  for (const n of [1, 10, 99, 100, 101, 120, 1000]) {
    assert.equal(numeroDePedido(pedido(n - 1) + pedido(n) + pedido(1)), n)
  }
  assert.equal(numeroDePedido('sin marca'), 0)
  assert.throws(() => numeroDePedido('PEDIDO_9007199254740992_'))
})

function escenario() {
  const ks = Array.from({ length: 120 }, (_, i) => i + 1)
  const trabajo = ks.flatMap((k) => [{ pedido: k }, { pedido: k }])
  const mensajes = ks.map((k) => ({
    parts: [
      { type: 'tool', tool: 'bash', state: { status: 'completed', input: { command: 'seq 1 700; echo FIN_' + k } } },
      { type: 'text', text: 'ok ' + k }
    ]
  }))
  return { trabajo, mensajes }
}

test('La carga de 120 turnos exige 120 comandos y respuestas y 240 llamadas de trabajo', () => {
  const { trabajo, mensajes } = escenario()
  comprobarHistorial(120, trabajo, mensajes)
})

const fallos = [
  [
    'el proveedor sigue respondiendo al turno 99',
    (t) => {
      t[198].pedido = 99
    }
  ],
  ['faltan 21 llamadas desde el turno 100', (t) => t.splice(198, 21)],
  [
    'un comando faltante se sustituye por un duplicado',
    (_, m) => {
      m[100].parts[0] = m[99].parts[0]
    }
  ],
  [
    'falló un comando sin afectar el total de respuestas',
    (_, m) => {
      m[99].parts[0].state.status = 'error'
    }
  ],
  ['faltó la ejecución del comando', (_, m) => m[99].parts.shift()],
  [
    'se repite una respuesta sin cambiar el total',
    (_, m) => {
      m[100].parts[1].text = 'ok 100'
    }
  ],
  ['aparece el mismo número de respuestas en otro orden', (_, m) => m.reverse()]
]
for (const [nombre, cambiar] of fallos) {
  test('Se rechaza la serie si ' + nombre, () => {
    const { trabajo, mensajes } = escenario()
    cambiar(trabajo, mensajes)
    assert.throws(() => comprobarHistorial(120, trabajo, mensajes))
  })
}

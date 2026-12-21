import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { leerEnsayos, markdown, modeloRespondio, resumir } from './resumen.mjs'

const R = (o) => ({ pedidoId: 'p', modo: 'chat', modelo: 'opencode/a', esperado: { segundos: 10, tamano: '1080x1080' }, turnosIA: 3, duracionEnsayoSeg: 5, llamadasHerramientas: {}, tecnica: null, clasificacion: 'falla de generación', ...o })

describe('resumen', () => {
  it('las tres tasas: estricta sobre todos, sobre respuesta del modelo, por modelo y por modo', () => {
    const e = [
      { ensayo: 'x-1', r: R({ clasificacion: 'automático completo', tecnica: { dimensiones: '1080x1080', segundos: 10, cumple: true } }) },
      { ensayo: 'x-2', r: R({ clasificacion: 'falla de generación' }) },
      { ensayo: 'x-3', r: R({ clasificacion: 'sin respuesta del proveedor', turnosIA: 0 }) },
      { ensayo: 'x-4', r: R({ clasificacion: 'bloqueado por cuota/disponibilidad', turnosIA: 0, modelo: 'opencode/b', modo: 'code' }) },
      { ensayo: 'x-5', r: R({ clasificacion: 'automático completo', modelo: 'opencode/b', modo: 'code' }) }
    ]
    const { tasas } = resumir(e)
    assert.deepEqual([tasas.total.estricta.n, tasas.total.estricta.d], [2, 5])
    assert.deepEqual([tasas.total.sobreRespuesta.n, tasas.total.sobreRespuesta.d], [2, 3]) // x-3 y x-4 excluidos por clasificación; quedan x-1, x-2 y x-5
    const b = tasas.porModelo.find((g) => g.modelo === 'opencode/b')
    assert.deepEqual([b.estricta.n, b.estricta.d, b.sobreRespuesta.d], [1, 2, 1])
    assert.equal(tasas.porModo.find((g) => g.modo === 'code').ensayos, 2)
  })
  it('un bloqueo por cuota con turnos (1 o 8) no cuenta como respuesta del modelo en (b); (a) no cambia', () => {
    const e = [
      { ensayo: 'a', r: R({ clasificacion: 'automático completo' }) },
      { ensayo: 'b', r: R({ clasificacion: 'bloqueado por cuota/disponibilidad', turnosIA: 1 }) },
      { ensayo: 'c', r: R({ clasificacion: 'bloqueado por cuota/disponibilidad', turnosIA: 8, llamadasHerramientas: { read: 3 } }) },
      { ensayo: 'd', r: R({ clasificacion: 'falla del banco', turnosIA: 2 }) },
      { ensayo: 'e', r: R({ clasificacion: 'sin respuesta del proveedor', turnosIA: 1 }) },
      { ensayo: 'f', r: R({ clasificacion: 'falla de generación', turnosIA: 4 }) }
    ]
    const res = resumir(e)
    assert.deepEqual([res.tasas.total.estricta.n, res.tasas.total.estricta.d], [1, 6])
    assert.deepEqual([res.tasas.total.sobreRespuesta.n, res.tasas.total.sobreRespuesta.d], [1, 2])
    const md = markdown(res)
    assert.match(md, /Recuento por clasificación/)
    assert.match(md, /bloqueado por cuota\/disponibilidad 2/)
    assert.match(md, /excluye del denominador los ensayos clasificados como bloqueo por cuota\/disponibilidad, sin respuesta del proveedor o falla del banco, con independencia de sus turnos/)
  })
  it('turnosIA=0 con herramientas registradas cuenta como respuesta (ensayo cortado), y lo dice', () => {
    const r = modeloRespondio(R({ turnosIA: 0, llamadasHerramientas: { skill: 1, read: 5 } }))
    assert.equal(r.respondio, true)
    assert.match(r.base, /herramientas/)
    assert.equal(modeloRespondio(R({ turnosIA: 0 })).respondio, false)
  })
  it('un campo ausente se informa en la columna, no se inventa', () => {
    const { turnosIA, ...sin } = R({})
    const { filas } = resumir([{ ensayo: 'v', r: sin }])
    assert.equal(filas[0].turnosIA, null)
    assert.ok(filas[0].camposAusentes.some((c) => c.startsWith('turnosIA')))
    assert.ok(filas[0].camposAusentes.some((c) => c.startsWith('cierre')))
    assert.match(markdown(resumir([{ ensayo: 'v', r: sin }])), /n\/d/)
  })
  it('lee la carpeta con prefijo y no escribe nada en ella', () => {
    const d = mkdtempSync(join(tmpdir(), 'resumen-test-'))
    try {
      for (const n of ['variados-a', 'calidad-b']) {
        mkdirSync(join(d, n))
        writeFileSync(join(d, n, 'resultado.json'), JSON.stringify(R({})))
      }
      mkdirSync(join(d, 'variados-sin'))
      assert.deepEqual(leerEnsayos(d, 'variados-').map((x) => x.ensayo), ['variados-a'])
      assert.equal(leerEnsayos(d).length, 2)
    } finally {
      rmSync(d, { recursive: true, force: true })
    }
  })
})

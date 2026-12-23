import { describe, expect, it } from 'vitest'
import { approvalLineage, approvalOwner, isAskingCompareColumn, type CompareKnowledge } from './chat-approvals'

const column = (over: Partial<{ sessionID: string | null; adopted: boolean; discarded: boolean }> = {}) => ({
  sessionID: 'raiz',
  adopted: false,
  discarded: false,
  ...over
})
const know = (over: Partial<CompareKnowledge> = {}): CompareKnowledge => ({ manifests: {}, loaded: true, loadError: null, ...over })
const marked = { id: 'raiz', metadata: { compare: 'c' } }

describe('responsable único de una solicitud', () => {
  it.each([
    ['una conversación corriente', { id: 'raiz' }, know({ loaded: false }), 'chat'],
    ['una columna sin elegir', marked, know({ manifests: { c: { columns: [column()] } } }), 'compare'],
    ['la elegida con el manifiesto aún presente', marked, know({ manifests: { c: { columns: [column({ adopted: true })] } } }), 'chat'],
    ['una comparación ya cerrada', marked, know(), 'chat'],
    ['los manifiestos sin cargar', marked, know({ loaded: false }), 'unknown'],
    ['una lectura fallida de los manifiestos', marked, know({ loadError: 'boom' }), 'unknown'],
    [
      'un manifiesto que aún no nombra la sesión',
      marked,
      know({ manifests: { c: { columns: [column({ sessionID: null })] } } }),
      'unknown'
    ],
    ['una columna descartada', marked, know({ manifests: { c: { columns: [column({ discarded: true })] } } }), 'unknown']
  ] as const)('%s', (_name, session, compare, owner) => {
    expect(approvalOwner(session, compare)).toBe(owner)
  })
  it.each([
    ['queued', {}, true],
    ['starting', {}, true],
    ['running', {}, true],
    ['rateLimited', {}, true],
    ['done', {}, false],
    ['error', {}, false],
    ['cancelled', {}, false],
    ['running', { interrupted: true }, false],
    ['running', { adopted: true }, false],
    ['running', { discarded: true }, false]
  ])('¿espera permisos una columna %s %j? %s', (state, over, asking) => {
    expect(isAskingCompareColumn({ ...column(), state, interrupted: false, ...over })).toBe(asking)
  })
})

describe('raíz de un ayudante', () => {
  const same = (a?: string, b?: string): boolean => a === b
  const s = (id: string, parentID?: string, directory = '/chat') => ({ id, parentID, directory })
  const sessions = {
    raiz: s('raiz'),
    hija: s('hija', 'raiz'),
    nieta: s('nieta', 'hija'),
    suelta: s('suelta', 'nadie'),
    ajena: s('ajena', 'raiz', '/otra'),
    a: s('a', 'b'),
    b: s('b', 'a')
  }
  it.each([
    ['raiz', { root: 'raiz', depth: 0 }],
    ['hija', { root: 'raiz', depth: 1 }],
    ['nieta', { root: 'raiz', depth: 2 }],
    ['suelta', { missing: 'nadie', depth: 1 }],
    ['desconocida', { missing: 'desconocida', depth: 0 }]
  ])('%s', (id, expected) => {
    expect(approvalLineage(id, sessions, same)).toEqual(expected)
  })
  it.each(['ajena', 'a'])('una cadena que no es de fiar no tiene raíz ni eslabón pendiente (%s)', (id) => {
    const { root, missing } = approvalLineage(id, sessions, same)
    expect({ root, missing }).toEqual({ root: undefined, missing: undefined })
  })
})

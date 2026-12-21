import { describe, expect, it } from 'vitest'
import { findWrittenEdit, identifyEdit } from './field-identity'
import { fieldId } from './field-proof'

const win = { ref: 'w1', title: 'Documento', role: 'Window', enabled: true }
const input = { ref: 'w1.3', title: 'Nombre', role: 'Edit', automationId: 'name', enabled: true, secure: false }
const next = { ...input, ref: 'w1.0' }
const before = { nodes: [win, input], truncated: false }

describe('lectura de vuelta de Edit', () => {
  it('sigue al mismo campo aunque se reordene y conserva su marca sin usar el contenido', () => {
    const identity = identifyEdit(before, input)!
    expect(findWrittenEdit({ nodes: [win, next], truncated: false }, identity)).toBe(next)
    const id = fieldId('ses_a', true, 'editor', input.ref, input.automationId)
    expect(id).toMatch(/^[0-9a-f]{32}$/)
    expect(fieldId('ses_a', true, 'editor', next.ref, next.automationId)).toBe(id)
    expect(fieldId('ses_a', true, 'editor', 'w2.0', next.automationId)).not.toBe(id)
    expect(fieldId('ses_a', true, 'editor', next.ref, 'other')).not.toBe(id)
  })
  it('no infiere identidades en un árbol incompleto o con un nombre de ventana repetido', () => {
    expect(identifyEdit({ ...before, truncated: true }, input)).toBeNull()
    expect(identifyEdit({ ...before, nodes: [win, input, { ...win, ref: 'w2' }] }, input)).toBeNull()
    const unnamed = { ...input, automationId: '' }
    expect(identifyEdit(before, unnamed)).toBeUndefined()
  })
  it.each([
    { secure: true },
    { enabled: false },
    { automationId: 'otro' },
    { ref: 'w2.0' },
    { ref: 'w1.2.0' },
    { role: 'Button' },
    { title: 'Apellido' }
  ])('rechaza un cambio de identidad o de acceso %o', (patch) => {
    expect(findWrittenEdit({ nodes: [win, { ...next, ...patch }], truncated: false }, identifyEdit(before, input)!)).toBeUndefined()
  })
})

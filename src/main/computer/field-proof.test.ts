import { describe, expect, it } from 'vitest'
import { fieldId, fieldProof } from './field-proof'

describe('comprobante del campo verificado', () => {
  it('separa campo, app, ámbito, sesión y ventana sin exportar la referencia ni los datos originales', () => {
    const first = fieldId('ses_prueba', false, 'org.example.editor', 'w0.2.1')
    expect(first).toMatch(/^[0-9a-f]{32}$/)
    expect(fieldId('ses_prueba', false, 'org.example.editor', 'w0.2.1')).toBe(first)
    const ids = new Set([
      first,
      fieldId('ses_prueba', false, 'org.example.editor', 'w0.2.2'),
      fieldId('ses_prueba', false, 'org.example.editor', 'w1.2.1'),
      fieldId('ses_prueba', false, 'org.example.otro', 'w0.2.1'),
      fieldId('ses_prueba', true, 'org.example.editor', 'w0.2.1'),
      fieldId('ses_otra', false, 'org.example.editor', 'w0.2.1')
    ])
    expect(ids.size).toBe(6)
    expect(fieldProof(first)).toEqual({ version: 2, campo: true, id: first })
    expect(JSON.stringify(fieldProof(first))).not.toMatch(/editor|prueba|w0\.2\.1/)
  })

  it('una referencia ausente o de formato desconocido conserva la marca conservadora', () => {
    for (const ref of [undefined, 'w0', 'texto', 'w0.2.', 'w1.3\n', 'w0.' + '2'.repeat(513)]) {
      expect(fieldProof(fieldId('ses_prueba', true, 'Editor', ref))).toEqual({ version: 1, campo: true })
    }
    expect(fieldId(undefined, true, 'Editor', 'w0.1')).toBeUndefined()
  })
})

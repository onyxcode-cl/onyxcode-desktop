import { describe, expect, it } from 'vitest'
import { translationIssue } from './translation-quality'

const original = 'La presente póliza cubre los daños a terceros causados por el asegurado y los gastos de defensa por UF 50.000.'
const english = 'This policy covers damage to third parties caused by the insured and defence costs of UF 50,000.'

describe('validación común de traducciones', () => {
  it.each([undefined, '', '  ', original, original.toUpperCase(), original.replace('presente', 'nueva')])(
    'rechaza texto ausente o español residual: %s',
    (answer) => {
      expect(translationIssue(original, answer, 'en')).toBeTruthy()
    }
  )
  it('acepta una traducción completa y cifras con separadores equivalentes', () => {
    expect(translationIssue(original, english, 'en')).toBeUndefined()
    expect(translationIssue('Monto: 1.000,50', 'Amount: 1,000.50', 'en')).toBeUndefined()
    expect(translationIssue('Monto: 50.000', 'Amount: 50', 'en')).toContain('Numbers changed')
    expect(translationIssue(original, english.replace('50,000', '40,000'), 'en')).toContain('50.000')
    expect(translationIssue('La fecha es 19/11/2026', 'The date is 19/11/2025', 'en')).toContain('Numbers changed')
  })
  it.each([
    'Juan Pérez',
    'Juan de la Cruz',
    'Banco del Sur',
    'María José González',
    'ACME S.A.',
    'RUT 12.345.678-5',
    'UF 50.000',
    'CLP 5.000',
    'USD 1,000.50',
    'Calle Los Álamos 123',
    'Av. Libertad 450, Santiago',
    'ABC-123',
    'ONU',
    'contacto@example.test',
    'https://example.test/a',
    '50 %'
  ])('no marca identidades y datos que se conservan: %s', (text) => {
    expect(translationIssue(text, text, 'en')).toBeUndefined()
    expect(translationIssue(text, undefined, 'en')).toBeUndefined()
  })
  it.each(['Siniestro', 'Monto', 'La cobertura', 'Daños a terceros', 'La presente PÓLIZA', 'CONFIDENCIAL'])(
    'no excusa prosa o títulos como si fueran nombres: %s',
    (text) => {
      expect(translationIssue(text, text, 'en')).toContain('untranslated')
    }
  )
  it('reconoce los seis idiomas y permite texto que ya está en destino', () => {
    for (const [text, target] of [
      ['The policy covers the costs of the insured.', 'es'],
      ['A apólice cobre os danos do segurado e as despesas de defesa.', 'en'],
      ['La police couvre les dommages et les frais de défense.', 'en'],
      ['Der Vertrag und die Versicherung sind für den Versicherten.', 'en'],
      ['La polizza copre i danni e le spese di difesa.', 'en']
    ] as const)
      expect(translationIssue(text, text + ' ', target)).toBeTruthy()
    expect(translationIssue(english, english, 'en')).toBeUndefined()
  })
  it('exige todas las etiquetas, bien anidadas y los marcadores en orden', () => {
    const src = '<b>La póliza</b> <l=2>cubre daños</l> ⟦1⟧ <g1>del asegurado</g1> ⟦2⟧'
    const dst = '<b>The policy</b> <l=2>covers damage</l> ⟦1⟧ <g1>of the insured</g1> ⟦2⟧'
    expect(translationIssue(src, dst, 'en')).toBeUndefined()
    expect(translationIssue(src, dst.replace('<b>', ''), 'en')).toContain('tags')
    expect(translationIssue(src, dst.replace('⟦1⟧', '⟦3⟧'), 'en')).toContain('placeholders')
    expect(translationIssue(src, dst.replace('<l=2>', '<l=3>'), 'en')).toContain('tags')
    expect(translationIssue('<b><i>La póliza</i></b>', '<b><i>The policy</b></i>', 'en')).toContain('tags')
    expect(translationIssue('<r1>La póliza</r1>', 'The policy', 'en')).toContain('tags')
  })
  it('reintenta resúmenes y adiciones absurdas', () => {
    expect(translationIssue(original, 'Policy UF 50,000.', 'en')).toContain('length')
    expect(translationIssue(original, english + ' Extra coverage.'.repeat(40), 'en')).toContain('length')
  })
})

import { describe, expect, it } from 'vitest'
import { es } from './es'
import { en } from './en'

describe('Nombres del motor y servicios externos', () => {
  it.each([es, en])('identifica el motor incluido como Lazunox Motor', (text) => {
    for (const key of [
      'settings.about.subtitle',
      'wizard.opencode.included',
      'wizard.opencode.starting',
      'wizard.opencode.running',
      'wizard.opencode.notFound'
    ] as const) {
      expect(text[key]).toContain('Lazunox Motor')
      expect(text[key]).not.toContain('OpenCode')
    }
  })

  it.each([es, en])('no presenta el nombre anterior ni atribuye motores externos a la app', (text) => {
    for (const [key, value] of Object.entries(text)) {
      const forms = typeof value === 'string' ? [value] : Object.values(value)
      for (const form of forms) expect(form, key).not.toMatch(/\bOpenCode\b/)
    }
    for (const key of ['wizard.opencode.foundTitle', 'wizard.opencode.externalRunning', 'wizard.opencode.externalStarting'] as const) {
      expect(text[key]).not.toContain('Lazunox Motor')
    }
    expect(text['wizard.auth.goConnected']).toContain('Go')
    expect(text['routines.terms.body']).toContain('opencode.ai/legal/terms-of-service')
  })
})

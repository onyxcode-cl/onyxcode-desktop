import { describe, expect, it } from 'vitest'
import { GO_LABEL, providerLabel, providerRefLabel } from './provider-label'

describe('providerLabel', () => {
  it('presenta los nombres canónicos y los identificadores sin catálogo', () => {
    expect(GO_LABEL).toBe('Go')
    for (const name of [undefined, 'opencode-go', 'OpenCode', 'OpenCode Go', 'Go']) expect(providerLabel('opencode-go', name)).toBe('Go')
    for (const name of [undefined, 'opencode', 'OpenCode', 'OpenCode Zen', 'Zen']) expect(providerLabel('opencode', name)).toBe('Zen')
    expect(providerRefLabel('opencode-go/vendor/model')).toBe('Go/vendor/model')
    expect(providerRefLabel('opencode/model')).toBe('Zen/model')
  })

  it('conserva nombres personalizados y proveedores ajenos', () => {
    expect(providerLabel('opencode', 'Mi servidor')).toBe('Mi servidor')
    expect(providerLabel('opencode-go', 'Mi cuenta')).toBe('Mi cuenta')
    expect(providerLabel('otro', 'OpenCode')).toBe('OpenCode')
    expect(providerLabel('otro')).toBe('otro')
    expect(providerRefLabel('otro/vendor/model')).toBe('otro/vendor/model')
  })
})

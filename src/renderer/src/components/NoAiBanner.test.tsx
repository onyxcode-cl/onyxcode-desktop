// @vitest-environment jsdom
import '../../../test/jsdom-first'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { NoAiBanner } from './NoAiBanner'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('«Probar un modelo gratuito» protege la selección antes de pasarla al modo activo', () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  const freeModel = { providerID: 'opencode', modelID: 'modelo' }
  const onUseFree = vi.fn()
  try {
    act(() =>
      root.render(<NoAiBanner gate={{ blocked: true, reason: 'no-ai', freeNote: false }} freeModel={freeModel} onUseFree={onUseFree} />)
    )
    expect(onUseFree).not.toHaveBeenCalled()
    const button = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Probar un modelo gratuito')!
    act(() => button.click())
    expect(onUseFree).toHaveBeenCalledWith({ ...freeModel, freeOnly: true })
    expect(freeModel).not.toHaveProperty('freeOnly')
  } finally {
    act(() => root.unmount())
  }
})

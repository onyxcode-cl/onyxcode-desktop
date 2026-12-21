// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { click, mount } from '../../../test/dom-render'
import { useVoiceDictation } from './voiceDictation'

vi.mock('./extrasApi', () => ({ getExtras: () => null }))

function Dictado({ texto }: { texto: (s: string) => void }) {
  const { start } = useVoiceDictation(texto)
  return <button onClick={start} />
}

afterEach(() => vi.unstubAllGlobals())

it.each([true, false])('al bloquear el editor apaga el micrófono, permiso pendiente = %s', async (pendiente) => {
  const audio = Promise.withResolvers<{ getTracks: () => { stop: () => void }[] }>()
  const stop = vi.fn()
  const texto = vi.fn()
  const finalizar = vi.fn()
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => audio.promise } })
  vi.stubGlobal(
    'MediaRecorder',
    class {
      state = 'recording'
      start = vi.fn()
      stop = finalizar
    }
  )
  const editor = mount(<Dictado texto={texto} />)
  click(editor.q('button'))
  if (pendiente) editor.unmount()
  await act(async () => audio.resolve({ getTracks: () => [{ stop }] }))
  if (!pendiente) editor.unmount()
  expect(stop).toHaveBeenCalledOnce()
  expect(finalizar).toHaveBeenCalledTimes(pendiente ? 0 : 1)
  expect(texto).not.toHaveBeenCalled()
})

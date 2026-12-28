// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { click, mount } from '../../../test/dom-render'
import { useVoiceDictation } from './voiceDictation'

const h = vi.hoisted(() => ({ extras: null as unknown }))
vi.mock('./extrasApi', () => ({ getExtras: () => h.extras }))

function Dictado({ texto, fin }: { texto: (s: string) => void; fin?: () => void }) {
  const { start, stop, recording } = useVoiceDictation(texto, fin)
  return <button onClick={recording ? stop : start} />
}

afterEach(() => {
  h.extras = null
  vi.unstubAllGlobals()
})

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

it.each([
  ['Chat y Code, sin `onEnd`: se cancela', false],
  ['Overdrive, con `onEnd`: termina y avisa una vez', true]
])('desmontar mientras transcribe. %s', async (_name, conFin) => {
  const oido = Promise.withResolvers<string>()
  const transcribeAudio = vi.fn(() => oido.promise)
  const texto = vi.fn()
  const fin = vi.fn()
  h.extras = { on: () => () => undefined, transcribeAudio }
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: vi.fn() }] }) } })
  vi.stubGlobal(
    'MediaRecorder',
    class {
      state = 'recording'
      ondataavailable?: (e: unknown) => void
      onstop?: () => void
      start = vi.fn()
      stop = () => {
        this.ondataavailable?.({ data: { size: 1 } })
        this.onstop?.()
      }
    }
  )
  vi.stubGlobal(
    'Blob',
    class {
      size = 1
      arrayBuffer = async () => new ArrayBuffer(1)
    }
  )
  vi.stubGlobal(
    'AudioContext',
    class {
      decodeAudioData = async () => ({ sampleRate: 16_000, getChannelData: () => new Float32Array(1) })
      close = async () => undefined
    }
  )
  const flush = () => act(async () => void (await new Promise((r) => setTimeout(r))))
  const editor = mount(<Dictado texto={texto} fin={conFin ? fin : undefined} />)
  click(editor.q('button'))
  await flush()
  click(editor.q('button'))
  await flush()
  expect(transcribeAudio).toHaveBeenCalledOnce()
  editor.unmount()
  expect(fin).not.toHaveBeenCalled()
  oido.resolve(' hola ')
  await flush()
  expect(texto.mock.calls).toEqual(conFin ? [['hola']] : [])
  expect(fin).toHaveBeenCalledTimes(conFin ? 1 : 0)
})

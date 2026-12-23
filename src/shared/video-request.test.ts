import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { expectedAudio, needsMusic, suggestsSpokenVideo, wantsSpokenVideo } from './video-request'

it.each([
  ['silent', 'sin voz ni música'],
  ['silent', 'con texto cortito, sin musica ni voz'],
  ['silent', 'sin musica'],
  ['silent', 'Un video sobre bicicletas sin sonido'],
  ['silent', 'English text only, no voice and no music'],
  ['silent', 'Una promo en silencio'],
  ['silent', 'Un reel con música\nMejor déjalo sin audio'],
  ['silent', 'Sin música, sobre la historia de la música'],
  ['required', 'Un anuncio con música'],
  ['required', 'Un video con narración de voz, sin música'],
  ['required', 'Un video con música sobre el silencio en la biblioteca'],
  ['required', 'Un reel sin música\nAhora que la música sea alegre'],
  ['required', 'A short video with upbeat music'],
  ['required', 'Un video hablado sin música'],
  ['required', 'Un video narrando cada paso sin música'],
  ['required', 'A spoken video, no music'],
  ['required', 'Anuncio sin música, solo narración'],
  ['any', 'Un video sin música, narración en español'],
  ['required', 'Un video con voz en off, sin sonido de fondo'],
  ['required', 'Un reel que no quede en silencio'],
  ['silent', 'El reel debe quedar en silencio'],
  ['silent', 'Un anuncio, silencio total'],
  ['silent', 'Sin voz, música ni sonido'],
  ['any', 'Haz un TikTok hablando de plantas sin música'],
  ['any', 'Un video con datos sobre música'],
  ['any', 'Un video de gente que lee en silencio'],
  ['any', 'Un video sobre el silencio total del espacio'],
  ['any', 'Un anuncio de bicicletas'],
  ['any', 'Un video sin voz'],
  ['any', 'Un video sobre la historia de la música'],
  ['any', 'Un video sobre el silencio'],
  ['any', 'Un video sobre leer en silencio'],
  ['any', 'Consejos para ver cine mudo'],
  ['any', 'Una escuela con clases de música para niños']
])('pista de audio «%s»: %s', (audio, request) => expect(expectedAudio(request)).toBe(audio))
it('una promoción con música que habla del silencio sigue necesitando su música', () => {
  expect(needsMusic('Una promo con música sobre el silencio en la biblioteca')).toBe(true)
})

it('música solo obligatoria en promos/reels sin petición de silencio', () => {
  for (const request of ['Una promo', 'Reel para mi panadería', 'Anuncio de una cafetería', 'Un video para anunciar una cafetería'])
    expect(needsMusic(request)).toBe(true)
  for (const text of ['sin música', 'sin audio', 'mudo', 'en silencio', 'no pongas sonido'])
    expect(needsMusic('Una promo ' + text)).toBe(false)
  expect(needsMusic('Un tutorial')).toBe(false)
})

it('una corrección puede pedir música después de un reel mudo y volver a pedir silencio', () => {
  expect(needsMusic('Un reel sin música\nAhora que la música sea alegre')).toBe(true)
  expect(needsMusic('Un reel con música\nMejor déjalo sin audio')).toBe(false)
  expect(needsMusic('Una promo sin música o audio')).toBe(false)
  expect(needsMusic('Haz un reel sin voz ni música')).toBe(false)
  expect(needsMusic('Make a reel without music')).toBe(false)
  expect(needsMusic('El reel debe quedar en silencio')).toBe(false)
  expect(needsMusic('Un anuncio, silencio total')).toBe(false)
})

// La app rechaza un video hablado sin pista; el evaluador no puede prohibírsela. Tampoco pueden discrepar en la música de una promoción.
it('la app y el evaluador nunca se contradicen', () => {
  const pieces = ['Un video', 'Un reel', 'Un anuncio', 'A short video']
  const voices = [
    '',
    ' hablado',
    ' narrando cada paso',
    ' con voz en off',
    ' hablando de plantas',
    ' sin voz',
    ', solo narración',
    ', spoken'
  ]
  const sounds = ['', ' sin música', ', con música', ', no music', ', sin audio', ', silencio total', ', debe quedar en silencio', ' mudo']
  const wrong = pieces.flatMap((piece) =>
    voices.flatMap((voice) =>
      sounds.flatMap((sound) => {
        const request = piece + voice + sound
        const silent = expectedAudio(request) === 'silent'
        const needs = wantsSpokenVideo(request) || suggestsSpokenVideo(request) || needsMusic(request)
        return (silent && needs) || (wantsSpokenVideo(request) && expectedAudio(request) !== 'required') ? [request] : []
      })
    )
  )
  expect(wrong).toEqual([])
})
it('los pedidos del banco, todos sin música, son mudos para los dos', () => {
  const { pedidos } = JSON.parse(readFileSync(join(process.cwd(), 'scripts/video/banco/pedidos.json'), 'utf8')) as {
    pedidos: { id: string; texto: string }[]
  }
  expect(pedidos.filter((p) => expectedAudio(p.texto) !== 'silent' || needsMusic(p.texto)).map((p) => p.id)).toEqual([])
})

/** Tarjeta real: un único pendiente impide «Listo»; reanudar conserva lo traducido. Solo datos inventados. */
import { describe, expect, it } from 'vitest'
import { useApp } from '../lib/harness'
import { MODE } from '../lib/launch'

const app = useApp()
describe.skipIf(MODE !== 'dev')('traducción completa', () => {
  it('muestra el texto pendiente y termina solo tras corregirlo', async () => {
    const { page } = app()
    const id = await page.evaluate(async () => {
      const modulePath = '/src/features/translate-pdf/jobs.ts'
      const jobs = await (
        new Function('p', 'return import(p)') as (p: string) => Promise<typeof import('../../src/renderer/src/features/translate-pdf/jobs')>
      )(modulePath) // fuera del transform de vitest
      const segments = [
        { id: 'd1-0', pagina: 1, texto: 'La póliza cubre los daños a terceros.' },
        { id: 'd1-1', pagina: 1, texto: 'El asegurado deberá informar el siniestro.' }
      ]
      const deps = {
        extract: async () => ({ ok: true, jobId: 'aaaaaaaaaaaaaaaa', pages: 1, pagesWithoutText: [], segments }),
        apply: async () => ({
          ok: true,
          outName: 'legal (en).docx',
          report: { translated: 2, untranslated: 0, shrunk: 0, overflow: [], linksDropped: 0 }
        }),
        discard: async () => undefined,
        ask: async (prompt: string) => {
          if (prompt.includes('preparing to translate')) return '{}'
          const items = JSON.parse(prompt.slice(prompt.indexOf('Texts:') + 6))
          return JSON.stringify({
            translations: Object.fromEntries(
              Object.entries(items).map(([id, text]) => [id, id === 'd1-0' ? 'The policy covers damage to third parties.' : text])
            )
          })
        }
      }
      return jobs.startTranslateJob({ name: 'legal.docx', base64: 'AAAA', target: 'en', kind: 'docx' }, deps, false)
    })
    const card = page.getByTestId('translate-job')
    await expect.poll(() => card.getAttribute('data-state')).toBe('error')
    expect(await card.textContent()).toContain('1 texto sin traducir')
    expect(await card.textContent()).toContain('d1-1: El asegurado deberá informar el siniestro.')
    expect(await card.getByRole('button', { name: 'Reintentar lo pendiente', exact: true }).isVisible()).toBe(true)
    expect(await card.getByRole('button', { name: 'Entregar igual', exact: true }).isVisible()).toBe(true)
    expect(await card.textContent()).not.toContain('Listo:')
    const sent = await page.evaluate(async (id) => {
      const modulePath = '/src/features/translate-pdf/jobs.ts'
      const jobs = await (
        new Function('p', 'return import(p)') as (p: string) => Promise<typeof import('../../src/renderer/src/features/translate-pdf/jobs')>
      )(modulePath) // fuera del transform de vitest
      const seen: string[] = []
      await jobs.retryPendingJob(
        id,
        false,
        {
          extract: async () => {
            throw new Error('No debe volver a extraer')
          },
          discard: async () => undefined,
          apply: async (r: { translations: Record<string, string> }) => {
            if (Object.keys(r.translations).length !== 2) throw new Error('Perdió lo ya traducido')
            return {
              ok: true,
              outName: 'legal (en).docx',
              report: { translated: 2, untranslated: 0, shrunk: 0, overflow: [], linksDropped: 0 }
            }
          },
          ask: async (prompt: string) => {
            const items = JSON.parse(prompt.slice(prompt.indexOf('Texts:') + 6))
            seen.push(...Object.keys(items))
            return JSON.stringify({ translations: { 'd1-1': 'The insured shall report the loss.' } })
          }
        },
        false
      )
      return seen
    }, id)
    expect(sent).toEqual(['d1-1'])
    await expect.poll(() => card.getAttribute('data-state')).toBe('done')
    expect(await card.textContent()).toContain('Listo: legal (en).docx')
  })
})

// La nota de revisión de un MP4 pertenece al archivo que se publicó, no a su ruta. En la app real: un video revisado y limpio se ve listo;
// al reemplazarlo por otro del mismo tamaño, la tarjeta dice «Sin revisar» en vez de heredar el resultado. Overdrive, Chat y Code.
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { ElectronApplication } from 'playwright-core'
import { makeGitRepo, openCodeProject } from '../lib/fase6'
import { useApp } from '../lib/harness'
import { MODE } from '../lib/launch'
import { rmTemp } from '../lib/limpieza'
import { connectTasks, gotoMode, makeHomeFolder, prepareFakeBin, scriptFor, waitIdle } from '../lib/lru'
import { storeState } from '../lib/stores'
import { expectVisible } from '../lib/wait'

const DEV = MODE === 'dev'
const FIXTURE = join(process.cwd(), 'e2e/fixtures/video-contenido-1s.mp4')
const UNREVIEWED = 'Sin revisar. Mira el video antes de usarlo.'
const WARNING = 'El texto «Oferta» queda cortado entre 0,2 y 0,8 s'
const sha = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex')

/** El mismo registro que escribe la app al publicar con `video_render`. */
async function register(app: ElectronApplication, file: string, avisos: string[]): Promise<void> {
  const dir = join(await app.evaluate(({ app: a }) => a.getPath('userData')), 'video-reviews')
  mkdirSync(dir, { recursive: true })
  const bytes = readFileSync(file)
  writeFileSync(join(dir, sha(realpathSync.native(file)) + '.json'), JSON.stringify({ sha: sha(bytes), bytes: bytes.length, avisos }))
}

/** Otro video con la misma ruta y el mismo tamaño: cambia el último byte. */
function replaceSameSize(file: string): void {
  const bytes = readFileSync(file)
  bytes[bytes.length - 1]! ^= 0xff
  writeFileSync(file, bytes)
}

describe.skipIf(!DEV)('Tarjeta de un MP4: la revisión es de esa versión del archivo', () => {
  const bin = prepareFakeBin()
  const folder = makeHomeFolder()
  afterAll(() => {
    bin.cleanup()
    folder.cleanup()
  })
  const app = useApp({ env: bin.env })

  it('Overdrive: limpio → reemplazado, sin revisar → otra vez revisado, con aviso', async () => {
    const a = app()
    const { page, electronApp } = a
    const file = join(folder.path, 'frase.mp4')
    const { fake } = await connectTasks(a, folder.path)
    const turn = async (word: string): Promise<void> => {
      await fake.script({
        match: word,
        title: 'Video',
        steps: [
          { type: 'text', text: `Empieza ${word}.` },
          { type: 'delay', ms: 2_500 },
          { type: 'text', text: ' Fin.' }
        ]
      })
    }
    await turn('PRIMERO')
    await page
      .getByRole('button', { name: /^Nueva tarea/ })
      .first()
      .click()
    await page.getByPlaceholder('Describe la tarea que quieres delegar…').fill('PRIMERO anima una frase')
    await page.getByRole('button', { name: 'Enviar' }).click()
    await page.getByText('Empieza PRIMERO.', { exact: false }).first().waitFor({ timeout: 30_000 })
    const id = (await storeState<string | null>(page, 'useTasks', 'activeTaskId')) as string
    copyFileSync(FIXTURE, file)
    await register(electronApp, file, [])
    await waitIdle(page, id, 60_000)
    const card = page.getByTestId('result-card')
    await expectVisible(card.getByText('Listo: esto es lo que dejé'), 20_000)
    expect(await card.getByRole('note').count()).toBe(0)

    const next = async (word: string, change: () => void | Promise<void>): Promise<void> => {
      await turn(word)
      await page.getByRole('textbox').last().fill(`${word} cambia el video`)
      await page.getByRole('button', { name: 'Enviar' }).click()
      await page.getByText(`Empieza ${word}.`, { exact: false }).first().waitFor({ timeout: 30_000 })
      await change()
      await waitIdle(page, id, 60_000)
    }
    await next('SEGUNDO', () => replaceSameSize(file))
    await expectVisible(card.getByText(UNREVIEWED), 20_000)
    expect(await card.getByText('Listo: esto es lo que dejé').count()).toBe(0)

    await next('TERCERO', async () => {
      replaceSameSize(file)
      await register(electronApp, file, [WARNING])
    })
    await expectVisible(card.getByText(/Oferta/), 20_000)
    expect(await card.getByText(UNREVIEWED).count()).toBe(0)
  }, 180_000)

  it('Chat: el video reemplazado no hereda el resultado del anterior', async () => {
    const { page, electronApp, fake } = app()
    const dir = join(await electronApp.evaluate(({ app: a }) => a.getPath('userData')), 'chat-workspace', 'videos', 'revision')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'promo.mp4')
    copyFileSync(FIXTURE, file)
    await register(electronApp, file, [])
    await scriptFor(fake, 'dame el video revisado', `Listo: ${file}`)
    await scriptFor(fake, 'dame el video cambiado', `Cambiado: ${file}`)
    await gotoMode(page, 'Chat')
    await page.getByRole('button', { name: 'Nueva conversación' }).first().click()
    const send = async (text: string): Promise<void> => {
      await page.getByPlaceholder('Escribe un mensaje…').fill(text)
      await page.getByRole('button', { name: 'Enviar', exact: true }).click()
    }
    await send('dame el video revisado')
    await expectVisible(page.getByRole('button', { name: 'Ver aquí' }), 30_000)
    expect(await page.getByText(UNREVIEWED).count()).toBe(0)
    replaceSameSize(file)
    await send('dame el video cambiado')
    await expectVisible(page.getByText(UNREVIEWED).last(), 30_000)
  }, 90_000)

  it('Code: el video reemplazado no hereda el resultado del anterior', async () => {
    const a = app()
    const { page, electronApp, fake } = a
    const dir = makeGitRepo()
    try {
      const file = join(dir, 'promo.mp4')
      copyFileSync(FIXTURE, file)
      await register(electronApp, file, [])
      await openCodeProject(a, dir)
      await scriptFor(fake, 'entrega el video de la rama', `Listo: ${file}`)
      await scriptFor(fake, 'entrega el video cambiado', `Cambiado: ${file}`)
      const box = page.getByPlaceholder(/Pide un cambio en el código/)
      const cards = page.getByRole('group', { name: 'promo.mp4' })
      await box.fill('entrega el video de la rama')
      await box.press('Enter')
      await expectVisible(cards.first(), 30_000)
      await expectVisible(cards.first().getByRole('button', { name: 'Abrir' }), 10_000)
      expect(await cards.first().getByText(UNREVIEWED).count()).toBe(0)
      replaceSameSize(file)
      await box.fill('entrega el video cambiado')
      await box.press('Enter')
      await expectVisible(cards.last().getByText(UNREVIEWED), 30_000)
    } finally {
      rmTemp(dir)
    }
  }, 90_000)
})

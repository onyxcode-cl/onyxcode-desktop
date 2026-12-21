// Interfaz (19-12-2026), tareas 1 y 4, con la app real (Electron + motor falso), sin modelos de IA:
//  1. Resumen de emergencia: una parte de texto con `metadata.lazunox_resumen = "degradado"` (la marca que pone el motor cuando el modelo
//     no devolvió resumen) lleva una nota breve y tranquila junto al texto del resumen, en Chat, Code y Overdrive. Sin la marca, o con
//     «incompleto», no hay nota.
//  4. Un paso de herramienta que falló y se corrigió con otra llamada a la misma herramienta se pinta con tono bajo (sin franja roja
//     de atención ni icono rojo); un error sin corregir sigue a la vista, como siempre.
// Solo modo dev (motor falso y ganchos del renderer).
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { Page } from 'playwright-core'

import { useApp } from '../lib/harness'
import type { FakeClient } from '../lib/fake'
import { MODE } from '../lib/launch'
import { assistantInfo, chatDirectory, makeGitRepo, makeHomeFolder, newChatAndSend, openCodeProject, prepareFakeBin } from '../lib/fase6'
import { connectTasks, newTaskVia } from '../lib/lru'
import { storeState } from '../lib/stores'
import { expectCount, expectVisible } from '../lib/wait'

const DEV = MODE === 'dev'
const SHOTS = process.env.CALIDAD_SHOTS_DIR
const snap = async (page: Page, name: string): Promise<void> => {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) })
}
const NOTE = /El modelo no pudo resumir esta conversación; Lazunox guardó un resumen automático/

/** Emite una respuesta-resumen (mensaje `summary`) con un texto que lleva (o no) la marca del motor. */
async function emitSummary(
  fake: FakeClient,
  sessionID: string,
  directory: string,
  id: string,
  text: string,
  metadata?: Record<string, unknown>
) {
  const now = Date.now()
  await fake.emit({
    events: [
      {
        type: 'message.updated',
        directory,
        properties: { sessionID: sessionID, info: { ...assistantInfo(id, sessionID, directory, true), summary: true, finish: 'stop' } }
      },
      {
        type: 'message.part.updated',
        directory,
        properties: {
          sessionID,
          time: now,
          part: {
            id: `prt_${id}`,
            sessionID,
            messageID: id,
            type: 'text',
            text,
            time: { start: now, end: now },
            ...(metadata ? { metadata } : {})
          }
        }
      }
    ]
  })
}

describe.skipIf(!DEV)('Chat: nota del resumen de emergencia y paso corregido', () => {
  const app = useApp()

  it('con la marca «degradado» hay nota junto al resumen; sin marca o «incompleto», no', async () => {
    const a = app()
    const sid = await newChatAndSend(a, 'hola resumen', { match: 'hola resumen', steps: [{ type: 'text', text: 'Respuesta base.' }] })
    await expectVisible(a.page.getByText('Respuesta base.'), 30_000)
    const dir = await chatDirectory(a)
    await emitSummary(a.fake, sid, dir, 'msg_sum_incompleto', 'RESUMEN-INCOMPLETO-DEL-MODELO', { lazunox_resumen: 'incompleto' })
    await expectVisible(a.page.getByText('RESUMEN-INCOMPLETO-DEL-MODELO'))
    await emitSummary(a.fake, sid, dir, 'msg_sum_normal', 'RESUMEN-NORMAL-DEL-MODELO')
    await expectVisible(a.page.getByText('RESUMEN-NORMAL-DEL-MODELO'))
    await expectCount(a.page.getByTestId('summary-note'), 0)
    await emitSummary(a.fake, sid, dir, 'msg_sum_degradado', '[Resumen automático incompleto] Objetivo: probar', {
      lazunox_resumen: 'degradado'
    })
    await expectVisible(a.page.getByText('[Resumen automático incompleto]'))
    await expectVisible(a.page.getByTestId('summary-note'))
    await expectCount(a.page.getByTestId('summary-note'), 1)
    expect(await a.page.getByTestId('summary-note').innerText()).toMatch(NOTE)
    await snap(a.page, 'chat-nota-resumen')
  }, 90_000)

  it('un video_cuadros rechazado y corregido no deja franja ni icono rojos; un error sin corregir sí', async () => {
    const a = app()
    await newChatAndSend(a, 'haz el video corregido', {
      match: 'haz el video corregido',
      steps: [
        { type: 'tool', tool: 'video_cuadros', input: { cambios: [] }, error: 'Usa de 1 a 12 cambios.' },
        { type: 'tool', tool: 'video_cuadros', input: { cambios: [{ antes: 'a', despues: 'b' }] }, output: '{"ok":true}' },
        { type: 'text', text: 'Video entregado.' }
      ]
    })
    await expectVisible(a.page.getByText('Video entregado.'), 40_000)
    await expectCount(a.page.locator('[data-work-attention]'), 0)
    await a.page
      .getByRole('button', { name: /Trabajó/ })
      .first()
      .click()
    // El paso sigue en la lista (no se esconde), con su marca de «corregido» y sin el icono rojo de error.
    await expectVisible(a.page.getByTestId('tool-recovered'))
    expect(await a.page.getByTestId('tool-recovered').first().getAttribute('title')).toMatch(/falló y se corrigió/)
    expect(await a.page.locator('main svg.text-danger, [data-work-fold] svg.text-danger').count()).toBe(0)
    await snap(a.page, 'chat-paso-corregido')

    await newChatAndSend(a, 'haz otro video roto', {
      match: 'haz otro video roto',
      steps: [
        { type: 'tool', tool: 'video_cuadros', input: { cambios: [] }, error: 'Usa de 1 a 12 cambios.' },
        { type: 'text', text: 'No pude hacer el video.' }
      ]
    })
    await expectVisible(a.page.getByText('No pude hacer el video.'), 40_000)
    await expectVisible(a.page.locator('[data-work-attention]'), 10_000)
    await expectCount(a.page.getByTestId('tool-recovered'), 0)
    await snap(a.page, 'chat-error-sin-corregir')
  }, 120_000)
})

describe.skipIf(!DEV)('Code: nota del resumen de emergencia en la tarjeta de compactación', () => {
  const app = useApp()
  it('la tarjeta de compactación lleva la nota solo con la marca «degradado»', async () => {
    const a = app()
    const repo = makeGitRepo()
    await openCodeProject(a, repo)
    await a.fake.script({ match: 'hola code', steps: [{ type: 'text', text: 'Respuesta de Code.' }] })
    const box = a.page.getByPlaceholder(/Pide un cambio en el código/)
    await box.fill('hola code')
    await box.press('Enter')
    await expectVisible(a.page.getByText('Respuesta de Code.'), 40_000)
    await expect.poll(() => storeState<string | null>(a.page, 'useCode', 'activeSessionID'), { timeout: 15_000 }).toBeTruthy()
    const sid = (await storeState<string>(a.page, 'useCode', 'activeSessionID'))!
    // El motor falso no tiene la ruta de control de compactación: se simula que ya terminó (como en pausa-compactacion.e2e.ts).
    await a.page.route(`**/experimental/session/${sid}/compactacion*`, (route) =>
      route.fulfill({ json: { estado: 'finalizada', messageID: 'msg_9001' } })
    )
    const now = Date.now()
    const turn = async (n: string, base: number, metadata?: Record<string, unknown>) => {
      // Los mensajes se ordenan por id: el de la persona (con la parte `compaction`) va antes que su resumen.
      const user = `msg_${base}`
      const sum = `msg_${base + 1}`
      await a.fake.emit({
        events: [
          {
            type: 'message.updated',
            directory: repo,
            properties: {
              sessionID: sid,
              info: {
                id: user,
                sessionID: sid,
                role: 'user',
                time: { created: now + 1 },
                agent: 'build',
                model: { providerID: 'fake', modelID: 'fake-model' }
              }
            }
          },
          {
            type: 'message.part.updated',
            directory: repo,
            properties: {
              sessionID: sid,
              time: now,
              part: { id: `prt_c_${n}`, sessionID: sid, messageID: user, type: 'compaction', auto: true }
            }
          },
          {
            type: 'message.updated',
            directory: repo,
            properties: { sessionID: sid, info: { ...assistantInfo(sum, sid, repo, true), parentID: user, summary: true, finish: 'stop' } }
          },
          {
            type: 'message.part.updated',
            directory: repo,
            properties: {
              sessionID: sid,
              time: now,
              part: {
                id: `prt_t_${n}`,
                sessionID: sid,
                messageID: sum,
                type: 'text',
                text: `Resumen ${n}`,
                time: { start: now, end: now },
                ...(metadata ? { metadata } : {})
              }
            }
          },
          { type: 'session.compacted', directory: repo, properties: { sessionID: sid } },
          { type: 'session.idle', directory: repo, properties: { sessionID: sid } }
        ]
      })
    }
    await turn('normal', 9001)
    await expectVisible(a.page.getByTestId('compaction-card'))
    await expectCount(a.page.getByTestId('summary-note'), 0)
    await turn('degradado', 9003, { lazunox_resumen: 'degradado' })
    await expectCount(a.page.getByTestId('compaction-card'), 2)
    await expectVisible(a.page.getByTestId('summary-note'))
    await expectCount(a.page.getByTestId('summary-note'), 1)
    expect(
      await a.page
        .getByTestId('compaction-card')
        .filter({ has: a.page.getByTestId('summary-note') })
        .count()
    ).toBe(1)
    expect(await a.page.getByTestId('summary-note').innerText()).toMatch(NOTE)
    await snap(a.page, 'code-nota-resumen')
  }, 120_000)
})

describe.skipIf(!DEV)('Overdrive: nota del resumen de emergencia', () => {
  const bin = prepareFakeBin()
  const folder = makeHomeFolder()
  afterAll(() => {
    bin.cleanup()
    folder.cleanup()
  })
  const app = useApp({ env: bin.env })
  it('el texto del resumen sale con su nota cuando trae la marca', async () => {
    const a = app()
    const { fake } = await connectTasks(a, folder.path)
    const sid = await newTaskVia(a.page, 'resume esto', 'Respuesta simulada')
    const conn = await storeState<{ directory?: string; folder: string }>(a.page, 'useTasks', 'conn')
    const directory = conn.directory ?? conn.folder
    await emitSummary(fake, sid, directory, 'msg_sum_normal', 'RESUMEN-NORMAL-OVERDRIVE')
    await expectVisible(a.page.getByText('RESUMEN-NORMAL-OVERDRIVE'))
    await expectCount(a.page.getByTestId('summary-note'), 0)
    await emitSummary(fake, sid, directory, 'msg_sum_degradado', 'RESUMEN-DEGRADADO-OVERDRIVE', { lazunox_resumen: 'degradado' })
    await expectVisible(a.page.getByText('RESUMEN-DEGRADADO-OVERDRIVE'))
    await expectVisible(a.page.getByTestId('summary-note'))
    await expectCount(a.page.getByTestId('summary-note'), 1)
    expect(await a.page.getByTestId('summary-note').innerText()).toMatch(NOTE)
    await snap(a.page, 'overdrive-nota-resumen')
  }, 90_000)
})

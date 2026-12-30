// Prueba de integración para el perfil temporal de Electron. Solo el estado del sistema está simulado.
import { describe, expect, it } from 'vitest'
import { useApp } from '../lib/harness'
import { expectVisible, expectCount } from '../lib/wait'

interface MacTestContext {
  reads: number
  requests: number
  mode: string
  finish: () => void
}
type MacTestGlobal = typeof globalThis & { macGrantTest: MacTestContext }

// Windows usa consentimiento propio y no tiene estos controles de privacidad de macOS.
describe.skipIf(process.platform !== 'darwin')('Acceso de macOS al volver de Ajustes', () => {
  const app = useApp()
  it('pasa de sin verificar a listo, detecta revocación y descarta una lectura antigua, sin pedir permisos', async () => {
    const { electronApp, page } = app()
    await electronApp.evaluate(({ ipcMain }) => {
      const ctx: MacTestContext = { reads: 0, requests: 0, mode: 'down', finish: () => undefined }
      Object.assign(globalThis, { macGrantTest: ctx })
      for (const name of ['computer:status', 'computer:requestPermissions', 'computer:repairPermissions']) ipcMain.removeHandler(name)
      for (const name of ['computer:requestPermissions', 'computer:repairPermissions'])
        ipcMain.handle(name, () => {
          ctx.requests++
          return { ok: false, error: 'No se debe solicitar ni reparar' }
        })
      ipcMain.handle('computer:status', async () => {
        ++ctx.reads
        const mode = ctx.mode
        if (mode === 'old')
          await new Promise<void>((r) => {
            ctx.finish = r
          })
        return {
          ok: true,
          data: {
            helperOk: mode !== 'down',
            accessibility: mode !== 'down',
            screenRecording: mode === 'ready',
            screens: [],
            ...(mode === 'different' ? { macClient: { accessibility: true, screenRecording: true } } : {})
          }
        }
      })
    })
    const set = async (mode: string) => {
      const before = await electronApp.evaluate((_, m) => {
        const ctx = (globalThis as MacTestGlobal).macGrantTest
        ctx.mode = m
        return ctx.reads
      }, mode)
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect
        .poll(() => electronApp.evaluate(() => (globalThis as MacTestGlobal).macGrantTest.reads), { timeout: 4000 })
        .toBeGreaterThan(before)
    }
    await page.keyboard.press('Meta+,')
    const nav = page.locator('nav[aria-label="Secciones de ajustes"]')
    await expectVisible(nav)
    await nav.getByRole('button', { name: 'Control del Mac', exact: true }).click({ timeout: 5000 })
    const ask = page.getByRole('button', { name: 'Dar permisos', exact: true })
    const ready = page.getByText('Listo', { exact: true })
    await expectVisible(page.getByText(/No se pudieron comprobar los permisos/), 5000)
    await expectCount(ask, 0)
    await set('different')
    await expectVisible(page.getByText(/La app reconoce Grabación de pantalla/), 5000)
    await expectCount(ask, 0)
    await set('old')
    await set('ready')
    await expectCount(ready, 2, 5000)
    await electronApp.evaluate(() => (globalThis as MacTestGlobal).macGrantTest.finish())
    await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
    await expectCount(ready, 2)
    await expectCount(ask, 0)
    await set('revoked')
    await expectCount(ask, 1, 5000)
    await expectCount(ready, 1, 5000)
    // El sistema hace efectiva la concesión después de recuperar el foco.
    // No se emite un segundo evento de retorno ni se pulsa «Volver a comprobar».
    await electronApp.evaluate(() => {
      const ctx = (globalThis as MacTestGlobal).macGrantTest
      ctx.mode = 'ready'
    })
    await expectCount(ready, 2, 5000)
    await expectCount(ask, 0)
    expect(await electronApp.evaluate(() => (globalThis as MacTestGlobal).macGrantTest.requests)).toBe(0)
  })
})

describe.skipIf(process.platform !== 'darwin')('Resultado de reparación al cambiar el permiso pendiente', () => {
  const app = useApp()
  it('mantiene el resultado parcial después de releer el acceso y lo quita al quedar listo', async () => {
    const { electronApp, page } = app()
    await electronApp.evaluate(({ ipcMain }) => {
      const ctx = { repairs: 0, requests: 0, ready: false }
      Object.assign(globalThis, { testPartialGrant: ctx })
      for (const name of ['computer:status', 'computer:requestPermissions', 'computer:repairPermissions']) ipcMain.removeHandler(name)
      ipcMain.handle('computer:status', () => ({
        ok: true,
        data: { helperOk: true, accessibility: ctx.repairs > 0, screenRecording: ctx.ready, screens: [] }
      }))
      ipcMain.handle('computer:requestPermissions', () => {
        ctx.requests++
        return { ok: false, error: 'Solicitud inesperada' }
      })
      ipcMain.handle('computer:repairPermissions', () => {
        ctx.repairs++
        return { ok: true, data: 'partial' }
      })
    })
    await page.keyboard.press('Meta+,')
    const nav = page.locator('nav[aria-label="Secciones de ajustes"]')
    await expectVisible(nav)
    await nav.getByRole('button', { name: 'Control del Mac', exact: true }).click({ timeout: 5000 })
    const revisar = page.getByRole('button', { name: 'Reparar permisos…', exact: true })
    const estado = page.getByText(/Solo se restableció Accesibilidad/)
    const listo = page.getByText('Listo', { exact: true })
    await page.getByRole('button', { name: 'Los permisos no se activan', exact: true }).click({ timeout: 5000 })
    await revisar.click({ timeout: 5000 })
    await expectCount(listo, 1, 5000)
    await expectVisible(estado, 4000)
    await expectCount(revisar, 0)
    const cuenta = await electronApp.evaluate(() => {
      const ctx = (globalThis as typeof globalThis & { testPartialGrant: { ready: boolean; requests: number; repairs: number } })
        .testPartialGrant
      ctx.ready = true
      return { requests: ctx.requests, repairs: ctx.repairs }
    })
    expect(cuenta).toEqual({ requests: 0, repairs: 1 })
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expectCount(listo, 2, 5000)
    await expectCount(estado, 0)
  })
})

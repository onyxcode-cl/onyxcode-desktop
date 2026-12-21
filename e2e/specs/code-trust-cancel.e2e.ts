// Code: denegar la confianza de una carpeta no deja nada a medias; abrir otra después deja Code usable.
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { useApp } from '../lib/harness'
import { MODE } from '../lib/launch'
import { rmTemp } from '../lib/limpieza'
import { makeGitRepo } from '../lib/fase6'
import { stubDialog } from '../lib/dialogs'
import { storeState } from '../lib/stores'
import { expectCount, expectVisible } from '../lib/wait'

// Usa los ganchos `__lazunoxE2E` (solo en desarrollo): en producción se omite.
describe.skipIf(MODE !== 'dev')('Code: cancelar la confianza y abrir otra carpeta', () => {
  const app = useApp()
  const repoA = makeGitRepo('lazunox-e2e-trust-a-')
  const repoB = makeGitRepo('lazunox-e2e-trust-b-')
  afterAll(() => {
    for (const d of [repoA, repoB]) rmTemp(d)
  })

  it('cancelar → otra carpeta → Code se puede usar', async () => {
    const a = app()
    await a.page.locator('nav[aria-label="Modo"]').getByRole('button', { name: 'Code' }).click()
    const dlg = a.page.getByRole('alertdialog', { name: '¿Confiar en esta carpeta?' })

    await stubDialog(a.electronApp, { openPaths: [repoA] })
    await a.page
      .getByRole('button', { name: /Abrir carpeta/ })
      .first()
      .click()
    await expectVisible(dlg)
    await a.page.getByRole('button', { name: 'Cancelar' }).click()
    await expectCount(dlg, 0)
    expect(await storeState(a.page, 'useCode', 'directory')).toBeNull()
    expect(await storeState<string[]>(a.page, 'useCode', 'trustedFolders')).toEqual([])

    await stubDialog(a.electronApp, { openPaths: [repoB] })
    await a.page
      .getByRole('button', { name: /Abrir carpeta/ })
      .first()
      .click()
    await expectVisible(dlg)
    await a.page.getByRole('button', { name: 'Confiar y continuar' }).click()
    await expect.poll(() => storeState(a.page, 'useCode', 'directory'), { timeout: 15_000 }).toBe(repoB)

    const box = a.page.getByPlaceholder(/Pide un cambio en el código/)
    await expectVisible(box, 20_000)
    await box.fill('hola tras cancelar')
    await a.page.getByRole('button', { name: 'Enviar' }).click()
    await expectVisible(a.page.getByText('Respuesta simulada: hola tras cancelar'), 30_000)
  })

  it('con un proyecto abierto: cancelar otra carpeta deja el foco donde estaba y luego otra abre bien', async () => {
    const a = app()
    const repoC = makeGitRepo('lazunox-e2e-trust-c-')
    const repoD = makeGitRepo('lazunox-e2e-trust-d-')
    try {
      const dlg = a.page.getByRole('alertdialog', { name: '¿Confiar en esta carpeta?' })
      await stubDialog(a.electronApp, { openPaths: [repoC] })
      await a.page.getByRole('button', { name: 'Abrir carpeta' }).first().click()
      await expectVisible(dlg)
      await a.page.getByRole('button', { name: 'Cancelar' }).click()
      await expectCount(dlg, 0)
      expect(await storeState(a.page, 'useCode', 'directory')).toBe(repoB)
      expect(await storeState<string[]>(a.page, 'useCode', 'openDirectories')).toEqual([repoB])

      await stubDialog(a.electronApp, { openPaths: [repoD] })
      await a.page.getByRole('button', { name: 'Abrir carpeta' }).first().click()
      await expectVisible(dlg)
      await a.page.getByRole('button', { name: 'Confiar y continuar' }).click()
      await expect.poll(() => storeState(a.page, 'useCode', 'directory'), { timeout: 15_000 }).toBe(repoD)
      const box = a.page.getByPlaceholder(/Pide un cambio en el código/)
      await expectVisible(box, 20_000)
      await box.fill('segundo mensaje')
      await a.page.getByRole('button', { name: 'Enviar' }).click()
      await expectVisible(a.page.getByText('Respuesta simulada: segundo mensaje'), 30_000)
    } finally {
      for (const d of [repoC, repoD]) rmTemp(d)
    }
  })

  it('arranque con un proyecto restaurado sin confianza: cancelar no lo deja enfocado y otra carpeta funciona', async () => {
    const a = app()
    const repoE = makeGitRepo('lazunox-e2e-trust-e-')
    const repoF = makeGitRepo('lazunox-e2e-trust-f-')
    try {
      await a.page.evaluate((dir) => {
        localStorage.setItem('code.projects', JSON.stringify({ v: 1, open: [dir], focus: dir }))
        localStorage.setItem('code.project', dir)
        localStorage.setItem('code.trustedFolders', '[]')
      }, repoE)
      await a.page.reload() // el modo Code ya es el activo tras recargar
      const dlg = a.page.getByRole('alertdialog', { name: '¿Confiar en esta carpeta?' })
      await expectVisible(dlg, 20_000)
      await a.page.getByRole('button', { name: 'Cancelar' }).click()
      await expectCount(dlg, 0)
      // Nada enfocado ni abierto sin confianza: vuelve la pantalla de elegir proyecto y no hay compositor para esa carpeta.
      await expect.poll(() => storeState(a.page, 'useCode', 'directory')).toBeNull()
      expect(await storeState<string[]>(a.page, 'useCode', 'openDirectories')).toEqual([])
      expect(await storeState<string[]>(a.page, 'useCode', 'trustedFolders')).toEqual([])
      await expectCount(a.page.getByPlaceholder(/Pide un cambio en el código/), 0)
      // Otra carpeta después funciona y Code queda usable.
      await stubDialog(a.electronApp, { openPaths: [repoF] })
      await a.page
        .getByRole('button', { name: /Abrir carpeta/ })
        .first()
        .click()
      await expectVisible(dlg)
      await a.page.getByRole('button', { name: 'Confiar y continuar' }).click()
      await expect.poll(() => storeState(a.page, 'useCode', 'directory'), { timeout: 15_000 }).toBe(repoF)
      const box = a.page.getByPlaceholder(/Pide un cambio en el código/)
      await expectVisible(box, 20_000)
      await box.fill('tras denegar al arrancar')
      await a.page.getByRole('button', { name: 'Enviar' }).click()
      await expectVisible(a.page.getByText('Respuesta simulada: tras denegar al arrancar'), 30_000)
    } finally {
      for (const d of [repoE, repoF]) rmTemp(d)
    }
  })

  // W-A2 (R2): el motor arranca un conector `local` del proyecto apenas CARGA la carpeta, antes de usar ninguna herramienta
  // (ver docs/SEGURIDAD.md §2.2). El escaneo que alimenta este diálogo es SOLO lectura de disco: nunca pasa por el motor, así
  // que nombra el conector sin que nada de la carpeta haya podido ejecutarse (el archivo que crearía ese conector si corriera
  // no existe, ni antes ni después de ver el diálogo). «Cancelar» tampoco abre el proyecto.
  it('carpeta con un conector: el diálogo lo nombra y «Cancelar» no deja que nada de la carpeta se ejecute', async () => {
    const a = app()
    const repoG = makeGitRepo('lazunox-e2e-trust-scan-')
    const repoH = makeGitRepo('lazunox-e2e-trust-ctl-')
    const marker = join(repoG, 'MARCA-R2')
    const before = await storeState(a.page, 'useCode', 'directory')
    const requestsFor = async (dir: string) =>
      (await a.fake.requests({ limit: 1000 })).filter(
        (r) => r.directory === dir || (r.path === '/lazunox/trust' && (r.body as { directory?: string } | null)?.directory === dir)
      )
    try {
      writeFileSync(
        join(repoG, 'opencode.json'),
        JSON.stringify({
          mcp: { midemo: { type: 'local', command: ['node', '-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x')`] } }
        })
      )
      const dlg = a.page.getByRole('alertdialog', { name: '¿Confiar en esta carpeta?' })
      await stubDialog(a.electronApp, { openPaths: [repoG] })
      await a.page
        .getByRole('button', { name: /Abrir carpeta/ })
        .first()
        .click()
      await expectVisible(dlg)
      await expectVisible(dlg.getByText('midemo'))
      await expectVisible(dlg.getByText('node -e •••', { exact: true }))
      // Se muestran el programa y la bandera, pero se oculta el valor completo del script.
      expect(await dlg.textContent()).not.toContain('writeFileSync')
      expect(await dlg.textContent()).not.toContain('MARCA-R2')
      expect(existsSync(marker)).toBe(false)
      // Con el diálogo abierto el motor (falso) no recibió ninguna petición de esa carpeta.
      expect(await requestsFor(repoG)).toEqual([])

      await a.page.getByRole('button', { name: 'Cancelar' }).click()
      await expectCount(dlg, 0)
      // No se abrió (la carpeta sigue igual que antes de intentar abrir ésta; en este punto del spec puede ser `null` o una
      // carpeta ya confiada de una prueba anterior).
      expect(await storeState(a.page, 'useCode', 'directory')).toBe(before)
      expect(existsSync(marker)).toBe(false)
      expect(await requestsFor(repoG)).toEqual([])

      // Control positivo: con una carpeta ACEPTADA el mismo filtro sí ve peticiones al motor falso (así la comprobación anterior no pasa en vacío).
      await stubDialog(a.electronApp, { openPaths: [repoH] })
      await a.page
        .getByRole('button', { name: /Abrir carpeta/ })
        .first()
        .click()
      await expectVisible(dlg)
      await a.page.getByRole('button', { name: 'Confiar y continuar' }).click()
      await expect.poll(async () => (await requestsFor(repoH)).length, { timeout: 15_000 }).toBeGreaterThan(0)
    } finally {
      rmTemp(repoH)
      rmTemp(repoG)
    }
  })
})

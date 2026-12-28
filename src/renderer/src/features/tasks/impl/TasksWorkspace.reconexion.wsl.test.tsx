// @vitest-environment jsdom
/**
 * Los mismos casos de `TasksWorkspace.reconexion.test.tsx` con la conexión de Windows. Cubren allí lo que el recorrido de la app no puede
 * (`e2e/win-skip.json`): en Windows el motor aislado arranca dentro de la distro y el falso no lo sustituye.
 */
import { expect, it } from 'vitest'

Object.assign(globalThis, { vistaWsl: true })
await import('./TasksWorkspace.reconexion.test')

it('la vista usa la conexión de Windows: la app nombra C:\\… y el motor /win/c/…', async () => {
  const { useTasks } = await import('./store')
  const { sdkDir } = await import('./conn-paths')
  expect((window as unknown as { api: { platform: string } }).api.platform).toBe('win32')
  expect(useTasks.getState().folder).toBe('C:\\trabajo')
  expect(sdkDir('C:\\trabajo')).toBe('/win/c/trabajo')
})

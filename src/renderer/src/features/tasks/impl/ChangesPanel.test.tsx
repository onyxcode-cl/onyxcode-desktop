// @vitest-environment jsdom
/**
 * «Cambios en archivos» y la tarjeta de edición: lo que `restore.e2e.ts` comprueba de la interfaz, con la conexión de cada plataforma. En
 * Windows main recibe la carpeta `C:\…` y las rutas de la distro se muestran traducidas.
 */
import { vi } from 'vitest'

vi.hoisted(() => vi.unstubAllGlobals())
vi.mock('../../../lib/notify', () => ({ sendNotification: vi.fn(), setAttentionCount: vi.fn() }))
const cw = vi.hoisted(() => vi.fn())
vi.mock('../bridge', async (orig) => ({ ...(await orig<typeof import('../bridge')>()), cw }))

import type { PermissionRequest } from '@opencode-ai/sdk/v2/client'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount, type Mounted } from '../../../../../test/dom-render'
import { ConfirmDialogHost } from '../../../components/ConfirmDialog'
import { applyLangPref } from '../../../lib/i18n'
import { ChangesSection } from './ChangesPanel'
import { describePermission } from './PermissionPrompt'
import { showPath } from './conn-paths'
import { RestoreNotices } from './RestoreNotices'
import { useTasks } from './store'

const PLATFORMS = [
  { name: 'Mac', platform: 'darwin', folder: '/w', directory: '/w', shown: '/w/a.txt', pathMap: { kind: 'identity' } },
  {
    name: 'Windows',
    platform: 'win32',
    folder: 'C:\\w',
    directory: '/win/c/w',
    shown: 'C:\\w\\a.txt',
    pathMap: { kind: 'wsl', mounts: [{ win: 'C:\\w', linux: '/win/c/w' }] }
  }
]
const change = (path: string, status: string, extra: object = {}): object => ({
  path,
  status,
  additions: 1,
  deletions: 0,
  binary: false,
  restorable: true,
  ...extra
})
const PATCH = '--- a.txt\n+++ a.txt\n@@ -1,2 +1,2 @@\n uno\n-dos\n+DOS\n'

let mounted: Mounted
const button = (name: string): HTMLButtonElement =>
  Array.from(document.querySelectorAll('button')).find((b) => (b.textContent ?? '').trim().endsWith(name))!
const click = (name: string): Promise<void> => act(async () => button(name).click())
const channel = (name: string): unknown[] => cw.mock.calls.filter(([c]) => c === name).map(([, payload]) => payload)

describe.each(PLATFORMS.map((p) => [p.name, p] as const))(
  'Cambios en archivos (%s)',
  (_name, { platform, folder, directory, shown, pathMap }) => {
    beforeEach(async () => {
      applyLangPref('es')
      Object.defineProperty(window, 'api', { configurable: true, value: { platform, capsFlags: { tasksWin: true } } })
      cw.mockReset()
      cw.mockImplementation(async (name: string, payload: { pointId?: string }) => {
        if (name === 'tasks:restore:list') return [{ id: 'aa11', createdAt: 1, label: 'x', status: 'ok', files: 2 }]
        if (name === 'tasks:restore:changes')
          return {
            truncated: false,
            changes: [change('a.txt', 'modified', { patch: PATCH }), change('sub/b.txt', 'added'), change('c.txt', 'deleted')]
          }
        if (name === 'tasks:restore:apply')
          return { restored: 2, trashed: 1, failed: [], undoPointId: payload.pointId === 'aa11' ? 'bb22' : 'cc33' }
        return undefined
      })
      useTasks.setState(useTasks.getInitialState())
      useTasks.setState({
        folder,
        conn: { folder, directory, pathMap, baseUrl: 'http://x', authorization: 'x' } as never,
        client: {} as never,
        activeTaskId: 's'
      })
      mounted = mount(
        <>
          <ChangesSection sessionID="s" busy={false} />
          <RestoreNotices taskId="s" />
          <ConfirmDialogHost />
        </>
      )
      await act(async () => undefined)
    })
    afterEach(() => {
      mounted.unmount()
      Reflect.deleteProperty(window, 'api')
    })

    it('enseña los tres cambios y la diferencia al abrir uno', async () => {
      expect(channel('tasks:restore:changes')).toEqual([{ folder, pointId: 'aa11' }])
      expect(mounted.host.querySelectorAll('li')).toHaveLength(3)
      for (const text of ['Modificado', 'Nuevo', 'Eliminado']) expect(mounted.host.textContent).toContain(text)
      await act(async () => mounted.q<HTMLButtonElement>('button[title="a.txt"]')!.click())
      expect(mounted.q('table')?.textContent).toContain('DOS')
    })

    it('deshacer pide confirmación, usa la carpeta de la app y rehacer aplica el punto anterior', async () => {
      await click('Deshacer los cambios de esta tarea')
      expect(channel('tasks:restore:apply')).toEqual([])
      await click('Deshacer cambios')
      expect(channel('tasks:restore:apply')).toEqual([{ folder, pointId: 'aa11' }])
      expect(mounted.host.textContent).toContain('Cambios deshechos: 2 restaurados, 1 enviados a la Papelera.')
      await click('Rehacer')
      expect(channel('tasks:restore:apply')).toEqual([
        { folder, pointId: 'aa11' },
        { folder, pointId: 'bb22' }
      ])
      expect(mounted.host.textContent).toContain('Cambios rehechos')
    })

    it('la tarjeta de edición muestra la ruta como la conoce la persona', () => {
      const request = {
        id: 'per_1',
        sessionID: 's',
        permission: 'edit',
        patterns: ['a.txt'],
        metadata: { filepath: `${directory}/a.txt`, diff: PATCH },
        always: []
      } as PermissionRequest
      expect(describePermission(request, [], showPath)).toMatchObject({ detail: shown, diff: PATCH })
    })
  }
)

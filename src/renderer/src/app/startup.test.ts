import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { rel, walk } from '../../remote/pwa-graph'

it('el escritorio puede abrir Chat sin descargar las vistas secundarias ni el terminal', () => {
  const { files, dynamic } = walk([resolve(__dirname, '../main.tsx')], {})
  const deferred = new Set([...dynamic].map(rel))
  const initial = new Set([...files].map(rel))
  expect(initial).toContain('src/renderer/src/app/App.tsx')
  expect(initial).not.toContain('src/renderer/src/app/mobile/MobileShell.tsx')
  const views = [
    'code/impl/CodeWorkspace.tsx',
    'tasks/impl/TasksWorkspace.tsx',
    'tasks/impl/TasksSidebar.tsx',
    'routines/impl/RoutinesView.tsx',
    'gallery/impl/GalleryView.tsx',
    'settings/impl/SettingsView.tsx'
  ]
  for (const view of views) {
    const path = 'src/renderer/src/features/' + view
    expect(deferred, view).toContain(path)
    expect(initial, view).not.toContain(path)
  }
  expect(initial).not.toContain('src/renderer/src/features/code/impl/panels/terminalRegistry.ts')
})

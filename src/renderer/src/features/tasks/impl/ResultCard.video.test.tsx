// @vitest-environment jsdom
/** La tarjeta de Overdrive nunca da por revisado un MP4 cuya revisión no llegó, y los avisos no dependen de la miniatura. */
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TasksDeliverable } from '@shared/ipc-tasks'
import type { VideoFilePreview } from '@shared/ipc-extras'
import { mount, type Mounted } from '../../../../../test/dom-render'

const h = vi.hoisted(() => ({ cw: vi.fn() }))
vi.mock('../bridge', () => ({ cw: h.cw, onTasks: () => () => undefined, hasTasksBridge: () => true }))
vi.mock('./FileReview', () => ({ FileReview: () => null }))

import { useTasks } from './store'
import { ResultCard } from './ResultCard'

const LISTO = 'Listo: esto es lo que dejé'
const CON_AVISOS = 'Listo con avisos'
const REVISANDO = 'Revisando el video…'
const SIN_REVISAR = 'Listo, con video sin revisar'

/** Lo que main sabe de cada MP4: `[]` = revisado y limpio, sin entrada = nunca revisado. */
let registro: Record<string, string[]>
/** Extracciones de miniatura en curso, que terminan a mano. */
let extracciones: Map<string, { ok: () => void; falla: () => void }>
/** Respuesta pendiente del registro (solo las rutas que la prueba retiene). */
let retenidas: Map<string, () => void>
let retener: Set<string>
let mounted: Mounted | undefined

const video = (path: string): VideoFilePreview => ({ duration: 15, ...(registro[path] ? { warnings: registro[path] } : {}) })

/** Main de mentira con dos cupos de miniatura: sin turno libre, quien no espera recibe el video vacío. */
beforeEach(() => {
  registro = {}
  extracciones = new Map()
  retenidas = new Map()
  retener = new Set()
  Object.assign(window, { api: { platform: 'darwin' } })
  h.cw.mockReset().mockImplementation((channel: string, req: { path: string; posters?: boolean }) => {
    if (channel !== 'tasks:previewFile') return Promise.resolve(undefined)
    const { path } = req
    if (req.posters === false) {
      if (!retener.has(path)) return Promise.resolve({ path, video: video(path) })
      return new Promise((resolve) => retenidas.set(path, () => resolve({ path, video: video(path) })))
    }
    if (extracciones.size >= 2 && !req.posters) return Promise.resolve({ path, video: undefined })
    return new Promise((resolve, reject) =>
      extracciones.set(path, {
        ok: () => resolve({ path, video: { ...video(path), poster: 'data:image/jpeg;base64,x' } }),
        falla: () => reject(new Error('sin miniatura'))
      })
    )
  })
})
afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  vi.useRealTimers()
})

const mp4 = (name: string, mtime: number): TasksDeliverable => ({ path: `/p/${name}`, relPath: name, size: 1000, mtime })
const flush = async (): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
}
async function abrir(files: TasksDeliverable[], taskId = 't'): Promise<void> {
  useTasks.setState({ deliverables: { [taskId]: files } })
  mounted = mount(<ResultCard taskId={taskId} />)
  await flush()
}
const texto = (): string => mounted!.host.textContent ?? ''
const tarjeta = (): string => mounted!.q('[data-testid="result-card"]')!.className
const revisiones = (): number => h.cw.mock.calls.filter(([, req]) => (req as { posters?: boolean }).posters === false).length

it('con dos miniaturas en curso, el tercer MP4 muestra sus avisos y la tarjeta no dice que está todo bien', async () => {
  registro = { '/p/uno.mp4': [], '/p/dos.mp4': [], '/p/tres.mp4': ['Texto fuera de su caja'] }
  await abrir([mp4('uno.mp4', 3), mp4('dos.mp4', 2), mp4('tres.mp4', 1)])
  expect(extracciones.size).toBe(2)
  expect(texto()).toContain('Avisos sin corregir: Texto fuera de su caja')
  expect(texto()).toContain(CON_AVISOS)
  expect(texto()).not.toContain(LISTO)
  expect(tarjeta()).toContain('border-warning')
})

it('un MP4 con avisos que no entra en las tres primeras filas también se ve', async () => {
  registro = { '/p/uno.mp4': [], '/p/dos.mp4': [], '/p/tres.mp4': [], '/p/cuatro.mp4': ['Sin pista de audio'] }
  await abrir([mp4('uno.mp4', 4), mp4('dos.mp4', 3), mp4('tres.mp4', 2), mp4('cuatro.mp4', 1)])
  expect(texto()).toContain(CON_AVISOS)
  expect(texto()).toContain('cuatro.mp4')
  expect(texto()).toContain('Avisos sin corregir: Sin pista de audio')
})

it('si la miniatura falla, los avisos siguen saliendo', async () => {
  registro = { '/p/uno.mp4': ['Texto fuera de su caja'] }
  await abrir([mp4('uno.mp4', 1)])
  await act(async () => extracciones.get('/p/uno.mp4')!.falla())
  await flush()
  expect(texto()).toContain('Avisos sin corregir: Texto fuera de su caja')
  expect(texto()).toContain(CON_AVISOS)
})

it('mientras la revisión no llega dice que está revisando; al llegar limpia, pasa sola a lista', async () => {
  registro = { '/p/uno.mp4': [] }
  retener.add('/p/uno.mp4')
  await abrir([mp4('uno.mp4', 1)])
  expect(texto()).toContain(REVISANDO)
  expect(texto()).not.toContain(LISTO)
  expect(tarjeta()).not.toContain('border-success')
  await act(async () => retenidas.get('/p/uno.mp4')!())
  await flush()
  expect(texto()).toContain(LISTO)
  expect(texto()).not.toContain(REVISANDO)
  expect(tarjeta()).toContain('border-success')
})

it('un MP4 sin revisión registrada, o cuya consulta falla, no se presenta como revisado', async () => {
  await abrir([mp4('ajeno.mp4', 1)])
  expect(texto()).toContain(SIN_REVISAR)
  expect(texto()).not.toContain(LISTO)
  expect(tarjeta()).not.toContain('border-success')
  mounted!.unmount()
  h.cw.mockReset().mockRejectedValue(new Error('carpeta movida'))
  await abrir([mp4('ajeno.mp4', 1)])
  expect(texto()).toContain(SIN_REVISAR)
  expect(texto()).not.toContain(REVISANDO)
})

it('si main no responde, deja de revisar tras un plazo sin insistir; una respuesta tardía todavía vale', async () => {
  vi.useFakeTimers()
  registro = { '/p/uno.mp4': ['Sin pista de audio'] }
  retener.add('/p/uno.mp4')
  await abrir([mp4('uno.mp4', 1)])
  expect(texto()).toContain(REVISANDO)
  await act(async () => vi.advanceTimersByTimeAsync(60_000))
  expect(texto()).toContain(SIN_REVISAR)
  expect(texto()).not.toContain(REVISANDO)
  expect(revisiones()).toBe(1)
  await act(async () => retenidas.get('/p/uno.mp4')!())
  await flush()
  expect(texto()).toContain('Avisos sin corregir: Sin pista de audio')
  expect(revisiones()).toBe(1)
})

it('al refrescar los entregables se vuelve a consultar; si esa consulta falla, se conservan los avisos', async () => {
  await abrir([mp4('uno.mp4', 1)])
  expect(texto()).toContain(SIN_REVISAR)
  registro = { '/p/uno.mp4': ['Texto fuera de su caja'] }
  await act(async () => useTasks.setState({ deliverables: { t: [mp4('uno.mp4', 1)] } }))
  await flush()
  expect(texto()).toContain(CON_AVISOS)
  h.cw.mockReset().mockRejectedValue(new Error('ocupado'))
  await act(async () => useTasks.setState({ deliverables: { t: [mp4('uno.mp4', 1)] } }))
  await flush()
  expect(texto()).toContain('Avisos sin corregir: Texto fuera de su caja')
})

it('cambiar de tarea con la revisión en curso no lleva nada a la otra; al volver, sus avisos están', async () => {
  registro = { '/p/a.mp4': ['Texto fuera de su caja'], '/p/b.mp4': [] }
  retener.add('/p/a.mp4')
  useTasks.setState({ deliverables: { A: [mp4('a.mp4', 1)], B: [mp4('b.mp4', 1)] } })
  mounted = mount(<ResultCard taskId="A" />)
  await flush()
  mounted.rerender(<ResultCard taskId="B" />)
  await flush()
  await act(async () => retenidas.get('/p/a.mp4')?.())
  await flush()
  expect(texto()).toContain('b.mp4')
  expect(texto()).toContain(LISTO)
  expect(texto()).not.toContain('a.mp4')
  expect(texto()).not.toContain('Texto fuera de su caja')
  retener.clear()
  mounted.rerender(<ResultCard taskId="A" />)
  await flush()
  expect(texto()).toContain('Avisos sin corregir: Texto fuera de su caja')
  expect(texto()).toContain(CON_AVISOS)
})

it('las miniaturas van de dos en dos y la tercera llega al liberarse un turno', async () => {
  registro = { '/p/uno.mp4': [], '/p/dos.mp4': [], '/p/tres.mp4': [] }
  await abrir([mp4('uno.mp4', 3), mp4('dos.mp4', 2), mp4('tres.mp4', 1)])
  expect([...extracciones.keys()]).toEqual(['/p/uno.mp4', '/p/dos.mp4'])
  await act(async () => extracciones.get('/p/uno.mp4')!.falla())
  await flush()
  await act(async () => extracciones.get('/p/tres.mp4')!.ok())
  await flush()
  expect(mounted!.qa('img')).toHaveLength(1)
  expect(texto()).toContain(LISTO)
})

it('reemplazo del mismo peso y hora sin revisión nueva: la tarjeta deja de estar en verde', async () => {
  registro = { '/p/uno.mp4': [] }
  await abrir([mp4('uno.mp4', 1)])
  expect(texto()).toContain(LISTO)
  registro = {}
  await act(async () => useTasks.setState({ deliverables: { t: [mp4('uno.mp4', 1)] } }))
  await flush()
  expect(texto()).toContain(SIN_REVISAR)
  expect(texto()).not.toContain(LISTO)
})

it('la revisión y la miniatura de la versión anterior que llegan tarde no pintan la nueva', async () => {
  registro = { '/p/uno.mp4': [] }
  retener.add('/p/uno.mp4')
  await abrir([mp4('uno.mp4', 1)])
  const revisionVieja = retenidas.get('/p/uno.mp4')!
  const miniaturaVieja = extracciones.get('/p/uno.mp4')!
  extracciones.clear()
  await act(async () => useTasks.setState({ deliverables: { t: [mp4('uno.mp4', 2)] } }))
  await flush()
  await act(async () => {
    revisionVieja()
    miniaturaVieja.ok()
  })
  await flush()
  expect(texto()).toContain(REVISANDO)
  expect(texto()).not.toContain(LISTO)
  expect(mounted!.qa('img')).toHaveLength(0)
  registro = { '/p/uno.mp4': ['Sin pista de audio'] }
  await act(async () => retenidas.get('/p/uno.mp4')!())
  await flush()
  expect(texto()).toContain('Avisos sin corregir: Sin pista de audio')
})

it('una consulta fallida nunca conserva el verde', async () => {
  registro = { '/p/uno.mp4': [] }
  await abrir([mp4('uno.mp4', 1)])
  h.cw.mockReset().mockRejectedValue(new Error('ocupado'))
  await act(async () => useTasks.setState({ deliverables: { t: [mp4('uno.mp4', 1)] } }))
  await flush()
  expect(texto()).toContain(SIN_REVISAR)
})

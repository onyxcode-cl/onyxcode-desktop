/**
 * Una receta de Chat y una de Code en cada modo, con el planificador real. El motor simulado aplica las reglas como el de verdad (agente y
 * después sesión, gana la última): lo que cada acción encuentra depende solo de lo que el planificador le mandó.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface Rule {
  permission: string
  pattern: string
  action: 'allow' | 'ask' | 'deny'
}
interface Step {
  permission: string
  value: string
  /** Lo hace el ayudante web, en su propia sesión. */
  helper?: true
}

const state = vi.hoisted(() => ({ dir: '', disableAutoMode: false }))
vi.mock('../tasks/policy', () => ({ loadManagedPolicy: () => ({ disableAutoMode: state.disableAutoMode }) }))
vi.mock('electron', () => ({
  app: { getPath: () => state.dir, getAppPath: () => state.dir, isPackaged: false, getVersion: () => '0' },
  Notification: class {
    static isSupported = (): boolean => false
  },
  powerMonitor: { on: () => undefined, removeListener: () => undefined }
}))

const engine = vi.hoisted(() => ({ client: {} as Record<string, unknown> }))
vi.mock('@opencode-ai/sdk/v2/client', () => ({ createOpencodeClient: () => engine.client }))

import type { RoutineInput, RoutineRunRecord } from '@shared/ipc-tasks'
import { buildRecipeInput, recipeById } from '@shared/routine-recipes'
import { DEFAULT_SETTINGS } from '@shared/types'
import { SchedulerService } from './service'

const model = { providerID: 'p', modelID: 'm' }
const AGENTS: Record<'chat' | 'code' | 'helper', Rule[]> = {
  chat: [
    { permission: '*', pattern: '*', action: 'deny' },
    { permission: 'webfetch', pattern: '*', action: 'allow' },
    { permission: 'websearch', pattern: '*', action: 'allow' }
  ],
  code: [
    { permission: '*', pattern: '*', action: 'allow' },
    { permission: 'external_directory', pattern: '*', action: 'ask' }
  ],
  helper: [
    { permission: '*', pattern: '*', action: 'deny' },
    { permission: 'webfetch', pattern: '*', action: 'ask' },
    { permission: 'websearch', pattern: '*', action: 'ask' }
  ]
}

let project: string
let svc: SchedulerService

beforeEach(() => {
  vi.useFakeTimers()
  state.dir = mkdtempSync(join(tmpdir(), 'sched-recetas-datos-'))
  project = mkdtempSync(join(tmpdir(), 'sched-recetas-proyecto-'))
  svc = new SchedulerService({
    getMainConnection: async () => ({ baseUrl: 'http://prueba', authorization: 'x' }),
    chatDirectory: state.dir,
    tasks: {} as never,
    getSettings: () => ({ ...DEFAULT_SETTINGS, learningEnabled: false })
  })
})
afterEach(() => {
  vi.useRealTimers()
  state.disableAutoMode = false
  for (const dir of [state.dir, project]) rmSync(dir, { recursive: true, force: true })
})

/** Ejecuta la rutina guardada y devuelve qué se hizo, qué se rechazó y lo que lee la persona. */
async function runRoutine(
  input: RoutineInput,
  steps: Step[],
  found = '',
  legacy = false
): Promise<{ done: string[]; refused: string[]; end: RoutineRunRecord }> {
  const done: string[] = []
  const refused: string[] = []
  const pending = new Map<string, Step>()
  let session: Rule[] = []
  let sentAt = 0
  engine.client = {
    config: { providers: async () => ({ error: 'sin catálogo' }) },
    session: {
      create: async (a: { permission?: Rule[] }) => {
        session = a.permission ?? []
        return { data: { id: 'raiz' } }
      },
      promptAsync: async () => {
        sentAt = Date.now()
        steps.forEach((s, i) => {
          const rules = s.helper ? AGENTS.helper : [...AGENTS[input.mode as 'chat' | 'code'], ...session]
          const action = rules.findLast((r) => (r.permission === '*' || r.permission === s.permission) && r.pattern === '*')?.action
          if (action === 'allow') done.push(s.value)
          else if (action === 'ask') pending.set(`q${i}`, s)
          else throw new Error(`el agente no tiene ${s.permission}`)
        })
        return { data: {} }
      },
      status: async () => ({ data: pending.size > 0 ? { raiz: { type: 'busy' } } : {} }),
      children: async (a: { sessionID: string }) => ({ data: a.sessionID === 'raiz' ? [{ id: 'ayudante' }] : [] }),
      abort: async () => ({}),
      messages: async () => ({
        data: [
          { info: { id: 'u', role: 'user', time: { created: sentAt } }, parts: [{ type: 'text', text: input.prompt }] },
          {
            info: { id: 'a', role: 'assistant', parentID: 'u', time: { created: sentAt, completed: Date.now() } },
            parts: [
              { type: 'tool', tool: 'websearch', state: { status: 'completed', input: { query: 'x' }, output: found } },
              { type: 'text', text: 'Resumen listo.' }
            ]
          }
        ]
      })
    },
    permission: {
      list: async () => ({
        data: [...pending].map(([id, s]) => ({
          id,
          sessionID: s.helper ? 'ayudante' : 'raiz',
          permission: s.permission,
          patterns: [s.value],
          metadata: {}
        }))
      }),
      reply: async (a: { requestID: string; reply: string }) => {
        ;(a.reply === 'once' ? done : refused).push(pending.get(a.requestID)!.value)
        pending.delete(a.requestID)
        return { data: true }
      }
    },
    question: { list: async () => ({ data: [] }), reject: async () => ({ data: true }) }
  }
  const saved = svc.saveRoutine(input)
  // Guardada antes de que existiera el selector: el archivo no lleva modo.
  if (legacy) delete (svc as unknown as { get(id: string): RoutineInput }).get(saved.id).approvalMode
  const end = new Promise<RoutineRunRecord>((resolve) => {
    svc.on('run', (r: RoutineRunRecord) => {
      if (r.status !== 'running') resolve(r)
    })
  })
  svc.runNow(saved.id)
  await vi.advanceTimersByTimeAsync(15_000)
  return { done, refused, end: await end }
}

const recipe = (id: string, over: Partial<RoutineInput> = {}): RoutineInput => ({
  ...buildRecipeInput(recipeById(id)!, 'es', {}, model),
  ...over
})
const query = 'noticias de Chile hoy'
const page = 'https://www.example.org/nacional/plan-de-pensiones'
const helperQuery = 'reacciones al plan de pensiones'
const NEWS: Step[] = [
  { permission: 'websearch', value: query },
  { permission: 'webfetch', value: page },
  { permission: 'websearch', value: helperQuery, helper: true }
]
const odd = 'https://www.example.org/buscar?q=pensiones'

describe('receta de Chat: noticias-diarias', () => {
  it.each([false, true])('como viene, o guardada antes del selector (%s), busca y resume sin preguntar', async (legacy) => {
    const r = await runRoutine(recipe('noticias-diarias'), NEWS, '', legacy)
    expect(svc.list()[0].approvalMode).toBe(legacy ? undefined : 'bypass')
    expect(recipeById('noticias-diarias')!.approvalMode).toBe('bypass')
    expect(r).toMatchObject({ done: [query, page, helperQuery], refused: [] })
    expect(r.end).toMatchObject({ status: 'success', summary: 'Resumen listo.' })
  })

  it('en Aprobar por mí consulta lo sencillo, también su ayudante, y dice lo que faltó', async () => {
    const r = await runRoutine(recipe('noticias-diarias', { approvalMode: 'auto' }), [...NEWS, { permission: 'webfetch', value: odd }])
    expect(r).toMatchObject({ done: [query, page, helperQuery], refused: [odd] })
    expect(r.end.summary).toBe(
      `No había nadie para dar permiso, así que esto no se hizo: abrir una página web (${odd}). ` +
        'Para que lo haga sola, edita la rutina y elige «Acceso completo».\n\nResumen listo.'
    )
    expect(svc.inboxList()[0]).toMatchObject({ summary: r.end.summary, rejectedCount: 1 })
  })

  it('en Solicitar aprobación no consulta nada y lo cuenta', async () => {
    const r = await runRoutine(recipe('noticias-diarias', { approvalMode: 'manual' }), NEWS)
    expect(r).toMatchObject({ done: [], refused: [query, page, helperQuery] })
    expect(r.end.summary).toContain(`buscar en internet (${query}, …); abrir una página web (${page})`)
    expect(r.end.summary).toContain('elige «Acceso completo»')
  })
})

describe('receta de Code: repo-estado', () => {
  const log = 'git log --since="7 days ago"'
  const outside = '/otra/carpeta/*'
  const WORK: Step[] = [
    { permission: 'bash', value: log },
    { permission: 'edit', value: 'NOTAS.md' },
    { permission: 'external_directory', value: outside }
  ]

  it('como viene ejecuta y edita en su carpeta; salir de ella sigue protegido y no propone más permiso', async () => {
    const r = await runRoutine(recipe('repo-estado', { folder: project }), WORK)
    expect(r).toMatchObject({ done: [log, 'NOTAS.md'], refused: [outside] })
    expect(r.end.summary).toBe(
      `No había nadie para dar permiso, así que esto no se hizo: salir de su carpeta (${outside}).\n\nResumen listo.`
    )
  })

  it.each(['manual', 'auto'] as const)('en %s no ejecuta ni edita, y dice las dos cosas', async (approvalMode) => {
    const r = await runRoutine(recipe('repo-estado', { folder: project, approvalMode }), WORK)
    expect(r).toMatchObject({ done: [], refused: [log, 'NOTAS.md', outside] })
    expect(r.end.summary).toContain(`ejecutar un comando (${log}); cambiar un archivo (NOTAS.md); salir de su carpeta`)
    expect(r.end.summary).toContain('elige «Acceso completo»')
  })

  it('en Aprobar por mí solo abre una dirección que ya salió en la búsqueda, y nunca por un ayudante', async () => {
    const other = 'https://www.example.org/nacional/otra-nota'
    const r = await runRoutine(
      recipe('repo-estado', { folder: project, approvalMode: 'auto' }),
      [
        { permission: 'webfetch', value: page },
        { permission: 'webfetch', value: other },
        { permission: 'websearch', value: helperQuery, helper: true }
      ],
      `1. ${page} Plan de pensiones`
    )
    expect(r).toMatchObject({ done: [page], refused: [other, helperQuery] })
  })
})

describe('modo con el que se guarda una rutina', () => {
  const plain = (over: Partial<RoutineInput> = {}): RoutineInput => ({
    name: 'r',
    prompt: 'p',
    mode: 'chat',
    folder: null,
    model,
    schedule: { kind: 'daily', time: '09:00' },
    enabled: true,
    ...over
  })
  it('nueva sin elegir: Aprobar por mí, o Solicitar aprobación si la organización lo apagó', () => {
    expect(svc.saveRoutine(plain()).approvalMode).toBe('auto')
    state.disableAutoMode = true
    expect(svc.saveRoutine(plain()).approvalMode).toBe('manual')
  })
  it('editar sin mandar modo conserva el que tenía; cambiar de lugar de trabajo lo baja', () => {
    const { id } = svc.saveRoutine(plain({ approvalMode: 'bypass' }))
    expect(svc.saveRoutine(plain({ id, name: 'otro' })).approvalMode).toBe('bypass')
    expect(svc.saveRoutine(plain({ id, mode: 'code', folder: project })).approvalMode).toBe('manual')
  })
  it('Acceso completo en Chat y Code no concede el equipo', () => {
    for (const over of [{}, { mode: 'code', folder: project }] as const) {
      expect(svc.saveRoutine(plain({ ...over, approvalMode: 'bypass' })).fullAccess).not.toBe(true)
      expect(() => svc.saveRoutine(plain({ ...over, approvalMode: 'bypass', fullAccess: true, fullAccessConsentAt: 1 }))).toThrow()
    }
    expect(() => svc.saveRoutine(plain({ mode: 'tasks', folder: project, approvalMode: 'bypass' }))).toThrow()
  })
})

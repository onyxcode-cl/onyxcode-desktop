import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ToolPart } from '@opencode-ai/sdk/v2/client'
import { assistantMessage, makeSession, textPart, toolPart, userMessage } from '../../../../../test/fixtures/events'
import { ChatToolCall } from '../../chat/ChatToolCall'
import { ToolRow } from '../../code/impl/ToolCard'
import { useCode } from '../../code/impl/store'
import { useServer } from '../../../stores/server'
import { useSessions } from '../../../stores/sessions'
import { handleEvent, loadTask, useTasks } from './store'
import { doneWarning } from './done-warning'
import { groupActivityBySteps } from './util'
import { turnTodos, workProgress } from './work-progress'

const requested = ['Crear', 'Revisar'].map((content) => ({ content, priority: 'medium', status: 'completed' }))
const actual = [requested[0]!, { ...requested[1]!, status: 'in_progress' }]
function plan(metadata?: object, status = 'completed', id = 'p'): ToolPart {
  return toolPart(id, 'm2', 's', 'todowrite', {
    status,
    input: { todos: requested },
    metadata,
    output: '',
    error: 'Permiso rechazado',
    time: { start: 1, end: 2 }
  }) as ToolPart
}
const entries = (...parts: ToolPart[]) => [
  { info: userMessage('m1', 's'), parts: [] },
  { info: assistantMessage('m2', 's', { parentID: 'm1' }), parts }
]
const failed = plan({ todos: actual, verificacionesFallidas: [1] })

describe('Plan devuelto por el motor', () => {
  for (const [modo, render] of [
    ['Chat', (part: ToolPart) => renderToStaticMarkup(<ChatToolCall part={part} />)],
    ['Code', (part: ToolPart) => renderToStaticMarkup(<ToolRow part={part} root={null} />)]
  ] as const) {
    it(modo + ' muestra el resultado y no acredita planes en curso o rechazados', () => {
      expect(render(failed)).toContain('1/2 completadas')
      expect(render(plan({ todos: [] }))).not.toContain('2/2 completadas')
      for (const status of ['pending', 'running', 'error']) {
        expect(render(plan({ todos: requested }, status))).not.toContain('2/2 completadas')
      }
      expect(render(plan())).toContain('2/2 completadas')
    })
  }

  it('Overdrive usa el resultado en el panel, la nota, la actividad y el aviso al terminar', () => {
    const messages = entries(failed, toolPart('t', 'm2', 's', 'read', { status: 'completed', input: {} }) as ToolPart)
    expect(turnTodos(messages)).toEqual(actual)
    expect(workProgress(messages)).toMatchObject({ done: 1, total: 2, currentIdx: 1 })
    expect(groupActivityBySteps(messages)[0]?.title).toBe('Revisar')
    expect(doneWarning({ entries: messages, storeTodos: requested, files: [] })).toEqual({ kind: 'plan', left: 1 })
  })

  it('una lista vacía borra el plan anterior sin recuperar pasos guardados', () => {
    const messages = entries(failed, plan({ todos: [] }, 'completed', 'p2'))
    expect(turnTodos(messages)).toEqual([])
    expect(workProgress(messages).total).toBe(0)
    expect(doneWarning({ entries: messages, storeTodos: actual, files: [] })).toBeNull()
  })

  it('mantiene el historial antiguo, pero respeta fallos explícitos y no cuenta solicitudes sin terminar', () => {
    expect(turnTodos(entries(plan()))).toEqual(requested)
    expect(workProgress(entries(plan({ verificacionesFallidas: [1] }))).done).toBe(1)
    for (const status of ['pending', 'running', 'error']) {
      const p = plan({ todos: requested }, status, 'p2')
      expect(turnTodos(entries(p))).toBeNull()
      expect(workProgress(entries(failed, p)).done).toBe(1)
    }
    for (const meta of [{ running: true }, { interrupted: true }]) expect(turnTodos(entries(plan(meta)))).toBeNull()
  })

  it('un evento posterior prevalece solo en esta sesión y hasta otro plan o pedido', () => {
    const messages = entries(plan({ todos: requested }))
    useTasks.setState({
      folder: '/project',
      conn: { folder: '/project', baseUrl: 'http://tasks.test' } as never,
      todos: {},
      todoUpdates: {}
    })
    useSessions.setState({ messages: { s: messages } })
    const emit = (todos: typeof actual, sessionID = 's') =>
      handleEvent({ id: 'evt_' + sessionID + todos.length, type: 'todo.updated', properties: { sessionID, todos } }, '/project')
    emit(actual)
    emit(requested, 'otra')
    const update = useTasks.getState().todoUpdates.s
    expect(turnTodos(messages, update)).toEqual(actual)
    expect(workProgress(messages, update).done).toBe(1)
    expect(doneWarning({ entries: messages, update, storeTodos: requested, files: [] })).toEqual({ kind: 'plan', left: 1 })
    expect(turnTodos([...messages, { info: userMessage('u2', 's'), parts: [] }], update)).toBeNull()
    expect(turnTodos(entries(plan({ todos: requested }, 'completed', 'p2')), update)).toEqual(requested)
    emit([])
    expect(turnTodos(messages, useTasks.getState().todoUpdates.s)).toEqual([])
  })

  it('una consulta atrasada no pisa el evento de una verificación mientras se carga el plan', async () => {
    const messages = entries(plan({ todos: requested }))
    const session = {
      messages: async () => ({ data: messages }),
      todo: async () => {
        handleEvent({ id: 'e', type: 'todo.updated', properties: { sessionID: 's', todos: actual } }, '/project')
        return { data: requested }
      },
      status: async () => ({ data: {} })
    }
    useTasks.setState({
      folder: '/project',
      conn: { folder: '/project', baseUrl: 'http://tasks.test' } as never,
      client: { session } as never,
      todos: {},
      todoUpdates: {}
    })
    useSessions.setState({ messages: { s: messages }, loaded: { s: true } })
    await loadTask('s')
    expect(useTasks.getState().todos.s).toEqual(actual)
    expect(turnTodos(messages, useTasks.getState().todoUpdates.s)).toEqual(actual)
  })

  it('Code tampoco sobrescribe un evento posterior con la consulta antigua de la tarjeta fija', async () => {
    const directory = '/project'
    const session = {
      messages: async () => ({ data: [] }),
      todo: async () => {
        useCode.getState().applyEvent({ id: 'e-code', type: 'todo.updated', properties: { sessionID: 's', todos: actual } }, directory)
        return { data: requested }
      }
    }
    useServer.setState({ client: { session } as never })
    useCode.setState({ directory, sessions: { s: makeSession('s', directory) }, sessionProject: { s: directory }, todos: {} })
    await useCode.getState().selectSession('s')
    expect(useCode.getState().todos.s).toEqual(actual)
  })
})

describe('Eventos del plan entre pedidos de la misma sesión', () => {
  const directory = '/project'
  const messages = [
    ...entries(plan({ todos: requested })),
    { info: userMessage('m3', 's'), parts: [] },
    { info: assistantMessage('m4', 's', { parentID: 'm3' }), parts: [{ ...failed, id: 'p4', messageID: 'm4' }] }
  ]
  function start() {
    useSessions.setState({ messages: { s: messages }, loaded: { s: true } })
    useTasks.setState({ folder: directory, conn: { folder: directory, baseUrl: 'http://tasks.test' } as never, todos: {}, todoUpdates: {} })
    useCode.setState({
      directory,
      sessions: { s: makeSession('s', directory) },
      sessionProject: { s: directory },
      messages: { s: messages },
      todos: {}
    })
  }
  function emit(id: string, todos: typeof actual, turno?: unknown) {
    const properties = { sessionID: 's', todos, ...(turno === undefined ? {} : { turno }) }
    const event = { type: 'todo.updated' as const, id, properties }
    handleEvent(event, directory)
    useCode.getState().applyEvent(event, directory)
  }

  it('un pedido recién llegado no hereda la publicación tardía de la herramienta anterior', () => {
    start()
    const sinPlan = messages.slice(0, -1)
    useSessions.setState({ messages: { s: sinPlan } })
    useCode.setState({ messages: { s: sinPlan } })
    emit('tarde', requested, 'm1')
    expect(workProgress(sinPlan, useTasks.getState().todoUpdates.s).total).toBe(0)
    expect(useCode.getState().todos.s).toBeUndefined()
    emit('actual', actual, 'm3')
    expect(workProgress(sinPlan, useTasks.getState().todoUpdates.s).done).toBe(1)
  })

  it.each([
    ['lista', requested],
    ['retirada', []]
  ] as const)('una actualización tardía de otro turno no sustituye el plan actual (%s)', (nombre, lista) => {
    start()
    emit('actual-' + nombre, actual, 'm3')
    emit('anterior-' + nombre, [...lista], 'm1')
    const tasks = useTasks.getState()
    expect(turnTodos(messages, tasks.todoUpdates.s)).toEqual(actual)
    expect(tasks.todos.s).toEqual(actual)
    expect(useCode.getState().todos.s).toEqual(actual)
    expect(doneWarning({ entries: messages, storeTodos: tasks.todos.s!, update: tasks.todoUpdates.s, files: [] })).toEqual({
      kind: 'plan',
      left: 1
    })
  })

  it('un respaldo que pertenece al pedido anterior no añade avisos al cerrar el nuevo sin plan', () => {
    start()
    useSessions.setState({ messages: { s: messages.slice(0, 2) } })
    emit('provisional', actual, 'm1')
    const sinPlan = messages.slice(0, -1)
    useSessions.setState({ messages: { s: sinPlan } })
    emit('resultado-tardio', actual, 'm1')
    const tasks = useTasks.getState()
    expect(turnTodos(sinPlan, tasks.todoUpdates.s)).toEqual([])
    expect(doneWarning({ entries: sinPlan, update: tasks.todoUpdates.s, storeTodos: tasks.todos.s!, files: [] })).toBeNull()
  })

  it('se puede retirar el plan del turno y se conservan los eventos de versiones sin identidad', () => {
    start()
    emit('antiguo', requested)
    expect(turnTodos(messages, useTasks.getState().todoUpdates.s)).toEqual(requested)
    emit('vaciar', [], 'm3')
    emit('inesperado', requested, 3)
    expect(turnTodos(messages, useTasks.getState().todoUpdates.s)).toEqual([])
    expect(useCode.getState().todos.s).toEqual([])
  })

  it('la continuación sintética tras compactar no empieza otro plan', () => {
    start()
    emit('actual-pre', actual, 'm3')
    const continuation = [
      ...messages,
      { info: userMessage('m5', 's'), parts: [{ type: 'compaction' as const, id: 'p5', sessionID: 's', messageID: 'm5', auto: true }] },
      {
        info: userMessage('m6', 's'),
        parts: [
          textPart('p6', 'm6', 's', 'Continuar', { synthetic: true, metadata: { lazunox_compactacion: 'm5', compaction_continue: true } })
        ]
      }
    ]
    useSessions.setState({ messages: { s: continuation } })
    useCode.setState({ messages: { s: continuation } })
    expect(workProgress(continuation, useTasks.getState().todoUpdates.s).done).toBe(1)
    emit('automatico', requested, 'm6')
    expect(workProgress(continuation, useTasks.getState().todoUpdates.s).done).toBe(2)
    emit('desde-original', actual, 'm3')
    expect(useCode.getState().todos.s).toEqual(actual)
    expect(turnTodos(continuation, useTasks.getState().todoUpdates.s)).toEqual(actual)
    emit('tarde-comp', [], 'm1')
    expect(turnTodos(continuation, useTasks.getState().todoUpdates.s)).toEqual(actual)
  })

  it('en frío el único plan del historial corresponde a un pedido anterior', () => {
    const sinPlan = messages.slice(0, -1)
    expect(doneWarning({ entries: sinPlan, storeTodos: actual, files: [] })).toBeNull()
    expect(doneWarning({ entries: sinPlan.slice(-1), storeTodos: actual, files: [] })).toEqual({ kind: 'plan', left: 1 })
  })

  it('al reconectar, un evento del turno anterior no descarta la carga del plan vigente', async () => {
    start()
    let carga = 0
    const session = {
      messages: async () => ({ data: messages }),
      todo: async () => {
        emit('durante-carga-' + ++carga, requested, 'm1')
        return { data: actual }
      },
      status: async () => ({ data: {} })
    }
    useTasks.setState({ client: { session } as never })
    useServer.setState({ client: { session } as never })
    await loadTask('s')
    await useCode.getState().selectSession('s')
    expect(useTasks.getState().todos.s).toEqual(actual)
    expect(useCode.getState().todos.s).toEqual(actual)
    expect(turnTodos(messages, useTasks.getState().todoUpdates.s)).toEqual(actual)
  })
})

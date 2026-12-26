import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ToolPart } from '@opencode-ai/sdk/v2/client'
import { assistantMessage, makeSession, toolPart, userMessage } from '../../../../../test/fixtures/events'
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

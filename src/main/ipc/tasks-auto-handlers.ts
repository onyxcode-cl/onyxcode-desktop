/**
 * Handlers del Modo auto (`tasks:auto:*`, Lote C / paquete C3). La lógica vive en
 * `tasks/auto-approver.ts` (motor) y `tasks/auto-mode.ts` (clasificador puro); aquí se crea la
 * instancia única (`createAutoApprover`, expuesta también como `getAutoApprover()` para que la use
 * el monitor y `ComputerService.autoAccess`) y se conecta al IPC.
 */
import { app } from 'electron'
import { join } from 'node:path'
import { createAutoApprover } from '../tasks/auto-approver'
import { tasksMcpPrefs } from '../tasks/mcp-tasks'
import { loadManagedPolicy } from '../tasks/policy'
import type { TasksIpcContext, TasksSubmodule } from './tasks-handle'

export function registerTasksAutoHandlers(ctx: TasksIpcContext): TasksSubmodule {
  const { handle, send, tasks, computer } = ctx

  const approver = createAutoApprover({
    file: join(app.getPath('userData'), 'tasks-auto.json'),
    // «Preguntar cada herramienta» prevalece también cuando la pregunta la hace el motor
    // (conectores locales o sin secretos), no solo en el proxy de main.
    mcpServers: (permission) => {
      const matches = tasksMcpPrefs.list().filter((m) => m.tasks && m.enabled && permission.startsWith(`${m.name}_`))
      // Un prefijo compartido con otro conector no debe ocultar una elección explícita.
      return matches.some((m) => m.askEachTool) ? [] : matches.map((m) => m.name)
    },
    servers: () => tasks.liveServers(),
    policyDisabled: () => loadManagedPolicy()?.disableAutoMode === true,
    onApproved: (r) => send('tasks:auto:approved', r),
    grantAutoView: (sessionId, bundleIds) => computer?.grantAutoView(sessionId, bundleIds),
    revokeAutoView: (sessionId, bundleId) => computer?.revokeAutoView(sessionId, bundleId),
    log: (...args) => console.log(...args)
  })

  if (computer?.isStopped()) approver.setComputerStopped(true)
  handle('tasks:auto:state', () => approver.state())
  handle('tasks:auto:set', (req) => approver.set(req))
  handle('tasks:auto:revoke', ({ id }) => approver.revoke(id))
  handle('tasks:auto:clearLog', () => approver.clearLog())
  handle('tasks:auto:consider', async ({ folder, fullAccess, requestId }) => approver.considerOne(folder, fullAccess, requestId))
  handle('tasks:auto:turn', (req) => approver.setTurn(req))
  handle('tasks:auto:personApproved', ({ sessionId }) => approver.personApproved(sessionId))

  return {}
}

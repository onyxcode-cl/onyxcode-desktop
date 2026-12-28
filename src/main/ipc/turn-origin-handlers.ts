/** Origen de los turnos entre superficies (F8-B546). Ver `opencode/turn-origin.ts`. */
import type { IpcMain } from 'electron'
import { turnOrigins } from '../opencode/turn-origin'
import { handle } from './handle'

export function registerTurnOriginHandlers(ipcMain: IpcMain): void {
  handle(ipcMain, 'turns:start', ({ sessionID, fullAccess }) => turnOrigins.start(sessionID, fullAccess))
  handle(ipcMain, 'turns:stop', ({ sessionID }) => turnOrigins.stop(sessionID))
  handle(ipcMain, 'turns:check', ({ sessionID, messageID }) => turnOrigins.has(sessionID, messageID))
}

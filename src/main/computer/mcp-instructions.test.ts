import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { PlatformHost } from './mcp-platform'
import { createDarwinBackend } from './mcp-platform-darwin'
import { createWin32Backend } from './mcp-platform-win32'

// initialize llega antes de conocer la sesión. La misma guía debe servir para ambos orígenes.
const inesperada = (): never => {
  throw new Error('Las instrucciones no necesitan acceso al equipo')
}
const host: PlatformHost = {
  config: { helper: '', eventsUrl: '', instant: false, typeDelay: '', maxLong: 0, shotDir: '', fakeShot: '', neverExclude: new Set() },
  log: inesperada,
  tierOf: inesperada,
  mainScreen: inesperada,
  sideGet: inesperada
}

const execFile = Object.assign(() => inesperada(), { __promisify__: inesperada })
const mac = createDarwinBackend(host, { homedir: () => '/prueba', execFile })
const win = createWin32Backend(host, { env: {}, execFile })

it.each([mac, win])('$id prioriza accesibilidad y distingue la captura de ventana de la pantalla', (backend) => {
  const guia = backend.text.instructions
  expect(guia).not.toMatch(/siempre con (?:computer_)?screenshot/i)
  expect(guia).toMatch(/prioriza la accesibilidad.*computer_app_find/i)
  expect(guia).toMatch(/modo de apps[^.]*solo[^.]*ventana autorizada[^.]*computer_app_screenshot/i)
  expect(guia).toMatch(/El computador completo[^.]*plan aprobado[^.]*computer_screenshot/i)
  expect(guia).toMatch(/x\/y[^.]*píxeles[^.]*captura[^.]*modo/i)
})

it('el contrato de initialize de macOS refleja la guía que recibe el modelo', () => {
  const fixture = JSON.parse(readFileSync(join(__dirname, 'mcp-server.equivalence.fixture.json'), 'utf8'))
  expect(fixture['protocolo-y-herramientas'][0].res.result.instructions).toBe(mac.text.instructions)
})

/** F8-B518: ningún fallo del disco pierde un aviso, repite uno entregado ni destruye un archivo que no se pudo leer. */
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EVENT_FORMAT } from '../background-shell/types'
import { NoticeInbox, inboxFileFor } from './shell-bg-inbox'
import { prepareShellBgDirs, shellBgPaths, type ShellBgPaths } from './shell-bg-mcp'
import type { TurnMessage } from './shell-bg-stop'
import { ShellBgWake, type WakeEngine } from './shell-bg-wake'

type Op = 'readFileSync' | 'openSync' | 'writeSync' | 'fsyncSync' | 'closeSync' | 'renameSync' | 'rmSync' | 'truncateSync' | 'lstatSync'
/** Fallo que se inyecta: la operación, a qué ruta y cuántas veces. */
const fault = vi.hoisted(() => ({ op: '', path: '', code: 'EIO', times: 0, hits: 0, fds: new Map<number, string>() }))

vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>()
  const check = (op: string, path: unknown): void => {
    const p = typeof path === 'number' ? (fault.fds.get(path) ?? '') : String(path)
    if (fault.op !== op || fault.times <= 0 || !p.endsWith(fault.path)) return
    fault.times--
    fault.hits++
    throw Object.assign(new Error(`${fault.code}: simulado en ${op}`), { code: fault.code })
  }
  const wrap =
    (op: Op, at = 0) =>
    (...args: unknown[]): unknown => {
      check(op, args[at])
      const out = (real[op] as (...a: unknown[]) => unknown)(...args)
      if (op === 'openSync') fault.fds.set(out as number, String(args[0]))
      return out
    }
  return {
    ...real,
    readFileSync: wrap('readFileSync'),
    openSync: wrap('openSync'),
    writeSync: wrap('writeSync'),
    fsyncSync: wrap('fsyncSync'),
    // El descriptor se cierra de verdad: lo que falla es la respuesta.
    closeSync: (fd: number) => {
      real.closeSync(fd)
      check('closeSync', fd)
      fault.fds.delete(fd)
    },
    renameSync: wrap('renameSync', 0),
    rmSync: wrap('rmSync'),
    truncateSync: wrap('truncateSync'),
    lstatSync: wrap('lstatSync')
  }
})
const inject = (op: Op, path: string, times = 1, code = 'EIO'): void => void Object.assign(fault, { op, path, times, code, hits: 0 })

const event = (n: string, o: Record<string, unknown> = {}): string =>
  JSON.stringify({
    formato: EVENT_FORMAT,
    type: 'exit',
    id: `bg_${n}`,
    command: 'x',
    state: 'exited',
    exitCode: 0,
    durationMs: 1,
    lastLines: [],
    sessionID: 'ses_1',
    ...o
  }) + '\n'

let dir: string
let p: ShellBgPaths
let sent: string[]
let history: TurnMessage[]
const engine: WakeEngine = {
  getSession: async (id) => ({ id, parentID: null, directory: '/p' }),
  lastContext: async () => null,
  // La conversación recuerda los avisos que recibió, como la del motor.
  history: async () => ({ messages: history, complete: true, busy: false, reverted: false }),
  busy: async () => false,
  note: async () => {
    throw new Error('aquí nadie detiene nada')
  },
  prompt: async (a) => {
    const notices = a.metadata.notices as string[]
    sent.push(...notices)
    const at = Date.now()
    const common = { created: at, completed: at, finish: 'stop', aborted: false, failed: false, note: false }
    history.push({ ...common, role: 'user', automatic: true, notices }, { ...common, role: 'assistant', automatic: false, notices: [] })
  }
}
const boot = (batchWindowMs = 0): ShellBgWake => {
  prepareShellBgDirs(p)
  return new ShellBgWake({ eventsFile: p.eventsFile, heldFile: p.eventsFile + '.detenidos', engine, pollMs: 0, batchWindowMs })
}
const polls = async (w: ShellBgWake, n = 3): Promise<void> => {
  for (let i = 0; i < n; i++) await w.poll()
}
const files = (): string =>
  fs
    .readdirSync(p.root)
    .filter((f) => f.startsWith('events.jsonl'))
    .map((f) => fs.readFileSync(join(p.root, f), 'utf8'))
    .join('')

beforeEach(() => {
  dir = fs.mkdtempSync(join(tmpdir(), 'bginbox-'))
  p = shellBgPaths(join(dir, 'code'))
  sent = []
  history = []
  Object.assign(fault, { op: '', times: 0, hits: 0 })
})
afterEach(() => {
  Object.assign(fault, { op: '', times: 0 })
  fs.rmSync(dir, { recursive: true, force: true })
})

/** Un proceso anterior que entregó `vieja`, recibió `espera` sin entregarla y no llegó a leer `tarde`. */
async function previousRun(): Promise<void> {
  const first = boot()
  fs.appendFileSync(p.eventsFile, event('vieja'))
  await polls(first)
  expect(sent).toEqual(['exit:bg_vieja'])
  first.stop()
  const second = boot(60_000)
  fs.appendFileSync(p.eventsFile, event('espera'))
  await polls(second)
  second.stop()
  fs.appendFileSync(p.eventsFile, event('tarde'))
  expect(sent).toEqual(['exit:bg_vieja'])
}
const ALL = ['exit:bg_espera', 'exit:bg_nueva', 'exit:bg_tarde', 'exit:bg_vieja']

describe('arranque con un fallo del disco', () => {
  it('sin fallo: cada aviso una vez', async () => {
    await previousRun()
    const w = boot()
    fs.appendFileSync(p.eventsFile, event('nueva'))
    await polls(w)
    expect(sent.sort()).toEqual(ALL)
  })

  const cases: [string, Op, string, string][] = [
    ['leer los pendientes', 'readFileSync', '.pendientes', 'EIO'],
    ['leer los pendientes sin permiso', 'readFileSync', '.pendientes', 'EACCES'],
    ['leer los pendientes sin descriptores', 'readFileSync', '.pendientes', 'EMFILE'],
    ['leer los pendientes ocupados', 'readFileSync', '.pendientes', 'EBUSY'],
    ['leer las notas en espera', 'readFileSync', '.detenidos', 'EIO'],
    ['leer los previos', 'readFileSync', '.previos', 'EIO'],
    ['comprobar si hay previos', 'lstatSync', '.previos', 'EIO'],
    ['apartar los eventos (Windows: archivo abierto)', 'renameSync', 'events.jsonl', 'EPERM'],
    ['borrar los previos', 'rmSync', '.previos', 'EPERM'],
    ['abrir la bandeja para escribir', 'openSync', '.pendientes', 'EIO'],
    ['escribir en la bandeja', 'writeSync', '.pendientes', 'EIO'],
    ['asegurar la bandeja en disco', 'fsyncSync', '.pendientes', 'EIO'],
    ['leer los eventos nuevos', 'openSync', 'events.jsonl', 'EIO']
  ]
  it.each(cases)('al %s: nada se pierde ni se repite', async (_n, op, path, code) => {
    fs.mkdirSync(p.root, { recursive: true })
    fs.writeFileSync(p.eventsFile + '.detenidos', '')
    await previousRun()
    // Dos fallos seguidos: el arranque y el primer reintento.
    inject(op, path, 2, code)
    const w = boot()
    fs.appendFileSync(p.eventsFile, event('nueva'))
    await polls(w, 5)
    expect(fault.hits).toBeGreaterThan(0)
    expect(sent.sort()).toEqual(ALL)
    w.stop()
    // Y el arranque siguiente tampoco repite ninguno.
    await polls(boot())
    expect(sent.sort()).toEqual(ALL)
  })

  it.each(cases.slice(0, 10))('al %s y la app se cierra ahí: lo retoma el arranque siguiente', async (_n, op, path, code) => {
    fs.mkdirSync(p.root, { recursive: true })
    fs.writeFileSync(p.eventsFile + '.detenidos', '')
    await previousRun()
    inject(op, path, 99, code)
    boot().stop()
    fs.appendFileSync(p.eventsFile, event('nueva'))
    Object.assign(fault, { times: 0 })
    await polls(boot())
    expect(sent.sort()).toEqual(ALL)
  })

  it('si no se pueden leer los pendientes, no se escribe, vacía ni renombra encima', async () => {
    await previousRun()
    const before = fs.readFileSync(inboxFileFor(p.eventsFile), 'utf8')
    inject('readFileSync', '.pendientes', 5)
    const w = boot()
    await polls(w, 4)
    expect(fs.readFileSync(inboxFileFor(p.eventsFile), 'utf8')).toBe(before)
    expect(files()).toContain('bg_tarde')
    expect(sent).toEqual(['exit:bg_vieja'])
  })

  it('previos sin leer y otro arranque: el segundo no pisa los primeros', async () => {
    await previousRun()
    inject('readFileSync', '.previos', 99)
    const w = boot()
    await polls(w)
    w.stop()
    fs.appendFileSync(p.eventsFile, event('nueva'))
    const again = boot()
    await polls(again)
    expect(sent).not.toContain('exit:bg_tarde')
    Object.assign(fault, { times: 0 })
    expect(files()).toContain('bg_tarde')
    await polls(again)
    expect(sent.sort()).toEqual(ALL)
  })

  it('una bandeja que nunca se puede leer (es una carpeta) no deja sin avisos: tras la espera se entregan y no se toca', async () => {
    fs.mkdirSync(inboxFileFor(shellBgPaths(join(dir, 'code')).eventsFile), { recursive: true })
    const w = boot()
    fs.appendFileSync(p.eventsFile, event('nueva'))
    await polls(w, 5)
    expect(sent).toEqual([])
    await polls(w, 30)
    expect(sent).toEqual(['exit:bg_nueva'])
    expect(fs.statSync(inboxFileFor(p.eventsFile)).isDirectory()).toBe(true)
  })

  describe('sin bandeja: ¿versión anterior o bandeja que falta?', () => {
    const old = (n: string): string => event(n, { formato: undefined })
    const kept = (): string => (fs.existsSync(p.eventsFile + '.conservados') ? fs.readFileSync(p.eventsFile + '.conservados', 'utf8') : '')

    it('avisos de una versión anterior: no despiertan nunca, ni tras otro arranque, y se conservan', async () => {
      fs.mkdirSync(p.root, { recursive: true })
      fs.writeFileSync(p.eventsFile, old('antigua') + '{a medias')
      const w = boot()
      fs.appendFileSync(p.eventsFile, event('nueva'))
      await polls(w)
      w.stop()
      await polls(boot())
      expect(sent).toEqual(['exit:bg_nueva'])
      expect(kept()).toBe(old('antigua') + '{a medias\n')
    })

    it('la actualización se corta justo después de crear la bandeja: tampoco despiertan', async () => {
      fs.mkdirSync(p.root, { recursive: true })
      fs.writeFileSync(p.eventsFile, old('antigua'))
      prepareShellBgDirs(p)
      fs.writeFileSync(inboxFileFor(p.eventsFile), '')
      await polls(boot())
      expect(sent).toEqual([])
      expect(kept()).toContain('bg_antigua')
    })

    it.each([
      ['EPERM', 1],
      ['EBUSY', 99]
    ])('no se pueden apartar (%s, %i veces): lo viejo no despierta y lo nuevo sí', async (code, times) => {
      fs.mkdirSync(p.root, { recursive: true })
      fs.writeFileSync(p.eventsFile, old('antigua'))
      inject('renameSync', 'events.jsonl', times, code)
      const w = boot()
      fs.appendFileSync(p.eventsFile, event('nueva'))
      await polls(w)
      expect(sent).toEqual(['exit:bg_nueva'])
      expect(files()).toContain('bg_antigua')
    })

    it('no se pueden conservar aparte: el archivo original se queda hasta que se pueda', async () => {
      fs.mkdirSync(p.root, { recursive: true })
      fs.writeFileSync(p.eventsFile, old('antigua'))
      inject('writeSync', '.conservados', 2)
      const w = boot()
      await polls(w, 1)
      expect(fs.readFileSync(p.eventsFile + '.previos', 'utf8')).toContain('bg_antigua')
      await polls(w, 4)
      expect(fs.existsSync(p.eventsFile + '.previos')).toBe(false)
      expect(kept().match(/bg_antigua/g)).toHaveLength(1)
      expect(sent).toEqual([])
    })

    it('la bandeja se borra después: se retoma lo pendiente y no se repite lo entregado', async () => {
      await previousRun()
      fs.appendFileSync(p.eventsFile, event('vieja'))
      fs.rmSync(inboxFileFor(p.eventsFile))
      await polls(boot())
      expect(sent.sort()).toEqual(['exit:bg_espera', 'exit:bg_tarde', 'exit:bg_vieja'])
    })

    const steps: Op[] = ['openSync', 'fsyncSync', 'closeSync']
    describe.each(steps)('crear la bandeja falla en %s', (op) => {
      it.each([1, 3])('%i vez/veces: no se da por abierta, el reintento la crea y cada aviso sale una vez', async (times) => {
        inject(op, '.pendientes', times)
        const w = boot()
        fs.appendFileSync(p.eventsFile, event('antes'))
        await polls(w, 1)
        if (times > 1) expect(sent).toEqual([])
        await polls(w, 4)
        fs.appendFileSync(p.eventsFile, event('despues'))
        await polls(w)
        expect(fs.existsSync(inboxFileFor(p.eventsFile))).toBe(true)
        w.stop()
        await polls(boot())
        expect(sent).toEqual(['exit:bg_antes', 'exit:bg_despues'])
      })

      it.each([
        ['antes del sondeo', 0],
        ['con reintentos fallidos', 3],
        ['cuando ya se seguía sin bandeja', 30]
      ])('siempre, y la app se cierra %s: el arranque siguiente entrega cada aviso una vez', async (_n, cycles) => {
        inject(op, '.pendientes', 9999)
        const w = boot()
        fs.appendFileSync(p.eventsFile, event('uno'))
        await polls(w, cycles)
        w.stop()
        // Otro arranque con el mismo fallo, y uno ya sano.
        const again = boot()
        fs.appendFileSync(p.eventsFile, event('dos'))
        await polls(again, cycles)
        again.stop()
        Object.assign(fault, { times: 0 })
        const healthy = boot()
        await polls(healthy)
        healthy.stop()
        await polls(boot())
        expect(sent.sort()).toEqual(['exit:bg_dos', 'exit:bg_uno'])
      })
    })
  })

  it('los atascos del motor anterior no se retoman: esos trabajos ya no existen', async () => {
    const w = boot(60_000)
    fs.appendFileSync(p.eventsFile, event('quieto', { type: 'possibly-stuck', repeat: 1, idleMs: 9 }))
    await polls(w)
    w.stop()
    fs.appendFileSync(p.eventsFile, event('quieto2', { type: 'possibly-stuck', repeat: 1, idleMs: 9 }))
    await polls(boot())
    expect(sent).toEqual([])
  })
})

describe('NoticeInbox', () => {
  let path: string
  let errors: unknown[]
  const open = (): NoticeInbox => {
    const inbox = new NoticeInbox(path, (e) => errors.push(e))
    inbox.open()
    return inbox
  }
  const items = (...keys: string[]): { key: string; data: unknown }[] => keys.map((key) => ({ key, data: { key } }))
  beforeEach(() => {
    path = join(dir, 'x.pendientes')
    errors = []
  })

  it.each(['openSync', 'fsyncSync', 'closeSync'] as const)('al crearla falla %s: ni abierta ni guardada hasta que exista', (op) => {
    const inbox = new NoticeInbox(path, (e) => errors.push(e))
    inject(op, '.pendientes', 2)
    for (let i = 0; i < 2; i++) expect([inbox.open(), inbox.saved]).toEqual([false, false])
    inbox.receive(items('a'))
    expect(inbox.saved).toBe(false)
    expect([inbox.open(), inbox.open(), inbox.saved]).toEqual([true, true, true])
    expect(fs.readFileSync(path, 'utf8')).toBe('{"recibido":"a","dato":{"key":"a"}}\n')
    expect(errors).toHaveLength(1)
  })

  it('abrirla varias veces tras fallar no repite lo leído', () => {
    const text = '{dañada\n{"recibido":"a","dato":1}\n{"entregado":"b"}\n'
    fs.writeFileSync(path, text)
    const inbox = new NoticeInbox(path, (e) => errors.push(e))
    inject('readFileSync', '.pendientes', 3)
    for (let i = 0; i < 6; i++) inbox.open()
    const keys = Array.from({ length: 2600 }, (_, i) => `k${i}`)
    inbox.receive(items(...keys))
    inbox.delivered(keys)
    expect(fs.readFileSync(path, 'utf8').match(/dañada/g)).toHaveLength(1)
    expect(open().pending()).toEqual([1])
  })

  it('contenido dañado y última línea a medias: se salta, se conserva y lo siguiente no se pega a ella', () => {
    fs.writeFileSync(path, '{roto\nnull\n{"recibido":"a","dato":1}\n{"entregado":"b"}\n{"recibido":"c","da')
    const inbox = open()
    expect(inbox.pending()).toEqual([1])
    expect(inbox.wasDelivered('b')).toBe(true)
    inbox.receive(items('d'))
    const text = fs.readFileSync(path, 'utf8')
    expect(text.startsWith('{roto\nnull\n{"recibido":"a","dato":1}\n{"entregado":"b"}\n{"recibido":"c","da\n')).toBe(true)
    expect(open().pending()).toEqual([1, { key: 'd' }])
  })

  it.each(['openSync', 'writeSync', 'fsyncSync'] as const)('%s falla al anotar: no se da por guardado y se reintenta', (op) => {
    const inbox = open()
    inject(op, '.pendientes')
    inbox.receive(items('a'))
    expect(inbox.saved).toBe(false)
    expect(errors).toHaveLength(1)
    inbox.flush()
    expect(inbox.saved).toBe(true)
    expect(open().pending()).toEqual([{ key: 'a' }])
  })

  it.each([
    ['openSync', '.tmp'],
    ['writeSync', '.tmp'],
    ['fsyncSync', '.tmp'],
    ['renameSync', '.tmp']
  ] as const)('%s falla al resumir: el archivo de antes queda entero y no se pierde nada', (op, target) => {
    const inbox = open()
    fs.appendFileSync(path, '{dañada\n')
    const again = open()
    const keys = Array.from({ length: 2600 }, (_, i) => `k${i}`)
    again.receive(items('vivo'))
    inject(op, target, 99, op === 'renameSync' ? 'EPERM' : 'EIO')
    again.receive(items(...keys))
    again.delivered(keys)
    expect(fault.hits).toBeGreaterThan(0)
    expect(open().pending()).toEqual([{ key: 'vivo' }])
    Object.assign(fault, { times: 0 })
    expect(inbox.pending()).toEqual([])
    // Más adelante sí lo resume, y la línea ilegible sigue ahí.
    again.receive(items(...keys.map((k) => 'z' + k)))
    again.delivered(keys.map((k) => 'z' + k))
    const text = fs.readFileSync(path, 'utf8')
    expect(text.split('\n').length).toBeLessThan(5000)
    expect(text).toContain('{dañada')
    expect(open().pending()).toEqual([{ key: 'vivo' }])
  })

  it('un rename que falla una vez (Windows, archivo abierto) se repite en el momento', () => {
    const inbox = open()
    const keys = Array.from({ length: 2600 }, (_, i) => `k${i}`)
    inject('renameSync', '.tmp', 1, 'EBUSY')
    inbox.receive(items(...keys))
    inbox.delivered(keys)
    expect(fault.hits).toBe(1)
    expect(errors).toEqual([])
    expect(fs.readFileSync(path, 'utf8').split('\n').length).toBeLessThan(2100)
  })

  it('las dudas sobre un trabajo sobreviven al cierre', () => {
    open().doubt('borrado', 'ses_1', ['bg_1'])
    const inbox = open()
    expect(inbox.doubtOf('bg_1', ['ses_1'])).toBe('borrado')
    expect(inbox.doubtOf('bg_1', ['ses_2'])).toBeNull()
    inbox.doubt('hueco', '*', ['bg_2'])
    expect(open().doubtOf('bg_2', ['ses_9'])).toBe('hueco')
  })
})

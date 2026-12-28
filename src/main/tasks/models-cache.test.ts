import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { posixOnly } from '../../test/platform'
import {
  CATALOG_NOTICE_MS,
  CATALOG_SYNC_MS,
  CONFIG_CATALOG_DIR,
  confirmConfigModels,
  followMainCatalog,
  seedConfigModels,
  syncConfigModels
} from './models-cache'

const roots: string[] = []
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })))

const MIN = 60_000
const realTimeout = setTimeout
/** Hora de la descarga buena, con fracciones de milisegundo como las que da el sistema. */
const DOWNLOADED = Date.UTC(2026, 11, 25, 10, 0, 0) + 123.456

/** Un catálogo mínimo con la forma del real. */
const CATALOG = (v: number): string => JSON.stringify({ prov: { id: 'prov', models: { [`m${v}`]: {} } } })

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'mc-'))
  roots.push(root)
  const main = join(root, 'main')
  const cfg = join(root, 'folder')
  mkdirSync(main, { recursive: true })
  mkdirSync(cfg, { recursive: true })
  const dest = join(cfg, CONFIG_CATALOG_DIR, 'models.json')
  const write = (file: string, text: string, at: number): void => {
    writeFileSync(file, text)
    utimesSync(file, at / 1000, at / 1000)
  }
  return {
    main,
    cfg,
    dest,
    /** El servidor principal deja un catálogo descargado en `at`. */
    download: (text: string, at: number) => write(join(main, 'models.json'), text, at),
    write,
    text: () => readFileSync(dest, 'utf8'),
    age: (now: number) => now - statSync(dest).mtimeMs
  }
}

describe('seedConfigModels (backends WSL y Seatbelt)', () => {
  it('copia models.json a <config>/catalogo con la fecha de la descarga, no la de la copia, y sin dejar temporales', () => {
    const s = setup()
    s.download(CATALOG(1), DOWNLOADED)
    expect(seedConfigModels(s.cfg, s.main)).toBe(s.dest)
    expect(s.text()).toBe(CATALOG(1))
    expect(Math.abs(s.age(DOWNLOADED))).toBeLessThan(1)
    expect(readdirSync(join(s.cfg, CONFIG_CATALOG_DIR))).toEqual(['models.json'])
  })
  it('no vuelve a copiar si la fecha es la misma', () => {
    const s = setup()
    s.download(CATALOG(1), DOWNLOADED)
    seedConfigModels(s.cfg, s.main)
    const { ino } = statSync(s.dest)
    seedConfigModels(s.cfg, s.main)
    expect(statSync(s.dest).ino).toBe(ino)
  })
  it('actualiza si el principal es más nuevo', () => {
    const s = setup()
    s.download(CATALOG(1), DOWNLOADED)
    seedConfigModels(s.cfg, s.main)
    s.download(CATALOG(2), DOWNLOADED + 30 * MIN)
    seedConfigModels(s.cfg, s.main)
    expect(s.text()).toBe(CATALOG(2))
    expect(Math.abs(s.age(DOWNLOADED + 30 * MIN))).toBeLessThan(1)
  })
  it('corrige la copia de una versión anterior, con la hora de la copia (más nueva que la descarga)', () => {
    const s = setup()
    s.download(CATALOG(1), DOWNLOADED)
    mkdirSync(join(s.cfg, CONFIG_CATALOG_DIR))
    s.write(s.dest, CATALOG(1), DOWNLOADED + 90 * MIN)
    seedConfigModels(s.cfg, s.main)
    // A los 95 min de la descarga la copia no puede parecer de hace 5.
    expect(Math.round(s.age(DOWNLOADED + 95 * MIN) / MIN)).toBe(95)
  })
  it('una copia de versiones anteriores no se usa: lleva la hora de la copia y sin el original no hay con qué corregirla', () => {
    const s = setup()
    mkdirSync(join(s.cfg, 'catalogo'))
    s.write(join(s.cfg, 'catalogo', 'models.json'), CATALOG(1), DOWNLOADED)
    expect(existsSync(seedConfigModels(s.cfg, s.main))).toBe(false)
  })
  it('algo que no es un catálogo no pisa la copia buena', () => {
    const s = setup()
    s.download(CATALOG(1), DOWNLOADED)
    seedConfigModels(s.cfg, s.main)
    for (const other of ['{}', '[]', '{"OPENAI_API_KEY":"secreto"}', '{"error":{"message":"caído"}}']) {
      s.download(other, DOWNLOADED + MIN)
      seedConfigModels(s.cfg, s.main)
      expect(s.text()).toBe(CATALOG(1))
    }
  })
  // Windows: crear enlaces simbólicos pide privilegios.
  it.skipIf(!posixOnly)('no lee a través de un enlace en el original ni escribe a través de uno en el temporal', () => {
    const s = setup()
    const other = join(s.cfg, 'otro.json')
    s.write(other, CATALOG(7), DOWNLOADED)
    symlinkSync(other, join(s.main, 'models.json'))
    seedConfigModels(s.cfg, s.main)
    expect(existsSync(s.dest)).toBe(false)

    rmSync(join(s.main, 'models.json'))
    s.download(CATALOG(1), DOWNLOADED)
    mkdirSync(join(s.cfg, CONFIG_CATALOG_DIR), { recursive: true })
    symlinkSync(other, `${s.dest}.tmp`)
    seedConfigModels(s.cfg, s.main)
    expect(readFileSync(other, 'utf8')).toBe(CATALOG(7))
    expect(lstatSync(s.dest).isFile()).toBe(true)
    expect(s.text()).toBe(CATALOG(1))
  })
  it('es atómica: la copia nueva es otro archivo y quien tenía abierta la anterior no la ve cambiar', () => {
    const s = setup()
    s.download(CATALOG(1), DOWNLOADED)
    seedConfigModels(s.cfg, s.main)
    const { ino } = statSync(s.dest)
    s.download(CATALOG(2), DOWNLOADED + MIN)
    seedConfigModels(s.cfg, s.main)
    expect(statSync(s.dest).ino).not.toBe(ino)
  })
  it('un catálogo principal a medio escribir no pisa la copia buena ni su fecha', () => {
    const s = setup()
    s.download(CATALOG(1), DOWNLOADED)
    seedConfigModels(s.cfg, s.main)
    s.download('{"v":2,"mod', DOWNLOADED + 30 * MIN)
    seedConfigModels(s.cfg, s.main)
    expect(s.text()).toBe(CATALOG(1))
    expect(Math.abs(s.age(DOWNLOADED))).toBeLessThan(1)
  })
  // Windows: crear enlaces simbólicos pide privilegios.
  it.skipIf(!posixOnly)('si el destino es un enlace, reemplaza el enlace y no escribe en su destino', () => {
    const s = setup()
    const victim = join(s.cfg, 'otro.txt')
    s.write(victim, 'MÍO', DOWNLOADED - 90 * MIN)
    mkdirSync(join(s.cfg, CONFIG_CATALOG_DIR))
    symlinkSync(victim, s.dest)
    s.download(CATALOG(1), DOWNLOADED)
    seedConfigModels(s.cfg, s.main)
    expect(readFileSync(victim, 'utf8')).toBe('MÍO')
    expect(lstatSync(s.dest).isSymbolicLink()).toBe(false)
    expect(s.text()).toBe(CATALOG(1))
  })
  it('sin catálogo principal o con la carpeta imposible devuelve la ruta igual y no lanza', () => {
    const s = setup()
    expect(seedConfigModels(s.cfg, s.main)).toBe(s.dest)
    expect(existsSync(s.dest)).toBe(false)
    s.download(CATALOG(1), DOWNLOADED)
    writeFileSync(join(s.cfg, CONFIG_CATALOG_DIR), 'es un archivo, no una carpeta')
    expect(seedConfigModels(s.cfg, s.main)).toBe(s.dest)
  })
})

describe('confirmConfigModels: la copia al día antes de enviar con «Solo gratis»', () => {
  it('copia lo que falte y lo confirma; ya al día, no reescribe', async () => {
    const s = setup()
    s.download(CATALOG(1), DOWNLOADED)
    expect(await confirmConfigModels(s.cfg, s.main)).toBe(true)
    s.download(CATALOG(2), DOWNLOADED + MIN)
    expect(await confirmConfigModels(s.cfg, s.main)).toBe(true)
    expect(s.text()).toBe(CATALOG(2))
    const { ino } = statSync(s.dest)
    expect(await confirmConfigModels(s.cfg, s.main)).toBe(true)
    expect(statSync(s.dest).ino).toBe(ino)
  })
  it('no confirma con el original dañado, desaparecido o imposible de copiar: la copia que queda puede ser vieja', async () => {
    const s = setup()
    s.download(CATALOG(1), DOWNLOADED)
    seedConfigModels(s.cfg, s.main)
    s.download('{}', DOWNLOADED + MIN)
    expect(await confirmConfigModels(s.cfg, s.main)).toBe(false)
    rmSync(join(s.main, 'models.json'))
    expect(await confirmConfigModels(s.cfg, s.main)).toBe(false)
    expect(s.text()).toBe(CATALOG(1))

    const blocked = setup()
    blocked.download(CATALOG(1), DOWNLOADED)
    writeFileSync(join(blocked.cfg, CONFIG_CATALOG_DIR), 'es un archivo, no una carpeta')
    expect(await confirmConfigModels(blocked.cfg, blocked.main)).toBe(false)
  })
  it('sin original ni copia no hay nada atrasado: decide el motor con su catálogo incluido', async () => {
    const s = setup()
    expect(await confirmConfigModels(s.cfg, s.main)).toBe(true)
    expect(existsSync(s.dest)).toBe(false)
  })
  it('un original a medio escribir se reintenta', async () => {
    const s = setup()
    s.download('{"v":2,"mod', DOWNLOADED)
    const done = confirmConfigModels(s.cfg, s.main)
    s.download(CATALOG(2), DOWNLOADED + MIN)
    expect(await done).toBe(true)
    expect(s.text()).toBe(CATALOG(2))
  })
})

describe('syncConfigModels: la copia sigue al principal mientras haya servidores vivos', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(DOWNLOADED)
  })
  afterEach(() => vi.useRealTimers())

  it('adopta el catálogo que aparece después y las descargas siguientes; si el principal deja de bajar, la copia envejece', () => {
    const s = setup()
    seedConfigModels(s.cfg, s.main)
    const stop = syncConfigModels(s.cfg, s.main)
    vi.advanceTimersByTime(CATALOG_SYNC_MS)
    expect(existsSync(s.dest)).toBe(false)

    s.download(CATALOG(1), Date.now())
    vi.advanceTimersByTime(CATALOG_SYNC_MS)
    expect(s.text()).toBe(CATALOG(1))

    vi.advanceTimersByTime(30 * MIN)
    s.download(CATALOG(2), Date.now())
    vi.advanceTimersByTime(CATALOG_SYNC_MS)
    expect(s.text()).toBe(CATALOG(2))

    // Sin descargas nuevas el sondeo no renueva la fecha: pasa del límite de 60 min del motor.
    vi.advanceTimersByTime(61 * MIN)
    expect(s.age(Date.now())).toBeGreaterThan(60 * MIN)

    // Recuperación.
    s.download(CATALOG(3), Date.now())
    vi.advanceTimersByTime(CATALOG_SYNC_MS)
    expect(s.text()).toBe(CATALOG(3))
    expect(s.age(Date.now())).toBeLessThan(MIN)
    stop()
  })

  it('un solo sondeo por carpeta; se detiene al soltar el último servidor (soltar dos veces no cuenta doble)', () => {
    const s = setup()
    const stopA = syncConfigModels(s.cfg, s.main)
    const stopB = syncConfigModels(s.cfg, s.main)
    expect(vi.getTimerCount()).toBe(1)
    stopA()
    stopA()
    expect(vi.getTimerCount()).toBe(1)
    s.download(CATALOG(1), Date.now())
    vi.advanceTimersByTime(CATALOG_SYNC_MS)
    expect(s.text()).toBe(CATALOG(1))
    stopB()
    expect(vi.getTimerCount()).toBe(0)

    s.download(CATALOG(2), Date.now())
    vi.advanceTimersByTime(CATALOG_SYNC_MS)
    expect(s.text()).toBe(CATALOG(1))

    const stopC = syncConfigModels(s.cfg, s.main)
    expect(vi.getTimerCount()).toBe(1)
    stopC()
  })

  it('el sondeo no mantiene viva la app', () => {
    const unref = vi.fn()
    const spy = vi.spyOn(globalThis, 'setInterval').mockReturnValue({ unref } as never)
    syncConfigModels(setup().cfg)()
    expect(unref).toHaveBeenCalledOnce()
    spy.mockRestore()
  })

  it('si una copia falla, el respaldo la repite aunque el original no vuelva a cambiar', () => {
    const s = setup()
    const blocker = join(s.cfg, CONFIG_CATALOG_DIR)
    writeFileSync(blocker, 'es un archivo, no una carpeta')
    const stop = syncConfigModels(s.cfg, s.main)
    s.download(CATALOG(1), Date.now())
    vi.advanceTimersByTime(CATALOG_SYNC_MS)
    rmSync(blocker)
    vi.advanceTimersByTime(CATALOG_SYNC_MS)
    expect(s.text()).toBe(CATALOG(1))
    stop()
  })

  it('el aviso del sistema basta: la copia cambia sin que avance el respaldo', async () => {
    // El respaldo queda en el reloj simulado, parado: solo puede copiar la vigilancia.
    const s = setup()
    s.download(CATALOG(1), Date.now())
    seedConfigModels(s.cfg, s.main)
    const stop = syncConfigModels(s.cfg, s.main)
    const until = performance.now() + 4000
    try {
      // Se reescribe en cada intento: macOS puede perder un cambio hecho justo al empezar a vigilar (en la app lo recoge el respaldo).
      for (let v = 2; s.text() === CATALOG(1) && performance.now() < until; v++) {
        s.download(CATALOG(v), Date.now() + v * MIN)
        await new Promise((r) => realTimeout(r, 200))
      }
      expect(s.text()).not.toBe(CATALOG(1))
    } finally {
      stop()
    }
  })
})

describe('followMainCatalog: aviso para la ventana', () => {
  it('uno por versión nueva y ninguno sin cambios ni tras soltarlo; si la carpeta aún no existe, basta el respaldo', () => {
    vi.useFakeTimers()
    try {
      const s = setup()
      s.download(CATALOG(1), DOWNLOADED)
      const changed = vi.fn()
      const stop = followMainCatalog(changed, s.main)
      vi.advanceTimersByTime(CATALOG_NOTICE_MS * 2)
      expect(changed).not.toHaveBeenCalled()
      s.download(CATALOG(2), DOWNLOADED + MIN)
      vi.advanceTimersByTime(CATALOG_NOTICE_MS * 3)
      expect(changed).toHaveBeenCalledTimes(1)
      stop()
      s.download(CATALOG(3), DOWNLOADED + 2 * MIN)
      vi.advanceTimersByTime(CATALOG_NOTICE_MS * 2)
      expect(changed).toHaveBeenCalledTimes(1)

      const missing = join(s.main, 'aun-no')
      const stopMissing = followMainCatalog(changed, missing)
      mkdirSync(missing)
      s.write(join(missing, 'models.json'), CATALOG(1), DOWNLOADED)
      vi.advanceTimersByTime(CATALOG_NOTICE_MS)
      expect(changed).toHaveBeenCalledTimes(2)
      stopMissing()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})

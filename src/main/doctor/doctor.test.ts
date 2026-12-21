import { describe, expect, it } from 'vitest'
import { runDoctor, type DoctorDeps } from './doctor'

const GB = 1024 ** 3
const base = (over: Partial<DoctorDeps> = {}): DoctorDeps => ({
  platform: 'darwin',
  osRelease: '24.0.0',
  computer: async () => ({ helperOk: true, accessibility: true, screenRecording: true, screens: [{ width: 1920, height: 1080 }] }),
  run: async (file) =>
    file.endsWith('cu-keys')
      ? { code: 0, out: '{"layout":"com.apple.keylayout.US","chars":150}' }
      : file.endsWith('python3')
        ? { code: 0, out: 'ok-libs\n' }
        : { code: 0, out: '/Library/Developer/CommandLineTools' },
  exists: () => true,
  keysBin: '/app/computer-use/bin/cu-keys',
  pythonBin: '/app/python/bin/python3',
  craft: () => ({ state: 'installed', version: '0.5.0' }),
  freeBytes: () => 50 * GB,
  ...over
})
const level = (r: Awaited<ReturnType<typeof runDoctor>>, id: string): string | undefined => r.items.find((i) => i.id === id)?.level

describe('doctor', () => {
  it('Mac en orden: todo ok', async () => {
    const r = await runDoctor(base(), () => 1)
    expect(r.overall).toBe('ok')
    expect(r.at).toBe(1)
    expect(r.items.filter((i) => i.level === 'fail' || i.level === 'warn')).toEqual([])
  })

  it('Mac recién instalado: faltan permisos, ArtCraft y las herramientas de Apple; cada fallo trae su botón', async () => {
    const r = await runDoctor(
      base({
        computer: async () => ({ helperOk: true, accessibility: false, screenRecording: false, screens: [] }),
        craft: () => ({ state: 'missing', sizeBytes: 205e6 }),
        run: async (file) =>
          file.endsWith('xcode-select')
            ? { code: 2, out: 'xcode-select: error: unable to get active developer directory' }
            : { code: 0, out: 'ok-libs "layout"' }
      })
    )
    expect(r.overall).toBe('fail')
    expect(level(r, 'accessibility')).toBe('fail')
    expect(r.items.find((i) => i.id === 'accessibility')?.fix).toBe('requestPermissions')
    expect(r.items.find((i) => i.id === 'screenRecording')?.fix).toBe('requestPermissions')
    expect(r.items.find((i) => i.id === 'craft')).toMatchObject({ level: 'warn', fix: 'installCraft', detail: '196 MB' })
    expect(r.items.find((i) => i.id === 'git')).toMatchObject({ level: 'warn', fix: 'xcodeSelect' })
  })

  it.each([true, false])('sin respuesta válida del ayudante no atribuye los permisos de la app (%s) al control', async (granted) => {
    const r = await runDoctor(
      base({ computer: async () => ({ helperOk: false, accessibility: granted, screenRecording: granted, screens: [] }) })
    )
    expect(level(r, 'controlHelper')).toBe('fail')
    expect(level(r, 'accessibility')).toBeUndefined()
    expect(level(r, 'screenRecording')).toBeUndefined()
    expect(r.items.some((i) => i.fix === 'requestPermissions')).toBe(false)
  })

  it.each(['accessibility', 'screenRecording'] as const)('no ofrece volver a conceder %s cuando la app ya lo reconoce', async (id) => {
    const other = id === 'accessibility' ? 'screenRecording' : 'accessibility'
    const macClient = { accessibility: false, screenRecording: false, [id]: true }
    const r = await runDoctor(
      base({ computer: async () => ({ helperOk: true, accessibility: false, screenRecording: false, macClient, screens: [] }) })
    )
    expect(r.items.find((i) => i.id === id)).toEqual({ id, level: 'fail', helperMismatch: true })
    expect(r.items.find((i) => i.id === other)).toMatchObject({ level: 'fail', fix: 'requestPermissions' })
  })

  it('no ofrece un botón de permisos que no funcionará si la app está en un volumen montado', async () => {
    const r = await runDoctor(
      base({ computer: async () => ({ helperOk: true, accessibility: false, screenRecording: false, location: 'volume', screens: [] }) })
    )
    expect(level(r, 'accessibility')).toBe('fail')
    expect(r.items.some((i) => i.fix === 'requestPermissions')).toBe(false)
  })

  it('muestra el acceso efectivo del ayudante aunque la app aún no registre los permisos', async () => {
    const macClient = { accessibility: false, screenRecording: false }
    const r = await runDoctor(
      base({ computer: async () => ({ helperOk: true, accessibility: true, screenRecording: true, macClient, screens: [] }) })
    )
    expect(level(r, 'accessibility')).toBe('ok')
    expect(level(r, 'screenRecording')).toBe('ok')
    expect(r.items.some((i) => i.fix === 'requestPermissions')).toBe(false)
  })

  it('la herramienta de teclado muestra la distribución en lenguaje llano, no el JSON', async () => {
    const r = await runDoctor(base())
    expect(r.items.find((i) => i.id === 'keyboardTool')?.detail).toBe('Distribución: US')
  })

  it('solo avisos (sin fallos): overall = warn', async () => {
    const r = await runDoctor(base({ craft: () => ({ state: 'missing', sizeBytes: 1e6 }) }))
    expect(r.overall).toBe('warn')
  })

  it('macOS demasiado antiguo es un fallo', async () => {
    expect(level(await runDoctor(base({ osRelease: '21.6.0' })), 'macos')).toBe('fail')
    expect(level(await runDoctor(base({ osRelease: '22.1.0' })), 'macos')).toBe('ok')
  })

  it('cu-keys ausente o que no arranca: aviso (el teclado remoto cae al método anterior), no fallo', async () => {
    expect(level(await runDoctor(base({ exists: (p) => !p.endsWith('cu-keys') })), 'keyboardTool')).toBe('warn')
    expect(
      level(
        await runDoctor(base({ run: async (f) => (f.endsWith('cu-keys') ? { code: 1, out: '' } : { code: 0, out: 'ok-libs' }) })),
        'keyboardTool'
      )
    ).toBe('warn')
  })

  it('el diagnóstico de Python mantiene el aislamiento y no escribe caché dentro de la app firmada', async () => {
    const deps = base()
    const calls: string[][] = []
    await runDoctor({
      ...deps,
      run: (file, args) => {
        if (file === deps.pythonBin) calls.push(args)
        return deps.run(file, args)
      }
    })
    expect(calls).toEqual([['-I', '-B', '-c', expect.stringContaining('pypdfium2')]])
  })

  it('Python incluido roto es un fallo; ausente, un aviso', async () => {
    expect(
      level(
        await runDoctor(
          base({ run: async (f) => (f.endsWith('python3') ? { code: 1, out: 'ModuleNotFoundError: docx' } : { code: 0, out: '"layout"' }) })
        ),
        'python'
      )
    ).toBe('fail')
    expect(level(await runDoctor(base({ pythonBin: null })), 'python')).toBe('warn')
  })

  it('poco disco libre: aviso con los GB', async () => {
    const r = await runDoctor(base({ freeBytes: () => 1 * GB }))
    expect(r.items.find((i) => i.id === 'disk')).toMatchObject({ level: 'warn', detail: '1 GB libres' })
  })

  it('si el control del Mac falla al consultarse no rompe el doctor; fuera de macOS no hay comprobaciones de macOS', async () => {
    const r1 = await runDoctor(
      base({
        computer: async () => {
          throw new Error('x')
        }
      })
    )
    expect(r1.items.some((i) => i.id === 'accessibility')).toBe(false)
    expect(level(r1, 'controlHelper')).toBe('fail')
    expect(r1.overall).toBe('fail')
    expect(level(await runDoctor(base({ computer: async () => null })), 'controlHelper')).toBeUndefined()
    const r2 = await runDoctor(base({ platform: 'win32', keysBin: null, craft: () => ({ state: 'unsupported' }) }))
    expect(r2.items.some((i) => i.id === 'macos')).toBe(false)
  })

  it('en Windows no pide Accesibilidad ni Grabación de pantalla (permisos de macOS) aunque el ayudante los dé por no concedidos', async () => {
    const r = await runDoctor(
      base({
        platform: 'win32',
        computer: async () => ({ helperOk: true, accessibility: false, screenRecording: false, screens: [{ width: 1920, height: 1080 }] })
      })
    )
    expect(r.items.some((i) => i.id === 'accessibility' || i.id === 'screenRecording')).toBe(false)
    expect(level(r, 'controlHelper')).toBe('ok')
    expect(r.items.some((i) => i.level === 'fail')).toBe(false)
  })

  it('en Windows no avisa de cu-keys ni del Python incluido (solo se empaquetan en macOS)', async () => {
    const r = await runDoctor(base({ platform: 'win32', keysBin: 'C:/app/cu-keys', pythonBin: null, exists: () => false }))
    expect(r.items.some((i) => i.id === 'keyboardTool' || i.id === 'python')).toBe(false)
  })

  it('no ejecuta git (en un Mac sin herramientas de Apple abriría un instalador): solo xcode-select', async () => {
    const calls: string[] = []
    await runDoctor(base({ run: async (f) => (calls.push(f), { code: 0, out: 'ok-libs "layout"' }) }))
    expect(calls.some((c) => c.endsWith('/git'))).toBe(false)
    expect(calls).toContain('/usr/bin/xcode-select')
  })

  it('Windows con Git instalado: git ok y sin arreglo', async () => {
    const r = await runDoctor(base({ platform: 'win32', run: async () => ({ code: 0, out: 'git version 2.45.0.windows.1' }) }))
    expect(r.items.find((i) => i.id === 'git')).toMatchObject({ level: 'ok' })
    expect(r.items.find((i) => i.id === 'git')?.fix).toBeUndefined()
  })

  it('Windows sin Git: aviso (no fallo), sin botón de herramientas de Apple, y se pregunta `git --version`', async () => {
    const calls: Array<[string, string[]]> = []
    const r = await runDoctor(
      base({
        platform: 'win32',
        run: async (f, a) => (calls.push([f, a]), f === 'git' ? { code: -1, out: 'spawn git ENOENT' } : { code: 0, out: 'ok-libs' })
      })
    )
    expect(calls).toContainEqual(['git', ['--version']])
    expect(r.items.find((i) => i.id === 'git')).toMatchObject({ level: 'warn' })
    expect(r.items.find((i) => i.id === 'git')?.fix).toBeUndefined()
    expect(r.overall).toBe('warn')
  })

  it('en Mac no se pregunta `git --version`', async () => {
    const calls: Array<[string, string[]]> = []
    await runDoctor(base({ run: async (f, a) => (calls.push([f, a]), { code: 0, out: 'ok-libs "layout"' }) }))
    expect(calls.some(([, a]) => a.includes('--version'))).toBe(false)
  })
})

describe('ArtCraft', () => {
  it('instalado: ok con su versión y sin arreglo', async () => {
    const r = await runDoctor(base())
    expect(r.items.find((i) => i.id === 'craft')).toMatchObject({ level: 'ok', detail: 'ArtCraft 0.5.0' })
    expect(r.items.find((i) => i.id === 'craft')?.fix).toBeUndefined()
  })
  it('no soportado (Windows): no aparece', async () => {
    const r = await runDoctor(base({ craft: () => ({ state: 'unsupported' }) }))
    expect(r.items.some((i) => i.id === 'craft')).toBe(false)
  })
})

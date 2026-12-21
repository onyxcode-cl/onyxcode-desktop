/** Captura completa y controles numerados. El MCP se ejecuta con el helper y la pantalla falsos del kit. */
import { build } from 'esbuild'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  FAKE_HELPER,
  bundleMcp,
  makePng,
  startMcp,
  startSideChannel,
  textOf,
  tmpWork,
  type McpProc,
  type SideChannel,
  type SideChannelOptions
} from '../../test/cu-mcp-kit'
import { posixOnly } from '../../test/platform'

vi.setConfig({ testTimeout: 30_000 })
const work = tmpWork('lzx-screen-elements')
let bundle = ''
let seq = 0
const visualBundle = join(work.dir, 'visual.cjs')
beforeAll(async () => {
  // Se sustituye únicamente el lector nativo en este empaquetado de prueba. Nunca se abre el escritorio.
  await build({
    entryPoints: [join(__dirname, 'mcp-server.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: visualBundle,
    plugins: [
      {
        name: 'texto-simulado',
        setup(builder) {
          builder.onLoad({ filter: /[/\\]screen-text\.ts$/ }, () => ({
            contents: `
        const readings = new Map()
        export async function locateText(bytes, w, h, label, { mode }) {
          const n = (readings.get(label) || 0) + 1
          readings.set(label, n)
          if (label === "Demora" && n === 1) return {status:"timeout"}
          if (["Demora","Ligero"].includes(label) && mode !== "fast") throw Error("No se cambió de lector")
          if (label === "Persistente" && n <= 2) return {status:"timeout"}
          if (!bytes.length || w !== 800 || h !== 600) throw Error("Imagen equivocada")
          if (label === "Duplicado") return {status:"ambiguous"}
          return {status:"unique",point:{x:200,y:140}}
        }`
          }))
        }
      }
    ]
  })
  bundle = bundleMcp(work.dir)
})
afterAll(() => work.cleanup())

const session = { lazunox_session: 'ses_0123456789abcdef' }
const image = makePng(800, 600)
const size = { width: 800, height: 600 }

for (const platform of ['win32', 'darwin'] as const) {
  const win = platform === 'win32'
  const front = {
    name: 'Notas',
    bundleId: win ? 'exe:c:\\windows\\system32\\notepad.exe|pub:microsoft windows' : 'com.apple.Notes',
    pid: 100
  }
  const other = {
    name: 'Editor',
    bundleId: win ? 'exe:c:\\program files\\editor\\editor.exe|pub:editor' : 'org.example.Editor',
    pid: 200
  }
  // Simulamos un origen negativo y escala del 150 % para comprobar la conversión de píxeles físicos de UIA.
  const origin = win ? -800 : 0
  const screen = { x: origin, y: 0, width: 1600, height: 1200, scale: win ? 1.5 : 2, main: true }
  const button = (title: string, x: number, y: number) => ({
    role: win ? 'Button' : 'AXButton',
    title,
    enabled: true,
    x: origin + x - 40,
    y: y - 20,
    width: 80,
    height: 40,
    screenPoint: { x: origin + x, y }
  })
  const controls = {
    out: [
      button('Cancelar', 700, 400),
      { ...button('Deshabilitado', 100, 100), enabled: false },
      button('Fuera', 1700, 100),
      button('Guardar', 400, 280)
    ]
  }

  async function run(
    check: (mcp: McpProc, side: SideChannel) => Promise<void>,
    options: {
      visual?: boolean
      find?: unknown
      screens?: unknown
      windows?: unknown
      focus?: unknown
      at?: typeof front | Array<{ out: typeof front }>
      tier?: SideChannelOptions['tier']
    } = {}
  ): Promise<void> {
    const side = await startSideChannel({ tier: options.tier })
    let mcp: McpProc | undefined
    try {
      mcp = await startMcp({
        bundle: options.visual ? visualBundle : bundle,
        dir: join(work.dir, `w${++seq}`),
        platform,
        helper: FAKE_HELPER,
        events: side,
        image,
        sipsSize: size,
        env: {
          COMPUTER_BACKEND: platform,
          ...(win ? { CU_HELPER_ARGV0: 'node' } : {}),
          COMPUTER_AUTO_SCREENSHOT: '0',
          COMPUTER_MAX_LONG_SIDE: '800',
          COMPUTER_INSTANT: '1'
        },
        script: {
          responses: {
            screens: options.screens ?? { out: [screen] },
            'windows-of': options.windows ?? { out: [screen] },
            'resolve-app': { out: { ...front, found: true } },
            cursor: { out: { x: origin + 400, y: 280 } },
            frontmost: options.focus ?? { out: front },
            'app-at': Array.isArray(options.at) ? options.at : { out: options.at ?? front },
            'list-apps': { out: [{ name: front.name, appKey: front.bundleId, pid: front.pid }] },
            screenshot: { writeImage: true, out: { ...size, masked: 0, ratio: 2 } },
            'find-elements': options.find ?? controls
          }
        }
      })
      await check(mcp, side)
    } finally {
      await mcp?.stop()
      await side.close()
    }
  }

  async function capture(mcp: McpProc, args: Record<string, unknown> = {}): Promise<string> {
    const r = await mcp.call('screenshot', { ...session, ...args })
    expect(r.isError, textOf(r)).toBeFalsy()
    expect(r.content.some((c) => c.type === 'image')).toBe(true)
    return textOf(r)
  }

  async function expectBlocked(mcp: McpProc, tool = 'left_click', who = session): Promise<void> {
    const r = await mcp.call(tool, { ...who, element: 1 })
    expect(r.isError, textOf(r)).toBe(true)
    expect(mcp.calls().filter((c) => c.cmd === 'click' || c.cmd === 'move')).toEqual([])
  }

  // El backend de macOS usa los scripts POSIX de captura del kit. El de Windows se ejecuta vía Node en los tres sistemas.
  describe.skipIf(!win && !posixOnly)(`elementos de pantalla completa en ${platform}`, () => {
    if (!win) {
      it('avisa al chat del monitor antes de la primera captura y actualiza la sesión y el monitor en la siguiente', async () => {
        const main = { ...screen, displayID: 11 }
        const left = { ...screen, x: -1600, main: false, displayID: 22 }
        const next = 'ses_fedcba9876543210'
        await run(
          async (mcp, side) => {
            const beforeCapture: string[][] = []
            const commands = () =>
              mcp
                .calls()
                .map((c) => c.cmd)
                .filter((cmd) => cmd === 'windows-of' || cmd === 'running-apps')
            side.beforeEventReply = (ev) => {
              if (ev.tool === 'screenshot' && ev.phase === 'start') beforeCapture.push(commands())
            }
            expect(await capture(mcp, { elements: false })).toContain('no la principal')
            expect(await capture(mcp, { elements: false, lazunox_session: next })).toContain('pantalla principal')
            // windows-of elige el monitor. running-apps es el primer paso de la captura del backend.
            expect(beforeCapture).toEqual([['windows-of'], ['windows-of', 'running-apps', 'windows-of']])
            expect(commands()).toEqual(['windows-of', 'running-apps', 'windows-of', 'running-apps'])
            await vi.waitFor(() =>
              expect(side.actions()).toEqual([
                { tool: 'screenshot', phase: 'start', auto: false, displayId: 22, sessionId: session.lazunox_session },
                { tool: 'screenshot', phase: 'end', auto: false, displayId: 22, sessionId: session.lazunox_session },
                { tool: 'screenshot', phase: 'start', auto: false, displayId: 11, sessionId: next },
                { tool: 'screenshot', phase: 'end', auto: false, displayId: 11, sessionId: next }
              ])
            )
          },
          { screens: { out: [main, left] }, windows: [{ out: [left] }, { out: [main] }] }
        )
      })
    }

    it('espera a que se aparte el chat antes de identificar al dueño del punto de un elemento', async () => {
      await run(async (mcp, side) => {
        await capture(mcp)
        const point = { x: origin + 400, y: 280, sessionId: session.lazunox_session }
        let checkedBeforeReply: boolean | undefined
        side.beforeEventReply = async (ev) => {
          if (ev.preparePoint !== true) return
          // El movimiento del panel puede tardar. Mientras main no responde, el MCP debe esperar.
          await new Promise((resolve) => setTimeout(resolve, 80))
          checkedBeforeReply = mcp.calls().some((c) => c.cmd === 'app-at')
        }
        const r = await mcp.call('left_click', { ...session, element: 1 })
        expect(r.isError, textOf(r)).toBeFalsy()
        expect(checkedBeforeReply).toBe(false)
        expect(mcp.calls().find((c) => c.cmd === 'app-at')?.args).toEqual([String(point.x), String(point.y)])
        await vi.waitFor(() =>
          expect(side.actions().filter((ev) => ev.tool !== 'screenshot')).toEqual([
            { preparePoint: true, ...point },
            { tool: 'left_click', phase: 'start', ...point },
            { tool: 'left_click', phase: 'end', ok: true, ...point }
          ])
        )
      })
    })

    it('si Lazunox sigue cubriendo el punto rechaza el clic aunque otra app tenga el foco', async () => {
      const chat = {
        name: 'Lazunox',
        bundleId: win ? 'exe:c:\\program files\\lazunox\\lazunox.exe|pub:lazunox' : 'cl.bentec.lazunox',
        pid: 300
      }
      await run(
        async (mcp, side) => {
          await capture(mcp, { elements: false })
          const r = await mcp.call('left_click', { ...session, x: 200, y: 140 })
          expect(r.isError, textOf(r)).toBe(true)
          expect(textOf(r)).toMatch(/Lazunox.*open_application/)
          expect(side.actions().filter((ev) => ev.tool !== 'screenshot')).toEqual([
            { preparePoint: true, x: origin + 400, y: 280, sessionId: session.lazunox_session }
          ])
          expect(mcp.calls().some((c) => c.cmd === 'click')).toBe(false)
        },
        { at: chat }
      )
    })

    it('distingue el texto exacto de sus alternativas y conserva el índice real de captura', async () => {
      const otherLabels = ['No guardar', 'Guardar como', 'Guardar copia', 'Guardar todo', 'Guardar en línea']
      const options = [...otherLabels.map((label, i) => button(label, 120 + i * 150, 140)), button('Guardar', 600, 560)]
      await run(
        async (mcp) => {
          await capture(mcp)
          const r = textOf(await mcp.call('find_element', { ...session, description: 'Guardar' }))
          expect(r.split('\n')[1]).toContain('"Guardar"')
          expect(r).toContain('element: 6')
          expect(r).not.toContain('No guardar')
          expect(r).not.toContain('element: 1')
          expect(mcp.calls().filter((c) => c.cmd === 'find-elements')).toHaveLength(2)
          const otherSession = textOf(
            await mcp.call('find_element', { ...session, description: 'Guardar', lazunox_session: 'ses_9876543210abcdef' })
          )
          expect(otherSession).not.toContain('element: 6')
          expect(otherSession).not.toContain('px, tamaño')
          expect(mcp.calls().some((c) => c.cmd === 'click')).toBe(false)
        },
        { find: { out: options } }
      )
    })

    it('no recomienda un clic si coinciden dos controles, falta la etiqueta o está deshabilitado', async () => {
      const disabled = { ...button('Guardar', 400, 160), enabled: false }
      await run(
        async (mcp) => {
          const find = async () => textOf(await mcp.call('find_element', { ...session, description: 'Guardar' }))
          for (const warning of ['Varias etiquetas idénticas', 'Sin etiqueta exacta', 'está deshabilitado']) {
            const answer = await find()
            expect(answer).toContain(warning)
            expect(answer).not.toMatch(/px, tamaño|element: |Usa el punto/)
          }
          expect(mcp.calls().some((c) => ['move', 'click', 'type'].includes(c.cmd))).toBe(false)
        },
        {
          find: [
            { out: [button('Guardar', 80, 160), button('Guardar', 400, 160)] },
            { out: [{ ...button('No guardar', 80, 160), identifier: 'Guardar', value: 'Guardar' }] },
            { out: [disabled, button('Guardar como', 80, 160)] }
          ]
        }
      )
    })

    it('reutiliza la imagen autorizada si no hay etiqueta accesible y evita adivinar por rol', async () => {
      await run(
        async (mcp) => {
          await capture(mcp, { elements: false })
          const before = mcp.calls().length
          const found = await mcp.call('find_element', { ...session, description: 'Buscar' })
          expect(textOf(found)).toContain('Texto visible único')
          const calls = mcp.calls().slice(before)
          expect(calls.filter((c) => c.cmd === 'find-elements')).toHaveLength(1)
          expect(calls.some((c) => ['screenshot', 'click', 'move'].includes(c.cmd))).toBe(false)
        },
        { visual: true, find: [{ out: [] }, { out: [button('Otro', 100, 160)] }] }
      )
    })

    it('descarta la respuesta tardía del árbol sin esperar otra consulta ni enviar entradas', async () => {
      await run(
        async (mcp) => {
          await capture(mcp, { elements: false })
          const found = await mcp.call('find_element', { ...session, description: 'Buscar' })
          expect(textOf(found)).toContain('Texto visible único')
          expect(mcp.calls().filter((c) => c.cmd === 'find-elements')).toHaveLength(1)
          expect(mcp.calls().some((c) => ['click', 'move'].includes(c.cmd))).toBe(false)
        },
        { visual: true, find: { sleepMs: 3650, then: { out: [button('Buscar', 100, 160)] } } }
      )
    })

    it('una revocación durante la búsqueda descarta el resultado de accesibilidad', async () => {
      let n = 0
      await run(
        async (mcp) => {
          const result = await mcp.call('find_element', { ...session, description: 'Guardar' })
          expect(result.isError).toBe(true)
          expect(textOf(result)).not.toContain('Guardar')
          expect(textOf(result)).not.toContain('px, tamaño')
        },
        { tier: () => (++n === 1 ? 'click' : 'view') }
      )
    })

    it('localiza texto en una captura sin accesibilidad y no genera entradas ni capturas extra', async () => {
      await run(
        async (mcp) => {
          const query = { ...session, description: 'Revisar' }
          expect(textOf(await mcp.call('find_element', query))).toContain('otra screenshot')
          await capture(mcp, { elements: false })
          const found = await mcp.call('find_element', query)
          expect(textOf(found)).toContain('Texto visible único en (200, 140) px')
          const n = mcp.calls().length
          const duplicate = await mcp.call('find_element', { ...query, description: 'Duplicado', visual: true })
          expect(textOf(duplicate)).toContain('varias etiquetas')
          expect(textOf(duplicate)).not.toContain('px')
          const wrong = await mcp.call('find_element', { ...query, visual: true, lazunox_session: 'ses_9876543210abcdef' })
          expect(textOf(wrong)).toContain('otra screenshot')
          expect(
            mcp
              .calls()
              .slice(n)
              .some((c) => ['find-elements', 'screenshot', 'window-shot'].includes(c.cmd))
          ).toBe(false)
          expect(mcp.calls().some((c) => ['click', 'move', 'key', 'type'].includes(c.cmd))).toBe(false)
        },
        { visual: true, find: { out: [] } }
      )
    })
    it('reintenta una sola vez la lectura agotada sobre los mismos píxeles y nunca repite una entrada', async () => {
      await run(
        async (mcp) => {
          await capture(mcp, { elements: false })
          const n = mcp.calls().length
          const find = (description: string) => mcp.call('find_element', { ...session, description, visual: true })
          expect(textOf(await find('Demora'))).toContain('(200, 140)')
          expect(textOf(await find('Ligero'))).toContain('(200, 140)')
          expect(textOf(await find('Persistente'))).toContain('agotó dos intentos')
          const after = mcp.calls().slice(n)
          expect(after.filter((c) => ['screenshot', 'window-shot', 'click', 'move', 'type', 'key'].includes(c.cmd))).toEqual([])
        },
        { visual: true }
      )
    })
    it('otra captura no reinicia el lector bloqueado y la accesibilidad sigue funcionando', async () => {
      await run(
        async (mcp) => {
          await capture(mcp, { elements: false })
          const query = { ...session, description: 'Persistente', visual: true }
          expect(textOf(await mcp.call('find_element', query))).toContain('agotó dos intentos')
          await capture(mcp, { elements: false })
          const answer = textOf(await mcp.call('find_element', query))
          expect(answer).toContain('list_elements')
          expect(answer).not.toContain('Pide otra')
          expect(answer).not.toContain('(200, 140)')
          const found = await mcp.call('find_element', { ...session, description: 'Guardar' })
          expect(textOf(found)).toContain('Guardar')
          expect(mcp.calls().some((c) => ['click', 'move', 'key', 'type'].includes(c.cmd))).toBe(false)
        },
        { visual: true }
      )
    })
    it('vuelve a validar el permiso antes de reintentar una lectura agotada', async () => {
      let count = 0
      await run(
        async (mcp) => {
          await capture(mcp, { elements: false })
          count = 0
          const r = await mcp.call('find_element', { ...session, description: 'Demora', visual: true })
          expect(count).toBeGreaterThanOrEqual(3)
          expect(textOf(r)).not.toContain('(200, 140)')
        },
        { visual: true, tier: () => (++count <= 2 ? 'click' : 'view') }
      )
    })
    it('no facilita la posición visual si otra ventana cubre la etiqueta', async () => {
      await run(
        async (mcp) => {
          await capture(mcp, { elements: false })
          const r = await mcp.call('find_element', { ...session, description: 'Revisar', visual: true })
          expect(textOf(r)).toContain('otra screenshot')
          expect(textOf(r)).not.toContain('(200, 140)')
        },
        { visual: true, at: other }
      )
    })
    it('descarta el resultado visual si se retira la concesión durante la lectura', async () => {
      let count = 0
      await run(
        async (mcp) => {
          await capture(mcp, { elements: false })
          count = 0
          const r = await mcp.call('find_element', { ...session, description: 'Revisar', visual: true })
          expect(count).toBeGreaterThanOrEqual(3)
          expect(textOf(r)).not.toContain('(200, 140)')
        },
        { visual: true, tier: () => (++count <= 2 ? 'click' : 'view') }
      )
    })

    if (win) {
      it('incluye Document en la consulta y la revalidación sin presentar su valor como etiqueta ni asumir que sea editable', async () => {
        const value = 'contenido ficticio del Bloc de notas'
        const doc = { ...button('', 400, 280), role: 'Document', value }
        await run(
          async (mcp) => {
            const text = await capture(mcp)
            expect(text).toContain('[1] documento (edición sin comprobar)')
            expect(text).not.toContain(value)
            const click = await mcp.call('left_click', { ...session, element: 1 })
            expect(click.isError, textOf(click)).toBeFalsy()
            expect(textOf(click)).not.toContain(value)
            const queries = mcp.calls().filter((c) => c.cmd === 'find-elements')
            expect(queries).toHaveLength(2)
            for (const { args } of queries) {
              expect(args[args.indexOf('--role') + 1]?.split(',')).toContain('Document')
            }
            const list = await mcp.call('list_elements', { ...session, role: 'Document' })
            expect(textOf(list)).toContain('[Document]')
            expect(textOf(list)).not.toContain(value)
            expect(mcp.calls().some((c) => ['type', 'key', 'ax-set-value'].includes(c.cmd))).toBe(false)
          },
          { find: { out: [doc] } }
        )
      })

      it('permite ubicar un documento vacío, omite el deshabilitado y descarta el clic si desaparece', async () => {
        const doc = { ...button('', 400, 280), role: 'Document' }
        const disabled = { ...button('Deshabilitado', 260, 200), role: 'Document', enabled: false }
        await run(
          async (mcp) => {
            const text = await capture(mcp)
            expect(text).toContain('[1] documento (edición sin comprobar)')
            expect(text).not.toContain('Deshabilitado')
            await expectBlocked(mcp)
          },
          { find: [{ out: [doc, disabled] }, { out: [] }] }
        )
      })
    }

    it('ordena los controles visibles, indica píxeles de la imagen y pulsa el punto global sin volver a escalarlo', async () => {
      await run(async (mcp) => {
        const text = await capture(mcp)
        expect(text).toMatch(/\[1\].*Guardar.*\(200,\s*140\)/)
        expect(text).toMatch(/\[2\].*Cancelar/)
        expect(text).not.toMatch(/Deshabilitado|Fuera/)
        const click = await mcp.call('left_click', { ...session, element: 1 })
        expect(click.isError, textOf(click)).toBeFalsy()
        expect(
          mcp
            .calls()
            .filter((c) => c.cmd === 'click')
            .map((c) => c.args)
        ).toEqual([[String(origin + 400), '280', 'left', '1']])
      })
    })

    it(
      'un clic por número seguido de espera confirma el texto sin repetir el clic y retira la lista anterior',
      { repeats: process.env.LAZUNOX_MEDIR_CONTROL === '1' ? 6 : 0 },
      async () => {
        const result = { out: [button('Listo', 400, 280)] }
        await run(
          async (mcp) => {
            expect(await capture(mcp)).toContain('Guardar')
            const start = Date.now()
            const response = await mcp.call('batch', {
              ...session,
              actions: [
                { tool: 'left_click', args: { element: 1 } },
                { tool: 'wait', args: { app: front.name, seconds: 3, until_text: 'Listo' } }
              ]
            })
            if (process.env.LAZUNOX_MEDIR_CONTROL === '1') console.log('CONTROL_PANTALLA_MS', platform, Date.now() - start)
            expect(response.isError, textOf(response)).toBeFalsy()
            expect(textOf(response)).toContain('Lote completo')
            expect(textOf(response)).toContain('apareció «Listo»')
            expect(mcp.calls().some((c) => c.cmd === 'find-elements' && c.args.includes('--query'))).toBe(true)
            const old = await mcp.call('left_click', { ...session, element: 1 })
            expect(old.isError).toBe(true)
            expect(mcp.calls().filter((c) => c.cmd === 'click')).toHaveLength(1)
          },
          { find: [controls, controls, result] }
        )
      }
    )

    it('tras un cursor sin historial necesita una captura antes de reanudar con el nuevo cursor', async () => {
      await run(async (mcp) => {
        const actions = [{ tool: 'wait', args: { seconds: 0.01 } }]
        const lost = await mcp.call('batch', { ...session, cursor: '0011223344556677', actions })
        expect(lost.isError).toBe(true)
        expect(textOf(lost)).toContain('nueva screenshot')
        const status = textOf(await mcp.call('batch', { ...session, status: true }))
        const cursor = /cursor: ([0-9a-f]{16})/.exec(status)?.[1]
        expect(cursor).toBeTruthy()
        expect((await mcp.call('batch', { ...session, actions, cursor })).isError).toBe(true)
        expect((await mcp.call('batch', { ...session, actions })).isError).toBe(true)
        await capture(mcp)
        expect(textOf(await mcp.call('batch', { ...session, actions, cursor }))).toContain('Lotes registrados: 1.')
        expect(mcp.calls().filter((c) => c.cmd === 'click')).toHaveLength(0)
      })
    })

    it('retoma el registro después de perder una respuesta y rechaza reenvíos incluso simultáneos', async () => {
      await run(
        async (mcp) => {
          const status = async () => textOf(await mcp.call('batch', { ...session, status: true }))
          const first = await status()
          const cursor = /cursor: ([0-9a-f]{16})/.exec(first)?.[1]
          expect(cursor).toBeTruthy()
          expect(mcp.calls().every((c) => ['version', 'session'].includes(c.cmd))).toBe(true)
          await capture(mcp)
          const a = {
            ...session,
            cursor,
            actions: [
              { tool: 'left_click', args: { element: 1 } },
              { tool: 'wait', args: { app: front.name, until_text: 'Listo', stable_text: true, seconds: 5 } }
            ]
          }
          const calls = await Promise.all([mcp.call('batch', a), mcp.call('batch', a)])
          expect(calls.filter((r) => !r.isError)).toHaveLength(1)
          expect(calls.some((r) => textOf(r).includes('dos lecturas consecutivas'))).toBe(true)
          const restored = await status()
          expect(restored).toContain('Último lote: completo')
          expect(restored).toContain('Última acción entregada: paso 1')
          expect(restored).toContain('Última observación: paso 2 (texto)')
          expect(restored).not.toMatch(/Listo|Guardar/)
          const wrong = await mcp.call('batch', { ...a, lazunox_session: 'ses_abcd123456789123' })
          expect(wrong.isError).toBe(true)
          expect(textOf(await mcp.call('batch', { ...session, actions: a.actions }))).toContain('No se ejecutó')
          expect(mcp.calls().filter((c) => c.cmd === 'click')).toHaveLength(1)
          const fresh = /cursor: ([0-9a-f]{16})/.exec(restored)?.[1]
          expect(
            textOf(await mcp.call('batch', { ...session, cursor: fresh, actions: [{ tool: 'wait', args: { seconds: 0.01 } }] }))
          ).toContain('Lotes registrados: 2.')
        },
        {
          find: [
            controls,
            controls,
            { out: [button('No listo', 400, 280)] },
            { out: [button('Listo', 400, 280)] },
            { out: [button('Listo', 400, 280)] }
          ]
        }
      )
    })

    it('evita actuar ante resultados parciales, fugaces, repetidos o inestables', async () => {
      const yes = button('Guardado', 400, 280)
      await run(
        async (mcp) => {
          const actions = [
            { tool: 'wait', args: { app: front.name, seconds: 2.4, until_text: 'Guardado', stable_text: true } },
            { tool: 'left_click', args: { x: 100, y: 100 } }
          ]
          const r = await mcp.call('batch', { ...session, actions })
          expect(textOf(r)).toContain('Lote detenido en el paso 1')
          expect(textOf(await mcp.call('batch', { ...session, status: true }))).toContain('sin intentar desde el paso 2')
          expect(mcp.calls().filter((c) => c.cmd === 'click')).toHaveLength(0)
        },
        {
          find: [
            { out: [button('No guardado', 400, 280)] },
            { out: [yes] },
            { out: [button('Guardado', 410, 280)] },
            { out: [yes, yes] },
            { out: [] }
          ]
        }
      )
    })

    it('no confirma texto de otra ventana cuando no se puede identificar la ventana esperada', async () => {
      await run(
        async (mcp) => {
          const r = await mcp.call('batch', {
            ...session,
            actions: [
              { tool: 'wait', args: { app: front.name, seconds: 1, until_text: 'Guardado', stable_text: true } },
              { tool: 'left_click', args: { x: 100, y: 100 } }
            ]
          })
          expect(textOf(r)).toContain('efecto: unverifiable')
          expect(mcp.calls().filter((c) => c.cmd === 'click')).toHaveLength(0)
        },
        {
          windows: {
            out: [
              { x: origin, y: 0, width: 700, height: 600 },
              { x: origin + 700, y: 0, width: 500, height: 500 }
            ]
          },
          find: { out: [button('Guardado', 900, 280)] }
        }
      )
    })

    it('confirma solo el texto de la ventana pulsada cuando hay dos ventanas', async () => {
      for (const inTarget of [false, true]) {
        await run(
          async (mcp) => {
            await capture(mcp)
            const r = await mcp.call('batch', {
              ...session,
              actions: [
                { tool: 'left_click', args: { element: 1 } },
                { tool: 'wait', args: { app: front.name, seconds: 1, until_text: 'Guardado', stable_text: true } }
              ]
            })
            if (inTarget) expect(textOf(r)).toContain('apareció «Guardado»')
            else expect(textOf(r)).toContain('efecto: unverifiable')
            expect(mcp.calls().filter((c) => c.cmd === 'click')).toHaveLength(1)
          },
          {
            windows: {
              out: [
                { x: origin, y: 0, width: 700, height: 600 },
                { x: origin + 700, y: 0, width: 500, height: 500 }
              ]
            },
            find: [controls, controls, { out: [button('Guardado', inTarget ? 400 : 900, 280)] }]
          }
        )
      }
    })

    it('rechaza una consulta que intenta añadir acciones o una condición de éxito contradictoria antes del clic', async () => {
      await run(async (mcp) => {
        const click = { tool: 'left_click', args: { x: 250, y: 180 } }
        const r = await mcp.call('batch', { ...session, status: true, actions: [click] })
        expect(r.isError).toBe(true)
        const bad = await mcp.call('batch', {
          ...session,
          actions: [
            click,
            { tool: 'wait', args: { app: front.name, seconds: 1, stable_text: true, until_text: 'listo', until_change: true } }
          ]
        })
        expect(bad.isError).toBe(true)
        expect(mcp.calls().filter((c) => c.cmd === 'click')).toHaveLength(0)
      })
    })

    it('revisa la última acción antes del primer clic y acepta la corrección una sola vez', async () => {
      await run(async (mcp) => {
        const status = async () => textOf(await mcp.call('batch', { ...session, status: true }))
        const first = await status()
        const cursor = /cursor: ([0-9a-f]{16})/.exec(first)?.[1]
        expect(cursor).toBeTruthy()
        expect(await capture(mcp)).toContain('Guardar')
        const click = { tool: 'left_click', args: { element: 1 } }
        const privateText = 'dato-de-prueba-no-devolver'
        for (const end of [
          null,
          { tool: 'key', keys: 'Enter' },
          { tool: 'key', args: { keys: ['Enter'] } },
          { tool: 'type_text', args: { text: privateText, expectApp: 'Otra' } },
          { tool: 'type_text', args: { text: { value: privateText } } },
          { tool: 'type_text', args: { text: '' } },
          { tool: 'type_text', args: { text: 'a'.repeat(5001) } },
          { tool: 'type_text', args: { text: privateText, input: 'desconocido' } },
          { tool: 'double_click', args: { element: 1, x: 10, y: 20 } },
          { tool: 'mouse_move', args: { x: 0 } },
          { tool: 'right_click', args: { element: 1.2 } },
          { tool: 'left_click', args: { x: 0, y: 0, capture: 1 } },
          { tool: 'drag', args: { start_x: 0, start_y: 0, end_x: -4, end_y: 40 } },
          { tool: 'scroll', args: { x: 5, y: 1, direction: 'diagonal' } },
          { tool: 'key', args: { keys: 'Enter', screenshot: false } },
          { tool: 'wait', args: { untilText: privateText } },
          { tool: 'open_application', args: { name: ' ' } },
          { tool: privateText }
        ]) {
          const r = await mcp.call('batch', { ...session, cursor, actions: [click, end] })
          expect(r.isError, textOf(r)).toBe(true)
          expect(textOf(r)).toContain('paso 2 de 2')
          expect(textOf(r)).toContain('No se ejecutó ningún paso')
          expect(textOf(r)).not.toContain(privateText)
        }
        expect(await status()).toBe(first)
        expect(mcp.calls().filter((c) => c.cmd === 'click')).toHaveLength(0)
        const corrected = { ...session, cursor, actions: [click, { tool: 'wait', args: { seconds: 0.01 } }] }
        expect(textOf(await mcp.call('batch', corrected))).toContain('Lote completo')
        expect((await mcp.call('batch', corrected)).isError).toBe(true)
        expect(mcp.calls().filter((c) => c.cmd === 'click')).toHaveLength(1)
      })
    })

    it('no borra campos por omisión ni interpreta rutas o destinos incompletos', async () => {
      await run(async (mcp) => {
        const destination = { ...session, app: front.name, ref: 'w0.1', screenshot: false }
        for (const args of [{}, { value: null }, { value: false }, { value: 0 }, { value: {} }]) {
          const r = await mcp.call('app_set_value', { ...destination, ...args })
          expect(r.isError, textOf(r)).toBe(true)
          expect(textOf(r)).toContain('value')
        }
        for (const path of [
          ['Archivo', ' ', 'Guardar'],
          ['Archivo', 1],
          ['Archivo', null]
        ]) {
          const r = await mcp.call('app_menu', { ...session, app: front.name, path })
          expect(r.isError).toBe(true)
          expect(textOf(r)).toContain('path')
        }
        const typo = await mcp.call('type_text', { ...session, text: 'prueba', expectApp: front.name })
        expect(typo.isError).toBe(true)
        expect(textOf(typo)).toContain('expect_app')
        expect(mcp.calls().some((c) => c.cmd.startsWith('ax-') || c.cmd === 'type')).toBe(false)
        const clear = await mcp.call('app_set_value', { ...destination, value: '' })
        expect(clear.isError, textOf(clear)).not.toBe(true)
        expect(mcp.calls().filter((c) => c.cmd.startsWith('ax-set'))).toHaveLength(1)
      })
    })

    it('valida todas las esperas antes de actuar y conserva el cursor al corregirlas', async () => {
      await run(
        async (mcp) => {
          const status = async () => textOf(await mcp.call('batch', { ...session, status: true }))
          const first = await status()
          const cursor = /cursor: ([0-9a-f]{16})/.exec(first)?.[1]
          expect(cursor).toBeTruthy()
          expect(await capture(mcp)).toContain('Guardar')
          const click = { tool: 'left_click', args: { element: 1 } }
          const wait = { tool: 'wait', args: { seconds: 0.01 } }
          for (const args of [
            null,
            [],
            { until_text: 'Listo' },
            { until_change: true, app: ' ' },
            { until_text: 'Listo', stable_text: true },
            { until_text: ' ', app: front.name },
            { until_text: 'x'.repeat(201), app: front.name },
            { until_change: 'true', app: front.name },
            { until_text: 'Listo', until_change: true, stable_text: true, app: front.name }
          ]) {
            const r = await mcp.call('batch', { ...session, cursor, actions: [click, wait, { tool: 'wait', args }] })
            expect(r.isError, textOf(r)).toBe(true)
            expect(textOf(r)).toContain('paso 3')
            expect(textOf(r)).toContain('No se ejecutó ningún paso')
          }
          expect(await status()).toBe(first)
          expect(mcp.calls().filter((c) => c.cmd === 'click')).toHaveLength(0)
          const valid = { tool: 'wait', args: { seconds: 3, app: front.name, until_text: 'Listo' } }
          const r = await mcp.call('batch', { ...session, cursor, actions: [click, wait, valid] })
          expect(textOf(r)).toContain('Lote completo')
          expect(textOf(r)).toContain('Lotes registrados: 1.')
          expect(mcp.calls().filter((c) => c.cmd === 'click')).toHaveLength(1)
        },
        { find: [controls, controls, { out: [button('Listo', 400, 280)] }] }
      )
    })

    it('dos ventanas superpuestas de la misma aplicación no identifican un único destino', async () => {
      await run(
        async (mcp) => {
          expect(await capture(mcp)).toContain('Guardar')
          await expectBlocked(mcp)
        },
        { windows: { out: [screen, { x: origin + 300, y: 200, width: 200, height: 100 }] } }
      )
    })

    it('devuelve el cursor en la imagen, incluso con origen negativo y redimensionado', async () => {
      await run(async (mcp) => {
        await capture(mcp)
        const r = await mcp.call('cursor_position', session)
        expect(JSON.parse(textOf(r))).toMatchObject({ x: 200, y: 140, points: { x: origin + 400, y: 280 } })
      })
    })

    it('un cambio de monitor descarta la imagen y bloquea tanto el índice como los píxeles anteriores', async () => {
      await run(
        async (mcp) => {
          await capture(mcp)
          const r = await mcp.call('left_click', { ...session, x: 40, y: 20 })
          expect(r.isError).toBe(true)
          expect(textOf(r)).toMatch(/pantalla/i)
          await expectBlocked(mcp)
          const move = await mcp.call('mouse_move', { ...session, x: 40, y: 20 })
          expect(move.isError).toBe(true)
          expect(mcp.calls().some((c) => c.cmd === 'move')).toBe(false)
        },
        { screens: [{ out: [screen] }, { out: [{ ...screen, x: origin + 1600 }] }] }
      )
    })

    it('rechaza los bordes externos y valores que JavaScript convertiría en cero', async () => {
      await run(async (mcp) => {
        await capture(mcp)
        for (const [x, y] of [
          [800, 5],
          [10, 600],
          [null, 10],
          [false, 1],
          [20, ' '],
          [[], 0],
          [-1, 5]
        ]) {
          const r = await mcp.call('left_click', { ...session, x, y })
          expect(r.isError, textOf(r)).toBe(true)
        }
        expect(mcp.calls().some((c) => c.cmd === 'click')).toBe(false)
      })
    })

    it('la imagen de otra conversación no sirve para ampliar, consultar el cursor ni moverlo', async () => {
      await run(async (mcp) => {
        await capture(mcp)
        const otherSession = { lazunox_session: 'ses_fedcba9876543210' }
        for (const tool of ['zoom', 'cursor_position', 'mouse_move']) {
          const args = tool === 'cursor_position' ? {} : tool === 'zoom' ? { x: 20, y: 10, width: 120, height: 80 } : { x: 20, y: 10 }
          const r = await mcp.call(tool, { ...otherSession, ...args })
          expect(r.isError, textOf(r)).toBe(true)
          expect(textOf(r)).toMatch(/captura/i)
        }
        expect(mcp.calls().some((c) => ['zoom', 'cursor', 'move'].includes(c.cmd))).toBe(false)
      })
    })

    it('un control incompleto no oculta los sanos y dos coincidencias idénticas no autorizan un clic', async () => {
      const ok = button('Guardar', 400, 280)
      await run(
        async (mcp) => {
          const text = await capture(mcp)
          expect(text).toMatch(/\[1\].*Guardar/)
          expect(text).not.toContain('Incompleto')
          await expectBlocked(mcp)
          const retry = await mcp.call('left_click', { ...session, x: 200, y: 140 })
          expect(retry.isError, textOf(retry)).toBe(true)
          expect(mcp.calls().some((c) => c.cmd === 'click')).toBe(false)
        },
        { find: [{ out: [null, { ...ok, title: 'Incompleto', x: 900 }, ok] }, { out: [ok, ok] }] }
      )
    })

    it('una captura sin elementos sustituye a la anterior y omite la consulta de accesibilidad', async () => {
      await run(async (mcp) => {
        expect(await capture(mcp)).toContain('Guardar')
        expect(await capture(mcp, { elements: false })).not.toContain('Guardar')
        expect(mcp.calls().filter((c) => c.cmd === 'find-elements')).toHaveLength(1)
        await expectBlocked(mcp)
      })
    })

    it('si falla la segunda consulta, entrega la nueva imagen y descarta la primera lista', async () => {
      await run(
        async (mcp) => {
          expect(await capture(mcp)).toContain('Guardar')
          expect(await capture(mcp)).not.toContain('Guardar')
          await expectBlocked(mcp)
        },
        { find: [controls, { exit: 7, stderr: 'Sin respuesta' }] }
      )
    })

    it('una sesión distinta con permiso para la misma app no puede reutilizar los números', async () => {
      await run(async (mcp) => {
        expect(await capture(mcp)).toContain('Guardar')
        await expectBlocked(mcp, 'left_click', { lazunox_session: 'ses_fedcba9876543210' })
      })
    })

    it.each(['left_click', 'mouse_move'])('consulta una sola vez el foco para %s y revalida el punto al final', async (tool) => {
      await run(async (mcp) => {
        expect(await capture(mcp)).toContain('Guardar')
        const start = mcp.calls().length
        const response = await mcp.call(tool, { ...session, element: 1 })
        expect(response.isError, textOf(response)).toBeFalsy()
        const commands = mcp
          .calls()
          .slice(start)
          .map((c) => c.cmd)
          .filter((cmd) => cmd !== 'session') // Windows comprueba la sesión antes de emitir entradas.
        expect(commands.slice(0, 2).sort()).toEqual(['app-at', 'frontmost'])
        expect(commands.slice(2, 5).sort()).toEqual(['find-elements', 'screens', 'windows-of'])
        expect(commands.slice(5)).toEqual(['app-at', tool === 'left_click' ? 'click' : 'move'])
      })
    })

    it.each([other, {}])('detiene el clic antes de consultar los controles si el foco cambia o se desconoce (%j)', async (focus) => {
      await run(
        async (mcp) => {
          expect(await capture(mcp)).toContain('Guardar')
          await expectBlocked(mcp)
          expect(mcp.calls().filter((c) => c.cmd === 'find-elements')).toHaveLength(1)
        },
        { focus: [{ out: front }, { out: front }, { out: focus }] }
      )
    })

    it('detecta otra app que tapa el destino durante la revalidación de los controles', async () => {
      await run(
        async (mcp) => {
          expect(await capture(mcp)).toContain('Guardar')
          await expectBlocked(mcp)
          expect(mcp.calls().filter((c) => c.cmd === 'app-at')).toHaveLength(2)
        },
        { at: [{ out: front }, { out: other }] }
      )
    })

    it.each(['left_click', 'mouse_move'])('bloquea %s si otra app con permiso tapa el destino aunque se mantenga el foco', async (tool) => {
      await run(
        async (mcp) => {
          expect(await capture(mcp)).toContain('Guardar')
          await expectBlocked(mcp, tool)
        },
        { at: other }
      )
    })

    it('no pulsa a ciegas si la misma app ha movido el control después de la captura', async () => {
      const moved = { out: [button('Guardar', 900, 500), button('Cancelar', 400, 280)] }
      await run(
        async (mcp) => {
          expect(await capture(mcp)).toContain('Guardar')
          await expectBlocked(mcp)
        },
        { find: [controls, moved] }
      )
    })

    it('solo ver permite obtener la imagen sin consultar ni ofrecer controles pulsables', async () => {
      await run(
        async (mcp) => {
          expect(await capture(mcp)).not.toContain('Guardar')
          expect(mcp.calls().some((c) => c.cmd === 'find-elements')).toBe(false)
          await expectBlocked(mcp)
        },
        { tier: () => 'view' }
      )
    })

    it('revalida la concesión antes de pulsar un elemento ya enumerado', async () => {
      let tier: 'click' | 'view' = 'click'
      await run(
        async (mcp) => {
          expect(await capture(mcp)).toContain('Guardar')
          tier = 'view'
          await expectBlocked(mcp)
        },
        { tier: () => tier }
      )
    })
  })
}

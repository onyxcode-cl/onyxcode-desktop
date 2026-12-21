/**
 * F8-B238: `expect_app` compara la app en primer plano con la que el modelo ESPERA por identidad estable, no solo por texto.
 * Una app tiene varios nombres (visible/localizado «Bloc de notas», ejecutable «Notepad.exe», «Notas»/«Notes» y bundle id en macOS):
 * si el nombre dado se resuelve (mismo resolutor de la concesión) a la MISMA clave que la app al frente, es la misma app y se escribe.
 * Seguridad: otra app (aunque su nombre se parezca) o un nombre sin resolver se RECHAZAN y no se escribe nada.
 * Todo con el helper FALSO: ninguna app real del equipo participa.
 */
import { join } from 'node:path'
import { build } from 'esbuild'
import { BRIDGE_ORIGIN_HEADER, BRIDGE_SERVER_HEADER } from '../../shared/unified-bridge'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  FAKE_HELPER,
  bundleMcp,
  startMcp,
  startSideChannel,
  textOf,
  tmpWork,
  type McpProc,
  type SideChannel,
  type SideChannelOptions
} from '../../test/cu-mcp-kit'
import { exeKey } from './policy/app-key'
// Los casos de macOS usan el helper falso en modo darwin (bundle ids, Spotlight): en Windows no corren; Windows se cubre con los casos de arriba.
import { posixOnly } from '../../test/platform'

vi.setConfig({ testTimeout: 30_000 })

const work = tmpWork('lzx-mcp-expect')
let bundle = ''
beforeAll(() => {
  bundle = bundleMcp(work.dir)
})
afterAll(() => work.cleanup())

const key = (path: string, pub: string): string => {
  const r = exeKey(path, pub)
  if (!r.ok) throw new Error(r.reason)
  return r.key
}
const NOTEPAD = key('C:\\Windows\\System32\\notepad.exe', 'Microsoft Windows')
const NOTEPADPP = key('C:\\Program Files\\Notepad++\\notepad++.exe', 'Notepad++ Team')

const MAC_NOTES = { name: 'Notas', bundleId: 'com.apple.Notes', pid: 100 }
const MAC_NOTABILITY = { name: 'Notability', bundleId: 'com.gingerlabs.Notability', pid: 101 }

let seq = 0
async function boot(
  platform: 'darwin' | 'win32',
  front: unknown,
  resolve: unknown,
  fields?: unknown[],
  options: { side?: SideChannelOptions; pasteBundle?: string; secureAfterFirst?: boolean } = {}
): Promise<{ mcp: McpProc; side: SideChannel; done: () => Promise<void> }> {
  const side = await startSideChannel(options.side)
  const win = platform === 'win32'
  const mcp = await startMcp({
    bundle: options.pasteBundle ?? bundle,
    helper: FAKE_HELPER,
    dir: join(work.dir, `w${++seq}`),
    platform,
    events: side,
    script: {
      responses: {
        ...(win
          ? {
              version: { out: { protocol: 1, helper: 'fake-1.0.0', platform: 'win32' } },
              session: { out: { interactive: true, secureDesktop: false, elevatedTarget: false } }
            }
          : {}),
        frontmost: Array.isArray(front) ? front.map((out) => ({ out })) : { out: front },
        ...(fields ? { 'ax-tree': fields.map((out) => ({ out })) } : {}),
        ...(options.secureAfterFirst ? { 'focused-secure': [{ out: { secure: false } }, { out: { secure: true } }] } : {}),
        'app-at': { out: front },
        'resolve-app': { out: resolve }
      }
    },
    env: {
      ...(win ? { COMPUTER_BACKEND: 'win32', CU_HELPER_ARGV0: 'node' } : {}),
      COMPUTER_AUTO_SCREENSHOT: '0',
      COMPUTER_INSTANT: '1',
      ...(fields ? { COMPUTER_VERDICT: '1' } : {})
    }
  })
  return {
    mcp,
    side,
    done: async () => {
      await mcp.stop()
      await side.close()
    }
  }
}

const typed = (m: McpProc): boolean => m.calls().some((c) => c.cmd === 'type' || c.cmd === 'type-text')
async function tryType(m: McpProc, expectApp: string): Promise<{ ok: boolean; text: string }> {
  const r = await m.call('type_text', { text: 'hola', expect_app: expectApp })
  return { ok: !r.isError, text: textOf(r) }
}

describe('expect_app: identidad de la app, no solo el texto', () => {
  it('Windows: nombre visible «Bloc de notas» y al frente «Notepad.exe» con la MISMA clave ⇒ escribe', async () => {
    const { mcp, done } = await boot(
      'win32',
      { name: 'Notepad.exe', bundleId: NOTEPAD, pid: 2 },
      { name: 'Bloc de notas', bundleId: NOTEPAD, found: true }
    )
    try {
      const r = await tryType(mcp, 'Bloc de notas')
      expect(r.text).not.toContain('Esperabas escribir')
      expect(r.ok, r.text).toBe(true)
      expect(typed(mcp)).toBe(true)
    } finally {
      await done()
    }
  })

  it('Windows: una app DISTINTA de nombre parecido (Notepad++) ⇒ rechazo y no se escribe', async () => {
    const { mcp, done } = await boot(
      'win32',
      { name: 'Notepad++', bundleId: NOTEPADPP, pid: 3 },
      { name: 'Bloc de notas', bundleId: NOTEPAD, found: true } // «Bloc de notas» resuelve a OTRA clave
    )
    try {
      const r = await tryType(mcp, 'Bloc de notas')
      expect(r.ok).toBe(false)
      expect(r.text).toContain('Esperabas escribir en «Bloc de notas»')
      expect(typed(mcp)).toBe(false)
    } finally {
      await done()
    }
  })

  it('Windows: nombre que no se resuelve (sin alias conocido) ⇒ comportamiento de siempre: rechazo', async () => {
    const { mcp, done } = await boot('win32', { name: 'Notepad.exe', bundleId: NOTEPAD, pid: 2 }, { name: 'x', bundleId: '', found: false })
    try {
      const r = await tryType(mcp, 'Bloc de notas')
      expect(r.ok).toBe(false)
      expect(typed(mcp)).toBe(false)
    } finally {
      await done()
    }
  })

  it('Windows: el resolutor devuelve found sin clave, o falla ⇒ rechazo (falla cerrado)', async () => {
    for (const resolve of [
      { name: 'Bloc de notas', bundleId: '', found: true },
      { exit: 1, stderr: 'boom' }
    ]) {
      const { mcp, done } = await boot('win32', { name: 'Notepad.exe', bundleId: NOTEPAD, pid: 2 }, resolve)
      try {
        const r = await tryType(mcp, 'Bloc de notas')
        expect(r.ok).toBe(false)
        expect(typed(mcp)).toBe(false)
      } finally {
        await done()
      }
    }
  }, 90_000)

  it('Windows: la app al frente sin clave (no identificada) ⇒ nunca se da por la misma', async () => {
    const { mcp, done } = await boot(
      'win32',
      { name: 'Notepad.exe', bundleId: '', pid: 2 },
      { name: 'Bloc de notas', bundleId: NOTEPAD, found: true }
    )
    try {
      const r = await tryType(mcp, 'Bloc de notas')
      expect(r.ok).toBe(false)
      expect(typed(mcp)).toBe(false)
    } finally {
      await done()
    }
  })

  it.skipIf(!posixOnly)('macOS: «Notes» (inglés) con la app localizada «Notas» al frente y mismo bundle id ⇒ escribe', async () => {
    const { mcp, done } = await boot('darwin', MAC_NOTES, { name: 'Notas', bundleId: 'com.apple.Notes', found: true })
    try {
      const r = await tryType(mcp, 'Notes')
      expect(r.text).not.toContain('Esperabas escribir')
      expect(r.ok, r.text).toBe(true)
      expect(typed(mcp)).toBe(true)
    } finally {
      await done()
    }
  })

  it.skipIf(!posixOnly)('macOS: otra app de nombre parecido (Notability) al frente ⇒ rechazo y no se escribe', async () => {
    const { mcp, done } = await boot('darwin', MAC_NOTABILITY, { name: 'Notas', bundleId: 'com.apple.Notes', found: true })
    try {
      const r = await tryType(mcp, 'Notes')
      expect(r.ok).toBe(false)
      expect(r.text).toContain('Esperabas escribir en «Notes»')
      expect(typed(mcp)).toBe(false)
    } finally {
      await done()
    }
  })

  it.skipIf(!posixOnly)('macOS: lo que ya coincidía por texto sigue igual (sin consultar al resolutor)', async () => {
    const { mcp, done } = await boot('darwin', MAC_NOTES, { name: 'Otra', bundleId: 'com.otra.App', found: true })
    try {
      const r = await tryType(mcp, 'com.apple.notes')
      expect(r.ok, r.text).toBe(true)
      expect(mcp.calls().some((c) => c.cmd === 'resolve-app')).toBe(false)
    } finally {
      await done()
    }
  })
})

for (const platform of ['darwin', 'win32'] as const) {
  describe.skipIf(platform === 'darwin' && !posixOnly)(platform + ' en Control total con ambas apps concedidas', () => {
    const initial = platform === 'darwin' ? MAC_NOTES : { name: 'Notepad', bundleId: NOTEPAD }
    const other = platform === 'darwin' ? MAC_NOTABILITY : { name: 'Notepad++', bundleId: NOTEPADPP }
    const field = (value: string, ref = 'w0.4', secure = false) => ({
      nodes: [{ role: platform === 'darwin' ? 'AXTextArea' : 'Document', ref, focused: true, enabled: true, value, secure }]
    })
    it('con el chat de Lazunox al frente rechaza escribir y pulsar Intro aunque la app tenga Control total', async () => {
      const chat = {
        name: 'Lazunox',
        bundleId: platform === 'darwin' ? 'cl.bentec.lazunox' : key('C:\\Program Files\\Lazunox\\Lazunox.exe', '')
      }
      const { mcp, done } = await boot(platform, chat, { ...chat, found: true })
      try {
        for (const [tool, args] of [
          ['type_text', { text: 'hola' }],
          ['key', { keys: 'return', expect_app: chat.name }]
        ] as const) {
          const r = await mcp.call(tool, { ...session, ...args })
          expect(r.isError, textOf(r)).toBe(true)
          expect(textOf(r)).toMatch(/Lazunox.*open_application/)
        }
        expect(typed(mcp)).toBe(false)
        expect(mcp.calls().some((c) => c.cmd === 'key')).toBe(false)
      } finally {
        await done()
      }
    })

    it('app_press conserva el título en su posición aunque falte el rol', async () => {
      const { mcp, done } = await boot(platform, initial, { ...initial, found: true })
      try {
        const r = await mcp.call('app_press', { ...session, app: initial.name, ref: 'w0.2', expect_title: 'Guardar copia' })
        expect(r.isError, textOf(r)).toBeFalsy()
        const presses = mcp.calls().filter((call) => call.cmd === 'ax-press')
        expect(presses.map((call) => call.args)).toEqual([[initial.bundleId, 'w0.2', '', 'Guardar copia']])
      } finally {
        await done()
      }
    })

    it.each(['confirmar', 'solo lectura', 'parcial', 'otro campo', 'seguro', 'sin lectura'])(
      'comprueba la escritura sin devolver el texto privado: %s',
      async (scenario) => {
        const before = field('Privado', 'w0.4', scenario === 'seguro')
        const after =
          scenario === 'solo lectura'
            ? before
            : field(scenario === 'parcial' ? 'PrivadoAB' : 'PrivadoABCDEF', scenario === 'otro campo' ? 'w0.9' : 'w0.4')
        const { mcp, done } = await boot(
          platform,
          initial,
          { ...initial, found: true },
          scenario === 'sin lectura' ? [{ nodes: [] }] : [before, before, after, after, after]
        )
        try {
          const r = await mcp.call('type_text', { ...session, text: 'ABCDEF', expect_app: initial.name })
          if (scenario === 'confirmar')
            expect(r).toHaveProperty('metadata', {
              lazunoxControl: { version: 2, campo: true, id: expect.stringMatching(/^[0-9a-f]{32}$/) }
            })
          else expect(r).not.toHaveProperty('metadata')
          const msg = textOf(r)
          expect(msg).not.toContain('Privado')
          expect(typed(mcp)).toBe(scenario !== 'seguro')
          if (scenario === 'seguro') {
            expect(r.isError).toBe(true)
            return
          }
          if (scenario === 'confirmar') {
            expect(msg).toContain('efecto: confirmed')
            return
          }
          expect(msg).toContain('efecto: unverifiable')
          if (['solo lectura', 'parcial'].includes(scenario)) expect(r.isError).toBe(true)
        } finally {
          await done()
        }
      }
    )

    it('un documento de solo lectura interrumpe el lote antes de pulsar Intro', async () => {
      const { mcp, done } = await boot(platform, initial, { ...initial, found: true }, Array(4).fill(field('Privado')))
      try {
        const r = await mcp.call('batch', {
          actions: [
            { tool: 'type_text', args: { text: 'Prueba' } },
            { tool: 'key', args: { keys: 'return' } }
          ]
        })
        expect(textOf(r)).toContain('Lote detenido')
        expect(mcp.calls().some((x) => x.cmd === 'key')).toBe(false)
      } finally {
        await done()
      }
    })
    it.each(['antes', 'después', 'al verificar', 'seguro'])(
      'si el foco cambia %s no se envía Intro ni se repite el texto',
      async (when) => {
        const original = field('uno')
        const moved = when === 'seguro' ? field('uno', 'w0.4', true) : field('otro', 'w0.9')
        const front = when === 'al verificar' ? [initial, initial, initial, other] : initial
        const fields =
          when === 'antes' || when === 'seguro' ? [original, moved] : [original, original, when === 'después' ? moved : field('unoABC')]
        const { mcp, done } = await boot(platform, front, { ...initial, found: true }, fields)
        try {
          const r = await mcp.call('batch', {
            actions: [
              { tool: 'type_text', args: { text: 'ABC' } },
              { tool: 'key', args: { keys: 'return' } }
            ]
          })
          expect(textOf(r)).toContain('Lote detenido')
          expect(typed(mcp)).toBe(when === 'después' || when === 'al verificar')
          expect(mcp.calls().some((c) => c.cmd === 'key')).toBe(false)
        } finally {
          await done()
        }
      }
    )

    it('si cambia el campo de la misma app corta los bloques restantes', async () => {
      const { mcp, done } = await boot(platform, initial, { ...initial, found: true }, [
        field('Privado'),
        field('Privado'),
        field('Otro', 'w0.9')
      ])
      try {
        const r = await mcp.call('type_text', { text: 'x'.repeat(350) })
        expect(r.isError).toBe(true)
        expect(textOf(r)).toContain('200 de 350')
        expect(mcp.calls().filter((c) => c.cmd === 'type' || c.cmd === 'type-text')).toHaveLength(1)
      } finally {
        await done()
      }
    })

    it.each(['type_text', 'key'])('%s: el foco cambia tras validar expect_app y no se entrega ninguna entrada', async (tool) => {
      const { mcp, done } = await boot(platform, [initial, other], { ...initial, found: true })
      try {
        const args = tool === 'key' ? { keys: 'return' } : { text: 'hola', input: 'unicode' }
        const r = await mcp.call(tool, { ...args, expect_app: initial.name, screenshot: false })
        expect(r.isError, textOf(r)).toBe(true)
        expect(textOf(r)).toContain('cambió antes de pulsar')
        expect(typed(mcp)).toBe(false)
        expect(mcp.calls().some((c) => c.cmd === 'key')).toBe(false)
      } finally {
        await done()
      }
    })

    it('sin expect_app: detiene la escritura al perder el foco y no reenvía los caracteres ya emitidos', async () => {
      const { mcp, done } = await boot(platform, [initial, initial, other], { ...initial, found: true })
      try {
        const r = await mcp.call('type_text', { text: 'x'.repeat(450), input: 'unicode', screenshot: false })
        expect(r.isError, textOf(r)).toBe(true)
        expect(textOf(r)).toContain('200 de 450 caracteres')
        expect(textOf(r)).toContain(other.name)
        expect(mcp.calls().filter((c) => c.cmd === 'type' || c.cmd === 'type-text')).toHaveLength(1)
      } finally {
        await done()
      }
    })

    it('si cambia al terminar, avisa sin repetir la escritura', async () => {
      const { mcp, done } = await boot(platform, [initial, initial, other], { ...initial, found: true })
      try {
        const r = await mcp.call('type_text', { text: 'hola', input: 'unicode', screenshot: false })
        expect(r.isError, textOf(r)).not.toBe(true)
        expect(textOf(r)).toContain('Aviso: al terminar')
        expect(textOf(r)).toContain(other.name)
        expect(mcp.calls().filter((c) => c.cmd === 'type' || c.cmd === 'type-text')).toHaveLength(1)
      } finally {
        await done()
      }
    })
  })
}

const isolatedHeaders = { [BRIDGE_ORIGIN_HEADER]: 'origen-prueba', [BRIDGE_SERVER_HEADER]: 'servidor-prueba' }
const session = { lazunox_session: 'ses_0123456789abcdef' }
const isolatedSide = { planApproved: false, bridgeCheck: () => ({ isolated: true, ok: true }) }
const writes = (mcp: McpProc) => mcp.calls().filter((c) => c.cmd === 'type' || c.cmd === 'type-text')

for (const platform of ['darwin', 'win32'] as const) {
  describe.skipIf(platform === 'darwin' && !posixOnly)(platform + ' al continuar una escritura', () => {
    const front = platform === 'darwin' ? MAC_NOTES : { name: 'Notepad', bundleId: NOTEPAD }
    const field = (value: string, ref = 'w0.2') => ({
      nodes: [{ role: platform === 'darwin' ? 'AXTextField' : 'Edit', focused: true, ref, value }]
    })
    const enter = { tool: 'key', args: { keys: 'return' } }
    const write = (text: string) => ({ tool: 'type_text', args: { text, input: 'unicode' } })

    it.each(['completa', 'solo lectura', 'parcial', 'sin campo', 'cambio de campo'])(
      'lote aislado con la captura apagada, escritura %s',
      async (scenario) => {
        const pre = field('Privado')
        const post =
          scenario === 'solo lectura'
            ? pre
            : field(scenario === 'parcial' ? 'PrivadoAB' : 'PrivadoABC', scenario === 'cambio de campo' ? 'w0.9' : 'w0.2')
        const fields = scenario === 'sin campo' ? [{ nodes: [] }] : [pre, pre, post]
        const { mcp, done } = await boot(platform, front, {}, fields, { side: isolatedSide })
        try {
          const r = await mcp.call('batch', { ...session, screenshot: false, actions: [write('ABC'), enter] }, isolatedHeaders)
          if (scenario === 'completa')
            expect(r).toHaveProperty('metadata', {
              lazunoxControl: { version: 2, campo: true, id: expect.stringMatching(/^[0-9a-f]{32}$/) }
            })
          else expect(r).not.toHaveProperty('metadata')
          expect(textOf(r)).not.toContain('Privado')
          expect(writes(mcp)).toHaveLength(1)
          expect(mcp.calls().filter((c) => c.cmd === 'key')).toHaveLength(scenario === 'completa' ? 1 : 0)
          expect(textOf(r)).toContain(scenario === 'completa' ? 'Lote completo' : 'Lote detenido')
        } finally {
          await done()
        }
      }
    )

    it('si cambia el campo dentro de una app aislada, deja el texto parcial sin pulsar Intro', async () => {
      const pre = field('Privado')
      const { mcp, done } = await boot(platform, front, {}, [pre, pre, field('Otro', 'w0.9')], { side: isolatedSide })
      try {
        const r = await mcp.call('batch', { ...session, screenshot: false, actions: [write('a'.repeat(350)), enter] }, isolatedHeaders)
        expect(textOf(r)).toContain('200 de 350')
        expect(textOf(r)).not.toContain('Privado')
        expect(writes(mcp)).toHaveLength(1)
        expect(mcp.calls().some((c) => c.cmd === 'key')).toBe(false)
      } finally {
        await done()
      }
    })

    it.each(['plan', 'sesión', 'permiso aislado', 'permiso normal', 'campo seguro'])(
      'sin lectura de vuelta, revalida antes del segundo bloque si cambia %s',
      async (scenario) => {
        const isolated = ['sesión', 'permiso aislado'].includes(scenario)
        let sent = () => false
        const side: SideChannelOptions = {
          bridgeCheck: () => ({ isolated: true, ok: scenario !== 'sesión' || !sent() }),
          get planApproved() {
            return !isolated && (scenario !== 'plan' || !sent())
          },
          tier: () => (scenario.startsWith('permiso') && sent() ? 'view' : 'full')
        }
        const { mcp, done } = await boot(platform, front, {}, undefined, { side, secureAfterFirst: scenario === 'campo seguro' })
        sent = () => writes(mcp).length > 0
        try {
          const r = await mcp.call(
            'type_text',
            { ...session, text: 'a'.repeat(410), input: 'unicode', screenshot: false },
            isolated ? isolatedHeaders : undefined
          )
          expect(r.isError, textOf(r)).toBe(true)
          expect(writes(mcp)).toHaveLength(1)
          expect(writes(mcp)[0]?.args[0]).toBe('a'.repeat(200))
        } finally {
          await done()
        }
      }
    )
  })
}

describe.skipIf(!posixOnly)('pegado interrumpido', () => {
  const pasteBundle = join(work.dir, 'paste.cjs')
  beforeAll(async () => {
    // El doble señala la sincronización con una consulta de cursor al helper falso.
    // No lee ni altera el portapapeles del equipo, aunque fallen las comprobaciones.
    await build({
      entryPoints: [join(__dirname, 'mcp-server.ts')],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      outfile: pasteBundle,
      plugins: [
        {
          name: 'portapapeles-simulado',
          setup(builder) {
            builder.onResolve({ filter: /^\.\/mcp-platform-darwin$/ }, () => ({ path: 'darwin', namespace: 'paste-test' }))
            builder.onLoad({ filter: /.*/, namespace: 'paste-test' }, () => ({
              resolveDir: __dirname,
              contents: `
          import { createDarwinBackend as realBackend } from './mcp-platform-darwin.ts'
          export function createDarwinBackend(host) {
            const b = realBackend(host)
            b.pasteText = async (_, combo, beforePress) => {
              await b.helper('cursor')
              await beforePress()
              await b.helper('key',combo)
              return {restored:true}
            }
            return b
          }`
            }))
          }
        }
      ]
    })
  })
  it.each([false, true])('si revocan durante la sincronización, no pulsa el atajo (aislado %s)', async (isolated) => {
    let synced = () => false
    const side: SideChannelOptions = {
      bridgeCheck: () => ({ isolated: true, ok: !synced() }),
      get planApproved() {
        return !isolated && !synced()
      }
    }
    const { mcp, done } = await boot('darwin', MAC_NOTES, {}, undefined, { side, pasteBundle })
    synced = () => mcp.calls().some((c) => c.cmd === 'cursor')
    try {
      const r = await mcp.call(
        'type_text',
        { ...session, text: 'dato', input: 'paste', screenshot: false },
        isolated ? isolatedHeaders : undefined
      )
      expect(synced()).toBe(true)
      expect(r.isError, textOf(r)).toBe(true)
      expect(mcp.calls().some((c) => c.cmd === 'key')).toBe(false)
      expect(writes(mcp)).toHaveLength(0)
    } finally {
      await done()
    }
  })
})

it('Windows: Notepad no coincide por subcadena con Notepad++', async () => {
  const { mcp, done } = await boot('win32', { name: 'Notepad++', bundleId: NOTEPADPP }, { name: 'Notepad', bundleId: NOTEPAD, found: true })
  try {
    const r = await tryType(mcp, 'Notepad')
    expect(r.ok).toBe(false)
    expect(r.text).toContain('Esperabas escribir en «Notepad»')
    expect(typed(mcp)).toBe(false)
  } finally {
    await done()
  }
})

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildSnapshot, forgetTabSnapshot, infoForUid, type AXNode } from './snapshot'

const TAB = 'pestaña'
const uidOf = (text: string, name: string): string => new RegExp(`"${name}".*\\[uid=(s\\d+_\\d+)\\]`).exec(text)?.[1] ?? ''

/** Raíz con un botón por nombre; `ids` da el nodo real de cada uno. */
function page(names: string[], ids: number[] = names.map((_, i) => i + 10), role = 'button'): AXNode[] {
  return [
    { nodeId: 'raiz', role: { value: 'RootWebArea' }, backendDOMNodeId: 1, childIds: names.map((_, i) => `n${i}`) },
    ...names.map((name, i) => ({
      nodeId: `n${i}`,
      parentId: 'raiz',
      role: { value: role },
      name: { value: name },
      backendDOMNodeId: ids[i]
    }))
  ]
}

describe('uids de la instantánea', () => {
  beforeEach(() => forgetTabSnapshot(TAB))

  it('conservan el nodo al reordenar y caducan si desaparece, sin pasar a otro', async () => {
    const a = await buildSnapshot(TAB, 'doc', page(['Alfa', 'Beta'], [10, 11]))
    const b = await buildSnapshot(TAB, 'doc', page(['Beta', 'Alfa'], [11, 10]))
    expect(uidOf(b.text, 'Alfa')).toBe(uidOf(a.text, 'Alfa'))
    expect(uidOf(b.text, 'Beta')).toBe(uidOf(a.text, 'Beta'))
    const c = await buildSnapshot(TAB, 'doc', page(['Beta', 'Alfa'], [11, 12]))
    expect(infoForUid(TAB, uidOf(a.text, 'Alfa'))).toBeNull()
    expect(uidOf(c.text, 'Alfa')).not.toBe(uidOf(a.text, 'Alfa'))
  })

  it('no valen en otro documento aunque se repita el número de nodo, ni tras olvidar la pestaña, ni en otra pestaña', async () => {
    const seen = new Set<string>()
    const rounds: Array<[string, string]> = [
      [TAB, 'doc-1'],
      [TAB, 'doc-2'],
      [TAB, 'doc-1'],
      ['otra', 'doc-1']
    ]
    for (const [tab, doc] of rounds) {
      const uid = uidOf((await buildSnapshot(tab, doc, page(['Alfa']))).text, 'Alfa')
      expect(seen.has(uid)).toBe(false)
      for (const old of seen) expect(infoForUid(tab, old)).toBeNull()
      seen.add(uid)
      expect(infoForUid(tab, uid)?.documentId).toBe(doc)
      if (tab === TAB && doc === 'doc-2') forgetTabSnapshot(TAB)
    }
    forgetTabSnapshot('otra')
  })

  it('lo que se mostró sigue valiendo si después no cabe, y la memoria tiene tope', async () => {
    const names = Array.from({ length: 9000 }, (_, i) => `B${i}`)
    const nodes = page(names)
    const at = (from: number) => async (): Promise<Set<number>> =>
      new Set(nodes.slice(1 + from, 1 + from + 1400).map((n) => n.backendDOMNodeId!))
    const first = uidOf((await buildSnapshot(TAB, 'doc', nodes, { visibleNodes: at(3000) })).text, 'B3000')
    const second = await buildSnapshot(TAB, 'doc', nodes, { visibleNodes: at(6000) })
    expect(uidOf(second.text, 'B3000')).toBe('')
    expect(infoForUid(TAB, first)?.name).toBe('B3000')
    // Al recorrer la página entera (más nodos que el tope) caduca lo que lleva más tiempo sin mostrarse, no lo último.
    const seen: string[] = []
    for (let from = 0; from < 9000; from += 1400)
      seen.push(uidOf((await buildSnapshot(TAB, 'doc', nodes, { visibleNodes: at(from) })).text, `B${from}`))
    expect(infoForUid(TAB, seen[1])).toBeNull()
    expect(infoForUid(TAB, seen.at(-1)!)?.name).toBe('B8400')
  })
})

describe('límites de la instantánea', () => {
  beforeEach(() => forgetTabSnapshot(TAB))
  const lines = (text: string): string[] => text.split('\n').filter((l) => l.includes('- '))

  it('si cabe entera no pregunta qué se ve', async () => {
    const visibleNodes = vi.fn(async () => new Set<number>())
    const r = await buildSnapshot(TAB, 'doc', page(['Alfa']), { visibleNodes })
    expect(r.truncated).toBe(false)
    expect(visibleNodes).not.toHaveBeenCalled()
  })

  it('con demasiados nodos visibles respeta el tope y antepone los controles', async () => {
    const nodes = page(
      Array.from({ length: 4000 }, (_, i) => `T${i}`),
      undefined,
      'StaticText'
    )
    nodes[4000].role = { value: 'button' }
    const r = await buildSnapshot(TAB, 'doc', nodes, { visibleNodes: async () => new Set(nodes.map((n) => n.backendDOMNodeId!)) })
    expect(r.nodeCount).toBeLessThanOrEqual(1500)
    expect(lines(r.text).length).toBe(r.nodeCount)
    expect(Buffer.byteLength(r.text)).toBeLessThanOrEqual(60_000)
    expect(r.text).toContain('button "T3999"')
  })

  it('un texto enorme no deja fuera el botón visible ni rompe el tope de bytes', async () => {
    const nodes = page(['ñ'.repeat(80_000), 'Alfa'])
    const r = await buildSnapshot(TAB, 'doc', nodes, { visibleNodes: async () => new Set([10, 11]) })
    expect(r.text).toContain('"Alfa"')
    expect(Buffer.byteLength(r.text)).toBeLessThanOrEqual(60_000)
  })

  it('si no se sabe qué se ve, da el principio y lo dice', async () => {
    const nodes = page(Array.from({ length: 2000 }, (_, i) => `B${i}`))
    const r = await buildSnapshot(TAB, 'doc', nodes, { visibleNodes: () => Promise.reject(new Error('sin página')) })
    expect(r.text).toContain('"B0"')
    expect(r.text).toMatch(/puede faltar lo que está en pantalla/)
  })
})

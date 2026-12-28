/** Lectura mínima de las partes de un `.xlsx` ya abierto con JSZip, sin interpretar estilos ni recalcular. */
import type JSZip from 'jszip'

export function unescapeXml(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/** Hojas del libro en su orden y con su nombre real (`xl/workbook.xml` + sus relaciones), no por el nombre del archivo. */
export async function sheetFiles(zip: JSZip): Promise<Array<{ path: string; title: string }>> {
  const all = Object.keys(zip.files).filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
  try {
    const wb = (await zip.file('xl/workbook.xml')?.async('string')) ?? ''
    const rels = (await zip.file('xl/_rels/workbook.xml.rels')?.async('string')) ?? ''
    const target = new Map<string, string>()
    for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
      const id = /\sId="([^"]+)"/.exec(m[0])?.[1]
      const t = /\sTarget="([^"]+)"/.exec(m[0])?.[1]
      if (id && t) target.set(id, 'xl/' + t.replace(/^\/?(xl\/)?/, ''))
    }
    const ordered: Array<{ path: string; title: string }> = []
    for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
      const name = /\sname="([^"]*)"/.exec(m[0])?.[1]
      const rid = /\sr:id="([^"]+)"/.exec(m[0])?.[1]
      const path = rid ? target.get(rid) : undefined
      if (name && path && zip.file(path)) ordered.push({ path, title: unescapeXml(name) })
    }
    if (ordered.length === all.length) return ordered
  } catch {
    // sin nombres: cae al orden numérico
  }
  return all
    .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(b)![1]))
    .map((path, i) => ({ path, title: `Hoja${i + 1}` }))
}

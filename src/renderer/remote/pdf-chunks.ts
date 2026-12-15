import type { Plugin } from 'vite'
import ts from 'typescript'

// El paquete distribuido concatenó internamente estos módulos. Restablecemos fronteras de sus subsistemas para que Vite
// pueda optimizarlos por separado. El worker de PDF.js y su protocolo siguen siendo los del mismo paquete.
const sections = [
  { name: 'pdf-shared', start: '' },
  { name: 'pdf-editor-base', start: './src/display/editor/tools.js' },
  { name: 'pdf-fonts', start: './src/shared/murmurhash3.js' },
  { name: 'pdf-graphics', start: './src/display/pattern_helper.js' },
  { name: 'pdf-network', start: './src/shared/base_pdf_stream.js' },
  { name: 'pdf-document', start: './src/display/api.js' },
  { name: 'pdf-viewer', start: './src/display/editor/color_picker.js' }
] as const

const virtualPrefix = '\0lazunox-'

export function pdfChunks(): Plugin {
  const splitModules = new Map<string, string>()
  return {
    name: 'lazunox-pdf-chunks',
    enforce: 'pre',
    resolveId(id) {
      if (splitModules.has(id)) return id
      return null
    },
    load(id) {
      return splitModules.get(id)
    },
    transform(raw, id) {
      if (!/[/\\]pdfjs-dist[/\\]build[/\\]pdf\.mjs$/.test(id)) return null
      const globalAssignments = /^\{\n  globalThis\._pdfjsTestingUtils = \{[\s\S]*?^\}\nglobalThis\.pdfjsLib = \{[\s\S]*?^\};/m
      if (!globalAssignments.test(raw)) this.error('Cambió el formato de las exportaciones globales de PDF.js')
      const code = raw.replace(globalAssignments, '')
      const starts = sections.map(({ start }) => (start ? code.indexOf(`\n;// ${start}\n`) + 1 : 0))
      if (starts.some((start, i) => i > 0 && start <= starts[i - 1])) this.error('Cambió la estructura de PDF.js')

      const file = ts.createSourceFile(id, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
      const host = ts.createCompilerHost({})
      host.getSourceFile = (path) => (path === id ? file : undefined)
      const checker = ts.createProgram([id], { allowJs: true, noLib: true, noResolve: true }, host).getTypeChecker()
      const indexAt = (node: ts.Node): number => {
        const next = starts.findIndex((start) => start > node.getStart(file))
        return (next < 0 ? starts.length : next) - 1
      }
      const imports = sections.map(() => new Map<number, Set<string>>())
      const exports = sections.map(() => new Set<string>())
      const viewer = sections.length - 1
      const document = viewer - 1
      const network = document - 1
      exports[document].add('getDocument')
      exports[network].add('GlobalWorkerOptions')
      const visit = (node: ts.Node): void => {
        if (ts.isIdentifier(node)) {
          const from = indexAt(node)
          // En un `export { name }` o en un objeto `{ name }`, el símbolo del identificador describe la propiedad,
          // y el que necesitamos es la variable enlazada a ella.
          const symbol = ts.isExportSpecifier(node.parent)
            ? checker.getExportSpecifierLocalTargetSymbol(node.parent)
            : ts.isShorthandPropertyAssignment(node.parent)
              ? checker.getShorthandAssignmentValueSymbol(node.parent)
              : checker.getSymbolAtLocation(node)
          const declaration = symbol?.declarations?.[0]
          const declarationStatement = declaration && ts.isVariableDeclaration(declaration) ? declaration.parent.parent : declaration
          if (declaration && declarationStatement?.parent === file) {
            const to = indexAt(declaration)
            if (from < viewer && to === viewer) this.error(`PDF.js necesita ${node.text} de la interfaz de visor`)
            if (from < viewer && to !== from) {
              const name = node.text
              const names = imports[from].get(to) ?? new Set<string>()
              names.add(name)
              imports[from].set(to, names)
              exports[to].add(name)
            }
          }
        }
        ts.forEachChild(node, visit)
      }
      visit(file)
      const path = (i: number): string => JSON.stringify(virtualPrefix + sections[i].name)
      for (let i = 0; i < viewer; i++) {
        const depends = [...imports[i]].map(([target, names]) => `import { ${[...names].join(', ')} } from ${path(target)}`)
        // Reproduce el orden de evaluación de la distribución incluso en los módulos cuyo trabajo solo tiene efectos.
        if (i) depends.unshift(`import ${path(i - 1)}`)
        const provides = exports[i].size ? `export { ${[...exports[i]].join(', ')} }` : ''
        splitModules.set(virtualPrefix + sections[i].name, [...depends, code.slice(starts[i], starts[i + 1]), provides].join('\n'))
      }
      return {
        code: `export { getDocument } from ${path(document)}\nexport { GlobalWorkerOptions } from ${path(network)}`,
        map: null
      }
    }
  }
}

export function pdfChunkName(id: string): string | undefined {
  return id.startsWith(virtualPrefix + 'pdf-') ? id.slice(virtualPrefix.length) : undefined
}

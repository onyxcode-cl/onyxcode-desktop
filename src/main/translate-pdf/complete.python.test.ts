/** Banco inventado: extracción y escritura reales + modelo que olvida el 5 %. Corre igual en Mac y Windows. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { translatePdf, TranslateError, type TranslateDeps } from '@shared/translate-document'

const ROOT = resolve(__dirname, '../../..')
const PYTHON =
  process.env.LAZUNOX_PYTHON ||
  join(ROOT, 'resources/python-bin', process.platform === 'win32' ? 'win-x64/python/python.exe' : 'mac-arm64/python/bin/python3')
vi.mock('electron', () => ({ app: { getPath: () => tmpdir(), getAppPath: () => tmpdir(), isPackaged: false }, dialog: {}, shell: {} }))
vi.mock('../tasks/python-runtime', () => ({ bundledPythonEnv: () => ({ PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8' }) }))
import { PdfTranslateService, runPythonReal } from './service'

const hash = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex')

describe.skipIf(!existsSync(PYTHON))('traducción completa con archivos inventados y Python real', () => {
  let dir: string
  let phrases: Record<string, string>
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'lzx-complete-'))
    execFileSync(PYTHON, ['-I', join(ROOT, 'resources/opencode/skills/docx/tests/legal_fixture.py'), dir], { timeout: 30_000 })
    phrases = JSON.parse(readFileSync(join(dir, 'phrases.json'), 'utf8'))
  }, 35_000)
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it.each(['docx', 'xlsx', 'pdf'] as const)(
    '%s: el 5 %% omitido o devuelto en español se corrige, se escribe completo y el original no cambia',
    async (kind) => {
      const service = new PdfTranslateService({
        jobsDir: () => join(dir, 'jobs'),
        chatDocsDir: () => join(dir, 'chat-docs'),
        python: () => PYTHON,
        script: (kind) => join(ROOT, 'resources/opencode/skills', kind, 'scripts', `translate_${kind}.py`),
        run: runPythonReal,
        now: Date.now,
        renderHtml: async () => Buffer.alloc(0)
      })
      const file = join(dir, `legal.${kind}`)
      const before = hash(file)
      const sent = new Map<string, number>()
      const segments: string[] = []
      const deps: TranslateDeps = {
        extract: async (r) => {
          const ex = await service.extract(r)
          if (ex.ok) {
            segments.push(...ex.segments.map((s) => s.texto))
            if (kind === 'docx') {
              expect(ex.segments.length).toBeGreaterThan(350)
              expect(ex.segments.filter((s) => s.texto.length > 1000).length).toBeGreaterThanOrEqual(30)
              expect(ex.segments.filter((s) => s.omitido)).toEqual([])
            }
          }
          return ex
        },
        apply: (r) => service.apply(r),
        discard: (id) => service.discard(id),
        ask: vi.fn(async (prompt) => {
          const items = JSON.parse(prompt.slice(prompt.indexOf('Texts:') + 6)) as Record<string, string>
          const translations: Record<string, string> = {}
          for (const [id, text] of Object.entries(items)) {
            const first = !sent.has(id)
            if (first) sent.set(id, sent.size)
            const index = sent.get(id)!
            if (first && index % 20 === 0) {
              if (index % 40 === 0) translations[id] = text
              continue
            }
            translations[id] = Object.entries(phrases).reduce((t, [src, dst]) => t.replaceAll(src, dst), text)
          }
          return JSON.stringify({ translations })
        })
      }
      const outcome = await translatePdf(deps, {
        kind,
        target: 'en',
        name: `legal.${kind}`,
        base64: readFileSync(file).toString('base64'),
        signal: new AbortController().signal,
        onProgress: () => undefined
      })
      expect(outcome.failedSegments).toBe(0)
      expect(outcome.report.untranslated).toBe(0)
      expect(outcome.report.formatLost).toBe(0)
      expect(hash(file)).toBe(before)
      const translated = await service.extract({
        kind,
        name: outcome.outName,
        base64: readFileSync(join(dir, 'jobs', outcome.jobId, outcome.outName)).toString('base64')
      })
      expect(translated.ok).toBe(true)
      if (!translated.ok) return
      expect(
        translated.segments.every((s) => !/póliza|asegurado|Cláusula|cobertura|Nota importante|Comentarios del contrato/i.test(s.texto))
      ).toBe(true)
      if (kind === 'docx') expect(translated.segments.length).toBe(segments.length)
      await service.discard(translated.jobId)
      await service.discard(outcome.jobId)
    },
    90_000
  )

  it.each(['docx', 'xlsx', 'pdf'] as const)(
    '%s: la negativa persistente conserva exactamente los ids y textos pendientes sin entregar nada',
    async (kind) => {
      const service = new PdfTranslateService({
        jobsDir: () => join(dir, 'jobs'),
        chatDocsDir: () => join(dir, 'chat-docs'),
        python: () => PYTHON,
        script: () => join(ROOT, 'resources/opencode/skills', kind, 'scripts', `translate_${kind}.py`),
        run: runPythonReal,
        now: Date.now,
        renderHtml: async () => Buffer.alloc(0)
      })
      const deps: TranslateDeps = {
        extract: (r) => service.extract(r),
        apply: vi.fn(),
        discard: vi.fn(),
        ask: async (prompt) => {
          const translations = JSON.parse(prompt.slice(prompt.indexOf('Texts:') + 6))
          return JSON.stringify({ translations })
        }
      }
      const err = await translatePdf(deps, {
        kind,
        target: 'en',
        name: `legal.${kind}`,
        base64: readFileSync(join(dir, `legal.${kind}`)).toString('base64'),
        signal: new AbortController().signal,
        onProgress: () => undefined
      }).catch((e: TranslateError) => e)
      expect(err).toBeInstanceOf(TranslateError)
      if (!(err instanceof TranslateError) || !err.pending) throw new Error('Faltan los textos pendientes')
      const expected = err.pending.extraction.segments.filter((s) => s.texto !== 'UF 50.000')
      expect(Object.keys(err.pending.issues).sort()).toEqual(expected.map((s) => s.id).sort())
      if (kind === 'docx') expect(expected.map((s) => s.texto)).toContain('Informe de cobertura')
      expect(deps.apply).not.toHaveBeenCalled()
      expect(deps.discard).not.toHaveBeenCalled()
      await service.discard(err.pending.apply.jobId)
    },
    30_000
  )
})

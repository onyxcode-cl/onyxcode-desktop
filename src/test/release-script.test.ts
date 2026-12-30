/**
 * Pruebas de scripts/release.sh (release por fases). Todo con --dry-run o con rechazos previos: no empaqueta, no firma, no usa la red
 * ni toca claves. `gh` es un falso que solo anota sus llamadas (así se comprueba que `publish` nunca llega a `PATCH` sin una persona).
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const root = resolve(__dirname, '..', '..')
const script = join(root, 'scripts', 'release.sh')
const isMac = process.platform === 'darwin'
let tmp = ''
let ghLog = ''
let winLog = ''

function run(args: string[], input?: string): { code: number; out: string } {
  const r = spawnSync('bash', ['scripts/release.sh', ...args], {
    cwd: tmp,
    encoding: 'utf8',
    input: input ?? '',
    env: {
      HOME: tmp,
      PATH: `${tmp}:${process.env.PATH}`,
      ONYX_WIN_HOST: 'Prueba@192.0.2.1',
      LAZUNOX_UPDATE_KEY_FILE: join(tmp, 'no-existe.pem')
    },
    timeout: 60_000
  })
  return { code: r.status ?? -1, out: `${r.stdout}${r.stderr}` }
}

const calls = (): string => readFileSync(ghLog, 'utf8')

/** Doble de verify-update.mjs: anota sus argumentos (una línea JSON por llamada) y termina con `code`. */
function fakeWinVerifier(code: 0 | 1): void {
  writeFileSync(
    join(tmp, 'scripts/verify-update.mjs'),
    `import { appendFileSync } from 'node:fs'
appendFileSync(${JSON.stringify(winLog)}, JSON.stringify(process.argv.slice(2)) + '\\n')
${code ? "console.error('WINDOWS_RECHAZADO')" : ''}
process.exit(${code})
`
  )
}
const winCalls = (): string => readFileSync(winLog, 'utf8')
const winArgs = (tag: string): string => `${JSON.stringify(['--platform', 'win32-x64', '--dir', 'dist/github', '--tag', tag])}\n`

// El script es de macOS (usa sed -i '', ditto, shasum): se prueba donde corre la release.
describe.skipIf(!isMac)('scripts/release.sh', () => {
  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), 'lazunox-release-test-'))
    ghLog = join(tmp, 'gh.log')
    winLog = join(tmp, 'verify-update.log')
    for (const dir of ['scripts', 'src/shared', 'site/lazunox', 'dist/github']) mkdirSync(join(tmp, dir), { recursive: true })
    copyFileSync(script, join(tmp, 'scripts/release.sh'))
    writeFileSync(join(tmp, 'src/shared/brand.ts'), "export const RELEASES_REPO = 'prueba/simulacion'\n")
    writeFileSync(join(tmp, 'site/lazunox/index.html'), 'Lazunox-0.5.34-arm64.dmg')
    writeFileSync(join(tmp, 'git'), '#!/bin/sh\necho prueba\n', { mode: 0o755 })
    writeFileSync(join(tmp, 'dist/github/prueba'), '')
    writeFileSync(join(tmp, 'scripts/release-target.mjs'), "console.log('123 ' + 'a'.repeat(64))")
    writeFileSync(join(tmp, 'gh'), `#!/bin/sh\necho "$*" >> "${ghLog}"\nexit 1\n`, { mode: 0o755 })
  })
  beforeEach(() => {
    writeFileSync(ghLog, '')
    writeFileSync(winLog, '')
    writeFileSync(join(tmp, 'scripts/verify-release.mjs'), "console.error('RECHAZO_SIMULADO'); process.exit(1)")
    writeFileSync(join(tmp, 'scripts/verificar-pin-motor.mjs'), 'process.exit(0)')
    fakeWinVerifier(0)
  })
  afterAll(() => rmSync(tmp, { recursive: true, force: true }))

  it('rechaza fase o versión no válidas', () => {
    // Con la salida del script como mensaje: si falla en otro entorno (CI), se ve POR QUÉ salió con otro código.
    for (const args of [['volar', '0.5.35'], ['prepare', 'abc'], ['mac'], ['--nada', 'mac', '0.5.35']]) {
      const r = run(args)
      expect(r.code, `release.sh ${args.join(' ')} → ${r.out.slice(0, 400)}`).toBe(2)
    }
  })

  it('no admite candidatas: publicar por aquí las marcaría como la última versión', () => {
    for (const phase of ['prepare', 'mac', 'win', 'draft', 'publish']) {
      const r = run(['--dry-run', phase, '2.0.0-rc.1'])
      expect(r.code, r.out.slice(0, 400)).toBe(2)
      expect(r.out).toContain('Versión no válida')
    }
    expect(calls()).toBe('')
  })

  it.each(['prepare', 'draft', 'publish'])('%s se detiene antes de GitHub si el pin apunta a un motor antiguo', (phase) => {
    writeFileSync(join(tmp, 'scripts/verify-release.mjs'), 'process.exit(0)')
    writeFileSync(join(tmp, 'scripts/verificar-pin-motor.mjs'), "console.error('MOTOR_ANTIGUO'); process.exit(1)")
    const { code, out } = run([phase, '2.0.0'])
    expect(code).toBe(1)
    expect(out).toContain('MOTOR_ANTIGUO')
    expect(calls()).toBe('')
  })

  it('--dry-run mac imprime la cadena completa y en orden, con verify:bundled DESPUÉS de publish-update', () => {
    const { code, out } = run(['--dry-run', 'mac', '0.5.35'])
    expect(code).toBe(0)
    const order = [
      'npm run package',
      'sign-release-mac.sh',
      'publish-update.mjs --out dist/update',
      'verify-update.mjs --dir dist/update',
      'verify:bundled',
      'smoke-boot-mac.sh'
    ]
    let at = -1
    for (const frag of order) {
      const i = out.indexOf(frag, at + 1)
      expect(i, frag).toBeGreaterThan(at)
      at = i
    }
  })

  it('--dry-run win usa el host por entorno y encadena sync, publish, verify y pack-check', () => {
    const { code, out } = run(['--dry-run', 'win', '0.5.35'])
    expect(code).toBe(0)
    expect(out).toContain('Prueba@192.0.2.1')
    for (const frag of ['scripts/win/sync.sh', '--platform win32-x64', 'verify-update.mjs --platform win32-x64', 'pack-check.ps1'])
      expect(out).toContain(frag)
  })

  it('el host de Windows por defecto es el de Tailscale', () => {
    expect(readFileSync(script, 'utf8')).toContain('ONYX_WIN_HOST:-Bentec@100.64.0.6')
  })

  it.each(['prepare', 'draft', 'publish'])('%s se detiene antes de contactar con GitHub cuando falla verify:release', (phase) => {
    const { code, out } = run([phase, '0.5.35'])
    expect(code).toBe(1)
    expect(out).toContain('RECHAZO_SIMULADO')
    expect(calls()).toBe('')
  })

  it('--dry-run muestra la verificación antes de cada subida sin ejecutar el verificador ni gh', () => {
    const d = run(['--dry-run', 'draft', '0.5.35'])
    expect(d.code).toBe(0)
    expect(d.out).toMatch(/node scripts\/verify-release\.mjs[\s\S]*node scripts\/release-target\.mjs create v0\.5\.35/)
    expect(d.out).toContain('comprobación por ID')
    const p = run(['--dry-run', 'publish', '0.5.35'])
    expect(p.code, `release.sh --dry-run publish → ${p.out.slice(0, 400)}`).toBe(0)
    expect(p.out).toMatch(
      /node scripts\/verify-release\.mjs[\s\S]*gh api --hostname github.com --method PATCH repos\/prueba\/simulacion\/releases\/ID-verificado/
    )
    expect(p.out).toContain('publicar v0.5.35')
    expect(p.out).toContain('Solo GitHub')
    expect(p.out).not.toMatch(/publicar-descargas|Purgar Cloudflare|\bscp\b|index\.html/)
    expect(calls()).toBe('')
  })

  it('el sitio de descargas requiere --with-site explícito y solo junto a publish', () => {
    const plan = run(['--dry-run', '--with-site', 'publish', '0.5.35'])
    expect(plan.code).toBe(0)
    expect(plan.out).toMatch(/gh api --hostname github.com --method PATCH[\s\S]*publicar-descargas[\s\S]*Purgar Cloudflare/)
    for (const phase of ['prepare', 'win', 'mac', 'draft']) {
      expect(run(['--with-site', phase, '0.5.35']).code).toBe(2)
    }
    expect(calls()).toBe('')
  })

  it('si el sitio se solicita sin destino, falla antes de publicar en GitHub', () => {
    writeFileSync(join(tmp, 'scripts/verify-release.mjs'), 'process.exit(0)')
    const r = run(['--with-site', 'publish', '0.5.35'])
    expect(r.code).toBe(2)
    expect(r.out).toContain('Define VPS_HOST')
    expect(calls()).not.toMatch(/--method PATCH/)
  })

  it('publish se detiene antes de contactar con GitHub si se rechaza el ZIP de Windows', () => {
    writeFileSync(join(tmp, 'scripts/verify-release.mjs'), 'process.exit(0)')
    fakeWinVerifier(1)
    const { code, out } = run(['publish', '0.5.35'], 'publicar v0.5.35\n')
    expect(code, out.slice(0, 400)).toBe(1)
    expect(out).toContain('WINDOWS_RECHAZADO')
    expect(winCalls()).toBe(winArgs('v0.5.35'))
    expect(calls()).toBe('')
  })

  it('publish sin terminal interactivo no publica aunque se le pase la frase por la entrada', () => {
    writeFileSync(join(tmp, 'scripts/verify-release.mjs'), 'process.exit(0)')
    const r = run(['publish', '0.5.35'], 'publicar v0.5.35\n')
    expect(r.code).not.toBe(0)
    expect(r.out).toContain('publish exige un terminal interactivo')
    expect(winCalls()).toBe(winArgs('v0.5.35'))
    expect(calls()).not.toMatch(/--method PATCH/)
  })

  it('el script exige TTY y la frase exacta antes de gh api --hostname github.com --method PATCH', () => {
    const src = readFileSync(script, 'utf8')
    const iTty = src.indexOf('[ -t 0 ] && [ -t 1 ]')
    const iPhrase = src.indexOf('[ "$reply" = "$phrase" ]')
    const iEdit = src.indexOf('run gh api --hostname github.com --method PATCH')
    expect(iTty).toBeGreaterThan(0)
    expect(iPhrase).toBeGreaterThan(iTty)
    expect(iEdit).toBeGreaterThan(iPhrase)
    expect(src).not.toMatch(/--yes|--no-confirm/)
  })

  it('no lee ni imprime las claves', () => {
    expect(readFileSync(script, 'utf8')).not.toMatch(/cat\s+["$]*\{?(KEY_FILE|DEPLOY_KEY)|cat .*\.pem/)
  })
})

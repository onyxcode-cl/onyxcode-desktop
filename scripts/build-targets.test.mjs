import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const posix = { skip: process.platform === 'win32', timeout: 30000 }
const targets = ['darwin-arm64', 'win32-x64', 'linux-x64']
const source = new URL('./fork-motor/build-targets-vps.sh', import.meta.url)
const sha256 = (text) => createHash('sha256').update(text).digest('hex')

// Deja constancia fuera de dist de cada intento, incluso cuando falla la sexta compilación.
const bun = String.raw`#!/bin/bash
set -eu
# La cadena "0" también activa el paso de publicación del motor.
if printenv OPENCODE_RELEASE >/dev/null; then echo "Modo de publicación heredado" >&2; exit 94; fi
case "$1" in
  --version) echo 1.3.14; exit 0 ;;
  install) exit 0 ;;
  --no-env-file) test "$2" = --no-install; shift 2; test "$1" = run; test "$2" = script/build-t.ts ;;
  *) exit 91 ;;
esac
# El módulo @opencode-ai/script lee este auxiliar incluso cuando no está en el árbol de Git.
test -f ../../.github/TEAM_MEMBERS
for flag in --single --skip-install --skip-embed-web-ui; do
  case " $* " in *" $flag "*) ;; *) exit 92 ;; esac
done
case "$(cat "$2")" in
  *'"darwin"'*'"arm64"'*) target=darwin-arm64; dist=darwin-arm64; exe=opencode ;;
  *'"win32"'*'"x64"'*) target=win32-x64; dist=windows-x64; exe=opencode.exe ;;
  *'"linux"'*'"x64"'*) target=linux-x64; dist=linux-x64; exe=opencode ;;
  *) exit 93 ;;
esac
echo "$target" >> "$PASOS"
n=$(grep -c -x "$target" "$PASOS")
case "$FALLO:$target:$n" in
  error:*) exit 27 ;;
  ausente:*:2) exit 0 ;;
  distintos:*:2) target=distinto ;;
esac
dir="dist/opencode-$dist/bin"
mkdir -p "$dir"
{
  echo "$target"
  if [[ "$FALLO" != version ]]; then echo '--user-agent=opencode/1.19.0 --use-system-ca'; fi
  echo "tui-$target"
  echo "fff-$target"
  if [[ "$FALLO:$target" != nativo:linux-x64 ]]; then echo "watcher-$target"; fi
} > "$dir/$exe"
chmod +x "$dir/$exe"
# Un ejecutable presente no compensa el error del compilador.
if [[ "$FALLO:$target:$n" == final:linux-x64:2 ]]; then exit 27; fi
`

function run(t, fallo = '') {
  // La ruta sustituye al literal /w del contenedor incluso en órdenes sin comillas.
  const base = /^\/[a-zA-Z0-9_./-]+$/.test(tmpdir()) ? tmpdir() : '/tmp'
  const root = mkdtempSync(join(base, 'motor-lotes-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'src')
  const bin = join(root, 'bin')
  const pasos = join(root, 'pasos')
  const env = {
    PATH: bin + ':/usr/bin:/bin:/usr/sbin:/sbin',
    HOME: root,
    TMPDIR: root,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    PASOS: pasos,
    OPENCODE_RELEASE: '0',
    FALLO: fallo
  }
  mkdirSync(bin)
  writeFileSync(join(bin, 'bun'), bun, { mode: 0o755 })
  if (process.platform === 'darwin') writeFileSync(join(bin, 'sha256sum'), '#!/bin/sh\nexec shasum -a 256 "$@"\n', { mode: 0o755 })
  mkdirSync(join(repo, 'packages/opencode/script'), { recursive: true })
  const build = 'packages/opencode/script/build.ts'
  writeFileSync(join(repo, build), 'if (item.os !== process.platform || item.arch !== process.arch) return false\n')
  writeFileSync(join(repo, 'bun.lock'), '{}\n')
  writeFileSync(join(root, 'models.json'), '{"local":{}}\n')
  for (const [target, suffix, prefix] of [
    ['darwin-arm64', 'dylib', 'lib'],
    ['win32-x64', 'dll', ''],
    ['linux-x64', 'so', 'lib']
  ]) {
    const linux = target === 'linux-x64'
    for (const [module, file, id] of [
      ['@opentui/core-' + target, prefix + 'opentui.' + suffix, 'tui'],
      ['@ff-labs/fff-bin-' + target + (linux ? '-gnu' : ''), prefix + 'fff_c.' + suffix, 'fff'],
      ['@parcel/watcher-' + target + (linux ? '-glibc' : ''), 'watcher.node', 'watcher']
    ]) {
      const where = linux ? join(repo, 'node_modules') : join(repo, 'node_modules/.bun', module.replace('/', '+') + '@1', 'node_modules')
      mkdirSync(join(where, module), { recursive: true })
      writeFileSync(join(where, module, file), id + '-' + target)
    }
  }
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', timeout: 5000 }).trim()
  git('init', '-q')
  git('add', '-f', '--', build, 'bun.lock', 'node_modules')
  git('-c', 'user.name=Prueba', '-c', 'user.email=prueba@example.invalid', 'commit', '-qm', 'Motor de prueba')
  env.MOTOR_COMMIT = git('rev-parse', 'HEAD')

  for (const target of targets) for (const n of [1, 2]) writeFileSync(join(root, `out-${target}-${n}`), 'anterior\n')
  writeFileSync(join(root, 'DONE-TARGETS'), 'anterior\n')
  // Se ejecuta el guion real en una copia sin instalación de paquetes ni acceso al volumen del servidor.
  const copy = readFileSync(source, 'utf8')
    .replace(/^apt-get .*$/gm, '')
    .replaceAll('/w/', () => root + '/')
  assert.doesNotMatch(copy, /\bapt-get\b/)
  const script = join(root, 'targets.sh')
  writeFileSync(script, copy)
  const result = spawnSync('/bin/bash', [script, ...targets], { cwd: root, env, encoding: 'utf8', timeout: 15000 })
  assert.ifError(result.error)
  const log = result.stdout + result.stderr
  assert.equal(result.signal, null, log)
  assert.ok(existsSync(pasos), log)
  const calls = readFileSync(pasos, 'utf8').trim().split('\n')
  assert.equal(existsSync(join(root, 'fuentes-build')), false, log)
  const lots = readdirSync(root).filter((name) => name.startsWith('lote-') && existsSync(join(root, name, 'DONE-TARGETS')))
  return { ...result, root, log, calls, lots, commit: env.MOTOR_COMMIT }
}

test('solo se anuncia un lote nuevo con dos compilaciones iguales por plataforma y el commit de origen', posix, (t) => {
  const r = run(t)
  assert.equal(r.status, 0, r.log)
  const id = /^MOTOR_LOTE=(lote-[a-zA-Z0-9]{12})$/m.exec(r.stdout)?.[1]
  assert.ok(id, r.log)
  assert.deepEqual(r.lots, [id])
  assert.deepEqual(r.calls.sort(), [...targets, ...targets].sort())
  const lot = join(r.root, id)
  const receipt = [`LZX1 ${id} ${r.commit}`, sha256('{}\n') + '  bun.lock', sha256('{"local":{}}\n') + '  models.json']
  for (const target of targets) {
    for (const n of [1, 2]) {
      const name = `out-${target}-${n}`
      const bytes = readFileSync(join(lot, name))
      assert.equal(bytes.toString().split('\n')[0], target)
      receipt.push(sha256(bytes) + '  ' + name)
    }
  }
  assert.equal(readFileSync(join(lot, 'DONE-TARGETS'), 'utf8'), receipt.join('\n') + '\n')
  // El empaquetador debe reconocer este recibo sin red ni firma, leyendo las dos copias de cada plataforma.
  const consumer = fileURLToPath(new URL('./fork-motor/armar_release.py', import.meta.url))
  const verify = `
import runpy, sys
from pathlib import Path
motor = runpy.run_path(sys.argv[1])
origen = motor['origen_lote']()
assert origen[1] is None and origen[2]
for plataforma in motor['PLATAFORMAS']:
    copia = Path(plataforma)
    motor['obtener'](plataforma, origen, copia)
    assert copia.read_text().splitlines()[0] == plataforma
`
  execFileSync('/usr/bin/python3', ['-IBS', '-c', verify, consumer], {
    cwd: r.root,
    env: { PATH: '/usr/bin:/bin', HOME: r.root, TMPDIR: r.root, LOCAL_BIN_DIR: lot, MOTOR_LOTE: id, MOTOR_COMMIT: r.commit },
    timeout: 5000
  })
})

for (const [fallo, motivo] of [
  ['error', 'Bun falla'],
  ['version', 'ambos ejecutables carecen de la versión indicada'],
  ['nativo', 'ambas copias de Linux omiten la biblioteca de vigilancia'],
  ['ausente', 'la segunda compilación termina sin producir el ejecutable'],
  ['distintos', 'las dos compilaciones difieren'],
  ['final', 'la sexta compilación escribe el ejecutable y falla']
]) {
  test(`no se acepta el lote ni se reutilizan pares viejos cuando ${motivo}`, posix, (t) => {
    const r = run(t, fallo)
    assert.notEqual(r.status, 0, r.log)
    assert.doesNotMatch(r.stdout, /^MOTOR_LOTE=/m)
    assert.deepEqual(r.lots, [])
    if (fallo === 'nativo') assert.match(r.log, /El motor no incluye @parcel\/watcher-linux-x64-glibc/)
    if (fallo === 'version') assert.match(r.log, /Versión del motor incorrecta/)
    if (fallo === 'final' || fallo === 'nativo') assert.deepEqual(r.calls.sort(), [...targets, ...targets].sort())
    else assert.ok(r.calls.length >= (fallo === 'error' ? 1 : 2), r.log)
  })
}

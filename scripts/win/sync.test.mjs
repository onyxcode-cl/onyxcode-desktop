import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const source = (name) => fileURLToPath(new URL('./' + name, import.meta.url))
const head = 'a'.repeat(40)
const exe = 'b'.repeat(64)
const asar = 'c'.repeat(64)
const posix = { skip: process.platform === 'win32' }

// Un PATH cerrado incluye solo estos dobles para git, ssh y scp. Sin conexiones ni repositorio real.
const git = String.raw`#!/bin/sh
echo "git $*" >> trace
case "$1" in
  branch) echo main ;;
  rev-parse)
    if [ "$FAULT" = moved ] && [ -f uploaded ]; then echo distinto; else echo "$HEAD_EXPECTED"; fi ;;
  archive)
    [ "$FAULT" != archive ] || exit 8
    [ "$2" = --format=tar.gz ] && [ "$3" = "$HEAD_EXPECTED" ] || exit 7
    printf 'datos del commit %s' "$3" ;;
  ls-files)
    [ "$FAULT" != list ] || exit 7
    if [ "$2" = -co ]; then printf 'package.json\0'; else printf 'e2e/fixtures/a.log\0'; fi ;;
  *) exit 9 ;;
esac
`
const scp = String.raw`#!/bin/sh
echo scp >> trace
[ "$FAULT" != scp ] || exit 7
prev=''
for arg; do file="$prev"; prev="$arg"; done
[ "$prev" = pc-ficticio:C:/onyx/inbox/lazunox.tgz ] || exit 6
cat "$file" > uploaded
`
const ssh = String.raw`#!/bin/sh
for arg; do remote="$arg"; done
case "$remote" in
  *Get-FileHash*) echo verificado >> trace; [ "$FAULT" != runner ] || exit 2; exit 0 ;;
  *New-Item*) echo mkdir >> trace; exit 0 ;;
  *Get-Content*)
    echo get >> trace
    cat summary
    [ "$FAULT" != read ] || exit 255
    exit 0 ;;
  *run.ps1*) echo run >> trace ;;
  *) exit 6 ;;
esac
[ "$FAULT" != disconnect ] || exit 255
[ "$FAULT" != failed ] || exit 1
[ "$FAULT" != old ] || exit 0
set -f
set -- $remote
commit=''
version=''
id=''
sha=''
while [ "$#" -gt 0 ]; do
  case "$1" in
    -BatchId) id="$2" ;;
    -ArchiveSha256) sha="$2" ;;
    -ReleaseHead) commit="$2" ;;
    -ReleaseVersion) version="$2" ;;
  esac
  shift
done
[ "$(printf '%s' "$id" | grep -Ec '^[a-f0-9]{32}$')" -eq 1 ] || exit 5
[ "$sha  -" = "$(shasum -a 256 < uploaded)" ] || exit 4
echo "$id" >> ids
if [ "$FAULT" = stale ]; then id=otro; fi
if [ "$FAULT" = otherfile ]; then sha=otra; fi
{
  printf 'RUN de prueba\r\nBATCH=%s SHA256=%s\r\n' "$id" "$sha"
  if [ -n "$commit" ]; then
    [ "$version" = 2.0.0 ] && [ "$commit" = "$HEAD_EXPECTED" ] || exit 3
    [ "$FAULT" = no-package ] || printf 'package: PASS (33s)\r\n'
    if [ "$FAULT" = wronghead ]; then commit=otro; fi
    if [ "$FAULT" = badsha ]; then EXE_EXPECTED=ab; fi
    [ "$FAULT" = no-receipt ] || printf 'RECEIPT=%s %s %s %s\r\n' "$id" "$commit" "$EXE_EXPECTED" "$ASAR_EXPECTED"
  fi
  [ "$FAULT" != duplicate ] || echo 'EXIT=0'
  [ "$FAULT" != badexit ] || { echo 'EXIT=1'; exit 0; }
  [ "$FAULT" != partial ] || exit 0
  printf 'EXIT=0\r\n'
} > summary
`

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'lazunox-win-sync-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bin = join(root, 'bin')
  mkdirSync(bin)
  for (const name of ['dirname', 'perl', 'shasum', 'mktemp', 'mkdir', 'tar', 'rm', 'rmdir', 'tr', 'grep', 'awk', 'cat']) {
    const target = ['/usr/bin', '/bin'].map((dir) => join(dir, name)).find(existsSync)
    assert.ok(target, name)
    symlinkSync(target, join(bin, name))
  }
  symlinkSync(process.execPath, join(bin, 'node'))
  for (const [name, text] of Object.entries({ git, scp, ssh })) writeFileSync(join(bin, name), text, { mode: 0o700 })
  mkdirSync(join(root, 'scripts', 'win'), { recursive: true })
  mkdirSync(join(root, 'e2e', 'fixtures'), { recursive: true })
  writeFileSync(join(root, 'e2e', 'fixtures', 'a.log'), 'fixture')
  copyFileSync(source('sync.sh'), join(root, 'scripts', 'win', 'sync.sh'))
  copyFileSync(source('run.ps1'), join(root, 'scripts', 'win', 'run.ps1'))
  writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '2.0.0' }))
  const proof = join(root, 'dist', 'release-state', '2.0.0', 'win-lote.txt')
  const log = (path) => (existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : '')
  const run = (fault = '', more = {}) => {
    writeFileSync(join(root, 'trace'), '')
    writeFileSync(join(root, 'summary'), 'RUN antiguo\nEXIT=0\n')
    const result = spawnSync('/bin/sh', ['scripts/win/sync.sh'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 15000,
      env: {
        PATH: bin,
        HOME: root,
        TMPDIR: root,
        LC_ALL: 'C',
        ONYX_WIN_HOST: 'pc-ficticio',
        HEAD_EXPECTED: head,
        EXE_EXPECTED: exe,
        ASAR_EXPECTED: asar,
        STEPS: 'ci,package',
        LAZUNOX_RELEASE_HEAD: head,
        FAULT: fault,
        ...more
      }
    })
    assert.ifError(result.error)
    assert.notEqual(result.status, null)
    return { ...result, trace: log('trace') }
  }
  return { run, proof, log }
}

test('entrega por commit con recibo, CRLF y un identificador nuevo en cada lote', posix, (t) => {
  const { run, proof, log } = fixture(t)
  for (let i = 0; i < 2; i++) {
    const r = run()
    assert.equal(r.status, 0, r.stderr)
    assert.ok(r.trace.includes('git archive --format=tar.gz ' + head))
    assert.ok(!r.trace.includes('ls-files'))
    assert.equal(readFileSync(proof, 'utf8'), [head, exe, asar].join(' ') + '\n')
  }
  assert.equal(new Set(log('ids').trim().split('\n')).size, 2)
})

test('una caída de SSH o fallo remoto no reutiliza EXIT=0 ni el recibo anterior', posix, (t) => {
  const { run, proof } = fixture(t)
  assert.equal(run().status, 0)
  for (const [fault, code] of [
    ['disconnect', 255],
    ['failed', 1]
  ]) {
    const r = run(fault)
    assert.equal(r.status, code, r.stderr)
    assert.ok(r.trace.includes('run\n') && !r.trace.includes('get\n'))
    assert.equal(existsSync(proof), false)
  }
})

test('exige la transferencia y consulta correctas y un cierre que identifique el archivo y lote actuales', posix, (t) => {
  const { run, proof } = fixture(t)
  for (const fault of [
    'scp',
    'read',
    'old',
    'stale',
    'otherfile',
    'duplicate',
    'badexit',
    'partial',
    'no-package',
    'no-receipt',
    'wronghead',
    'badsha',
    'moved'
  ]) {
    const r = run(fault)
    assert.notEqual(r.status, 0, fault)
    assert.equal(existsSync(proof), false, fault)
  }
})

test('rechaza raíces no admitidas, un commit anterior y errores de preparación antes de conectar', posix, (t) => {
  const { run } = fixture(t)
  for (const [fault, env] of [
    ['', { ONYX_WIN_ROOT: 'D:/otra' }],
    ['', { LAZUNOX_RELEASE_HEAD: 'f'.repeat(40) }],
    ['archive', {}],
    ['list', { LAZUNOX_RELEASE_HEAD: '' }]
  ]) {
    const r = run(fault, env)
    assert.notEqual(r.status, 0)
    assert.doesNotMatch(r.trace, /mkdir|scp|run\n|get\n/)
  }
})

test('las pruebas ordinarias conservan el árbol de trabajo y las fixtures sin emitir recibo de entrega', posix, (t) => {
  const { run, proof } = fixture(t)
  const r = run('', { LAZUNOX_RELEASE_HEAD: '', STEPS: 'ci,typecheck,e2e', SPEC: 'ejemplo' })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.trace, /ls-files -o -i --exclude-standard -z -- e2e\/fixtures/)
  assert.equal(existsSync(proof), false)
})

test('el controlador de Windows comprueba el lote antes de extraerlo y genera el recibo desde las dos salidas', () => {
  const runner = readFileSync(source('run.ps1'), 'utf8')
  const check = runner.indexOf('$actual -cne $ArchiveSha256')
  assert.ok(check > 0 && runner.indexOf('tar.exe" -xzf') > check)
  assert.match(runner, /if \(\$batch\) \{ Log 'sync: FAIL \(sin archivo de lote\)'; Finish 2 \}/)
  assert.match(runner, /Log "BATCH=\$BatchId SHA256=\$ArchiveSha256"/)
  assert.match(runner, /\$item\.LastWriteTimeUtc -lt \$packageStart/)
  for (const item of ['installer', 'asar']) assert.ok(runner.includes('Get-FileHash -LiteralPath $' + item + '.FullName'))
  assert.match(runner, /Log "RECEIPT=\$BatchId \$ReleaseHead \$installerSha \$asarSha"/)
})

test('un controlador de Windows distinto detiene el envío del lote', posix, (t) => {
  const { run } = fixture(t)
  const r = run('runner')
  assert.notEqual(r.status, 0)
  assert.match(r.trace, /verificado/)
  assert.doesNotMatch(r.trace, /scp|^run$/m)
})

// Solo carpetas sintéticas. Se carga el script exacto y se provocan fallos deterministas de operaciones de archivos.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const swap = resolve(import.meta.dirname, '../resources/updater/swap.sh')
const version = '2.0.0'
const harness = `#!/bin/sh
script=$1
shift
root=$TMPDIR
mv() {
  if [ "$CASE" = marker-blocked ] && [ "$1" = -f ] && [ "$3" = "$RESULT" ]; then return 1; fi
  if [ "$CASE" = interrupted ] && [ "$1" = "$STAGED" ]; then exit 1; fi
  if [ "$CASE" = final-blocked ] && [ "$1" = -f ] && [ -f "$RESULT" ]; then return 1; fi
  if [ "$1" = "$STAGED" ] && [ "$2" = "$TARGET" ]; then
    case "$CASE" in replace-*) return 1 ;; esac
  fi
  if [ "$1" = "$BAK" ] && [ "$2" = "$TARGET" ]; then
    echo mv >> "$root/intentos"
    case "$CASE" in double|partial|replace-double|fallback|false-success|collision) return 1 ;; esac
  fi
  if [ "$CASE" = occupied ] && [ "$1" = "$TARGET" ] && [ "$2" = "$FAILED" ]; then return 1; fi
  if [ "$CASE" = backup-copy ] && [ "$1" = "$TARGET" ] && [ "$2" = "$BAK" ]; then return 1; fi
  /bin/mv "$@"
}
ditto() {
  if [ "$1" = "$STAGED" ]; then
    /bin/mkdir "$TARGET"
    echo parcial > "$TARGET/dato"
    return 1
  fi
  if [ "$1" = "$BAK" ]; then
    echo ditto >> "$root/intentos"
    case "$CASE" in
      partial) /bin/mkdir "$TARGET"; echo incompleta > "$TARGET/dato"; return 1 ;;
      double|replace-double|collision) return 1 ;;
      false-success) return 0 ;;
    esac
  fi
  /bin/cp -RP "$1" "$2"
}
rm() {
  if [ "$CASE" = backup-copy ] && [ "$2" = "$TARGET" ]; then return 1; fi
  /bin/rm "$@" || return 1
  if [ "$CASE" = ok ] && [ "$1" = -f ]; then echo listo > "$DIR/boot-ok-$VER"; fi
  return 0
}
if [ "$CASE" = alive ]; then
  pid=$$
else
  /bin/sleep 0 &
  pid=$!
  wait "$pid"
fi
set -- "$pid" "$@"
set -x
. "$script"
`

function scenario(name, check) {
  test(name, { skip: process.platform !== 'darwin' }, () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), 'lzx-restore-'))
    try {
      const target = join(root, 'destino local', 'Lazunox.app')
      const staged = join(root, 'nueva', 'Lazunox.app')
      const bak = join(root, 'destino local', '.Lazunox.app.bak-2.0.0-rc.4')
      const failed = join(root, 'destino local', '.Lazunox.app.failed-' + version)
      const dir = join(root, 'marcas')
      const fixture = (p, value) => {
        mkdirSync(p, { recursive: true })
        writeFileSync(join(p, 'dato'), value)
      }
      fixture(target, 'anterior')
      fixture(staged, 'nueva')
      if (name === 'collision') {
        fixture(bak, 'respaldo previo')
        fixture(failed, 'fallida previa')
      }
      mkdirSync(dir)
      if (name === 'marker-blocked') writeFileSync(join(dir, 'result.json'), '{"old":true}')
      const runner = join(root, 'operaciones.sh')
      writeFileSync(runner, harness)
      const proc = spawnSync('/bin/sh', [runner, swap, target, staged, bak, dir, version], {
        cwd: root,
        timeout: 5000,
        encoding: 'utf8',
        env: {
          CASE: name,
          PATH: '/usr/bin:/bin',
          HOME: root,
          CFFIXED_USER_HOME: root,
          TMPDIR: root,
          LAZUNOX_SWAP_TEST_NO_OPEN: '1',
          LAZUNOX_SWAP_TEST_EXEC: 'SinEjecutable',
          LAZUNOX_SWAP_WAIT_BOOT: name === 'ok' ? '1' : '0',
          LAZUNOX_SWAP_WAIT_PID: '0'
        }
      })
      assert.equal(proc.status, name === 'ok' ? 0 : 1)
      const result = JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8'))
      const read = (p) => (existsSync(p) ? readFileSync(join(p, 'dato'), 'utf8').trim() : null)
      const attempts = join(root, 'intentos')
      check({
        t: read(target),
        b: read(bak),
        f: read(failed),
        s: read(staged),
        paths: readdirSync(join(root, 'destino local'))
          .map((n) => read(join(root, 'destino local', n)))
          .sort(),
        restored: (proc.stderr.match(/^\+{1,3} launch .*Lazunox\.app['"]?$/gm) ?? []).length,
        calls: existsSync(attempts) ? readFileSync(attempts, 'utf8').trim().split('\n') : [],
        result
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
}
const fail = { version, ok: false, rolledBack: false, error: 'restore-failed' }
const back = { version, ok: false, rolledBack: true, error: 'boot-timeout' }
for (const name of ['double', 'replace-double', 'partial', 'false-success', 'collision']) {
  scenario(name, (x) => {
    assert.deepEqual(x.result, fail)
    assert.deepEqual(x.calls, ['mv', 'ditto'])
    assert.equal(x.restored, 0)
    assert(x.paths.includes('anterior'))
    assert.equal(x.t, null)
    if (name === 'partial') assert(x.paths.includes('incompleta'))
    if (name === 'collision') {
      assert.equal(x.b, 'respaldo previo')
      assert.equal(x.f, 'fallida previa')
      assert(x.paths.includes('nueva'))
    } else {
      assert.equal(x.b, 'anterior')
      assert.equal(x.f, name === 'replace-double' ? 'parcial' : 'nueva')
    }
    if (name === 'replace-double') assert.equal(x.s, 'nueva')
  })
}
scenario('occupied', (x) => {
  assert.deepEqual(x.result, fail)
  assert.deepEqual([x.t, x.b, x.restored], ['nueva', 'anterior', 0])
})
scenario('backup-copy', (x) => {
  assert.deepEqual(x.result, fail)
  assert.deepEqual([x.t, x.b, x.s, x.restored], ['anterior', 'anterior', 'nueva', 0])
})
for (const name of ['normal', 'fallback', 'replace-normal']) {
  scenario(name, (x) => {
    assert.deepEqual(x.result, name === 'replace-normal' ? { ...back, error: 'replace-failed' } : back)
    assert.deepEqual(x.calls, name === 'fallback' ? ['mv', 'ditto'] : ['mv'])
    assert.equal(x.t, 'anterior')
    assert.equal(x.restored, 1)
    assert.equal(x.b, name === 'fallback' ? 'anterior' : null)
    if (name !== 'replace-normal') assert.equal(x.f, 'nueva')
  })
}
scenario('ok', (x) => {
  assert.deepEqual(x.result, { version, ok: true, rolledBack: false, error: '' })
  assert.deepEqual([x.t, x.b, x.s, x.restored], ['nueva', 'anterior', null, 0])
})
scenario('alive', (x) => {
  assert.deepEqual(x.result, { version, ok: false, rolledBack: false, error: 'pid-timeout' })
  assert.deepEqual([x.t, x.b, x.s, x.restored], ['anterior', null, 'nueva', 0])
})

scenario('marker-blocked', (x) => {
  assert.deepEqual(x.result, { old: true })
  assert.deepEqual([x.t, x.b, x.s], ['anterior', null, 'nueva'])
})
scenario('interrupted', (x) => {
  assert.ok(Number.isInteger(x.result.swapPid) && x.result.swapPid > 1)
  assert.deepEqual(x.result, { version, ok: false, rolledBack: false, error: 'swap-pending', swapPid: x.result.swapPid })
  assert.deepEqual([x.t, x.b, x.s], [null, 'anterior', 'nueva'])
})
scenario('final-blocked', (x) => {
  assert.ok(Number.isInteger(x.result.swapPid) && x.result.swapPid > 1)
  assert.deepEqual(x.result, { version, ok: false, rolledBack: false, error: 'swap-pending', swapPid: x.result.swapPid })
  assert.deepEqual([x.t, x.b, x.f], ['anterior', null, 'nueva'])
})

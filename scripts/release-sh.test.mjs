import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

// release.sh real en una carpeta temporal, con todas las órdenes externas sustituidas por funciones de bash que solo anotan.
// Las funciones mandan sobre el PATH que fija el guion: ni red, ni ssh, ni GitHub, ni claves, ni publicación.
const script = fileURLToPath(new URL('./release.sh', import.meta.url))
const DOUBLES = `
log() { echo "$*" >> "$LOG"; }
# Solo en el doble de terminal, y siempre con gh y node ficticios.
function [ {
  if [[ "$1" = -t && "$TEST_TERMINAL" = 1 ]]; then return 0; fi
  builtin [ "$@"
}
node() {
  [ "$1" = -e ] && { printf 2.0.0; return 0; }
  log "node $*"
  case "$*" in *"$FAIL"*) [ "$(grep -c -- "$FAIL" "$LOG")" -lt "$NTH" ] || return 1 ;; esac
  case "$*" in
    *"release-target.mjs create "*|*"release-target.mjs draft "*|*"release-target.mjs published "*)
      if [[ "$CHANGE" != '' && $(grep -c 'release-target.mjs draft' "$LOG") -ge 2 ]]; then printf '%s' "$CHANGE"; else printf '345 %064d' 1; fi ;;

    *repeat-win*) rm -f dist/release-state/2.0.0/win-packcheck.ok dist/release-state/2.0.0/win-parity.ok ;;
    *packcheck-win*|*parity-win*) printf '%064d %064d' 1 2 ;;
  esac
}
git() { case "$1" in rev-parse) echo commit ;; branch) echo main ;; *) log "git $*"; return 1 ;; esac; }
gh() { log "gh $*"; [[ "$1" = api && "$TEST_TERMINAL" = 1 ]]; }
perl() { log "red $*"; return "$NET"; }
ssh() { log "red ssh"; return 1; }
scp() { log "red scp"; return 1; }
npm() { log "npm $*"; return 1; }
sed() { case "$1" in -i) return 0 ;; *) command sed "$@" ;; esac; }
`
const STAGED = 'node scripts/verify-update.mjs --platform win32-x64 --dir dist/github --tag v2.0.0'
const MAC = 'node scripts/verify-update.mjs --platform darwin-arm64 --dir dist/github --tag v2.0.0 --staged-mac'
const MOTOR = 'node scripts/motor-empaquetado.mjs --app-version 2.0.0'

function release(t, phase, { fail = 'nada-falla', nth = 1, net = 1, marks = [], version = '2.0.0', reply, change = '' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'lazunox-release-sh-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const put = (rel, data = '') => {
    mkdirSync(dirname(join(root, rel)), { recursive: true })
    writeFileSync(join(root, rel), data)
  }
  put('scripts/x')
  copyFileSync(script, join(root, 'scripts/release.sh'))
  put('src/shared/brand.ts', "export const RELEASES_REPO = 'ficticio/ficticio'\n")
  put('dobles.sh', DOUBLES)
  put('log')
  put('no-es-una-clave')
  put('dist/github/archivo')
  put('dist/Lazunox-Setup-2.0.0-x64.exe')
  put('dist/update-win/anterior')
  for (const m of marks) put(`dist/release-state/${version}/${m}.ok`, 'commit')
  const r = spawnSync('bash', ['scripts/release.sh', phase, version], {
    cwd: root,
    encoding: 'utf8',
    timeout: 10_000,
    input: reply === undefined ? '' : reply + '\n',
    env: {
      PATH: process.env.PATH,
      HOME: root,
      BASH_ENV: join(root, 'dobles.sh'),
      LOG: join(root, 'log'),
      FAIL: fail,
      TEST_TERMINAL: reply === undefined ? '0' : '1',
      CHANGE: change,
      NTH: String(nth),
      NET: String(net),
      LAZUNOX_UPDATE_KEY_FILE: join(root, 'no-es-una-clave')
    }
  })
  const log = readFileSync(join(root, 'log'), 'utf8').trim().split('\n')
  return { ...r, log, previous: existsSync(join(root, 'dist/update-win/anterior')) }
}
const posix = { skip: process.platform === 'win32' }

test('draft y publish comprueban dist/github aunque todo esté marcado, y antes de GitHub', posix, (t) => {
  const marks = ['draft-stage', 'draft-notes', 'win-verify', 'win-publish']
  for (const phase of ['draft', 'publish']) {
    const ok = release(t, phase, { marks })
    const at = ok.log.indexOf(STAGED)
    const gh = ok.log.findIndex((l) => l.startsWith('node scripts/release-target.mjs before '))
    assert.ok(at >= 0 && ok.log.indexOf(MAC) > at && gh > ok.log.indexOf(MAC), `${phase}: ${ok.log.join(' | ')}`)
    const badMac = release(t, phase, { marks, fail: '--staged-mac' })
    assert.equal(badMac.status, 1, badMac.stderr)
    assert.equal(badMac.log.at(-1), MAC)
    assert.ok(!badMac.log.some((l) => /^(gh|red|git) /.test(l)))

    const bad = release(t, phase, { marks, fail: 'verify-update.mjs' })
    assert.equal(bad.status, 1, bad.stderr)
    assert.equal(bad.log.at(-1), STAGED)
    assert.equal(
      bad.log.some((l) => /^(gh|red|git) /.test(l)),
      false
    )
  }
})

test('las versiones anteriores a 2.x mantienen la comprobación previa de Windows', posix, (t) => {
  const prev = release(t, 'publish', { version: '1.9.2' })
  assert.deepEqual(
    prev.log.filter((l) => l.includes('verify-update.mjs')),
    [STAGED.replace('v2.0.0', 'v1.9.2')]
  )
})

test('win comprueba el motor antes de contactar con el PC', posix, (t) => {
  const bad = release(t, 'win', { fail: 'motor-empaquetado.mjs' })
  assert.equal(bad.status, 1, bad.stderr)
  assert.deepEqual(bad.log, [MOTOR])
  assert.equal(bad.previous, true)

  const ok = release(t, 'win')
  assert.equal(ok.log[0], MOTOR)
  assert.match(ok.log[1], /^red /)
})

test('win conserva dist/update-win si el motor deja de estar disponible', posix, (t) => {
  const opts = { marks: ['win-package', 'win-fetch'], net: 0 }
  const bad = release(t, 'win', { ...opts, fail: 'motor-empaquetado.mjs', nth: 2 })
  assert.equal(bad.status, 1, bad.stderr)
  assert.equal(bad.log.at(-1), MOTOR)
  assert.equal(bad.previous, true)

  // Control positivo: con el motor disponible sí se renueva la carpeta.
  const ok = release(t, 'win', { ...opts, fail: 'publish-update.mjs' })
  assert.match(ok.log.at(-1), /publish-update\.mjs --platform win32-x64/)
  assert.equal(ok.previous, false)
})

function retirar(t, args, { host = '', error = false, backup = 'v1.9.2' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'lazunox-retirar-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'scripts'))
  mkdirSync(join(root, 'site'))
  mkdirSync(join(root, 'site/lazunox'))
  copyFileSync(fileURLToPath(new URL('../site/lazunox/index.html', import.meta.url)), join(root, 'site/lazunox/index.html'))
  copyFileSync(fileURLToPath(new URL('./retirar-release.sh', import.meta.url)), join(root, 'scripts/retirar-release.sh'))
  const log = join(root, 'log')
  writeFileSync(log, '')
  writeFileSync(join(root, 'site/publicar-descargas.sh'), '#!/bin/sh\necho sitio >> "$LOG"\n', { mode: 0o700 })
  const env = join(root, 'dobles.sh')
  writeFileSync(
    env,
    DOUBLES +
      '\ngh() { if [ "$2" = view ]; then log "gh $1 $2 $3 $4"; echo "$BACKUP"; else log "gh $*"; return "$RC"; fi; }\nscp() { log "scp"; }\n'
  )
  const r = spawnSync('bash', ['scripts/retirar-release.sh', ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 10000,
    env: { HOME: root, PATH: '/usr/bin:/bin', BASH_ENV: env, LOG: log, RC: error ? '1' : '0', VPS_HOST: host, BACKUP: backup }
  })
  return { code: r.status, log: readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) }
}

test('retirar solo cambia GitHub por defecto, aunque el entorno tenga servidor', posix, (t) => {
  for (const host of ['', 'sitio.example']) {
    const r = retirar(t, ['2.0.0', '1.9.2'], { host })
    assert.equal(r.code, 0)
    assert.equal(r.log.length, 2)
    assert.match(r.log[0], /^gh release view v1\.9\.2 /)
    assert.match(r.log[1], /^gh release edit v2\.0\.0 .*--draft=true$/)
  }
})

test('retirar con sitio valida el destino y deja la web intacta si falla GitHub', posix, (t) => {
  const args = ['--with-site', '2.0.0', '1.9.2']
  for (const host of ['', '-invalido']) {
    assert.deepEqual(retirar(t, args, { host }), { code: 2, log: [] })
  }
  const fail = retirar(t, args, { host: 'sitio.example', error: true })
  assert.equal(fail.code, 1)
  assert.equal(fail.log.length, 2)
  assert.match(fail.log[1], /^gh release edit /)
  const ok = retirar(t, args, { host: 'sitio.example' })
  assert.equal(ok.code, 0)
  assert.deepEqual(ok.log.slice(2), ['sitio', 'scp'])
})

test('sin otra estable confirmada, la versión publicada se mantiene', posix, (t) => {
  for (const backup of ['', 'v1.9.0']) {
    const res = retirar(t, ['2.0.0', '1.9.2'], { backup })
    assert.equal(res.code, 1)
    assert.equal(res.log.length, 1)
    assert.match(res.log[0], /^gh release view /)
  }
})

test('el borrador apunta al commit probado y verifica su destino antes de subir', posix, (t) => {
  const opts = { marks: ['draft-stage', 'draft-notes'] }
  const good = release(t, 'draft', opts)
  assert.equal(good.status, 0, good.stderr)
  assert.match(good.stdout, /Borrador con ID 345 listo/)
  const create = good.log.indexOf('node scripts/release-target.mjs create v2.0.0 commit')
  const at = good.log.findIndex((l) => l.includes('release-target.mjs before'))
  assert.ok(at > good.log.indexOf(MAC) && at < create)
  for (const phase of ['draft', 'publish']) {
    const bad = release(t, phase, { ...opts, fail: 'release-target.mjs before' })
    assert.equal(bad.status, 1)
    assert.ok(!bad.log.some((l) => /^(gh |node scripts\/release-target\.mjs (create|draft) )/.test(l)))
  }
})

test('retirar rechaza argumentos ambiguos antes de cualquier operación', posix, (t) => {
  for (const args of [[], ['2.0.0'], ['2.0.0', '2.0.0'], ['2.0.0', '1.9.2', 'otro'], ['--x', '1.9.2']]) {
    assert.deepEqual(retirar(t, args), { code: 2, log: [] })
  }
})

test('Windows vuelve a cotejar ambas sondas del lote aunque la fase tenga marcas anteriores', posix, (t) => {
  const marks = ['win-package', 'win-fetch', 'win-publish', 'win-verify', 'win-packcheck', 'win-parity']
  const ok = release(t, 'win', { marks, net: 0 })
  assert.equal(ok.status, 0, ok.stderr)
  const calls = ok.log.filter((l) => l.includes('Get-FileHash'))
  assert.equal(calls.length, 2)
  for (const [index, step] of ['packcheck', 'parity'].entries()) {
    const driver = calls[index].match(/Get-FileHash -LiteralPath '([^']+)' -Algorithm SHA256/)?.[1]
    assert.match(driver ?? '', /^C:\/[A-Za-z0-9_-]+\/wt\/scripts\/win\/release-check\.mjs$/)
    assert.ok(calls[index].includes("node '" + driver + "' '2.0.0' '" + step + "'"))
    assert.ok(calls[index].includes('0'.repeat(63) + '1') && calls[index].includes('0'.repeat(63) + '2'))
  }
  assert.doesNotMatch(ok.log.join(' '), /run\.ps1|sync\.sh|Bypass/)
  assert.match(ok.log.at(-2), /fetched-win/)
  assert.match(ok.log.at(-1), /finish-win/)
  for (const fail of ['repeat-win', 'packcheck-win', 'parity-win', 'fetched-win']) {
    const bad = release(t, 'win', { marks, net: 0, fail })
    assert.equal(bad.status, 1, bad.stderr)
    assert.ok(bad.log.at(-1).includes(fail))
    assert.ok(!bad.log.some((l) => l.includes('finish-win')))
  }
})

test('un fallo de lectura no autoriza a crear un borrador', posix, (t) => {
  const r = release(t, 'draft', { marks: ['draft-stage', 'draft-notes'], fail: 'release-target.mjs create' })
  assert.equal(r.status, 1)
  assert.ok(!r.log.some((line) => line.startsWith('gh release create ')), r.log.join('\n'))
})

test('solo la confirmación exacta y un segundo cotejo idéntico permiten publicar por ID', posix, (t) => {
  const reply = 'publicar v2.0.0'
  const ok = release(t, 'publish', { reply })
  assert.match(ok.stdout, /Borrador con ID 345[^\n]*\nPara continuar escribe exactamente «publicar v2\.0\.0»/)
  assert.equal(ok.status, 0, ok.stderr)
  const calls = ok.log.filter((l) => l.includes('release-target.mjs') || l.startsWith('gh '))
  assert.deepEqual(calls, [
    'node scripts/release-target.mjs before v2.0.0 commit',
    'node scripts/release-target.mjs draft v2.0.0 commit',
    'node scripts/release-target.mjs draft v2.0.0 commit',
    'gh api --hostname github.com --method PATCH repos/ficticio/ficticio/releases/345 -F draft=false -f make_latest=true -f target_commitish=commit --silent',
    'node scripts/release-target.mjs published v2.0.0 commit'
  ])
  for (const opts of [
    { reply: 'incorrecta' },
    { reply, change: '346 ' + '1'.padStart(64, '0') },
    { reply, change: '345 ' + 'b'.repeat(64) },
    { reply, change: 'sin id' },
    { reply, fail: 'release-target.mjs draft', nth: 2 }
  ]) {
    const result = release(t, 'publish', opts)
    assert.equal(result.status, 1)
    assert.ok(!result.log.some((l) => l.startsWith('gh ')))
  }
  const stale = release(t, 'publish', { reply, fail: 'release-target.mjs published' })
  assert.equal(stale.status, 1)
  assert.match(stale.log.at(-1), /release-target.mjs published/)
})

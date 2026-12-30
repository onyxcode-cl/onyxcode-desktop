import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const posix = { skip: process.platform === 'win32' }
const read = (file) => readFileSync(file, 'utf8')
const source = (file) => read(new URL('../' + file, import.meta.url))
const sha = (data) => createHash('sha256').update(data).digest('hex')
const mac = 'Lazunox-1.9.2-arm64.dmg'
const win = 'Lazunox-Setup-1.9.2-x64.exe'
const html = 'site/lazunox/index.html'
const site = 'site/publicar-descargas.sh'
const script = 'scripts/retirar-release.sh'

// Todo ocurre dentro de la carpeta temporal. El segundo ssh ejecuta el bloque de traslado en un shell local independiente.
const doubles = String.raw`
gh() {
  echo "gh $1 $2" >> llamadas
  case "$1 $2" in
    'release view') case "$*" in *tagName*) echo v1.9.2 ;; *) echo false ;; esac ;;
    'release edit') [ "$3" = v2.0.0 ] ;;
    'release download')
      while [ "$1" != --dir ]; do shift; done
      cp descarga/* "$2/" ;;
    'api '*) case "$*" in *.dmg*) echo "sha256:$MAC_SHA" ;; *.exe*) echo "sha256:$WIN_SHA" ;; *) return 1 ;; esac ;;
    *) return 1 ;;
  esac
}
scp() {
  local file previous dest=''
  for file in "$@"; do
    previous="$dest"
    dest="$file"
    case "$file" in *.dmg|*.exe|*/latest.json) cp "$file" staging/ ;; esac
  done
  case "$dest" in
    *:staging/) return 0 ;;
    *:staging/SHA256SUMS) cp "$previous" staging/SHA256SUMS ;;
    *:/opt/*/) cp "$previous" web/index.html ;;
    *) return 1 ;;
  esac
}
ssh() {
  local cmd
  for cmd in "$@"; do :; done
  case "$cmd" in
    'mkdir -p staging '*) mkdir staging ;;
    *'/opt/'*) return 1 ;;
    *'cd staging'*)
      if [ -n "$CORRUPT" ]; then printf cambio >> "staging/$CORRUPT"; fi
      /bin/bash -c "$cmd" ;;
    *) return 1 ;;
  esac
}
stat() { wc -c < "$3" | tr -d ' '; }
sha256sum() {
  echo "sha256sum $*" >> ../llamadas
  if [ -x /usr/bin/sha256sum ]; then /usr/bin/sha256sum "$@"; else shasum -a 256 "$@"; fi
}
mv() {
  if [ "$(basename "$PWD")" = staging ]; then
    echo "$1" >> ../movimientos
    if [ "$1" = "$FAIL_MOVE" ]; then return 1; fi
  fi
  command mv "$@"
}
`

function run(t, { corrupt = '', failMove = '', index = source(html) } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'retirada-web-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = (name) => join(dir, name)
  const put = (name, content) => writeFileSync(path(name), content, { mode: 0o700 })
  for (const subdir of ['site/lazunox', 'scripts', 'descarga', 'web']) mkdirSync(path(subdir), { recursive: true })
  put(script, source(script))
  const localSite = source(site)
    .replace(/^BASE=.*/m, 'BASE="../web"')
    .replace(/^STAGING=.*/m, 'STAGING="staging"')
  assert.doesNotMatch(localSite, /\/opt\//)
  put(site, localSite)
  put(html, index)
  put('dobles.sh', doubles)
  put('llamadas', '')
  put('movimientos', '')
  put('descarga/' + mac.toLowerCase(), 'mac')
  put('descarga/' + win, 'windows')
  put('descarga/SHA256SUMS', sha('mac') + '  ' + mac.toLowerCase() + '\n' + sha('windows') + '  ' + win + '\n')
  for (const f of ['latest.json', 'SHA256SUMS', 'index.html', 'Lazunox-2.0.0-arm64.dmg', 'Lazunox-Setup-2.0.0-x64.exe'])
    put('web/' + f, 'previo')
  const { status, stderr } = spawnSync('/bin/bash', [script, '--with-site', '2.0.0', '1.9.2'], {
    cwd: dir,
    env: {
      PATH: '/usr/bin:/bin',
      HOME: dir,
      TMPDIR: dir,
      BASH_ENV: path('dobles.sh'),
      VPS_HOST: 'sitio.invalid',
      CORRUPT: corrupt,
      FAIL_MOVE: failMove,
      MAC_SHA: sha('mac'),
      WIN_SHA: sha('windows')
    },
    encoding: 'utf8',
    timeout: 10000
  })
  assert.notEqual(status, null, stderr)
  assert.equal(read(path(html)), index)
  return { status, stderr, web: (name) => read(path('web/' + name)), path, calls: read(path('llamadas')), moves: read(path('movimientos')) }
}

function conservar(r) {
  assert.notEqual(r.status, 0)
  for (const name of ['latest.json', 'index.html', 'Lazunox-2.0.0-arm64.dmg', 'Lazunox-Setup-2.0.0-x64.exe'])
    assert.equal(r.web(name), 'previo')
}

test('al retirar desde un índice antiguo se actualizan los seis nombres y se conserva el resto del HTML', posix, (t) => {
  const index = source(html).replaceAll(/\d+\.\d+\.\d+(?=-(arm64\.dmg|x64\.exe))/g, '1.8.36') + '<!-- 2.0.0 -->\n'
  const r = run(t, { index })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.web('index.html'), index.replaceAll(/1\.8\.36(?=-(arm64\.dmg|x64\.exe))/g, '1.9.2'))
  for (const file of [mac, win]) assert.equal(r.web('index.html').split(file).length - 1, 3)
  assert.equal(r.web(mac), 'mac')
  assert.equal(r.web(win), 'windows')
  assert.deepEqual(JSON.parse(r.web('latest.json')), {
    version: '1.9.2',
    files: {
      mac: { file: mac, size: 3, sha256: sha('mac') },
      win: { file: win, size: 7, sha256: sha('windows') }
    }
  })
  assert.equal(r.web('SHA256SUMS'), sha('mac') + '  ' + mac + '\n' + sha('windows') + '  ' + win + '\n')
  assert.equal(existsSync(r.path('web/Lazunox-2.0.0-arm64.dmg')), false)
  assert.equal(existsSync(r.path('web/Lazunox-Setup-2.0.0-x64.exe')), false)
})

test('si falta un enlace en la plantilla se detiene antes de tocar GitHub', posix, (t) => {
  const r = run(t, { index: source(html).replace('-arm64.dmg', '-otro.dmg') })
  conservar(r)
  assert.equal(r.calls, '')
  assert.match(r.stderr, /seis referencias/)
})

test('un archivo distinto tras el traslado detiene la operación antes del primer movimiento', posix, (t) => {
  for (const corrupt of [mac, win, 'latest.json', 'SHA256SUMS']) {
    const r = run(t, { corrupt })
    conservar(r)
    assert.match(r.calls, /sha256sum -c -/)
    assert.equal(r.moves, '')
    assert.equal(r.web('SHA256SUMS'), 'previo')
    assert.equal(existsSync(r.path('web/' + mac)), false)
    assert.equal(existsSync(r.path('web/' + win)), false)
  }
})

test('si falla un movimiento no se cambia la versión anunciada ni se retiran los instaladores anteriores', posix, (t) => {
  for (const failMove of [mac, 'SHA256SUMS', 'latest.json']) {
    const r = run(t, { failMove })
    conservar(r)
    assert.equal(r.moves.trim().split('\n').at(-1), failMove)
  }
})

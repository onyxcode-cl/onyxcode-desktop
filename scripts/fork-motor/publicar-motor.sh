#!/bin/bash
# Solo para quien publica. El ID de la entrega procede del POST, nunca de una búsqueda por etiqueta.
# Uso: scripts/fork-motor/publicar-motor.sh [--recuperar <ID público>] <etiqueta> <carpeta-armada> <huella aprobada de release.json>
set -euo pipefail
cd "$(dirname "$0")/../.."
ID=''
if [[ "${1:-}" == --recuperar ]]; then
  [[ $# == 5 && "${2:-}" =~ ^[1-9][0-9]*$ ]] || { echo "Indica el ID numérico de la entrega pública." >&2; exit 2; }
  ID="$2"
  shift 2
fi
[[ $# == 3 ]] || { echo "Se requieren etiqueta, carpeta y huella aprobada." >&2; exit 2; }
TAG="${1:?falta la etiqueta}"
DIR="${2:?falta la carpeta armada con armar-release.sh}"
SHA="${3:?falta la huella aprobada de release.json}"
DIR="$(cd -- "$DIR" && pwd -P)"

# mktemp sin plantilla en macOS puede elegir el temporal de la sesión aunque TMPDIR esté aislado.
if [[ -n "${TMPDIR:-}" ]]; then
  [[ "$TMPDIR" == /* && -d "$TMPDIR" ]] || { echo "TMPDIR debe ser un directorio absoluto." >&2; exit 1; }
  CHK="$(mktemp -d "${TMPDIR%/}/lazunox-motor.XXXXXXXXXX")"
else
  CHK="$(mktemp -d)"
fi
trap 'rm -rf "$CHK"' EXIT

export GH_HOST=github.com GH_PROMPT_DISABLED=1
unset GH_DEBUG GH_FORCE_TTY
node --input-type=module - "$TAG" "$DIR" "$SHA" "$ID" "$CHK" <<'JS'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, lstatSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { files, verifyMotor } from './scripts/fork-motor/verificar-motor.mjs'
import { instalarPublicado } from './scripts/fork-motor/instalar-publicado.mjs'
import { pinProblems } from './scripts/verificar-pin-motor.mjs'

const [, , tag, dir, sha, recovery, tmp] = process.argv
const repo = 'repos/onyxcode-cl/lazunox-motor'
const releases = repo + '/releases'
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const validId = (id) => Number.isSafeInteger(id) && id > 0
const json = (path) => JSON.parse(readFileSync(path, 'utf8'))

async function approved() {
  const pin = await verifyMotor({ tag, dir, sha256: sha })
  const approval = json('scripts/fork-motor/motor-aprobado.json')
  if (
    approval.tag !== tag ||
    approval.releaseSha256 !== sha.toLowerCase() ||
    typeof approval.commit !== 'string' ||
    !/^[a-f0-9]{40}$/.test(approval.commit)
  ) {
    throw Error('Falta la aprobación del commit, la etiqueta o el manifiesto del motor.')
  }
  const appVersion = json('package.json').version
  const problems = pinProblems({ appVersion, pin, aprobado: approval, distribucion: true, releaseSha: sha })
  if (problems.length) throw Error(problems.join('\n'))
  return { commit: approval.commit, pin }
}

function api(args, options = {}) {
  return execFileSync('gh', ['api', ...args], {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'inherit'],
    ...options
  })
}

function send(method, path, body) {
  return JSON.parse(
    api(['--method', method, path, '-H', 'Content-Type: application/json', '--input', '-'], { input: JSON.stringify(body) })
  )
}

function uniqueRelease(id) {
  // También recorre los borradores. Se exige cero coincidencias antes de crear y solo el ID creado después.
  const filter = '.[] | select(.tag_name == "' + tag + '") | .id'
  const found = api([releases + '?per_page=100', '--paginate', '--jq', filter]).trim()
  if (found !== String(id ?? '')) throw Error('Ya existe otra entrega o borrador para ' + tag + ', o cambió su ID.')
}

function freeTag() {
  const filter = '.[] | select(.ref == "refs/tags/' + tag + '") | .ref'
  if (api([repo + '/git/matching-refs/tags/' + tag, '--paginate', '--jq', filter]).trim()) {
    throw Error('Ya existe la etiqueta ' + tag + '. Revisa su procedencia antes de continuar.')
  }
}

function publicTag(commit) {
  const ref = api([repo + '/git/ref/tags/' + tag, '--jq', '.object | select(.type == "commit") | .sha']).trim()
  if (ref !== commit) throw Error('La etiqueta publicada no coincide con el commit aprobado. Se conserva el pin anterior.')
}

const { commit, pin } = await approved()
const remote = api([repo + '/git/commits/' + commit, '--jq', '.sha']).trim()
if (remote !== commit) throw Error('No se confirmó el commit aprobado en GitHub.')

// Los nombres y las sumas salen del manifiesto cotejado, nunca de rutas devueltas por el servidor.
const expected = new Map([
  [files['darwin-arm64'], pin.assets['darwin-arm64']],
  [files['win32-x64'], pin.assets['win32-x64']],
  ['lazunox-motor-linux-x64.tar.gz', pin.assets['linux-x64']],
  [files['linux-x64'], pin.assets['linux-x64']]
])
const sums = Buffer.from(Array.from(expected, ([name, entry]) => entry.sha256 + '  ' + name + '\n').join(''))
expected.set('SHA256SUMS', { size: sums.length, sha256: digest(sums) })
const ids = new Map()

function checkRelease(release, id, draft) {
  if (
    !validId(id) ||
    release.id !== id ||
    release.draft !== draft ||
    release.tag_name !== tag ||
    release.target_commitish !== commit ||
    release.prerelease !== false ||
    !Array.isArray(release.assets)
  ) {
    throw Error('La entrega no coincide con el ID, la etiqueta, el commit o el estado esperado.')
  }
}

function checkAsset(asset, name) {
  const entry = expected.get(name)
  if (
    !entry ||
    !validId(asset.id) ||
    asset.name !== name ||
    asset.state !== 'uploaded' ||
    asset.size !== entry.size ||
    (asset.digest != null && asset.digest !== 'sha256:' + entry.sha256) ||
    (ids.has(name) && ids.get(name) !== asset.id)
  ) {
    throw Error('Cambió un adjunto de la entrega o el servidor devolvió datos inesperados.')
  }
  ids.set(name, asset.id)
}

function checkAll(release, id, draft) {
  checkRelease(release, id, draft)
  if (new Set(release.assets.map((a) => a.name)).size !== expected.size || release.assets.length !== expected.size) {
    throw Error('Archivos inesperados, repetidos o ausentes en la entrega.')
  }
  for (const asset of release.assets) checkAsset(asset, asset.name)
  if (new Set(ids.values()).size !== expected.size) throw Error('ID de archivo repetido.')
}

function verifyById(id, draft) {
  uniqueRelease(id)
  checkAll(JSON.parse(api([releases + '/' + id])), id, draft)
}

function upload(id) {
  for (const [name, entry] of expected) {
    // Leer y enviar los mismos bytes. No tomar la URL de subida de una respuesta remota.
    const path = join(dir, name)
    const meta = lstatSync(path)
    if (!meta.isFile() || meta.size !== entry.size) throw Error('Cambió el archivo local ' + name)
    const bytes = readFileSync(path)
    if (entry.size !== bytes.length || digest(bytes) !== entry.sha256) throw Error('Cambió el archivo local ' + name)
    const url = 'https://uploads.github.com/' + releases + '/' + id + '/assets?name=' + encodeURIComponent(name)
    // Usar archivo regular para que gh conozca el tamaño de la subida.
    const source = join(tmp, 'subida')
    writeFileSync(source, bytes, { flag: 'wx', mode: 0o600 })
    const result = api(['--method', 'POST', url, '-H', 'Content-Type: application/octet-stream', '--input', source])
    unlinkSync(source)
    checkAsset(JSON.parse(result), name)
  }
}

function download(id, draft) {
  verifyById(id, draft)
  for (const [name, entry] of expected) {
    const path = join(tmp, name)
    const fd = openSync(path, draft || recovery ? 'wx' : 'w', 0o600)
    try {
      api([releases + '/assets/' + ids.get(name), '-H', 'Accept: application/octet-stream'], { stdio: ['ignore', fd, 'inherit'] })
    } finally {
      closeSync(fd)
    }
    if (statSync(path).size !== entry.size || digest(readFileSync(path)) !== entry.sha256) throw Error(name + ': FAILED')
  }
}

let id = Number(recovery)
if (!recovery) {
  freeTag()
  uniqueRelease()
  const created = send('POST', releases, {
    tag_name: tag,
    target_commitish: commit,
    draft: true,
    prerelease: false,
    name: 'Motor de Lazunox ' + tag.slice(1),
    body: 'Lazunox Motor (ver LAZUNOX.md). Compilación repetible byte a byte. SHA-256 en SHA256SUMS. El binario de macOS lleva firma ad-hoc (la app lo vuelve a firmar).'
  })
  id = created.id
  checkRelease(created, id, true)
  if (created.assets.length) throw Error('El borrador nuevo ya tiene adjuntos.')
  console.log('ID del borrador de ' + tag + ': ' + id)
  uniqueRelease(id)
  upload(id)
  download(id, true)
  if ((await approved()).commit !== commit) throw Error('Cambió la aprobación del motor.')
  freeTag()
  verifyById(id, true)
  const published = send('PATCH', releases + '/' + id, { draft: false, target_commitish: commit })
  checkAll(published, id, false)
} else if (!validId(id)) {
  throw Error('ID de recuperación inválido.')
}

publicTag(commit)
download(id, false)
verifyById(id, false)
publicTag(commit)
writeFileSync(join(tmp, 'release.json'), readFileSync(join(dir, 'release.json')), { flag: 'wx' })
await instalarPublicado({ tag, dir: tmp, sha256: sha, commit })
JS
echo "Listo. Revisa: git diff resources/opencode-bin/pin.json"

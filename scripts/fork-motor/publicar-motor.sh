#!/bin/bash
# Solo para quien publica. La aprobación identifica tanto el código como los archivos.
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
REPO="onyxcode-cl/lazunox-motor"
DIR="$(cd -- "$DIR" && pwd -P)"

commit_aprobado() {
  node --input-type=module - "$TAG" "$SHA" "$DIR" <<'JS'
import { readFileSync } from 'node:fs'
import { verifyMotor } from './scripts/fork-motor/verificar-motor.mjs'
import { pinProblems } from './scripts/verificar-pin-motor.mjs'
const [, , tag, sha, dir] = process.argv
const pin = await verifyMotor({ tag, dir, sha256: sha })
const approval = JSON.parse(readFileSync('scripts/fork-motor/motor-aprobado.json', 'utf8'))
if (approval.tag !== tag || approval.releaseSha256 !== sha.toLowerCase() ||
    typeof approval.commit !== 'string' || !/^[a-f0-9]{40}$/.test(approval.commit)) {
  console.error('Falta la aprobación del commit, la etiqueta o el manifiesto del motor.')
  process.exit(1)
}
const appVersion = JSON.parse(readFileSync('package.json', 'utf8')).version
const problems = pinProblems({ appVersion, pin, aprobado: approval, distribucion: true, releaseSha: sha })
if (problems.length) throw Error(problems.join('\n'))
console.log(approval.commit)
JS
}

# Consultar el prefijo permite distinguir una lista vacía de un error de conexión o permisos.
comprobar_etiqueta_libre() {
  local ref
  ref="$(gh api "repos/$REPO/git/matching-refs/tags/$TAG" --paginate --jq ".[] | select(.ref == \"refs/tags/$TAG\") | .ref")"
  if [[ -n "$ref" ]]; then
    echo "Ya existe la etiqueta $TAG. Revisa su procedencia antes de continuar." >&2
    exit 1
  fi
}

COMMIT="$(commit_aprobado)"
REMOTE="$(gh api "repos/$REPO/git/commits/$COMMIT" --jq .sha)"
[[ "$REMOTE" == "$COMMIT" ]] || { echo "No se confirmó el commit aprobado en GitHub." >&2; exit 1; }
# No hacer público un borrador incorrecto, ni cambiar el pin si falla una comprobación.
# En macOS, mktemp sin plantilla puede elegir el temporal de la sesión aunque el proceso tenga un TMPDIR aislado.
if [[ -n "${TMPDIR:-}" ]]; then
  [[ "$TMPDIR" == /* && -d "$TMPDIR" ]] || { echo "TMPDIR debe ser un directorio absoluto." >&2; exit 1; }
  CHK="$(mktemp -d "${TMPDIR%/}/lazunox-motor.XXXXXXXXXX")"
else
  CHK="$(mktemp -d)"
fi
trap 'rm -rf "$CHK"' EXIT
verificar_entrega() {
  local fase="$1" id="$2" ruta="$CHK/$1"
  mkdir "$ruta" || return 1
  gh release view "$TAG" --repo "$REPO" --json databaseId,isDraft,tagName,targetCommitish,assets > "$CHK/$fase.json" || return 1
  node --input-type=module - "$CHK/$fase.json" "$TAG" "$COMMIT" "$DIR/SHA256SUMS" "$fase" "$id" <<'JS' || return 1
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const [, , file, tag, commit, sums, fase, id] = process.argv
const release = JSON.parse(readFileSync(file, 'utf8'))
assert.equal(release.isDraft, fase === 'borrador')
assert.equal(release.tagName, tag)
assert.equal(release.targetCommitish, commit)
assert(Number.isSafeInteger(release.databaseId) && release.databaseId > 0)
if (id) assert.equal(String(release.databaseId), id)
const names = readFileSync(sums, 'utf8').trimEnd().split('\n').map(line => line.slice(66))
assert.deepEqual(release.assets.map(a => a.name).sort(), [...names, 'SHA256SUMS'].sort())
console.log(release.databaseId)
JS
  gh release download "$TAG" --repo "$REPO" --dir "$ruta" >&2 || return 1
  cmp "$DIR/SHA256SUMS" "$ruta/SHA256SUMS" >&2 || return 1
  (cd "$ruta" && shasum -a 256 -c "$DIR/SHA256SUMS") >&2 || return 1
}

if [[ -z "$ID" ]]; then
  comprobar_etiqueta_libre

  echo "Preparando borrador de $TAG desde $COMMIT..."
  gh release create "$TAG" --repo "$REPO" --draft --target "$COMMIT" --title "Motor de Lazunox ${TAG#v}" \
    --notes "Lazunox Motor (ver LAZUNOX.md). Compilación repetible byte a byte. SHA-256 en SHA256SUMS. El binario de macOS lleva firma ad-hoc (la app lo vuelve a firmar)." \
    "$DIR/lazunox-motor-darwin-arm64.zip" "$DIR/lazunox-motor-windows-x64.zip" "$DIR/lazunox-motor-linux-x64.tar.gz" \
    "$DIR/opencode-linux-x64.tar.gz" "$DIR/SHA256SUMS"

  ID="$(verificar_entrega borrador '')"
  [[ "$(commit_aprobado)" == "$COMMIT" ]] || exit 1
  comprobar_etiqueta_libre
  echo "ID para recuperar si se interrumpe la publicación de $TAG: $ID"
  gh api --method PATCH "repos/$REPO/releases/$ID" -F draft=false -f target_commitish="$COMMIT" --silent
else
  echo "Comprobando entrega pública $ID de $TAG en modo de solo lectura remota..."
fi

comprobar_etiqueta_publicada() {
  local REF
  REF="$(gh api "repos/$REPO/git/ref/tags/$TAG" --jq '.object | select(.type == "commit") | .sha')"
  [[ "$REF" == "$COMMIT" ]] || { echo "La etiqueta publicada no coincide con el commit aprobado. Se conserva el pin anterior." >&2; exit 1; }
}
comprobar_etiqueta_publicada
verificar_entrega publicada "$ID" >/dev/null
comprobar_etiqueta_publicada
cp "$DIR/release.json" "$CHK/publicada/release.json"
node --input-type=module - "$TAG" "$CHK/publicada" "$SHA" "$COMMIT" <<'JS'
import { instalarPublicado } from './scripts/fork-motor/instalar-publicado.mjs'
const [, , tag, dir, sha256, commit] = process.argv
await instalarPublicado({ tag, dir, sha256, commit })
JS
echo "Listo. Revisa: git diff resources/opencode-bin/pin.json"

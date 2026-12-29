#!/bin/bash
# Solo para quien publica. La aprobación identifica tanto el código como los archivos.
# Uso: scripts/fork-motor/publicar-motor.sh <etiqueta> <carpeta-armada> <huella aprobada de release.json>
set -euo pipefail
cd "$(dirname "$0")/../.."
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
comprobar_etiqueta_libre

echo "Preparando borrador de $TAG desde $COMMIT..."
gh release create "$TAG" --repo "$REPO" --draft --target "$COMMIT" --title "Motor de Lazunox ${TAG#v}" \
  --notes "Lazunox Motor (ver LAZUNOX.md). Compilación repetible byte a byte. SHA-256 en SHA256SUMS. El binario de macOS lleva firma ad-hoc (la app lo vuelve a firmar)." \
  "$DIR/lazunox-motor-darwin-arm64.zip" "$DIR/lazunox-motor-windows-x64.zip" "$DIR/lazunox-motor-linux-x64.tar.gz" \
  "$DIR/opencode-linux-x64.tar.gz" "$DIR/SHA256SUMS"

# No hacer público un borrador incorrecto, ni cambiar el pin si falla una comprobación.
CHK="$(mktemp -d)"
trap 'rm -rf "$CHK"' EXIT
gh release view "$TAG" --repo "$REPO" --json databaseId,isDraft,tagName,targetCommitish,assets > "$CHK/draft.json"
ID="$(node --input-type=module - "$CHK/draft.json" "$TAG" "$COMMIT" "$DIR/SHA256SUMS" <<'JS'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const [, , file, tag, commit, sums] = process.argv
const draft = JSON.parse(readFileSync(file, 'utf8'))
assert.equal(draft.isDraft, true)
assert.equal(draft.tagName, tag)
assert.equal(draft.targetCommitish, commit)
assert(Number.isSafeInteger(draft.databaseId) && draft.databaseId > 0)
const names = readFileSync(sums, 'utf8').trimEnd().split('\n').map(line => line.slice(66))
assert.deepEqual(draft.assets.map(a => a.name).sort(), [...names, 'SHA256SUMS'].sort())
console.log(draft.databaseId)
JS
)"
gh release download "$TAG" --repo "$REPO" --dir "$CHK"
cmp "$DIR/SHA256SUMS" "$CHK/SHA256SUMS"
(cd "$CHK" && shasum -a 256 -c "$DIR/SHA256SUMS")
[[ "$(commit_aprobado)" == "$COMMIT" ]] || exit 1
comprobar_etiqueta_libre
gh api --method PATCH "repos/$REPO/releases/$ID" -F draft=false -f target_commitish="$COMMIT" --silent
REF="$(gh api "repos/$REPO/git/ref/tags/$TAG" --jq '.object | select(.type == "commit") | .sha')"
[[ "$REF" == "$COMMIT" ]] || { echo "La etiqueta publicada no coincide con el commit aprobado. Se conserva el pin anterior." >&2; exit 1; }

echo "Apuntando pin.json a $TAG..."
node --input-type=module - "$TAG" "$DIR" "$SHA" <<'JS'
import { writeFileSync } from 'node:fs'
import { verifyMotor } from './scripts/fork-motor/verificar-motor.mjs'
import { PIN_PATH } from './scripts/fetch-opencode.mjs'
const [, , tag, dir, sha256] = process.argv
const pin = await verifyMotor({ tag, dir, sha256 })
writeFileSync(PIN_PATH, JSON.stringify(pin, null, 2) + '\n')
console.log('pin.json actualizado:', Object.keys(pin.assets).join(', '))
JS
rm -f resources/opencode-bin/bin/opencode resources/opencode-bin/bin/opencode.exe
node scripts/fetch-opencode.mjs
echo
echo "Listo. Revisa: git diff resources/opencode-bin/pin.json"

#!/bin/bash
# Publica en GitHub la release del motor propio armada con armar-release.sh y deja resources/opencode-bin/pin.json apuntando a ella
# (con tamaño y SHA-256 ya verificados contra lo publicado). Lo corre una persona: crea una release PÚBLICA en onyxcode-cl/lazunox-motor.
# Uso: scripts/fork-motor/publicar-motor.sh <etiqueta> <carpeta-armada> <huella aprobada de release.json>
set -euo pipefail
cd "$(dirname "$0")/../.."
TAG="${1:?falta la etiqueta}"
DIR="${2:?falta la carpeta armada con armar-release.sh}"
SHA="${3:?falta la huella aprobada de release.json}"
REPO="onyxcode-cl/lazunox-motor"
DIR="$(cd -- "$DIR" && pwd -P)"
node scripts/fork-motor/verificar-motor.mjs "$TAG" "$DIR" "$SHA"

echo "Subiendo la release ${TAG} a ${REPO}..."
gh release create "$TAG" --repo "$REPO" --target main --title "Motor de Lazunox ${TAG#v}" \
  --notes "Lazunox Motor (ver LAZUNOX.md). Compilación repetible byte a byte. SHA-256 en SHA256SUMS. El binario de macOS lleva firma ad-hoc (la app lo vuelve a firmar)." \
  "$DIR/lazunox-motor-darwin-arm64.zip" "$DIR/lazunox-motor-windows-x64.zip" "$DIR/lazunox-motor-linux-x64.tar.gz" \
  "$DIR/opencode-linux-x64.tar.gz" "$DIR/SHA256SUMS"

echo "Comprobando lo publicado contra las huellas locales..."
CHK="$(mktemp -d)"
trap 'rm -rf "$CHK"' EXIT
gh release download "$TAG" --repo "$REPO" --dir "$CHK" >/dev/null
cmp "$DIR/SHA256SUMS" "$CHK/SHA256SUMS"
(cd "$CHK" && shasum -a 256 -c "$DIR/SHA256SUMS")

echo "Apuntando pin.json a ${TAG}..."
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

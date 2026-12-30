#!/bin/bash
# Devuelve la versión indicada a borrador en GitHub. --with-site restaura también la web.
set -euo pipefail
WITH_SITE=0
if [ "${1:-}" = --with-site ]; then WITH_SITE=1; shift; fi
version='^[0-9]+\.[0-9]+\.[0-9]+$'
if [ "$#" -ne 2 ] || ! [[ "$1" =~ $version && "$2" =~ $version && "$1" != "$2" ]]; then
  echo "Uso: scripts/retirar-release.sh [--with-site] VERSION_MALA VERSION_BUENA" >&2
  exit 2
fi
MALA="$1"
BUENA="$2"
cd "$(dirname "$0")/.."
REPO="onyxcode-cl/onyxcode-desktop"
if [ "$WITH_SITE" -eq 1 ] && ! [[ "${VPS_HOST:-}" =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]*(@[a-zA-Z0-9][a-zA-Z0-9.-]*)?$ ]]; then
  echo "Define VPS_HOST con un alias SSH o usuario@host para el sitio de descargas." >&2
  exit 2
fi
if [ "$WITH_SITE" -eq 1 ]; then
  # Una copia limpia puede apuntar a una versión anterior a ambas. Preparar los dos enlaces y el comando de cada sistema.
  WEB="$(mktemp -d)"
  trap 'rm -rf "$WEB"' EXIT
  if ! awk -v v="$BUENA" '
    {
      mac += gsub(/Lazunox-[0-9]+[.][0-9]+[.][0-9]+-arm64[.]dmg/, "Lazunox-" v "-arm64.dmg")
      win += gsub(/Lazunox-Setup-[0-9]+[.][0-9]+[.][0-9]+-x64[.]exe/, "Lazunox-Setup-" v "-x64.exe")
      print
    }
    END { if (mac != 3 || win != 3) exit 1 }
  ' site/lazunox/index.html > "$WEB/index.html"; then
    echo "No se pudieron preparar las seis referencias de descarga. Revisa site/lazunox/index.html." >&2
    exit 1
  fi
  chmod 644 "$WEB/index.html"
fi
anterior="$(gh release view "v$BUENA" --repo "$REPO" --json tagName,isDraft,isPrerelease,assets \
  --jq 'select(.isDraft == false and .isPrerelease == false)
    | (.tagName | ltrimstr("v")) as $v
    | [.assets[] | select(.state == "uploaded" and .size > 0 and (.digest | test("^sha256:[a-f0-9]{64}$"))) | .name] as $names
    | select((["lazunox-\($v)-arm64.dmg", "Lazunox-\($v)-arm64.zip", "Lazunox-\($v)-win32-x64.zip", "Lazunox-Setup-\($v)-x64.exe",
              "SHA256SUMS", "update.json", "update.json.sig", "update-win32-x64.json", "update-win32-x64.json.sig"] - $names) == [])
    | .tagName')"
if [ "$anterior" != "v$BUENA" ]; then
  echo "No se confirmó la versión estable de respaldo. Se conserva v$MALA." >&2
  exit 1
fi
gh release edit "v$MALA" --repo "$REPO" --draft=true >/dev/null
echo "v$MALA pasada a borrador"
if [ "$WITH_SITE" -eq 0 ]; then
  echo "Solo GitHub. Comprueba que v$BUENA figure como Latest y avisa a quienes instalaron v$MALA."
  exit 0
fi
export VPS_HOST
site/publicar-descargas.sh "$BUENA"
scp -q -i ~/.ssh/lazunox_deploy_ed25519 -o IdentitiesOnly=yes -o BatchMode=yes "$WEB/index.html" "$VPS_HOST:/opt/lazunox-site/html/lazunox/"
echo "index.html con $BUENA subido"
echo "Ahora: purgar Cloudflare (descargas, latest.json, SHA256SUMS, index) y revisar que $BUENA sea «Latest» en GitHub."

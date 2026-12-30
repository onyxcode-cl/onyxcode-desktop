#!/bin/bash
# Contenedor oven/bun:1.3.14. /w/src es el repositorio, MOTOR_COMMIT la revisión solicitada.
# El recibo se escribe al final. Cada ejecución usa un lote nuevo y una ruta de fuentes reproducible.
set -euo pipefail
# El script del motor interpreta incluso "0" como publicación. Este proceso solo construye.
unset OPENCODE_RELEASE
fallar() { printf '%s\n' "$*" >&2; exit 1; }
[[ ${MOTOR_COMMIT:-} =~ ^[0-9a-f]{40}$ ]] || fallar 'Indica el SHA completo en MOTOR_COMMIT.'
(( $# )) || fallar 'Faltan plataformas.'
plataformas=' '
for t in "$@"; do
  case "$t" in darwin-arm64|darwin-x64|win32-x64|win32-arm64|linux-arm64|linux-x64) ;; *) fallar "Plataforma no válida: $t" ;; esac
  [[ $plataformas != *" $t "* ]] || fallar "Plataforma repetida: $t"
  plataformas+="$t "
done

# mkdir reserva la ruta compartida. Nunca borrar un árbol previo si otro proceso lo está usando.
src=/w/fuentes-build
mkdir "$src" || fallar 'Directorio de compilación ocupado.'
lote=''
limpiar() {
  rm -rf -- "$src"
  if [[ -n $lote && ! -e $lote/DONE-TARGETS ]]; then rm -rf -- "$lote"; fi
}
trap limpiar EXIT
trap 'exit 1' INT HUP TERM
apt-get update -qq
apt-get install -y -qq git unzip curl ca-certificates zip python3 build-essential
[[ $(bun --version) == 1.3.14 ]] || fallar 'Se requiere Bun 1.3.14.'
[[ $(git -C /w/src rev-parse --verify HEAD) == "$MOTOR_COMMIT" ]] || fallar 'La revisión de origen no coincide.'
git -C /w/src archive --format=tar "$MOTOR_COMMIT" | tar -xf - -C "$src"
# El fork no incluye la lista interna que lee packages/script al arrancar.
mkdir -p "$src/.github"
if [[ ! -e $src/.github/TEAM_MEMBERS ]]; then : > "$src/.github/TEAM_MEMBERS"; fi
cp /w/models.json "$src/models.json"
cd "$src"
sha256sum bun.lock models.json > .insumos
export MODELS_DEV_API_JSON="$src/models.json" OPENCODE_VERSION=1.19.0 OPENCODE_CHANNEL=latest HUSKY=0
bun install --frozen-lockfile --os='*' --cpu='*'
lote=$(mktemp -d /w/lote-XXXXXXXXXXXX)
recibo=$lote/recibo.tmp
printf 'LZX1 %s %s\n' "${lote##*/}" "$MOTOR_COMMIT" > "$recibo"
cat .insumos >> "$recibo"
cd packages/opencode
filtro='item.os !== process.platform || item.arch !== process.arch'
[[ $(grep -Fc "$filtro" script/build.ts) == 1 ]] || fallar 'Cambió el filtro de plataformas del compilador.'
for t in "$@"; do
  os=${t%%-*}
  arch=${t#*-}
  sed "s/item[.]os !== process[.]platform || item[.]arch !== process[.]arch/item.os !== \"$os\" || item.arch !== \"$arch\"/" script/build.ts > script/build-t.ts
  grep -Fq "item.os !== \"$os\" || item.arch !== \"$arch\"" script/build-t.ts || fallar 'No se aplicó el filtro.'
  bin="dist/opencode-$t/bin/opencode"
  if [[ $os == win32 ]]; then bin="dist/opencode-windows-$arch/bin/opencode.exe"; fi
  for n in 1 2; do
    rm -rf -- dist
    printf 'Compilando %s (%s/2)\n' "$t" "$n"
    log="/w/bt-$t-$n.log"
    bun --no-env-file --no-install run script/build-t.ts --single --skip-install --skip-embed-web-ui > "$log" 2>&1 || fallar "Falló la compilación de $t ($n). Consulta $log."
    [[ -s $bin && -f $bin && ! -L $bin ]] || fallar "Falta el ejecutable de $t ($n)."
    cp "$bin" "$lote/out-$t-$n"
    (cd "$src" && sha256sum -c .insumos)
  done
  cmp -s "$lote/out-$t-1" "$lote/out-$t-2" || fallar "Los ejecutables de $t difieren."
  # --version por sí solo no revela la ausencia de un módulo opcional de otra plataforma.
  # El par ya se comparó byte a byte. Leer uno sin ejecutar el binario cruzado.
  python3 -IBS - "$src" "$t" "$lote/out-$t-1" <<'NATIVOS'
import mmap, os, sys
from pathlib import Path

root, target, exe = sys.argv[1:]
system = target.split('-')[0]
ext = {'linux': 'so', 'darwin': 'dylib', 'win32': 'dll'}[system]
prefix = '' if system == 'win32' else 'lib'
required = [
    ('@opentui/core-' + target, prefix + 'opentui.' + ext),
    ('@ff-labs/fff-bin-' + target + ('-gnu' if system == 'linux' else ''), prefix + 'fff_c.' + ext),
    ('@parcel/watcher-' + target + ('-glibc' if system == 'linux' else ''), 'watcher.node'),
]
modules = Path(root) / 'node_modules'
with open(exe, 'rb') as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as b:
    version = '--user-agent=opencode/' + os.environ['OPENCODE_VERSION'] + ' --use-system-ca'
    if b.find(version.encode()) < 0:
        raise SystemExit('Versión del motor incorrecta en ' + target)
    for package, name in required:
        # Bun admite instalaciones planas y aisladas. Evitar escoger otra versión por orden.
        direct = modules / package / name
        pattern = package.replace('/', '+') + '@*/node_modules/' + package + '/' + name
        candidates = [direct] if direct.is_file() else list((modules / '.bun').glob(pattern))
        if len(candidates) != 1 or not candidates[0].is_file():
            raise SystemExit('Dependencia nativa ausente o ambigua: ' + package)
        data = candidates[0].read_bytes()
        if not data or b.find(data) < 0:
            raise SystemExit('El motor no incluye ' + package + '/' + name)
        print('Verificado:', package, name)
NATIVOS
  (cd "$lote" && sha256sum "out-$t-1" "out-$t-2") >> "$recibo"
done
mv "$recibo" "$lote/DONE-TARGETS"
printf 'MOTOR_LOTE=%s\n' "${lote##*/}"

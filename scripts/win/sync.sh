#!/bin/sh
# Sincroniza el árbol de pruebas con el controlador de lote identificado por su huella.
# Uso: [STEPS=ci,typecheck,unit,build] [MAXSEC=3600] scripts/win/sync.sh
# Con LAZUNOX_RELEASE_HEAD se envía únicamente el commit indicado para ci,package.
set -u
umask 077
fail() { echo "sync.sh: $*" >&2; exit 2; }
[ "${ONYX_WIN_ROOT:-C:/onyx}" = 'C:/onyx' ] || fail 'Solo se admite ONYX_WIN_ROOT=C:/onyx.'
HOST="${ONYX_WIN_HOST:-${WIN_HOST:-win-onyx}}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)" || exit 2
cd "$ROOT" || exit 2
BR="$(git branch --show-current)" || exit 2
BR="$(printf '%s' "$BR" | tr '/' '-')"
case "$BR" in ''|.|..|*[!a-zA-Z0-9_.-]*) fail 'Nombre de rama ausente o incompatible con Windows.' ;; esac
STEPS="${STEPS:-ci,typecheck,unit,build,e2e}"
MAXSEC="${MAXSEC:-3600}"
HEAD_RELEASE="${LAZUNOX_RELEASE_HEAD:-}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/lazunox-sync.XXXXXXXX")" || exit 2
TMP="$WORK/lazunox.tgz"
trap 'rm -f "$TMP" "$WORK/raw" "$WORK/list"; rmdir "$WORK"' EXIT
SSHO="-o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=30 -o ServerAliveCountMax=20"
BATCH="$(perl -e 'open(my $f, "<", "/dev/urandom") or die; read($f, my $v, 16)==16 or die; print unpack("H*", $v)')" || exit 2
EXTRA=''
if [ -n "$HEAD_RELEASE" ]; then
  [ "$BR" = main ] && [ "$STEPS" = ci,package ] && [ -z "${SPEC:-}" ] || fail 'La entrega exige main y ci,package sin filtros.'
  printf '%s' "$HEAD_RELEASE" | grep -Eq '^[0-9a-f]{40}$' && [ "$(git rev-parse --verify HEAD)" = "$HEAD_RELEASE" ] || fail 'Cambió el commit de la entrega.'
  VERSION="$(node -p 'require("./package.json").version')" || exit 2
  printf '%s' "$VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || fail 'Versión de entrega inválida.'
  STATE="dist/release-state/$VERSION"
  for dir in dist dist/release-state "$STATE"; do
    [ ! -L "$dir" ] && { [ -d "$dir" ] || mkdir "$dir"; } || fail 'Directorio de estado inválido.'
  done
  PROOF="$STATE/win-lote.txt"
  [ ! -L "$PROOF" ] && rm -f "$PROOF" || fail 'No pude invalidar el recibo previo.'
  git archive --format=tar.gz "$HEAD_RELEASE" > "$TMP" || fail 'No se pudo archivar el commit.'
  EXTRA=" -ReleaseHead $HEAD_RELEASE -ReleaseVersion $VERSION"
else
  # La validación habitual incluye cambios de trabajo y fixtures ignorados de e2e.
  git ls-files -co --exclude-standard -z > "$WORK/raw" || exit 2
  git ls-files -o -i --exclude-standard -z -- e2e/fixtures >> "$WORK/raw" || exit 2
  perl -0ne 'chomp; next if m{^resources/(opencode|ripgrep)-bin/bin/}; print "$_\0" if -e $_ || -l $_' \
    < "$WORK/raw" > "$WORK/list" || exit 2
  COPYFILE_DISABLE=1 tar -czf "$TMP" --null -T "$WORK/list" || exit 2
fi
[ -s "$TMP" ] || fail 'Archivo de sincronización vacío.'
SUM="$(shasum -a 256 < "$TMP")" || exit 2
SUM="${SUM%% *}"
printf '%s' "$SUM" | grep -Eq '^[0-9a-f]{64}$' || fail 'Huella del lote inválida.'

perl -e 'alarm shift; exec @ARGV; die' 60 ssh $SSHO "$HOST" 'powershell -NoProfile -Command "New-Item -ItemType Directory -Force C:\onyx\inbox,C:\onyx\logs | Out-Null"' </dev/null || exit 2
RUNNER_SUM="$(shasum -a 256 < scripts/win/run.ps1)" || exit 2
RUNNER_SUM="${RUNNER_SUM%% *}"
printf '%s' "$RUNNER_SUM" | grep -Eq '^[0-9a-f]{64}$' || fail 'Huella del controlador inválida.'
RUNNER="C:\onyx\inbox\lzx-$RUNNER_SUM-run.ps1"
perl -e 'alarm shift; exec @ARGV; die' 60 ssh $SSHO "$HOST" \
  "powershell -NoProfile -NonInteractive -Command \"if ((Get-FileHash -LiteralPath '$RUNNER' -Algorithm SHA256 -ErrorAction Stop).Hash -ine '$RUNNER_SUM') { exit 2 }\"" </dev/null ||
  fail "Falta la copia verificada de scripts/win/run.ps1 en $RUNNER. No se envió el lote."
perl -e 'alarm shift; exec @ARGV; die' 300 scp $SSHO -q "$TMP" "$HOST:C:/onyx/inbox/lazunox.tgz" </dev/null || exit 2
perl -e 'alarm shift; exec @ARGV; die' "$MAXSEC" ssh $SSHO "$HOST" \
  "powershell -NoProfile -ExecutionPolicy RemoteSigned -File $RUNNER -Branch $BR -Steps $STEPS -BatchId $BATCH -ArchiveSha256 $SUM$EXTRA${SPEC:+ -Spec $SPEC}" </dev/null
RC_SSH=$?
if [ "$RC_SSH" -ne 0 ]; then
  echo "sync.sh: SSH o run.ps1 terminó con $RC_SSH. No se reutiliza el resumen anterior." >&2
  exit "$RC_SSH"
fi

SUMMARY="$(perl -e 'alarm shift; exec @ARGV; die' 60 ssh $SSHO "$HOST" "powershell -NoProfile -Command \"Get-Content -ErrorAction Stop C:\\onyx\\logs\\$BR\\summary.txt\"" </dev/null)" || fail 'No se pudo consultar el lote.'
printf '%s\n' "$SUMMARY"
# La rama comparte un resumen en el PC. Exigimos exactamente un cierre del lote recién enviado.
RESULT="$(printf '%s\n' "$SUMMARY" | awk -v id="$BATCH" -v sum="$SUM" -v head="$HEAD_RELEASE" '
  { sub(/\r$/, ""); last=$0 }
  /^BATCH=/ { batches++; if ($0!="BATCH=" id " SHA256=" sum) bad=1 }
  /^EXIT=/ { exits++; if ($0!="EXIT=0") bad=1 }
  /^package: PASS / { packages++ }
  /^RECEIPT=/ {
    receipts++
    if (NF!=4 || $1!="RECEIPT=" id || $2!=head || length($3)!=64 || length($4)!=64 ||
        $3!~/^[0-9a-f]+$/ || $4!~/^[0-9a-f]+$/) bad=1
    proof=$2 " " $3 " " $4
  }
  END {
    if (bad || batches!=1 || exits!=1 || last!="EXIT=0") exit 1
    if (head!="") { if (packages!=1 || receipts!=1) exit 1; print proof }
    else if (receipts) exit 1
  }')" || fail 'Resumen incompleto, fallido o de otro lote. Comprueba la copia de run.ps1 en el PC.'
if [ -n "$HEAD_RELEASE" ]; then
  [ "$(git rev-parse --verify HEAD)" = "$HEAD_RELEASE" ] || fail 'Cambió el commit durante el empaquetado.'
  (set -C; printf '%s\n' "$RESULT" > "$PROOF") || fail 'No se pudo guardar el recibo del lote.'
fi

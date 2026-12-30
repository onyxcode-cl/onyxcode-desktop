#!/bin/bash
# Uso: scripts/fork-motor/armar-release.sh v1.19.0-lazunox.42 <carpeta-nueva>
# LOCAL_BIN_DIR contiene out-<plataforma>-1 y out-<plataforma>-2. Un lote del VPS requiere MOTOR_LOTE, MOTOR_COMMIT y, por SSH, MOTOR_SSH.
# Se comparan las dos compilaciones antes de firmar ad hoc la copia de Mac. No publica nada.
set -euo pipefail
umask 077
export COPYFILE_DISABLE=1
exec /usr/bin/python3 -IBS "$(dirname "$0")/armar_release.py" "$@"

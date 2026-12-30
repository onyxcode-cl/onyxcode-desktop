# Mantenimiento mensual del motor propio

El motor de Lazunox es una copia de OpenCode 1.19.0 (`onyxcode-cl/lazunox-motor`) que **no sigue** a OpenCode: lo que ellos corrijan se porta a mano.
Este documento es la rutina. Marco general: `docs/PLAN-MOTOR-PROPIO.md` (paso 5). Presupuesto: ~2-4 días al mes; si pasa de ~1 semana, reevaluar (volver a seguir a 2.x: `docs/SPIKE-OPENCODE-2.md`).

## 1. Revisión mensual (primer lunes de cada mes; 1-2 horas)

1. **Avisos de seguridad de lo que lleva dentro el binario** (se compila con Bun y arrastra dependencias): Bun (<https://github.com/oven-sh/bun/security/advisories> y notas de versión), `hono`, `effect`, `@modelcontextprotocol/sdk`, `@ai-sdk/*`, `web-tree-sitter`, `drizzle`. Comando de apoyo en el fork: `bun audit` dentro de `packages/opencode` (en el servidor, imagen `oven/bun`).
2. **OpenCode (upstream)**: avisos de seguridad de `anomalyco/opencode` (pestaña Security) y publicaciones 1.19.x / 2.x. Solo interesa lo que arregle una vulnerabilidad o un proveedor/modelo que Lazunox use. Las funciones nuevas NO se siguen.
3. **Proveedores**: ¿algún proveedor que usa la gente cambió su API (Anthropic, OpenAI, Google, OpenRouter, DeepSeek, OpenCode Go)? Se nota por errores en la app; probar un mensaje corto con cada uno.
4. **Resultado**: anotar en `LAZUNOX.md` del fork una línea con la fecha, qué se revisó y qué se portó (o «sin novedades»).

## 2. Cómo portar un arreglo de upstream

1. En el fork: `git fetch https://github.com/anomalyco/opencode.git <rama-o-etiqueta>` y localizar el commit del arreglo.
2. `git cherry-pick -x <commit>` sobre `main` del fork (el `-x` deja escrito de dónde viene). Si hay conflicto, resolverlo a mano; lo que no se entienda no se porta.
3. Probar en el servidor (no en el Mac): sincronizar a `/opt/lzx-fork/src` y correr `/opt/lzx-test.sh /opt/lzx-fork/src "<pruebas>"` (tipos + `bun test`).
4. Añadir una prueba que falle sin el arreglo, cuando se pueda.
5. Seguir el ciclo de la sección 3.

## 3. Ciclo de una versión nueva del motor (probado el 2026-10-23)

1. En el servidor, prepara el repositorio Git en `/opt/lzx-fork/src`, el catálogo `models.json` y una copia actual de `scripts/fork-motor/build-targets-vps.sh` como `targets.sh` en `/opt/lzx-fork`. Fija `MOTOR_COMMIT` al SHA completo esperado por el responsable de la entrega. El HEAD debe coincidir. Solo se usa el contenido versionado. Ejecuta en el contenedor las dos pasadas por plataforma.

   ```sh
   docker run --rm -e MOTOR_COMMIT -v /opt/lzx-fork:/w oven/bun:1.3.14 bash /w/targets.sh darwin-arm64 win32-x64 linux-x64
   ```

   El preparador comprueba la versión del motor y el contenido de las bibliotecas de terminal, búsqueda y vigilancia de archivos de cada par. Si falta una, comprueba que la instalación congelada incluye las dependencias opcionales del destino. Un arranque con `--version` puede funcionar incluso sin el módulo de vigilancia.

   Para contrastar huellas de dos compilaciones conserva también la ruta del árbol de compilación. Bun puede incluirla en los ejecutables. Si las huellas difieren, investiga la causa y revisa de nuevo el manifiesto antes de cambiar cualquier referencia.

   Conserva el identificador que imprime la ejecución correcta en `MOTOR_LOTE`. Si falla, revisa los registros y vuelve a compilar. Nunca se selecciona automáticamente el último directorio. El recibo `DONE-TARGETS` queda dentro de cada lote completo. Si se interrumpe el contenedor y queda ocupada la carpeta de trabajo, comprueba que ningún proceso la usa antes de apartarla.

2. En Mac, con Python 3 y herramientas de desarrollo, exporta el mismo `MOTOR_COMMIT`, el identificador `MOTOR_LOTE` del paso 1 y el alias de conexión `MOTOR_SSH` de tu configuración local. Para un lote ya descargado, conserva su nombre y recibo e indica la carpeta en `LOCAL_BIN_DIR` en lugar del alias. Ejecuta `scripts/fork-motor/armar-release.sh vX.Y.Z-lazunox.N <carpeta-nueva>`. Se comprueban los pares contra el recibo antes de aplicar la firma ad hoc a la copia de Mac. El directorio de destino debe ser nuevo.

   Existe una segunda vía para compilaciones locales independientes. Usa `LOCAL_BIN_DIR` con los pares `out-<plataforma>-1` y `out-<plataforma>-2` del constructor local y deja `MOTOR_LOTE` sin definir. En esa vía se exige igualdad de bytes entre archivos distintos y se coteja la procedencia con los informes del constructor. Conserva las versiones de Python y zlib junto a las evidencias para reproducir la compresión.

3. La entrega contiene solo los cuatro paquetes, `SHA256SUMS` y `release.json`. Coteja las sumas. Extrae el ZIP de Mac a una carpeta de ensayo vacía y comprueba el ejecutable que se distribuirá con `node scripts/engine-probe/run.mjs <ensayo>/opencode` y `node scripts/check-opencode.mjs --bin <ensayo>/opencode`. Todas las comprobaciones deben pasar.
4. Coteja el origen por una de estas vías. En equipo, una segunda persona contrasta el SHA-256 de `release.json` recibido por una vía independiente y verifica que las dos compilaciones reproducibles proceden del mismo commit limpio. En un proyecto con un único mantenedor, puede usarse el [cotejo reproducible local](#cotejo-reproducible-local). Los dos métodos tienen garantías distintas. La autorización de publicación es una decisión aparte del responsable. Solo con esa autorización registra en `scripts/fork-motor/motor-aprobado.json` los tres campos verificados `tag`, `releaseSha256` y `commit` (40 caracteres hexadecimales en minúsculas). Varios ensayos locales usaron la misma etiqueta. El commit identifica las fuentes y el manifiesto identifica los binarios.
5. En el equipo y la cuenta que compilaron el motor, ejecutar `node scripts/fork-motor/verificar-motor.mjs vX.Y.Z-lazunox.N <carpeta> <huella aprobada>`. Comprueba localmente el manifiesto, los cuatro archivos, las sumas y la ausencia de rutas personales de esa cuenta. El commit debe estar disponible en GitHub antes de publicar.
   - Con autorización de publicación, **una persona** ejecuta `scripts/fork-motor/publicar-motor.sh vX.Y.Z-lazunox.N <carpeta-armada> <huella aprobada>` con GitHub CLI autenticada en `github.com`. El guion comprueba la aprobación, el commit, la etiqueta libre y la ausencia de otras entregas con esa etiqueta, incluidos los borradores. Si encuentra una, se detiene sin crear otra.
   - Guarda el ID numérico que devuelve GitHub al crear el borrador. El guion sube los cuatro paquetes y `SHA256SUMS` a ese ID. Descarga cada adjunto por su propio ID y verifica tamaño y huella. Antes de publicar repite el cotejo de la aprobación, la etiqueta libre, la unicidad y los metadatos del borrador. No edites el borrador en paralelo. Al publicarlo comprueba la respuesta, vuelve a leer la entrega por ID y repite la descarga verificada. Antes de cambiar el pin comprueba los adjuntos otra vez, la etiqueta publicada, el commit exacto y la versión del ejecutable local. `release.json` queda en el equipo.
   - Si se corta la conexión, comprueba si el ID corresponde a un borrador o a una publicación. Para un borrador, revisa manualmente su estado antes de continuar. Si ya está publicado, usa `scripts/fork-motor/publicar-motor.sh --recuperar <ID> vX.Y.Z-lazunox.N <carpeta> <huella aprobada>` con los mismos datos. El modo de recuperación solo lee en GitHub. Verifica de nuevo el origen y los archivos y completa la instalación local.
   - Ejecuta un solo publicador a la vez. Si hay un error al reemplazar archivos se restaura la copia anterior. Si se interrumpe el proceso por un apagón o falla la restauración, revisa los respaldos en `resources/opencode-bin/.adoptar-*` y comprueba la instalación antes de empaquetar.
6. Actualizar `src/main/tasks/backends/wsl-real-pin.test.ts` (huella y tamaño de Linux), el staging de WSL (`npm run stage:wsl-bundle`; en el PC Windows copiar el `.tar.gz` a `C:\onyx\staging` y `C:\onyx\wt\resources\wsl-images` y borrar `C:\onyx\wt\resources\opencode-bin\bin`), subir la versión de la app y su `CHANGELOG.md`.
7. Comprobar `node scripts/verificar-pin-motor.mjs --distribucion`. En Lazunox 2 reconstruye la huella desde `pin.json` y exige que sea la aprobada.
8. Antes de regenerar el SDK, revisa la [compatibilidad de `prompt_async` del motor .42](COMPATIBILIDAD-MOTOR-42.md) y comprueba que los errores que recibe la app estén declarados en la operación.
9. Flujo normal de publicación de la app: `scripts/release.sh prepare|mac|win|draft|publish X.Y.Z` (`docs/RELEASE.md`), probando ANTES de publicar.

### Cotejo reproducible local

Para un único mantenedor, toma el commit y la huella esperada del registro de origen conservado antes del cotejo. Conserva los dos informes de compilación, sus recibos y las salidas de la segunda ronda. En el equipo de compilación ejecuta desde la raíz del escritorio la siguiente orden de solo lectura.

```sh
/usr/bin/python3 -IBS scripts/fork-motor/cotejar_reproduccion.py \
  --repo "$REPO_MOTOR" --commit "$MOTOR_COMMIT" --sha256 "$HUELLA_ORIGEN" \
  --lote "$CARPETA_ARMADA" --primera "$RONDA_1" --segunda "$RONDA_2"
```

- El repositorio del motor debe estar en el commit indicado. Se leen directamente los objetos Git para reconstruir el inventario. Cada ronda aporta `resultado.json` y `DONE-TARGETS` de un lote distinto. Los informes incluyen commit, árbol, inventario, huellas de fuentes, insumos, constructor y adaptación, identificador del lote, pares y huellas de los seis archivos.
- El ZIP `pares.zip` de la segunda ronda contiene dos ejecutables por plataforma con los nombres `out-<plataforma>-1` y `out-<plataforma>-2`, tal como se empaquetaron. Si el binario Mac recibió firma ad hoc, conserva los pares con esa misma firma. Se comparan los seis ejecutables con el contenido de los paquetes sin ejecutarlos. La primera ronda se contrasta mediante sus registros.
- El informe comprueba el catálogo declarado y la igualdad entre las huellas de insumos de ambos informes. Verifica directamente el archivo de bloqueo de dependencias y el constructor. Conserva también el cotejo de los insumos originales. Si cambian las fuentes, un recibo o un paquete, investiga la diferencia y repite el cotejo antes de usar el resultado.
- Dos rondas en el mismo equipo no aportan independencia frente a un fallo común. La propuesta queda dentro de `propuesta`. El informe completo con `revisionHumana: false` y `publicacionAutorizada: false` es evidencia técnica. Se conserva fuera de la carpeta de paquetes y del repositorio. La orden no escribe la aprobación, no instala el pin y no contacta con GitHub.
- Antes de registrar la decisión del paso 4, repite el cotejo y exige el mismo resultado. El publicador compara los adjuntos de GitHub por ID y solo adopta el pin tras verificar la publicación. Hasta entonces, `npm run verify:release` rechaza el motor antiguo y las candidatas locales.

### Ensayar la integración antes de publicar

Después del paso 3, prepara una copia desechable de la app por plataforma, sin `.git` y con las dependencias de ese sistema. Usa carpetas propias para `resources`, `node_modules`, `out` y `dist`. Conserva al compilar la huella SHA-256 de `release.json` y compárala en destino, especialmente si trasladas el motor a otro equipo.

Desde la raíz de la copia en **macOS arm64** ejecuta los dos comandos en orden.

```sh
node scripts/fork-motor/preparar-candidata.mjs --project . --from /ruta/motor --sha256 HUELLA_DEL_MANIFIESTO
npm run package:mac:local -- --sha256 HUELLA_DEL_MANIFIESTO
```

El segundo comando exige la misma huella que recibiste con el motor. No la copies del pin: así se detecta una copia preparada con otra entrega. Genera únicamente `dist-local/mac-arm64/Lazunox.app` y la firma con la identidad de desarrollo de ese Mac. `npm run package` es la ruta de distribución y rechaza el pin de un ensayo.

En **Windows x64**, empieza con la copia desechable limpia y el pin público intacto. Incluye la imagen base de WSL fijada en la app. El motor Linux se toma del mismo directorio que el de Windows.

Desde la raíz de esa copia, instala las dependencias y descarga Electron: `npm ci` no lo trae y `npm run build` no lo necesita, así que nada lo pide hasta empaquetar. Compila también el ayudante de Control del PC, que `npm run build` no compila. Los tres primeros pasos usan red la primera vez y el ayudante necesita Rust.

```powershell
npm.cmd ci
node node_modules/electron/install.js
node scripts/build-native.mjs --win-helper
npm.cmd run package:win:local -- --from C:\motor --sha256 HUELLA_DEL_MANIFIESTO --rootfs C:\staging\lazunox-rootfs-2026.11.12-x64.tar.gz
```

Si falta `cu-helper.exe` o `node_modules\electron\dist\electron.exe`, está vacío o no es un archivo normal, el último comando se detiene antes de cambiar la copia: corrígelo y repite solo ese comando, en la misma copia. Si hay otra cosa en su lugar, retírala antes. Para Electron, retira la carpeta `node_modules\electron\dist` entera, porque `install.js` no hace nada si cree que ya está instalado. El comando comprueba primero la identidad de la copia con `verify-release.mjs --identidad-candidata`. Este modo solo admite una copia de preparación sin `.git`, sin `dist-local` y sin marca `localCandidate`. Luego verifica el motor, genera únicamente `dist-local\win-unpacked` y comprueba el ejecutable de Windows, el pin y las dos imágenes de WSL dentro de la carpeta. Para ensayar, usa esa carpeta solo si el comando termina correctamente. El instalador de distribución requiere el flujo normal y el pin de una publicación verificada.

Sustituye las rutas y la huella. Si falla la preparación, detente y crea otra copia. El script verifica el manifiesto, los archivos que necesita para la plataforma y la versión del ejecutable sin descargar el motor. El empaquetado puede requerir otras dependencias. El pin de la copia lleva `localCandidate` y `verify:release` lo rechaza. Descarta la copia después de probar y vuelve al árbol de desarrollo para el flujo normal.

## 3 bis. Banco de tareas del motor (`scripts/engine-bench/`, plan maestro 1A)

Mide «el motor mejoró» antes/después con el modelo gratuito: 23 tareas pequeñas y reproducibles (`--lista`; T01-T18 son las originales y T19-T23 las «duras» de la ola 6, paquete 6.1), cada una con su carpeta inicial generada por el script, un pedido natural en español y un verificador determinista (comando o comprobación de archivos, nunca un juez con modelo). Necesita un motor con las banderas de `run` del fork (`--permisos ninguno`, `--max-steps`, `--presupuesto-tokens`, `--informe`, `LAZUNOX.md` del fork).

- **Solo en contenedor del VPS** (nunca el motor real en el Mac; el ejecutor se niega fuera de un contenedor). Comando, con el binario linux-x64 compilado por `targets.sh`:
  `docker run --rm --cpus=4 --memory=8g -e BENCH_EN_CONTENEDOR=1 -v /opt/lzx-b1app:/app -v <binario>:/motor:ro -v <salida>:/out -v /opt/lzx-fork/src/node_modules/typescript:/ts:ro -w /app node:22-bookworm node scripts/engine-bench/run.mjs --motor /motor --repeticiones 3 --typescript /ts --salida /out`
- Cada corrida: carpeta temporal con `git init` y un commit; el motor con `HOME` y `XDG_*` temporales, permisos acotados (`external_directory`, `webfetch`, `websearch` y `question` denegados) y `run --format json --permisos ninguno --max-steps 60 --presupuesto-tokens 400000`, con el pedido por stdin y tope de 15 min. T09 encadena 8 pedidos en la misma sesión (`--session`); T12 levanta un conector MCP propio de 40 herramientas (`mcp-bench.mjs`); T07 necesita `--typescript <carpeta>` (sin ella se omite y no cuenta como fallo).
- Salida: `bench-<fecha>.json` y una tabla (éxito k/n, mediana de tokens enviados `input + cache.read`, tokens de salida, % de caché, pasos, llamadas, minutos, tokens por éxito; agregados: tasa de éxito, mediana de tokens por éxito, p90 de minutos). Cuota gratuita agotada («Free usage limit reached»): reintenta una vez tras esperar y la marca `cuota` (no cuenta como fallo).
- Desde F8-B344, la tabla y `--comparar` separan el éxito sin bloqueos de cuota (`tasa_exito`) de la resolución sobre todos los intentos registrados (`tasa_resolucion`). Esta última incluye los `bloqueos_cuota` en el denominador y excluye tareas omitidas. Con cero intentos vale `null`. Cada repetición guardada es un intento. Las esperas internas y las repeticiones reemplazadas al reanudar quedan fuera. Los JSON antiguos se recalculan en memoria a partir de sus corridas.
- `--comparar antes.json despues.json` imprime el antes/después y aplica el criterio de ola al éxito sin bloqueos de cuota (el éxito total no baja más de 1 tarea y ninguna pasa de estable a 0). Comprueba además que la resolución no empeore antes de decidir una distribución.
- Sin red ni modelo: `--proveedor-falso` (servidor local compatible con OpenAI, determinista, con guiones que resuelven las tareas con las herramientas reales del motor; `--sin-guion T05` deja una sin guion para ver que el banco distingue el fallo). `--autoprueba` comprueba, sin motor, que cada verificador falla en la carpeta inicial y pasa con el guion.
- **Tareas duras T19-T23** (el banco original quedó saturado: 54/54 con `opencode-go/deepseek-v4.1-flash` en lazunox.9 y .11): T19 sesión de 20 pedidos que se refieren a decisiones de los pedidos 2 y 5 (nombre de clase `Bodeguero`, separador `;`; presupuesto propio de 1,5 M de tokens); T20 edición de frases con «», “” y — (el verificador exige el texto final exacto, byte a byte); T21 migración de 5 pasos donde `comprobar.js N` se niega si no quedó comprobado el N-1 (y exige `migracion.log` en orden); T22 pruebas con ~20 000 líneas de salida y un solo fallo (caso 5000 g); T23 un proceso de fondo (lanzado por el propio pedido, `sleep` de 6 s en `sync.js`) cambia `precios.csv` a mitad de la sesión y el modelo debe releer antes de escribir (si el ejecutor cortó el proceso antes de que acabara, el verificador termina la sincronización él mismo, siempre dentro de la carpeta temporal). Cada una trae `preparar`, `verificar` determinista y `guion` para el proveedor falso; `--autoprueba` las cubre.
- **Métricas nuevas**: `tokens_por_paso` (mediana y p90 de lo enviado en cada paso del modelo, `input + cache.read`) por corrida y en el resumen (mediana de las medianas / de los p90).
- **Repeticiones y guardado incremental**: `--repeticiones N` admite cualquier N. `--salida x.json` se reescribe tras cada corrida (parcial). `--guardar-corridas <carpeta>` deja además un JSON por tarea y repetición (`T19-r03.json`, con motor, modelo y fecha) apenas termina cada una; si el archivo ya existe (mismo motor y modelo, y no salió por cuota) esa repetición se salta, así que una tanda larga se reparte en varios días repitiendo el mismo comando. `--comparar` acepta esas carpetas en lugar de un `.json`.
- **Ruido en `--comparar`**: por tarea muestra mediana y rango `[mín–máx]` de tokens enviados y de pasos. Con menos de 5 repeticiones válidas por lado dice «sin veredicto» (no declarar mejoras); con ≥5, «dentro del ruido» si los rangos de tokens se solapan y «fuera del ruido» si no. Una diferencia dentro del ruido no es mejora ni empeoramiento. Avisa también si los dos lados son de días distintos.
- **Procedimiento recomendado para medir un cambio**: (1) el MISMO modelo (ID fijo, anotado) y el MISMO día para los dos motores; (2) ≥5 repeticiones por tarea difícil (T06, T09, T10, T13, T19-T23) y por motor, intercalando motor A y B si se puede; las tareas fáciles con 3; (3) `--guardar-corridas` distinto por motor; (4) `--comparar A B`: solo cuentan las diferencias «fuera del ruido»; el criterio de ola (éxito) sigue igual; (5) anotar fecha, modelo y versión del motor en la línea base (`linea-base/real-<motor>-<fecha>.json`).
- **Correr con OpenCode Go en el Mac (Docker arm64)**: el ejecutor se niega fuera de contenedor, así que se usa Docker/Colima con `--platform linux/arm64` y el motor linux-arm64 (compilado aparte, p. ej. `~/.lzx-bench-tmp/m-arm64/<nombre>/opencode`). Una sola corrida a la vez y con `nice` para no saturar el Mac; no tocar contenedores ajenos ni reiniciar Colima. Plantilla (el `auth.json` de OpenCode Go se monta de solo lectura y el ejecutor lo copia al HOME temporal de cada corrida con modo 0600; nunca se imprime ni se guarda en el resultado):
  `nice docker run --rm --platform linux/arm64 --cpus=2 --memory=3g -e BENCH_EN_CONTENEDOR=1 -v <repo>:/app:ro -v <motor>:/motor:ro -v <salida>:/out -v <typescript>:/ts:ro -v <auth.json>:/auth.json:ro -w /app node:22-bookworm node scripts/engine-bench/run.mjs --motor /motor --repeticiones 5 --typescript /ts --modelo opencode-go/deepseek-v4.1-flash --auth-archivo /auth.json --salida /out/<nombre>.json --guardar-corridas /out/<nombre>-corridas`
  Para el motor con otras variables, `--env K=V` (p. ej. `LAZUNOX_AYUDANTES_MINIMOS=1`). Para la configuración GLOBAL del motor (p. ej. el umbral de compactación, que el proyecto no puede poner), `--config-global '{"compaction":{"umbral":20000}}'` la escribe en el `opencode.json` del HOME temporal. Los scripts usados hasta ahora (`run.sh`, `driver.sh` y `vol.sh` en `~/.lzx-bench-tmp/`) son esa misma orden envuelta; viven fuera del repositorio por llevar rutas y la ubicación del `auth.json`. `--cpus=2 --memory=3g` basta; T19 (20 pedidos) tarda varios minutos por repetición con el modelo real y consume bastante cuota: usar `--reanudar` o `--guardar-corridas` para repartirlo.
- Líneas base guardadas en `scripts/engine-bench/linea-base/` (`--comparar` contra ellas tras cada ola). Los modelos gratuitos cambian: anotar siempre fecha y modelo (el JSON los trae).

## 4. Cosas que ya nos mordieron (no repetir)

- Una herramienta nueva del motor hay que **registrarla también en la lista `builtin`** de `tool/registry.ts`, si no el modelo nunca la recibe (las pruebas unitarias no lo ven; `engine-probe` sí).
- `fetch-opencode --if-missing` compara la huella del pin, no solo la versión.
- Cambiar un valor por defecto de los ajustes de la app exige una migración (el almacén guarda los valores por defecto en disco).
- El smoke de macOS ensucia `dist/mac-arm64/Lazunox.app` con archivos `.pyc`: instalar desde el ZIP firmado.
- Probar una actualización con una carpeta de datos propia confunde al actualizador (la app nueva abre con la carpeta normal).
- El constructor toma una copia fija de `models.json` y comprueba su huella y la de `bun.lock` tras cada compilación. Usa el mismo catálogo para repetir el lote.
- El constructor crea `.github/TEAM_MEMBERS` vacío dentro de la exportación si el fork omite ese archivo requerido. El repositorio de origen queda intacto.
- En Windows, PowerShell 5 escribía la salida en cp850 y los acentos llegaban rotos; se corrige fijando UTF-8 antes del comando (`tool/shell/utf8-windows.ts`). `cmd` sigue sin arreglo (solo se usa si no hay PowerShell ni Git Bash). Comprobación: `PROBE_ONLY=acentos node scripts/engine-probe/run.mjs <motor>` en el PC Windows, con `PROBE_SHELL=<ruta del shell>`.

## 4 bis. Variables del motor que la app podría fijar (Ola 7) y su estado

Estado verificado buscando en `src` y `scripts` de la app (2026-10-27): **ninguna de estas variables se fija todavía**; el motor trae el
comportamiento y su interruptor, pero la app no lo conecta. Antes de conectar una, probarla con el motor real.

| Variable                                              | Qué hace en el motor                                                                                                                                     | Estado en la app                                                                                                                                |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `LAZUNOX_POLICY_FILE`                                 | Ruta absoluta de un JSON con listas `deny` (proveedores, modelos, MCP, herramientas, habilidades, agentes). Ausente = sin política; roto = deniega todo. | Sin conectar. Diseño propuesto en `docs/POLITICA-ORGANIZACION.md`.                                                                              |
| `LAZUNOX_POLITICAS=0`                                 | Interruptor de emergencia de la política (solo lo pone quien lanza el motor).                                                                            | Sin conectar.                                                                                                                                   |
| `LAZUNOX_SANITIZAR_MODELO`, `LAZUNOX_HOOKS_SHA256`    | Ver `LAZUNOX.md` del motor (Ola 7).                                                                                                                      | Sin conectar.                                                                                                                                   |
| `LAZUNOX_PERMISSION_PERSIST` / `_DIR` / `_NO_PERSIST` | Guardar los «siempre» por carpeta.                                                                                                                       | Conectada (`src/shared/permission-persist.ts`). La vista «Ver y quitar los "siempre"» usa las rutas `GET/DELETE /permission/siempre` (F8-B228). |
| `LAZUNOX_USO=0`                                       | Apaga `GET /session/{id}/uso`.                                                                                                                           | La ruta está en el contrato y la política remota (lectura, ámbito de carpetas); ninguna pantalla la usa todavía.                                |

Al subir el pin del motor: regenerar `resources/opencode-bin/api-routes.json` y clasificar cada ruta nueva en `src/main/remote/policy.ts`
(`src/main/remote/policy.test.ts` y `src/test/opencode-contract.test.ts` fallan si falta alguna). Si la app las llama con `fetch` directo,
añadir su forma a `ENGINE_ONLY_DIRECT` en `scripts/opencode-contract-lib.mjs` mientras el SDK fijado no las conozca.

## 5. Criterio de salida

Si en dos meses seguidos la revisión supera ~1 semana de trabajo, o 2.x se estabiliza y trae lo que necesitamos, retomar la migración (`docs/SPIKE-OPENCODE-2.md`).

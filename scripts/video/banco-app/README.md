# Ensayos de video desde la app real

`banco-app.mjs` mide lo mismo que el banco (`../banco/`) pero **como lo usaría una persona**: abre el Electron de Lazunox ya compilado, escribe el pedido en el compositor de Chat, Code u Overdrive, pulsa Enviar, espera sin escribir nada más y recoge la evidencia. A diferencia del banco, la conversación la lleva la **app**: su sistema, su agente, su recordatorio automático de video (`src/renderer/src/lib/video-reminder.ts`), sus tarjetas de permiso y su forma de mostrar el resultado.

## Qué hace exactamente
1. **Motor de la app**: usa el ejecutable de `resources/opencode-bin/bin` y exige que su marca `.pin-sha256` sea la huella de `pin.json` (`node scripts/fetch-opencode.mjs` lo instala), lo copia a `/private/tmp/lazunox-banco-app-*/motor/` y anota etiqueta y huella en `resultado.json`. La app lo usa por `OPENCODE_BIN`, la vía soportada (`src/main/opencode/server.ts`, `resolveOpencode`). Durante el ensayo se registran los procesos que corren desde esa ruta (`motor-en-uso`). Para medir un motor sin publicar: `BANCO_APP_MOTOR_CANDIDATO=<ejecutable>` con `BANCO_APP_MOTOR_CANDIDATO_SHA256=<huella>`; el resultado lo nombra «candidato-…». Para ensayar un instalador ya armado: `BANCO_APP_EMPAQUETADA=<ruta/Lazunox.app>` copia esa app y usa su propio motor, sin `OPENCODE_BIN`. Solo en Chat (Code y Overdrive piden la carpeta en un diálogo nativo) y con la ventana a la vista.
2. **Instantánea de la app**: con el cerrojo `/private/tmp/lazunox-e2e.lock` clona `out/` y `package.json` a la carpeta del ensayo (unos segundos) y lo suelta: otra compilación no cambia la app a mitad de ensayo. Se guarda la huella agregada de `out/` (`appOutSha256`). Modo producción: `lazunox://app` con la CSP real y sin ganchos de prueba.
3. **Perfil aislado**: `HOME` = `~/.lazunox-banco-app-*/home` (Overdrive exige carpetas bajo el home y rechaza `/private` y `/tmp`; bajo `~/Documents` el motor no puede leer por TCC; es el mismo criterio que los E2E de Tareas), `--user-data-dir`, `XDG_*` y `TMPDIR` temporales, llavero falso (`--use-mock-keychain`). Las piezas de video del banco y los runtimes (Node/uv instalados por la propia app con `--preparar`) se clonan (APFS) en ese userData. Todo se borra al terminar; `perfilRealCambiado` lista cualquier cambio de fecha en `~/Library/Application Support/Lazunox*` (solo lectura de metadatos, indicativo si la app instalada está abierta).
4. **Modelo**: `settings.json` con `defaultModel = {opencode, <modelo>, freeOnly: true}`, como «Probar gratis». Antes de escribir el pedido se exige en el catálogo del motor tarifa cero (entrada, salida, caché y tramos) y herramientas; si no, no se envía nada. Con `OPENCODE_BIN` la app no espera la descarga del catálogo (la instalada sí): el arnés lo espera y recarga la ventana.
5. **Uso como persona**: Chat → «Nueva conversación», compositor, Enviar. Code → «Abrir carpeta» (el diálogo nativo devuelve la carpeta del perfil), «Confiar y continuar», compositor, Enviar. Overdrive → «Elegir carpeta», «Permitir», compositor, Enviar. Durante el trabajo solo pulsa «Permitir» (comandos en Code), «Permitir una vez» o «Aprobar y construir» si aparecen, por nombre exacto (nunca «Permitir y no volver a preguntar» ni «siempre»); cada clic queda en `aprobacion-ui`. No responde preguntas del modelo.
6. **Fin**: cuando el motor está en reposo, el último paso terminó y no cambia nada durante `--quieto-seg` (25 s por defecto: la app espera ~1,5 s antes de decidir su recordatorio; si lo manda, el ensayo sigue). Sin tope de pasos ni guarda de «4 minutos» (la app no los tiene); solo `--limite-seg` (900 s) y el supervisor del banco (límite + 120 + 60 s, mata solo su grupo y luego los procesos con las rutas únicas del ensayo). Cuota: corta solo si el motor lleva 2 min seguidos esperando por cuota sin que ningún modelo avance; antes deja actuar al respaldo.
7. **Evidencia** (carpeta `--salida`): `actividad.jsonl` y `prompt.json` con el contrato del banco, `<ms>-cuadros.json`/`<ms>-render.json` reconstruidos de las partes de herramienta del motor, MP4 archivado (de la carpeta del Chat, del proyecto o de Overdrive), `pantalla-final.png` (captura de la ventana de la app por CDP, no de la pantalla del usuario) y capturas cada 2 min y a los 100 s sin respuesta, `pantalla-final.txt` (texto visible), `respuesta.txt`, `main.log`, `hoja-de-contacto.png`, `evaluacion.json` (`../evaluate-run.mjs --free-only`) y `resultado.json` (formato del banco + `recordatorioApp`, `aprobacionesUI`, `fidelidadModo`, `motor.procesosObservados`, `appOutSha256`, `appIndexSha256` y `appCompiladaEn` (huella y hora de `out/main/index.js`, para separar ensayos antes y después de un build), `perfilRealCambiado`). `../banco/resumen.mjs` funciona sobre estas carpetas.

El recordatorio automático es un mensaje de la **app**, no de la persona: no cuenta como mensaje humano (`pedido-verificado.mensajesHumanos`) y se informa aparte (`recordatorioApp.enviados`).

## Fidelidad por modo
| Modo | Qué es real | Qué no |
|---|---|---|
| Chat | Interfaz, sistema, agente, MCP de video y fotos, render bajo Seatbelt, recordatorio, visor. | Ventana transparente (`LAZUNOX_E2E_HEADLESS`), Electron de desarrollo sin firmar, catálogo esperado por el arnés. |
| Code | Lo mismo + abrir proyecto, confianza y tarjetas de permiso de la app. | Las tarjetas las aprueba el arnés una vez cada una («Permitir»). |
| Overdrive | El modo de la app con su servidor aislado; `fidelidadModo` dice `overdrive-seatbelt` solo si se vio un proceso del motor bajo `sandbox-exec`. | Sin acceso total ni Control del PC. Si el aislamiento no arranca, el ensayo lo registra y no se llama Overdrive real. |

## Comandos
```sh
export PATH="$HOME/Library/Application Support/Lazunox/runtimes/node-24.22.0/bin:$PATH"
# desde la raíz del repositorio de escritorio
node --test scripts/video/banco-app/registro.test.mjs                          # lógica pura
node scripts/video/banco-app/banco-app.mjs --preparar                         # una vez (descarga Node/uv por la app)
node scripts/video/banco-app/banco-app.mjs --modo chat --motor-falso --pedido-id receta --salida /tmp/x   # sin cuota
caffeinate -i node scripts/video/banco-app/banco-app.mjs --modo chat --modelo muse-ember-1.1-free \
  --pedido-id cumpleanos --salida ../Revision-Lazunox/continuacion-2026-12-18/app-real/app-cumpleanos-chat-muse-ember-1.1-free
node scripts/video/banco/resumen.mjs ../Revision-Lazunox/continuacion-2026-12-18/app-real app-
```
`--despues "Cambia el cierre y pon el logo más grande"` escribe un segundo mensaje en la misma conversación cuando el primero terminó; el tiempo límite vale para cada uno. Cada ensayo deja además `latencia.jsonl` (hitos sin contenido; se resume con `scripts/latencia/resumen.mjs`).

Requisitos: `out/` compilado, piezas del banco (`banco.mjs --instalar-piezas`), caché de runtimes (`--preparar`). Una sola ejecución a la vez y nunca a la vez que `banco.mjs` (comparten la cuota gratuita por IP).

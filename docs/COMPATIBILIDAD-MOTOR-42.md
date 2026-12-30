# Compatibilidad de `prompt_async` con Lazunox Motor .42

**Un 204 confirma que el motor guardó el pedido. Un 200 devuelve la decisión sobre un aviso de fondo.** El cliente debe reconocer tres motivos de conflicto 409 y poder recibir 500, 503 y 504 aunque falten en la descripción de la ruta.

Esta nota corresponde a `POST /session/{sessionID}/prompt_async` en `v1.19.0-lazunox.42`, commit `02e2df0cb67afa29387de433283b787911387fb2`, SHA-256 de `release.json` `3747d5668b00452ab3cee36631fbb8d61c0b729377c3df26347aaa71611c0d3e`. Las rutas del motor parten de `packages/opencode/`. Abreviamos `src/server/routes/instance/httpapi/` como `httpapi/`.

## Qué recibe el escritorio

El OpenAPI de .41 enumera 204, 400, 404 y 409. El de .42 añade 200 y el campo opcional `aviso`. Ambos limitan el 409 a `CompactionConflictError`. La captura de .42 contiene el esquema `UnknownError`, pero la operación omite esa variante en 400 y 409 y omite los tres estados 5xx siguientes. La declaración está en `httpapi/groups/session.ts:410–425`.

Sin `aviso`, `httpapi/handlers/session.ts:417–455` espera el resultado de `admitir`. Si falla, escribe directamente el JSON y el estado que calcula `src/session/pedido-guardado.ts:99–112`. El formato de esos rechazos es `{"name":"UnknownError","data":{"message":"…"}}`. La tabla distingue las rutas implementadas de los casos efectivamente cubiertos por las pruebas del árbol.

| HTTP | Cuándo se produce | Fuente y cobertura |
| --- | --- | --- |
| 204 | El mensaje ya está guardado, incluido un reenvío reconocido. El modelo puede fallar después. | `test/server/prompt-async-guardado.test.ts:38–49` comprueba por HTTP que repetir el identificador conserva un único mensaje. |
| 400 / 404 | El 400 admite errores de validación y también `UnknownError` por agente inexistente, adjunto ilegible, rechazo de un gancho o error de imagen. Una sesión ausente da 404. | `httpapi/handlers/session.ts:96–108` y `test/server/prompt-async-guardado.test.ts:51–86`. La prueba HTTP incluye agente y recurso ilegible. |
| 409 · compactación | Antes de la admisión, una compactación activa o pausada bloquea el envío. El cuerpo contiene `_tag: "CompactionConflictError"`, `sessionID`, `motivo: "ocupada"` y `message`. | `httpapi/handlers/session.ts:100–109`, `src/session/pausa-compactacion.ts:54–57` y prueba HTTP `test/lazunox/pausa-compactacion.test.ts:169–188`. |
| 409 · identificador | El `messageID` pertenece a otra sesión o a un mensaje de otro rol, o una colisión al guardar no se puede reconciliar. Devuelve `UnknownError`. | `src/session/prompt.ts:1696–1709,1737–1748`. La prueba HTTP de guardado, líneas 51–85, cubre otra sesión. |
| 409 · recorte | Si la marca de recorte `revert` cambia mientras se prepara el mensaje, se preserva la nueva decisión. Devuelve `UnknownError`. | `src/session/prompt.ts:751–760,1496–1500`. Prueba de admisión `test/lazunox/carrera-recorte.test.ts:55–83` al modificar o deshacer el recorte. |
| 500 | Un defecto de admisión sin clasificación recibe un mensaje genérico. Los fallos de transacción y de confirmación de SQLite son ejemplos cubiertos. | `src/session/prompt.ts:1606–1614`. Pruebas de admisión y traducción a 500 en `test/lazunox/pedido-guardado.test.ts:109–132` y `test/lazunox/commit-recorte.test.ts:97–111`. |
| 503 | Vencen 45 s en la fila de la misma sesión. Se rechaza al que espera y el anterior conserva su puesto. Las notas `noReply: true` saltan esta fila. | `src/session/pedido-guardado.ts:48–78` y `src/session/prompt.ts:1770–1773`. `test/lazunox/pedido-guardado-cola.test.ts:34–58` usa reloj de prueba y comprueba el 503 de la cola. |
| 504 | Vencen 30 s al resolver el conjunto de partes, incluidos adjuntos, o 120 s en la llamada a complementos `chat.message`. Son plazos independientes, previos al guardado. | `src/session/pedido-guardado.ts:19–24,41–44` y `src/session/prompt.ts:1414–1447`. Ambas ramas están conectadas al manejador. No se encontró una prueba del motor que fuerce esos vencimientos. |

Con `aviso`, el motor acepta solo partes de texto y usa otra ruta. El 200 incluye `estado` con `turno`, `nota`, `repetido` o `espera`. La compactación produce `espera` con motivo `ocupada`. Un aviso en espera puede seguir pendiente. Este flujo evita la fila y los dos plazos anteriores. Un defecto interno inesperado podría producir un 500 por el middleware general, con `data.ref` para diagnóstico. Véanse `httpapi/handlers/session.ts:402–423`, `src/session/prompt.ts:1792–1824,1905–1916,3469–3482`, `httpapi/middleware/error.ts:37–48` y, en el escritorio, `src/main/opencode/shell-bg-wake.ts:1361–1383`.

## Reintentos y alcance de la evidencia

- Si el modelo falla después de la admisión, el motor publica `session.error`. La respuesta HTTP de admisión conserva el 204. Una desconexión puede dejar un pedido guardado sin acuse. Para el mismo envío conserva sesión e identificador y consulta el historial antes de reenviar. En la misma sesión, el motor puede recuperar un mensaje de usuario previo por su identificador sin comparar el texto. Para un pedido distinto usa otro identificador.
- Trata los 409 con `UnknownError` como conflictos que requieren revisar el historial. No hay un subcódigo estable que distinga recorte de identificador ocupado. Para el 503 deja terminar la preparación anterior. Ante un 504 revisa la operación lenta. Evita deducir el estado del historial a partir de un 500 genérico.
- `src/renderer/src/lib/acuse-mensaje.ts:47–63` del escritorio conserva las respuestas HTTP. Ante errores de transporte puede comprobar el historial una vez. El ensayo del SDK 1.19.0 usó respuestas simuladas. Esta revisión leyó fuentes y pruebas existentes. No reprodujo en HTTP los 5xx, los tiempos de espera ni su presentación gráfica.

## Antes de regenerar tipos

Incluye `UnknownError` en las respuestas 400 y 409 junto con las variantes existentes y declara 500, 503 y 504. Aclara qué significa el 200 con `espera`. Conviene cubrir por HTTP el recorte, un fallo transaccional, la fila y ambos vencimientos con reloj controlado. Verifica el estado, la forma del cuerpo y el historial posterior.

Si se distribuye el ejecutable ya probado, conserva esta salvedad junto a su referencia de API. El cotejo de las 51 operaciones del escritorio mide el OpenAPI declarado. Modificar el contrato del servidor y regenerar clientes exige cotejar de nuevo la entrega resultante antes de sustituir esa referencia.

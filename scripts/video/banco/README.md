# Banco de video con IA gratuita

Mide, de forma reproducible, si un modelo gratuito en la nube produce un MP4 por sí solo desde Chat, Code u Overdrive.
Sustituye al banco histórico `gratis-final36.ts` (rutas temporales `./mac`, `./free`, `/private/tmp/…`).

## Qué garantiza
- **Fuentes locales**: compila `entrada.ts` con esbuild del propio `node_modules` contra `src/` de este repo y `provider/free.ts` de `lazunox-motor` (`LAZUNOX_MOTOR_REPO` para otra ruta). Nada global.
- **Motor .36 verificado**: el zip de `Revision-Lazunox/candidata-2026-12-17/motor36` se comprueba contra `SHA256SUMS`, se descomprime a un temporal y se registra la huella del binario (`motor-listo`, `resultado.json`). Si la huella cambia entre el arranque y el lanzamiento, aborta. No toca `resources/opencode-bin/` ni `pin.json`.
- **Perfil aislado**: HOME, userData, sessionData, XDG_*, TMPDIR y `OPENCODE_CONFIG_DIR` son temporales (se borran al terminar). Sin claves ni credenciales; el servicio gratuito es anónimo. `redact()` se conserva en todos los registros.
- **Solo gratis**: antes de enviar nada exige en el catálogo del motor entrada, salida, caché y tramos = 0, `toolcall`, no obsoleto y modelo efectivo idéntico; fija `enabled_providers`, `whitelist` y `small_model` al modelo verificado; marca el pedido `lazunox_free_only`. Cada turno registra modelo y coste; un cambio de modelo aborta.
- **Validación**: ffprobe (H.264, 1080×1920, 30 fps, 450 cuadros, 15 s, sin audio), `evaluate-run.mjs` con `--free-only`, y hoja de contacto 5×2 a 180×320 (`hoja-de-contacto.png`). La exportación técnica correcta **no** acredita calidad: `revisionVisual` queda en PENDIENTE hasta que una persona vea el video.
- **Clasificación** (`clasificar.mjs`, con pruebas): `automático completo` · `bloqueado por cuota/disponibilidad` · `falla de generación` · `falla de render` · `sin respuesta del proveedor` (0 operaciones del modelo: cuenta en la tasa estricta, no en la de «modelo respondió») · `falla del banco` (infraestructura de la prueba: no cuenta como muestra). `--limite-seg` lo hace cumplir `supervisor.mjs` (plazo = límite + 90 s, mata solo el grupo de procesos lanzado y deja la causa en `cierre`). Un render rechazado por avisos de composición es falla de **generación**; solo `fallo_render`/`tiempo_agotado`/`sin_espacio` o un MP4 que no pasa ffprobe son falla de **render**.
- **Huellas del código de video** (`huellas-video.json`): sha256 de `src/main/video/*.ts`, `resources/video/*`, `resources/opencode/skills/video/**` y `src/shared/video-intent.ts` con los que corrió el ensayo, para comparar antes/después.

## Comandos
Usa Node 24: `export PATH="$HOME/Library/Application Support/Lazunox/runtimes/node-24.22.0/bin:$PATH"` y ejecuta desde la raíz del repositorio de escritorio.

```sh
# 1) Una vez: piezas de video (Chrome headless, ffmpeg, hyperframes; con huella; ~450 MB en banco/piezas)
node scripts/video/banco/banco.mjs --instalar-piezas

# 2) Sin cuota: arranque en seco + catálogo de modelos con precios
node scripts/video/banco/banco.mjs --catalogo SALIDA/catalogo.json --salida SALIDA/arranque

# 3) Un ensayo (carpeta de salida NUEVA y vacía)
node scripts/video/banco/banco.mjs --modo chat --modelo nemotron-3.5-lightning-free --pedido-referencia \
  --salida SALIDA/despues-chat-nemotron --etiqueta despues --limite-seg 900
node scripts/video/banco/banco.mjs --modo code ... ; --modo tasks --tasks-diagnostico ...
#   --pedido "texto" para otro encargo; --segundos/--tamano/--audio para validar otra duración/formato (por defecto 15 · 1080x1920 · silent)

# 4) Comparativa por modelo y modo
node scripts/video/banco/agregar.mjs SALIDA --md SALIDA/comparativa.md --json SALIDA/comparativa.json

# Pruebas del propio banco
node --test scripts/video/banco/clasificar.test.mjs scripts/video/evaluate-run.test.mjs
```
Variables: `BANCO_PIEZAS` (piezas), `BANCO_MOTOR_DIR` (carpeta con `SHA256SUMS`, `release.json` y el zip), `LAZUNOX_MOTOR_REPO`.
Si la cuota se agota el ensayo se cierra como «bloqueado» (sin mezclar resultados); repite con otro `--modelo` gratuito en otra carpeta.

## Fidelidad por modo
| Modo | Qué reproduce | Diferencias con la app |
|---|---|---|
| `chat` | Sistema (`buildChatSystemPrompt` + `withVideoPrompt('chat')`), config inline real, agente `chat`, MCP reales de video y fotos, render real bajo Seatbelt. | Sin ventana ni renderer: el pedido va por `prompt_async` como en la app. El texto auxiliar y el catálogo se fijan al modelo verificado (la app no lo fija). |
| `code` | Agente `build`, sesión con reglas del modo «Aceptar ediciones» (video+documentos+shell+modo), sistema de Code + `withVideoPrompt('code')`, MCP de video atado a la carpeta del proyecto. | Los permisos que el motor pregunta los resuelve una política fija (video y lectura/edición dentro del proyecto = una vez; lo demás = rechazar) y se registran como `permiso`. Sin MCP de navegador/bgshell/documentos de Code, sin memoria aprendida ni instrucciones personales. |
| `tasks` | **Solo diagnóstico** (`--tasks-diagnostico`, marcado `diagnostico-sin-sandbox`). Overdrive corre en un sandbox Seatbelt con proxy MCP y puerta de plan gestionados por el proceso principal de la app; esas protecciones no se desactivan ni se imitan aquí. | No es una reproducción fiel (usa el agente `build` genérico, no el agente `tasks` de la app): úsese solo para ver si el modelo llega a usar `video_*`. La prueba fiel de Overdrive debe hacerse desde la interfaz (E2E de `e2e/`, o a mano con el modelo gratuito) y registrarse con el mismo `resultado.json`. |

# Lazunox

> Proyecto independiente y sin fines de lucro. No está afiliado a los proveedores de IA que puedes conectar.

**Lazunox es un cliente de escritorio de código abierto para trabajar con agentes de IA, en español, con tus propias claves y sin enviar nada a un servidor nuestro.** Corre en macOS (Apple Silicon) y en Windows 10/11 de 64 bits, y trae su propio motor de agentes.

| | |
|---|---|
| **Versión del árbol de trabajo** | [Campo `version` de package.json](./package.json) · [cambios de la fase 8](./CHANGELOG-FASE8.md) · [historial](./CHANGELOG.md) · [qué está verificado y qué no](./docs/VERIFICACION.md) |
| **Descarga** | [Releases](https://github.com/onyxcode-cl/onyxcode-desktop/releases/latest) · [guía de instalación](./docs/INSTALAR.md) |
| **Motor** | Lazunox Motor · Desarrollo propio a partir de una base MIT · [plan](./docs/PLAN-MOTOR-PROPIO.md) |
| **Hoja de ruta del motor** | [Ola 7 y comparativas con otros asistentes](./docs/PLAN-MOTOR-OLA7.md) |

## Qué hace

| Modo | Para qué |
|---|---|
| **Chat** | Conversar con el modelo que elijas; sin herramientas de archivos ni de terminal. |
| **Code** | Trabajar sobre un proyecto: editar, correr comandos, git, terminal, worktrees, ayudantes en segundo plano, volver atrás turno por turno. |
| **Overdrive** | Trabajo autónomo sobre carpetas autorizadas, con aislamiento (Seatbelt en Mac, WSL2 en Windows) y una puerta que exige un plan aprobado antes de actuar. |
| **Rutinas** | Las tareas programadas requieren confirmación para activarse. |
| **Lo que has creado** | Galería de archivos generados, con búsqueda y filtros por tipo y fecha. |

Además: navegador integrado, control del Mac y del PC (con consentimiento por acción), traducción de PDF sin cambiar el diseño, visor de documentos y **control remoto desde el celular** (red local por defecto; «fuera de casa» es opcional y está apagado).

## Instalar

Gratis y sin administrador. Los instaladores no están firmados ni notarizados (no hay certificados de pago), así que el sistema muestra un aviso la primera vez: la guía [`docs/INSTALAR.md`](./docs/INSTALAR.md) lo explica paso a paso.

- **Mac con chip Apple:** `lazunox-X.Y.Z-arm64.dmg`. Ábrelo, arrastra Lazunox a Aplicaciones y ábrela. Si macOS dice que no puede verificarla: **Hecho**, luego **Ajustes del Sistema › Privacidad y seguridad › Abrir de todos modos**.
- **Windows 10/11 de 64 bits:** `Lazunox-Setup-X.Y.Z-x64.exe`. Si sale «Windows protegió su PC»: **Más información › Ejecutar de todas formas**.

<details>
<summary>Con la terminal: un comando, con verificación del hash SHA-256</summary>

Descargan la release de GitHub, verifican el hash y no desactivan ninguna protección del sistema.

```sh
# Mac con chip Apple
curl -fsSL https://raw.githubusercontent.com/onyxcode-cl/onyxcode-desktop/main/scripts/install/install.sh | sh
```

```powershell
# Windows 10/11 de 64 bits (PowerShell normal, no como administrador)
irm https://raw.githubusercontent.com/onyxcode-cl/onyxcode-desktop/main/scripts/install/install.ps1 | iex
```

</details>

**El motor viene incluido.** Para empezar sin una clave de pago, elige **Probar un modelo gratuito** cuando aparezca la opción. Lazunox busca en el catálogo de Zen los modelos vigentes con precio cero verificado. Prioriza los que pueden usar herramientas y revisar imágenes. La cuota y la disponibilidad dependen del proveedor.

En **Ajustes › Modelos › Modelo de respaldo** puedes revisar y activar hasta tres alternativas gratuitas del mismo servicio. También puedes elegirlas manualmente. Un respaldo permite continuar si el modelo se queda sin cuota antes de empezar la respuesta. Si se agota la cuota de todo el servicio, tendrás que esperar o elegir otro proveedor. Para usar una clave propia, agrégala en el asistente de primer uso o en Ajustes › Modelos.

## El motor

Lazunox Motor viene incluido en la app. Mantenemos nuestra propia versión del motor y revisamos los cambios de seguridad de la base original antes de incorporarlos. Puedes consultar el origen y los avisos de licencia en [Avisos de terceros](./THIRD_PARTY_NOTICES.md). En Ajustes › Acerca de verás el motor activo y su versión.

Entre sus funciones se incluyen

- ayudantes en segundo plano que se esperan y se reanudan, y shell en segundo plano con topes;
- Code Mode con pausa y límites seguros por defecto;
- rutas protegidas, permisos «siempre» persistentes por carpeta y ganchos de usuario por comando;
- rebobinar por turno (incluye lo que cambió un comando), compactación que conserva el plan y las habilidades, objetivo y presupuesto;
- selección de modelos gratuitos y respaldos opcionales del mismo servicio.

Varias funciones están apagadas por defecto hasta que se demuestren con el banco de pruebas: **no prometemos ahorro de tokens sin una medición** (ver el CHANGELOG de la 1.7.7 y de la 1.7.8). La comparación con otros asistentes, y lo que falta para igualarlos, está en [`docs/PLAN-MOTOR-OLA7.md`](./docs/PLAN-MOTOR-OLA7.md). Cómo se empaqueta y se actualiza: [`docs/DISTRIBUCION.md`](./docs/DISTRIBUCION.md) y [`docs/MANTENIMIENTO-MOTOR.md`](./docs/MANTENIMIENTO-MOTOR.md). Los avisos de licencia de lo que incluimos: [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md).

La app instalada usa su propio motor: un programa externo que solo esté en el PATH no lo sustituye. Si elegiste uno en el asistente se respeta, y la app te avisa si no es la versión probada. En Ajustes › Acerca de ves cuál está en uso y puedes volver al incluido. Aun así usa su propio almacén de claves y de sesiones. Con `OPENCODE_BIN=/ruta/al/binario` se fuerza uno concreto.

## Seguridad y privacidad

- **Tus claves y tus conversaciones se quedan en tu equipo.** No hay cuentas ni servidor propio. Solo hay conexión con tu proveedor de IA, con una consulta diaria a la API pública de GitHub para el aviso de versión (se apaga en Ajustes › Acerca de) y, solo si activas «También fuera de casa», con el servicio que conecta el celular (ve metadatos de la conexión, no el contenido).
- **Qué sale del equipo, completo.** Revisado contra el código de esta versión:
  - Al usar una IA en la nube, el proveedor elegido recibe el pedido y su contexto. Esto incluye los modelos gratuitos de Zen. Si autorizas el respaldo con otro servicio, este también puede recibir la conversación. Cada proveedor aplica su propia política de datos.
  - **Una vez al día como máximo:** consulta a la API pública de GitHub para el aviso de versión nueva. Ven tu dirección IP y nada más. Se apaga en Ajustes › Acerca de.
  - **Solo cuando usas la función:** descarga de herramientas opcionales (Node y uv desde sus sitios oficiales, herramientas de Office desde GitHub, siempre con tamaño y huella SHA-256 fijados); fotos de bancos de imágenes conocidos (Unsplash, Pexels, Pixabay, Wikimedia, Flickr) cuando la IA arma una presentación con fotos; búsquedas del navegador integrado (van a Google); paquetes que bajen los conectores locales que tú apruebes; la prueba de una clave (va solo al host de su proveedor).
  - **Apagado por defecto:** Telegram (tu propio bot, tu propio token) y «También fuera de casa» (servicio de Cloudflare: ve direcciones IP y momentos de conexión, no el contenido).
  - **Nunca:** telemetría, analítica, publicidad ni envío automático de errores. No hay código de ese tipo en la app.
- En Tareas con aislamiento se admiten los modelos gratuitos de Zen y los servicios compatibles con el proxy de credenciales. El proxy conserva las claves reales fuera del aislamiento. En Chat, Code y Control total **no hay aislamiento de credenciales**. El motor lee el almacén propio de la app (`auth.json`, en la carpeta de datos de Lazunox). La app no lee `~/.local/share/opencode`.
- **Zonas intocables.** El aislamiento, el proxy de credenciales, la política de carpetas, la puerta del plan y la CSP las vigila una prueba por huella. Detalle y límites: [`docs/SEGURIDAD.md`](./docs/SEGURIDAD.md). Borrador de política de privacidad: [`docs/PRIVACIDAD-BORRADOR.md`](./docs/PRIVACIDAD-BORRADOR.md).
- **Control remoto.** Denegar por defecto, confirmación en el Mac, PIN por dispositivo y auditoría sin secretos. En Windows está encendido, pero emparejar un celular real y el modo fuera de casa **no se han probado**.

## Reportar un fallo o proponer algo

Abre un aviso en [GitHub Issues](https://github.com/onyxcode-cl/onyxcode-desktop/issues/new/choose) (hay una plantilla para fallos y otra para sugerencias). Es público: **no pegues claves, tokens ni datos personales** en el texto ni en las capturas. Indica la versión (Ajustes › Acerca de), tu sistema (Mac o Windows) y los pasos para repetirlo. Si el fallo es de seguridad, no lo publiques: escríbelo en la pestaña **Security** del repositorio con «Report a vulnerability».

## Lo que todavía no está

Dicho sin adornos (el detalle y las pruebas hechas están en [`docs/VERIFICACION.md`](./docs/VERIFICACION.md)):

- Sin firma de Developer ID ni notarización en Mac, y sin firma de código en Windows: aparecen avisos del sistema.
- Tareas en Windows (WSL2) y Control del PC en Windows: **verificación parcial** en un equipo real; falta la batería completa, un Windows limpio sin WSL y una auditoría externa.
- La actualización desde GitHub Releases está probada de punta a punta en Mac y Windows hasta la 1.8.6, siempre en los equipos de desarrollo; falta probarla en equipos ajenos.
- Lazunox se publica con licencia MIT (ver [`LICENSE`](./LICENSE)). La política de privacidad sigue siendo un borrador sin revisión legal. La marca «Lazunox» no está verificada (INAPI, OMPI/USPTO, dominios): no se publica hasta que el dueño la verifique.
- El inglés está en beta.

## Servicios externos y buenas prácticas

Zen y Go son servicios externos. **Cada persona es responsable de usarlos conforme a sus [términos](https://opencode.ai/legal/terms-of-service)** y su [política de privacidad](https://opencode.ai/legal/privacy-policy) (OpenCode Go no tiene términos propios: aplican los generales). Resumen, no asesoría legal:

- **Uso propio**, no en nombre ni en beneficio de terceros.
- **Procesos sin sesión iniciada:** los términos los restringen. Las **Rutinas** se ejecutan solas, así que la app pide un aviso explícito antes de activarlas.
- **Extracción programática de datos:** úsalo de forma interactiva y razonable.
- El proveedor puede suspender el acceso por cualquier motivo.
- **Modelos gratuitos:** el contenido enviado puede usarse para mejorar sus servicios. No envíes información sensible.

Buenas prácticas: no compartas tu cuenta ni tu clave ni rotes cuentas para saltarte límites; no exportes respuestas para entrenar otros modelos ni las presentes como escritas por una persona; no metas secretos en los prompts ni en las carpetas que abras en Tareas; y revisa lo que hacen los agentes, porque pueden ejecutar comandos y modificar archivos. Lazunox desactiva la función de compartir sesiones (`share: "disabled"`).

## Desarrollo

El [mapa de cambios](./docs/MAPA-DE-CAMBIOS.md) permite buscar una acción y encontrar su implementación y una prueba cercana. La sección de integración explica dónde se elige el binario del motor. Editar el código en el repositorio del motor no cambia el ejecutable del cliente.

Necesitas Node.js 22 (`export PATH=/opt/homebrew/opt/node@22/bin:$PATH`). **Lee antes [`AGENTS.md`](./AGENTS.md)**: estructura, reglas de verificación, IPC, i18n, zonas intocables y reglas operativas.

```bash
npm install
npm run dev        # app en modo desarrollo
npm run typecheck  # tipos estrictos (main, preload, renderer, PWA y visor)
npm test           # pruebas unitarias (Vitest)
npm run verify     # tipos, pruebas, lint, formato, build, smoke y E2E
npm run package    # DMG de Mac arm64 en dist/   (package:win para Windows)
```

Si `npm run dev` falla con `Electron uninstall`: `node node_modules/electron/install.js`. Variables útiles: `OPENCODE_SIDECAR_LOG=1` (muestra la salida del motor) y `OPENCODE_BIN`.

Cómo se conecta todo: el proceso principal lanza el motor en `127.0.0.1` con usuario y clave aleatorios (HTTP Basic), lo reinicia si cae y lo mata al cerrar; el renderer recibe la conexión por IPC y usa el SDK con un único flujo de eventos (SSE). La configuración de la app se inyecta al motor por `OPENCODE_CONFIG_CONTENT`. En el código, Overdrive se llama `tasks` y los textos visibles viven en `src/shared/labels.ts` y `src/shared/i18n`.

```
src/
  shared/    brand · contratos IPC tipados · i18n · protocolo del celular
  main/      motor (sidecar) · ipc · tasks (aislamiento, proxies) · scheduler · computer · remote · update · security · …
  preload/   window.api tipado (+ preloads secundarios autocontenidos)
  renderer/  app · features/{chat,code,tasks,routines,gallery,settings,browser} · ventanas secundarias
pwa/ e2e/ scripts/ resources/ docs/
```

Para agregar un modo (`ModeDefinition` en `features/<modo>/index.ts` y una línea en `app/modes.ts`) o un canal IPC (contrato, esquema estricto, handler, preload y clase en la política remota), sigue [`AGENTS.md`](./AGENTS.md) §5.

> **Identidad única Lazunox.** El nombre visible y el técnico son el mismo (`src/shared/brand.ts`; `APP_ID` `cl.bentec.lazunox`). Es una instalación nueva: permisos de macOS y vinculación de celulares se hacen desde cero. No se cambia sin un plan de migración, y las excepciones con el nombre anterior están en `src/test/legacy-name-allowlist.ts`.

## Licencia, marcas y agradecimientos

Licencia: pendiente de definir. Piezas incluidas con licencia propia: [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md); en particular PyMuPDF (AGPL-3.0, traducción de PDF), por lo que el código fuente completo de cada versión distribuida es público.

OpenCode y OpenCode Go pertenecen a sus autores. Anthropic y Claude son marcas de Anthropic, PBC. Este proyecto no tiene afiliación con ellos ni cuenta con su respaldo.

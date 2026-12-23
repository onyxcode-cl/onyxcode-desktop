# Dónde cambiar el cliente de Lazunox

Busca una acción con `rg -i 'descartar|archivar' docs/MAPA-DE-CAMBIOS.md` desde la raíz. Cada fila identifica la entrada, un texto para localizarla y una prueba cercana. Usa `npx vitest run <ruta-de-prueba>` para empezar. Consulta [las reglas del proyecto](../AGENTS.md) antes de editar.

La ventana, la PWA y el proceso principal tienen responsabilidades distintas. Para un fallo de ejecución del modelo, confirma el binario seleccionado y sigue el mapa del motor en su repositorio. El código fuente local del motor y el binario instalado pueden diferir.

## General

| Cambio | Empezar por | Seguir en | Prueba cercana | Pista |
| --- | --- | --- | --- | --- |
| Niveles de aprobación del escritorio | `src/renderer/src/components/ApprovalModeChip.tsx` · `function ApprovalModeChip` | `src/shared/approval-mode.ts` | `src/renderer/src/components/ApprovalModeChip.test.tsx` | Los nombres y el orden son comunes. La capacidad depende del agente y del entorno de ejecución. |
| Permisos de navegación en Chat | `src/renderer/src/features/chat/approvals.ts` · `function receiveChatApproval` | `src/shared/chat-approvals.ts` | `src/renderer/src/features/chat/approvals.test.ts` | Quién contesta (Chat o Comparar) lo decide `approvalOwner`. Para las columnas de Comparar, seguir considerChatWeb en features/compare/store.ts. |
| Permisos de ejecución programada | `src/main/scheduler/auto-approval.ts` · `function isRoutineAutoRequest` | `src/main/scheduler/service.ts` | `src/main/scheduler/service.unattended.test.ts` | Verificar también el consentimiento de equipo y los permisos específicos de la carpeta. |
| Modo de aprobación de una rutina o receta | `src/shared/approval-mode.ts` · `function savedRoutineApproval` | `src/main/scheduler/service.ts` | `src/main/scheduler/service.recetas.test.ts` | `rejectionNotice` escribe lo que lee la persona. Las recetas declaran `approvalMode` en `resources/rutinas/recetas.json`. |
| Chat al controlar la pantalla | `src/main/computer/chat-window.ts` · `ControlChatWindow` | `src/main/ipc/tasks-computer-wiring.ts` | `src/main/ipc/tasks-computer-chat.test.ts` | El estado de preguntas viene de `features/tasks/impl/store.ts`. La barra usa `renderer/overlay/pill.ts`. |
| Nota durante el control | `src/renderer/src/features/tasks/impl/useControlNote.ts` · `useControlNote` | `src/renderer/src/features/tasks/impl/ControlNote.tsx` | `e2e/specs/control-note.e2e.ts` | El canal local `computer:chatLayout` comprueba la sesión activa. |
| Escribir mientras se controla el equipo | `src/renderer/src/features/tasks/impl/actions.ts` · `sendControlInstruction` | `src/renderer/src/features/tasks/impl/TasksComposer.tsx` | `src/renderer/src/features/tasks/impl/send-control-instruction.test.ts` | La nota y el chat comparten hilo y borrador. |
| Permisos de control en macOS | `src/shared/mac-permissions.ts` · `function permissionIssue` | `src/main/computer/request-perms.ts` | `src/main/computer/request-perms.test.ts` | El ayudante comprueba lo que puede hacer. Al recuperar el foco solo se consulta el estado. |
| Reparar permisos de una firma anterior | `src/main/computer/repair-perms.ts` · `function repairMacPermissions` | `src/renderer/src/features/onboarding/PermsNotices.tsx` | `src/main/computer/repair-perms.test.ts` | Solo para la app instalada y con confirmación nativa. |
| Firmar y comparar paquetes locales de macOS | `scripts/sign-local-build.mjs` · `function localIdentity` | `scripts/verify-signed.mjs` | `scripts/sign-local-build.test.mjs` | Usa la referencia de la versión anterior para comprobar continuidad de identidad. |
| Señalar sin hacer clic | `src/main/computer/mcp-server.ts` · `function rememberPointRefs` | `src/main/computer/assist-window.ts` | `src/main/computer/mcp-bridge-window.test.ts` | Exige permiso vigente y un elemento observado en esa ventana. |
| Identificar un campo verificado | `src/main/computer/field-proof.ts` · `function fieldId` | `src/main/computer/mcp-server.ts` | `src/main/computer/field-proof.test.ts` | El motor recibe una marca de progreso por campo. |
| Atribuir una espera a una ventana | `src/main/computer/mcp-server.ts` · `function waitForCondition` | `src/main/computer/mcp-platform-darwin.ts` | `src/main/computer/mcp-screen-elements.test.ts` | Contrastar el punto del texto con las ventanas visibles en ambos sistemas. |
| Continuar un lote tras una interrupción | `src/main/computer/batch-progress.ts` · `class BatchJournal` | `src/main/computer/mcp-server.ts` | `src/main/computer/batch-progress.test.ts` | Comprobar el alcance por sesión y modo y el consumo del cursor antes de actuar. |
| Etiquetas sin accesibilidad | `src/main/computer/screen-text.ts` · `function locateText` | `src/main/computer/mcp-server.ts` | `src/main/computer/screen-text.test.ts` | La captura pertenece a la sesión. Una etiqueta ambigua no da posición. |
| Argumentos y lotes de Control de pantalla | `src/main/computer/action-input.ts` · `function assertActionArguments` | `src/main/computer/mcp-server.ts` | `src/main/computer/mcp-screen-elements.test.ts` | `function validateBatch` conserva el cursor cuando el lote se rechaza antes de empezar. |
| Prioridad de etiquetas y controles ambiguos | `src/main/computer/control-search.ts` · `function rankControls` | `src/main/computer/mcp-server.ts` | `src/main/computer/mcp-screen-elements.test.ts` | Separar el orden de búsqueda del índice de la captura. |
| Destino de clics en Control de pantalla | `src/main/computer/mcp-server.ts` · `function recheckScreen` | `src/main/computer/screen-target.ts` | `src/main/computer/mcp-screen-elements.test.ts` | Comprobar la sesión, el monitor, la ventana y la identidad del control. |
| Comprobación de una acción de escritorio | `src/main/computer/window-probe.ts` · `function pollProbe` | `src/main/computer/mcp-server.ts` | `src/main/computer/mcp-bridge-effect.test.ts` | Comprobar el estado de la ventana autorizada antes de dar por terminada una acción. |
| Visibilidad y orden de los cinco modos | `src/renderer/src/app/modes.ts` · `const ALL_MODES` | `src/shared/platform-caps.ts` | `src/shared/platform-caps.test.ts` | Comprobar las banderas de ejecución por plataforma. Overdrive se llama tasks en el código. |
| Crear videos HTML y MP4 | `src/shared/video-intent.ts` | `src/main/video/mcp-server.ts` | `src/main/video/photos.test.ts` | Chat, Code y Overdrive usan la guía video. Gráfica en `motion-graphics.ts` y `graphics/`, voz en `narration.ts` y montaje fotográfico en `montage.ts`. render-worker.mjs sincroniza el reloj antes de cada captura. |
| Ajustar una animación antes de exportar | `src/main/video/refinement.ts` | `resources/video/render-worker.mjs` | `src/main/video/refinement.test.ts` | Los módulos `auto-layout`, `auto-rhythm`, `auto-fields` y `auto-focus` trabajan en la página aislada. `inspect-frame.mjs` y `content-review.ts` verifican el resultado. |
| Verificar una entrega de video autónoma | `scripts/video/evaluate-run.mjs` | `scripts/video/quality-check.mjs` | `scripts/video/evaluate-run.test.mjs` | Comprueba el pedido, el modelo, las revisiones y el MP4 decodificado. La calidad visual requiere revisión aparte. |
| Compactar, pausar y enviar el borrador | `src/renderer/src/lib/compactacion.ts` | `src/renderer/src/components/conversation/CompactionComposer.tsx` | `e2e/specs/pausa-compactacion.e2e.ts` | Chat, Code y Overdrive esperan la confirmación del motor para el mismo marcador. Los motores anteriores solo muestran el aviso. |
| Inicio de Chat y carga de las vistas | `src/renderer/src/components/defer-view.tsx` · `function deferView` | `src/renderer/src/features/code/views.ts` | `src/renderer/src/app/startup.test.ts` | Cada modo separa su vista en views.ts. Los comandos y los trabajos en segundo plano permanecen disponibles. |
| Medición de latencia opcional (`LAZUNOX_MEDIR_LATENCIA`) | `src/shared/latencia.ts` · `HITOS_VENTANA` | `src/main/diagnostics/latencia.ts` | `src/main/diagnostics/latencia.test.ts` | Apagada por defecto. La ventana marca en `lib/latencia.ts` y el video en `medirVideo`. Resumen con `scripts/latencia/resumen.mjs`. |
| Primer pintado y Chat listo para escribir | `e2e/perf/startup.perf.ts` · `function startupOf` | `e2e/lib/launch.ts` | `e2e/specs/boot.e2e.ts` | Medir sobre una compilación reciente con el perfil temporal de Electron. |
| Contador de aprobaciones y barra lateral | `src/renderer/src/app/Sidebar.tsx` · `const approvalsPending` | `src/renderer/src/app/desktop/lateral.css` | `src/renderer/src/app/Sidebar.render.test.tsx` | Si cambia la cantidad, seguir la fuente de los datos en el modo correspondiente. |
| Título de ventana, controles nativos y vidrio | `src/main/window-glass.ts` · `function glassSupported` | `src/main/index.ts` | `src/main/window-glass.test.ts` | Para cambios visuales empezar por CSS. El material nativo depende del sistema. |
| Color, tema, espaciado y animaciones | `src/renderer/src/app/globals.css` · `data-theme='dark'` | `src/renderer/src/app/desktop/tokens.css` | `src/renderer/src/app/glass-settings-css.test.ts` | Revisar el orden de desktop/index.css. El estilo de escritorio se carga aparte de la PWA. |
| Atajos de teclado y paneles de Code | `src/shared/keybindings.ts` · `code.panel.changes` | `src/renderer/src/keybindings/runtime.ts` | `src/shared/keybindings.test.ts` | Distinguir la combinación por defecto de la disponibilidad en el contexto activo. |
| Búsqueda rápida y paleta de comandos | `src/renderer/src/app/CommandPalette.tsx` · `PaletteDialog` | `src/renderer/src/keybindings/runtime.ts` | `src/renderer/src/app/CommandPalette.search.test.tsx` | Para una acción de un modo, seguir su registro local. |
| Esfuerzo al reabrir una conversación o cambiar de modelo | `src/shared/model-change.ts` · `modelSelection` | `src/renderer/src/features/code/impl/store.ts` | `src/renderer/src/features/code/impl/store.model-change.test.ts` | Code y Overdrive reconocen model.variant y el formato anterior. En Chat revisar reconcileChatVariant. |
| Modelo guardado que deja de estar disponible | `src/shared/ai-availability.ts` · `function resolveModel` | `src/main/scheduler/model.ts` | `src/main/scheduler/model.test.ts` | Revisar coste de caché, tramos y alternativas de las rutinas antes de enviar. |
| Recomendaciones gratuitas y modelos de respaldo | `src/shared/ai-availability.ts` · `function suggestedFreeFallbacks` | `src/renderer/src/features/settings/impl/ModelFallbackBlock.tsx` | `src/renderer/src/features/settings/impl/ModelFallbackBlock.test.tsx` | Probar la elección global y por modo. El motor decide si un respaldo se puede usar. |
| Espera tras agotar la cuota gratuita | `src/shared/ai-errors.ts` · `function freeQuotaNotice` | `src/renderer/src/lib/retry-info.ts` | `src/shared/ai-errors.test.ts` | Una cuota gratuita agotada y un error de autenticación necesitan avisos distintos. |
| Selector de modelo, esfuerzo y preferencias | `src/renderer/src/components/ModelPicker.tsx` · `ModelPicker` | `src/renderer/src/features/settings/preferences.ts` | `src/renderer/src/components/ModelPicker.effort.test.tsx` | Separar valor elegido, modelo disponible y modelo realmente ejecutado. |
| Traducciones y etiquetas en español e inglés | `src/shared/i18n/es/chat.ts` · `chat.list.pin` | `src/shared/i18n/en/chat.ts` | `src/test/i18n-coverage.test.ts` | Buscar la clave exacta en el componente y conservar la variante de Windows si existe. |
| Ajustes y navegación por secciones | `src/renderer/src/features/settings/impl/SettingsView.tsx` · `SettingsView` | `src/renderer/src/app/Sidebar.tsx` | `src/renderer/src/features/settings/impl/SettingsView.search.test.tsx` | Seguir la sección concreta antes de abrir el resto de Ajustes. |
| PWA, acceso desde el móvil y sustituciones | `src/renderer/remote/swaps.ts` | `src/renderer/remote/boot.tsx` | `src/renderer/remote/swaps.test.ts` | Distinguir la vista remota del escritorio y de pwa/src. |
| Modelo y preferencias por modo | `src/renderer/src/features/settings/preferences.ts` · `resolveModelForMode` | `src/renderer/src/features/settings/impl/extras.ts` | `src/renderer/src/features/settings/impl/extras.test.ts` | Los consumidores importan la interfaz pública. Para el puente de extras usar lib/extrasApi.ts. |
| Sesión raíz de un subagente | `src/renderer/src/lib/session-root.ts` · `rootOf` | `src/renderer/src/features/tasks/impl/store.ts` | `src/renderer/src/features/code/impl/child-sessions.test.ts` | Overdrive limita la búsqueda a cinco padres. Chat y Code admiten veinte. |

## Chat

| Cambio | Empezar por | Seguir en | Prueba cercana | Pista |
| --- | --- | --- | --- | --- |
| Fijar y archivar una conversación | `src/renderer/src/features/chat/ChatSidebarRow.tsx` · `t('chat.list.pin')` | `src/renderer/src/features/chat/actions.ts` | `src/renderer/src/features/chat/actions.pin-archive.test.ts` | Buscar toggleChatPin y archiveChat para los cambios de estado. |
| Exportar chat a PDF o Markdown | `src/renderer/src/features/chat/ChatSidebarRow.tsx` · `conv.export.savePdf` | `src/renderer/src/features/chat/ChatView.tsx` | `src/renderer/src/features/chat/ChatSidebarRow.menu.test.tsx` | Seguir exportChatConversation si cambia el contenido del archivo. |
| Escribir y traducir un documento adjunto | `src/renderer/src/features/chat/ChatComposer.tsx` · `translate-pdf-button` | `src/renderer/src/features/translate-pdf/TranslatePdfDialog.tsx` | `src/renderer/src/features/chat/ChatComposer.translate.test.tsx` | Primero verificar platformCaps().translatePdf. El botón puede ser condicional. |
| Enviar y recuperar un mensaje | `src/renderer/src/features/chat/actions.ts` · `function sendChatMessage` | `src/renderer/src/features/chat/ChatView.tsx` | `src/renderer/src/features/chat/actions.test.ts` | Seguir sendChatTo y sendChatPrompt. Para edición o reintentos, resendFromMessage. |
| Respuesta, pasos y lectura | `src/renderer/src/features/chat/ChatMessageList.tsx` · `ChatMessageList` | `src/renderer/src/app/desktop/lectura.css` | `src/renderer/src/features/chat/ChatMessageList.lectura.test.tsx` | Separar presentación y datos del motor. |
| Descarga de HTML y presentaciones | `src/renderer/src/components/artifacts/ArtifactButton.tsx` · `DownloadMenuButton` | `src/renderer/src/features/chat/ChatDocPanel.tsx` | `src/renderer/src/features/chat/ChatDocPanel.download.test.tsx` | El menú de descarga también lo usa Overdrive. |

## Code

| Cambio | Empezar por | Seguir en | Prueba cercana | Pista |
| --- | --- | --- | --- | --- |
| Nueva sesión dentro del proyecto | `src/renderer/src/features/code/impl/SessionList.tsx` · `project-new-session` | `src/renderer/src/features/code/impl/new-session-plus.ts` | `src/renderer/src/features/code/impl/new-session-plus.test.ts` | Nuevo proyecto y Nueva sesión tienen acciones distintas en features/code/index.tsx. |
| Proyecto abierto y sesiones simultáneas | `src/renderer/src/features/code/impl/store.ts` · `openProject: async` | `src/renderer/src/features/code/impl/open-projects.ts` | `src/renderer/src/features/code/impl/store.multiproject.test.ts` | Ir al símbolo openProject. Para seleccionar una sesión, buscar selectSession. |
| Enviar, reintentar o poner en cola | `src/renderer/src/features/code/impl/store.ts` · `submit: async` | `src/renderer/src/features/code/impl/Composer.tsx` | `src/renderer/src/features/code/impl/store.retry-send.test.ts` | Seguir submit, send y sendNow. Evitar revisar el archivo completo para una condición de envío. |
| Menciones de archivos y tipo de adjunto | `src/renderer/src/features/code/impl/Composer.tsx` · `mention` | `src/renderer/src/features/code/impl/mention-mime.ts` | `src/renderer/src/features/code/impl/mention-mime.test.ts` | Separar selección, ruta y tipo del adjunto. |
| Cambios que deben volver a revisión | `src/renderer/src/features/code/impl/review-logic.ts` · `function summarySignature` | `src/renderer/src/features/code/impl/SessionList.tsx` | `src/renderer/src/features/code/impl/SessionList.review.test.tsx` | Comparar contenido y ruta aun si coinciden los totales de líneas. |
| Revisar cambios, Git y descartar un bloque | `src/renderer/src/features/code/impl/panels/ChangesPanel.tsx` · `const discardHunk` | `src/main/git/service.ts` | `src/main/git/discard.test.ts` | Distinguir marcar un cambio como revisado, descartarlo y deshacerlo. |
| Presentación de diferencias de archivos | `src/renderer/src/app/desktop/code-diff.css` | `src/renderer/src/features/code/impl/panels/ChangesPanel.tsx` | `src/renderer/src/features/code/impl/panels/ChangesPanel.desk-qa.test.ts` | El estilo de la diferencia vive en CSS. El panel conserva las acciones de Git. |
| Elegir el proyecto de una sesión y reanudarla | `src/renderer/src/features/code/impl/project-sessions.ts` · `projectForSession` | `src/renderer/src/features/code/impl/store.ts` | `src/renderer/src/features/code/impl/project-sessions.test.ts` | Para el destino de envío consultar sessionDirectory. Para reanudar consultar sessionToResume. |

## Overdrive

| Cambio | Empezar por | Seguir en | Prueba cercana | Pista |
| --- | --- | --- | --- | --- |
| Elegir o quitar carpeta del proyecto | `src/renderer/src/features/tasks/impl/FolderGroups.tsx` · `tasks.groups.addFolder` | `src/renderer/src/features/tasks/impl/actions.ts` | `src/renderer/src/features/tasks/impl/actions.folder-access.test.ts` | Seguir chooseFolder. La autorización efectiva se comprueba en main. |
| Rutas de Windows y WSL | `src/renderer/src/features/tasks/impl/path-map.ts` · `function sdkDirOf` | `src/shared/tasks-path-map.ts` | `src/shared/tasks-path-map.test.ts` | El estado pasa la conexión a las funciones puras. Traducir una ruta no concede acceso. |
| Comprobaciones de documentos generados | `src/main/documents/review.ts` · `function reviewDocument` | `src/main/documents/review-checks.ts` | `src/main/documents/review.test.ts` | Distinguir controles del archivo, advertencias y revisión visual pendiente. |
| Preparar y ejecutar una tarea | `src/renderer/src/features/tasks/impl/actions.ts` · `function sendToTask(` | `src/renderer/src/features/tasks/impl/TasksComposer.tsx` | `src/renderer/src/features/tasks/impl/TasksComposer.sending.render.test.tsx` | Seguir sendToTaskNow. Para estado unificado revisar unified.ts. |
| Aprobar o denegar permisos | `src/renderer/src/features/tasks/impl/PermissionPrompt.tsx` · `function PermissionCard` | `src/renderer/src/features/tasks/impl/permission-model.ts` | `src/renderer/src/features/tasks/impl/PermissionPrompt.desk.test.tsx` | Buscar useReply para la respuesta y perm-actions.ts para las opciones. La autorización se comprueba en main. |
| Plan, progreso y entregables | `src/renderer/src/features/tasks/impl/ProgressPanel.tsx` · `const todos =` | `src/renderer/src/features/tasks/impl/WorkingCard.tsx` | `src/renderer/src/features/tasks/impl/ProgressPanel.todo.test.tsx` | Comprobar que el plan mostrado corresponde al turno actual. |
| Instalación y diagnóstico WSL en Windows | `src/main/tasks/backends/wsl-setup.ts` | `src/main/tasks/manager.ts` | `src/main/tasks/backends/wsl-setup.win.test.ts` | El flujo requiere validación nativa en Windows. Consultar la guía de cambios protegidos. |
| Cambiar de tarea mientras se está ejecutando | `src/renderer/src/features/tasks/impl/task-change.ts` · `deferTaskChangeFor` | `src/renderer/src/features/tasks/impl/working-change.ts` | `src/renderer/src/lib/working-change.test.tsx` | Comprobar también reintentos, cambio de carpeta y cambios de conexión. |
| Canales compartidos con Rutinas | `src/renderer/src/features/tasks/bridge.ts` · `onTasks` | `src/shared/ipc-tasks.ts` | `src/renderer/src/features/tasks/impl/actions.directory.test.ts` | Usar esta entrada desde otros modos. El contrato IPC define argumentos y respuestas. |

## Rutinas

| Cambio | Empezar por | Seguir en | Prueba cercana | Pista |
| --- | --- | --- | --- | --- |
| Programar hora, intervalo, cron o archivo | `src/renderer/src/features/routines/impl/RoutineEditor.tsx` · `setSchedule({ kind: 'interval'` | `src/main/scheduler/schedule.ts` | `src/renderer/src/features/routines/impl/RoutineEditor.desk.render.test.tsx` | El editor configura la tarea. El proceso principal decide cuándo ejecutarla. |
| Lanzar una ejecución al cambiar un archivo | `src/main/scheduler/file-trigger.ts` | `src/main/scheduler/file-watch-manager.ts` | `src/main/scheduler/file-trigger.test.ts` | Consultar FileTriggerFields.tsx si cambia el formulario. |
| Historial, activar, pausar y ejecutar | `src/renderer/src/features/routines/impl/RoutinesView.tsx` · `const allHistory` | `src/renderer/src/features/routines/impl/store.ts` | `src/renderer/src/features/routines/impl/RoutinesView.desk.render.test.tsx` | Para ejecución real seguir ipc/routines-handlers.ts y scheduler/service.ts. |
| Resultados pendientes y aprobaciones | `src/renderer/src/features/routines/impl/RoutineInbox.tsx` · `function RoutineInbox` | `src/renderer/src/features/routines/impl/store.ts` | `src/renderer/src/features/routines/impl/RoutineInbox.render.test.tsx` | El contador de la barra lateral procede de selectInboxPending. |

## Galería («Lo que has creado»)

| Cambio | Empezar por | Seguir en | Prueba cercana | Pista |
| --- | --- | --- | --- | --- |
| Buscar, filtrar por fecha o tipo | `src/renderer/src/features/gallery/impl/gallery-logic.ts` · `function filterItems` | `src/renderer/src/features/gallery/impl/GalleryView.tsx` | `src/renderer/src/features/gallery/impl/GalleryView.test.tsx` | La selección es local. Abrir y quitar archivos es otro flujo. |
| Abrir un archivo o mostrar en la carpeta | `src/renderer/src/features/gallery/impl/GalleryView.tsx` · `gallery.action.reveal` | `src/main/files/gallery.ts` | `src/main/files/gallery.test.ts` | Quitar de la lista y eliminar del disco son operaciones distintas. |

## Integración

| Cambio | Empezar por | Seguir en | Prueba cercana | Pista |
| --- | --- | --- | --- | --- |
| Versión del motor que selecciona la app | `src/main/opencode/binary.ts` · `function pickOpencode` | `resources/opencode-bin/pin.json` | `src/main/opencode/binary.test.ts` | Seguir bundledOpencodePath en server.ts y comprobar la configuración local del binario. |
| Comunicación entre ventana y proceso principal | `src/main/ipc/schemas.ts` | `src/shared/ipc-tasks.ts` | `src/main/ipc/schemas.test.ts` | Para un canal concreto revisar contrato, preload, guard y handler. Ver también política del remoto. |
| Arranque del servicio de IA | `src/main/opencode/server.ts` · `function bundledOpencodePath` | `src/main/opencode/config.ts` | `src/main/opencode/server.engine-flags.test.ts` | Para cambios de comportamiento del modelo consultar el repositorio del motor. |
| Descarga del navegador y pestaña de origen | `src/main/embedded-browser/downloads.ts` · `handleWillDownload` | `src/main/embedded-browser/service.ts` | `src/main/embedded-browser/downloads.flow.test.ts` | El servicio resuelve el dueño de la pestaña. Sin dueño se cancela la descarga. |

# Instalar Lazunox

Lazunox funciona en Mac con chip de Apple (M1 o posterior) y en Windows 10 u 11 de 64 bits. Los modelos de Mac con procesador Intel quedan fuera de esta versión.

## Descargar e instalar en Mac

1. Desde la [página oficial de versiones](https://github.com/onyxcode-cl/onyxcode-desktop/releases/latest), descarga el archivo `lazunox-X.Y.Z-arm64.dmg` y `SHA256SUMS` de la misma versión. Sustituye X.Y.Z por el número de tu descarga.
2. Verifica la huella del DMG antes de abrirlo. En Terminal, escribe `shasum -a 256`, deja un espacio, arrastra el DMG a la ventana y pulsa Retorno. El resultado debe coincidir con el que figura junto a ese archivo en `SHA256SUMS`. Si difiere, descarta la descarga.
3. Abre el DMG, arrastra **Lazunox** a **Aplicaciones** y expulsa el disco de instalación. Abre Lazunox desde **Aplicaciones**.

### Si ves «Apple no pudo verificar que Lazunox no contenga software malicioso»

La edición con firma local carece de notarización de Apple. Si verificaste el archivo y confías en su origen, sigue los pasos de la [guía de Apple](https://support.apple.com/es-cl/102445).

1. Pulsa **Listo** o **Hecho**.
2. Abre **Ajustes del Sistema** o **Configuración del Sistema**. Si estabas buscando «Lazunox», borra el texto del buscador. En la barra lateral, entra en **Privacidad y seguridad**.
3. Baja a **Seguridad**, localiza el aviso de Lazunox y pulsa **Abrir igualmente** o **Abrir de todos modos**. Confirma en tu Mac. Si falta el botón, vuelve a abrir Lazunox desde Aplicaciones y regresa enseguida a esa sección.
4. Una vez abierta, puedes habilitar Accesibilidad y Grabación de pantalla si vas a usar el control del Mac. Si macOS te pide reiniciarla, cierra y vuelve a abrir Lazunox.

**Si la alerta dice que la app está dañada o que dañará tu Mac, detente.** Descarta esa copia y comprueba el origen de la descarga. Mantén activadas las protecciones del sistema.

Para comprobar también la identidad de la firma local de la edición instalada, usa Terminal.

```sh
codesign --verify --deep --strict /Applications/Lazunox.app
codesign -d -r- /Applications/Lazunox.app
```

El primer comando debe terminar correctamente. El segundo debe mostrar `identifier "cl.bentec.lazunox"` y `certificate leaf = H"8446c25f2c710d66701c262f048390d8f6edba31"`. Si falla la comprobación, no abras la app.

## Vía 2: línea de comando (para quien usa la terminal, sin avisos)

```sh
curl -fsSL https://raw.githubusercontent.com/onyxcode-cl/onyxcode-desktop/main/scripts/install/install.sh | sh
```

El script comprueba que tu Mac es Apple Silicon, descarga el `.dmg` y `SHA256SUMS`, **verifica el hash**, comprueba la
**firma** de la app contra el certificado fijado, instala en `/Applications` (o `~/Applications`) y desmonta. No usa sudo, no toca
tus datos, no desactiva Gatekeeper y no instala nada más. Un archivo bajado con `curl` no lleva marca de cuarentena, así que no sale el aviso.

Los archivos se descargan de `https://github.com/onyxcode-cl/onyxcode-desktop/releases/latest/download/` (o de `…/releases/download/vX.Y.Z/`
con `--version`); no hace falta GitHub.

Opciones: `--version X.Y.Z`, `--dry-run` (muestra los pasos sin ejecutar nada), `--no-open`, `--uninstall`, `--help`.
Si lo prefieres, descárgalo y léelo antes: `sh install.sh --dry-run`.

## Vía 3: Homebrew (todavía no publicado)

```sh
brew install --cask <dueño>/lazunox/lazunox
```

El tap propio aún no está publicado; cuando lo esté, la receta quedará en él (Homebrew ya no admite apps sin firma de Apple en su catálogo oficial). La cask quita la cuarentena al instalar.

## Qué significa el aviso y por qué verificar el hash

El SHA-256 comprueba si el archivo coincide con el publicado. La firma permite contrastar su identidad con el certificado de Lazunox. Ninguna de esas comprobaciones garantiza la ausencia de software malicioso.

## Qué avisos verás y qué hacer (Mac)

| Aviso                                                                                                                  | Qué significa                                                                                              | Qué hacer                                                                                                                                                                             |
| ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bienvenida: «Esperando que los actives» (permisos de macOS: Accesibilidad y Grabación de pantalla)                     | macOS exige que actives esos dos permisos tú, y la Grabación de pantalla solo se aplica al reabrir la app. | Actívalos en Ajustes del Sistema › Privacidad y seguridad y pulsa **Reiniciar ahora** si Lazunox lo ofrece.                                                                           |
| «Apple no pudo verificar…» | La edición lleva firma local y carece de notarización. | Verifica la descarga y sigue las instrucciones de apertura en Mac de esta página. |
| «Acceso para ayudar / Grabación de pantalla»                                                                           | Permisos de macOS para que el agente use el ratón y vea la pantalla.                                       | Concédelos solo si vas a usar Control del Mac. El último paso de la guía de primeros pasos («Prepara tu equipo») los pide de una vez.                                                 |
| El script dice «la firma de la app NO corresponde al certificado esperado» (o falla la comprobación del hash)          | El archivo no es el publicado o está corrupto.                                                             | No se instala nada. Vuelve a ejecutar el script; si se repite, no instales.                                                                                                           |
| «Lazunox solo está disponible para Mac con chip Apple»                                                                 | Tu Mac es de Intel.                                                                                        | Esta versión no funciona en él.                                                                                                                                                       |

## Los permisos no se activan (Mac)

Si macOS muestra el interruptor activo pero Lazunox indica que falta el permiso, el sistema podría tener registrada la firma de una versión anterior.

1. Abre Lazunox desde Aplicaciones. Si macOS te pidió volver a abrir la app, guarda tu trabajo y reiníciala. Pulsa **Revisar de nuevo**.
2. Si el problema continúa, abre **Los permisos no se activan → Reparar permisos…** en la preparación o en Ajustes. Lee la lista de permisos pendientes en la ventana de confirmación. Puedes cancelar sin cambiar nada.
3. **Restablecer** elimina la decisión anterior de macOS solo para los permisos que figuran en el aviso y siguen pendientes. No concede acceso. Pulsa **Dar permisos** y autoriza en macOS lo que quieras usar. Si falta otro permiso, vuelve a pulsar el botón.
4. Si macOS impide la reparación, ve a **Privacidad y seguridad**. En la lista del permiso pendiente, quita solo Lazunox con el botón menos y vuelve a añadir la copia de Aplicaciones. Si la app informa de un fallo del ayudante, revisa primero el diagnóstico del ayudante.

Para el control del Mac se revisan Accesibilidad (en algunas versiones, **Control de dispositivos y acceso a los datos**) y Grabación de pantalla. El acceso completo al disco es opcional y se gestiona por separado. La reparación no lo modifica.

## Desinstalar sin perder datos

- Con el script: `sh install.sh --uninstall`. Con Homebrew: `brew uninstall --cask lazunox`. A mano: arrastra Lazunox a la Papelera.
- Tus datos (sesiones, ajustes y tus claves de IA, que se guardan en un archivo que solo tu usuario puede leer) están en `~/Library/Application Support/Lazunox` y **nada de lo anterior los borra**.
  Si quieres eliminarlos del todo, borra esa carpeta tú a mano.

---

# Instalar en Windows (gratis, sin certificado de firma)

Windows 10/11 de 64 bits. El instalador **no está firmado** (no hay certificado de pago): si lo bajas desde el navegador, SmartScreen
puede mostrar «Windows protegió su PC». No es un fallo. Se puede pasar con dos clics (vía 1) o evitar con un comando (vía 2):

## Vía 1: descargar el instalador (.exe)

1. Descarga `Lazunox-Setup-X.Y.Z-x64.exe` y `SHA256SUMS` de `https://github.com/onyxcode-cl/onyxcode-desktop/releases/latest/download/` (o de la lista de archivos de la página de la release).
2. Ábrelo. Si sale el aviso azul **«Windows protegió su PC»**, pulsa **Más información** y luego **Ejecutar de todas formas**. Solo la primera vez.
3. Sigue el instalador: se instala solo para tu usuario, sin pedir administrador.
4. La primera vez que abras Lazunox, te da la bienvenida, revisa tu equipo y prepara lo que falta (el entorno aislado de Tareas incluido). Puede pedirte reiniciar el PC.
5. Opcional, comprueba el archivo: `Get-FileHash .\Lazunox-Setup-X.Y.Z-x64.exe -Algorithm SHA256` debe coincidir con su línea en `SHA256SUMS`.

**Al publicar:** `SHA256SUMS` de la release debe incluir también la línea del instalador de Windows (lo hace `scripts/publish-github.mjs`), si no el script de PowerShell se niega a instalar.

## Vía 2: PowerShell (para quien usa la terminal, sin avisos)

Abre PowerShell normal (NO «Ejecutar como administrador») y pega:

```powershell
irm https://raw.githubusercontent.com/onyxcode-cl/onyxcode-desktop/main/scripts/install/install.ps1 | iex
```

El script (`scripts/install/install.ps1`) descarga de GitHub (`https://github.com/onyxcode-cl/onyxcode-desktop`) el `SHA256SUMS` y `Lazunox-Setup-X.Y.Z-x64.exe`,
**comprueba el hash SHA-256** (si no coincide no instala nada), instala solo para tu usuario y borra los temporales. Lo que baja
PowerShell no lleva la marca «descargado de Internet», así que SmartScreen no salta. No usa administrador ni toca tus datos
(`%APPDATA%\Lazunox`).

Opciones: `-Version X.Y.Z`, `-DryRun` (muestra los pasos sin ejecutar nada), `-NoOpen`, `-Uninstall`.
Si lo prefieres, descárgalo y léelo antes: `.\install.ps1 -DryRun`.

## Qué avisos verás y qué hacer (Windows)

| Aviso                                                                            | Qué significa                                                                | Qué hacer                                                                                                                                                                                                                                                                          |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| «Windows protegió su PC» (SmartScreen), solo si bajas el `.exe` con el navegador | El instalador no está firmado con certificado de pago.                       | **Más información › Ejecutar de todas formas**, tras comprobar el hash. Con `install.ps1` no sale.                                                                                                                                                                                 |
| «El SHA-256 no coincide con el publicado»                                        | El archivo no es el publicado.                                               | No se instala nada. Repite; si se repite, no instales.                                                                                                                                                                                                                             |
| «Abre PowerShell normal, SIN «Ejecutar como administrador»»                      | `install.ps1` se niega a correr elevado.                                     | Ábrelo en una PowerShell normal.                                                                                                                                                                                                                                                   |
| Bienvenida de la primera vez («Prepara tu equipo»: entorno aislado de Tareas)    | Lazunox instala WSL y su distro aislada, la imagen viene en el instalador.   | Sigue los pasos de la tarjeta; si falta WSL o la virtualización, te explica cómo activarlos (puede pedir reiniciar). **Si actualizas a 0.5.9, el entorno aislado se reinstala y lo guardado dentro de esa distro fuera de `/opt/lazunox` se pierde** (tus carpetas de Windows no). |
| Control del PC / Control total                                                   | Permiso explícito por acción, y Control total además pide tu consentimiento. | Léelo antes de aceptar. Lazunox no debe correr como administrador: si lo abres así, Tareas y Control del PC se niegan a arrancar.                                                                                                                                                  |

## Qué publicar en GitHub (Mac y Windows, para quien publica)

Las personas usan los dos comandos de arriba, que bajan `install.sh` e `install.ps1` directamente del repositorio (rama `main`, carpeta
`scripts/install/`): no hay que copiar nada a ningún servidor. Cada release de GitHub debe llevar el `.dmg`, el instalador `.exe` y el
`SHA256SUMS` con una línea por cada uno (lo escribe `node scripts/publish-github.mjs`, ver `docs/RELEASE.md`). Si algún día se usa el
servidor propio, los dos scripts se copian a su raíz (`docs/VPS.md`).

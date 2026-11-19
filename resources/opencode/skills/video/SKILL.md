---
name: video
description: Úsala siempre que pidan un video, reel, promo, animación, clip, anuncio, historia para redes, video explicativo o con datos, o cambiar uno ya hecho. Compone HTML animado con GSAP, lo revisa con cuadros y crea el MP4 con las herramientas de video de la app, igual en Chat, Code y Overdrive.
---

# Video

El motor de la app (HyperFrames 0.9.64 + GSAP 3.15.0) abre tu `index.html` sin red, salta a cada cuadro de una línea de tiempo pausada y le saca una foto. Todo lo que se ve tiene que salir del tiempo de esa línea de tiempo. Por eso cada render es idéntico, en Mac y en Windows.

Usa solo `video_cuadros` y `video_render`. No ejecutes motores, no instales paquetes y no inventes comandos. Si las herramientas no existen, dilo y no prometas un MP4.

**La meta es movimiento real, no diapositivas.** Un video donde las escenas solo aparecen y desaparecen con un fundido está mal hecho, aunque se vea limpio.

## Sin pausas

Si piden un video, hazlo. No propongas tres historias ni esperes aprobación: decide tú con supuestos razonables y nómbralos al entregar. Pregunta solo si el pedido es ambiguo de verdad, por ejemplo si no sabes de qué negocio o producto se trata. Sin destino nombrado, el video es vertical de 15 s.

## Dónde va y cómo se entrega

- **Code:** una subcarpeta por video dentro de `./.lazunox/trabajo/` (por ejemplo `.lazunox/trabajo/promo-cafe/index.html`). Pasa `carpeta` (la ruta absoluta del proyecto abierto) a las dos herramientas.
- **Overdrive:** la misma estructura, sin pasar `carpeta`.
- **Chat:** puedes leer esta skill, sus referencias y los PNG de las herramientas de video; no puedes leer otros archivos ni escribirlos.
  - Un solo archivo: envía el `index.html` completo en `html` de `video_cuadros` (hasta 512 KB), con escenas `.clip` superpuestas, como el ejemplo de abajo.
  - Varios archivos: envía `archivos` como `{ruta: contenido}` con `index.html`, `compositions/*.html` y otros textos (`.css`, `.js`, `.json`, `.svg`). Hasta 64 archivos, 512 KiB cada uno y 4 MiB en total. Solo texto: fotos y audio entran por `fotos` y `audio` (abajo).
  - Usa `html` o `archivos`, nunca los dos en la misma llamada. La respuesta trae `composicion`: usa esa ruta tal cual en las llamadas siguientes y en `video_render`. Para corregir, envía `composicion` con otro `html` completo, o con `archivos` que traiga solo los archivos que cambian.
- **Estructura con varios archivos:** `index.html` en la raíz, una escena por archivo en `compositions/` y las fotos, fuentes y audio en `assets/`. Las reglas están en `references/formato.md` §5.
- `composicion` es siempre la ruta relativa del `index.html`, nunca la carpeta. No inventes rutas.

## El ciclo

1. **Tipo de video.** Lee la guía de su tipo (tabla al final). Si cuenta algo y dura más de unos 10 s, lee también `references/historia.md`.
2. **Especificación.** Escribe todo en números: tamaños, colores en hex, tiempos y eases, lo prohibido y los planos (`references/especificacion.md`). En Code y Overdrive guárdala como `SPEC.md` junto a `index.html`. En Chat va en tu razonamiento.
3. **Composición.** Escribe la composición completa, con el contrato de abajo y las reglas de movimiento.
4. **Cuadros.** Llama a `video_cuadros` con 1 a 6 `segundos`, por ejemplo `{"composicion":".lazunox/trabajo/promo/index.html","formato":"vertical","segundos":[0,1.2,3.9,6,9.5,14]}`.
   - Pide siempre el segundo 0, porque es la miniatura y nunca puede estar vacío.
   - Pide también un instante dentro del movimiento principal, uno en medio de cada transición y el final.
   - La herramienta revisa esos segundos, 8 instantes repartidos por todo el video y el inicio, la mitad y las transiciones de escenas y `.clip`. Mide también el porcentaje y los tramos casi quietos. Devuelve tus cuadros, una **hoja de contactos** con hasta 24 instantes repartidos (sirve para ver el movimiento, no solo instantes sueltos), `avisos` (segundo y problema, incluidos los de la revisión oficial de HyperFrames) y `cobertura` (cuánto del lienzo ocupa el contenido).
   - Si el video lleva fotos, pásalas aquí en `fotos` (sección Fotos). Quedan guardadas con la composición para las llamadas siguientes.
5. **Mira de verdad las imágenes.** Corrige todo junto, en este orden:
   1. texto cortado o fuera del lienzo;
   2. texto u objetos encimados;
   3. contraste;
   4. márgenes;
   5. encuadre y tramos muertos;
   6. errores de texto o cifras inventadas.

   Puedes hacer como máximo **3 rondas de cuadros**. Cómo juzgar los cuadros está en `references/revision.md`.
   - Si no puedes ver imágenes, dilo. No afirmes que hiciste una revisión visual.
   - No descartes los avisos de texto tapado o escena vacía como «estructurales»: corrige o explica a la persona el instante concreto antes de entregar. No digas «el texto se lee bien» sin comprobarlo. Si una salida intencional provoca un aviso de área segura, compruébala y explícala. Los avisos oficiales esperables (estructura de un solo archivo, recorte de un acercamiento de cámara) están en `references/formato.md` §13; cualquier otro se corrige.
6. **Render.** Llama a `video_render` solo después de mirar y corregir: `{"composicion":"…/index.html","formato":"vertical","duracion":15,"fps":30,"nombre":"promo"}`.
   - Una corrección de la misma `composicion` reemplaza su MP4 aunque cambies `nombre`. Solo si la persona pide otra versión aparte usa `nueva_version: true`. Conserva la composición devuelta al corregir.
   - `duracion` es igual a `data-duration` de la raíz y es múltiplo de 1/30.
   - Agrega la música o el audio de la persona aquí en `audio` (sección Audio). Una promo lleva música por defecto, salvo que la persona diga que no.
   - Mira los 3 cuadros de control y los avisos que devuelve. Comprueba `adjuntos`: si falta alguna imagen, dilo y no afirmes haberla visto. No entregues con avisos pendientes sin corregirlos o explicarlos.
7. **Entrega** en una línea: el enlace a `ruta` · la duración en segundos · el peso calculado desde `bytes` (KB = 1000 bytes, MB = 1 000 000 bytes). Luego, en palabras simples, di qué supuestos tomaste y qué quedó pendiente. La revisión es por muestreo y no cubre cada cuadro; no lo presentes como si lo fuera.

## Contrato mínimo

El detalle y los errores de la herramienta están en `references/formato.md`.

1. La raíz tiene `data-composition-id="main"`, `data-start="0"`, `data-duration`, `data-width`, `data-height` y `data-fps="30"`.
   - El tamaño es el del formato.
   - `html`, `body` y la raíz miden exactamente eso, con `margin: 0` y `overflow: hidden`.
   - La duración máxima es 120 s.
2. Carga GSAP exactamente con `<script src="assets/vendor/gsap.min.js"></script>`, solo en `index.html`. La app lo sirve en esa ruta aunque el archivo no exista en tu carpeta: no lo copies ni lo bajes. Es solo el núcleo y no hay plugins (nada de SplitText). La ruta antigua `../node_modules/gsap/dist/gsap.min.js` funciona, pero la revisión oficial la marca con un aviso.
3. Crea una línea de tiempo `gsap.timeline({ paused: true })` y regístrala **después** de sus tweens: `window.__timelines["main"] = tl`. Nunca uses `tl.play()`.
4. Todo es función del tiempo. No uses `Date.now()`, `Math.random()` sin semilla, `setTimeout`, `setInterval` ni `requestAnimationFrame` como reloj. Tampoco `fetch` ni `repeat: -1`: las repeticiones son finitas.
5. Cada elemento con tiempo lleva `class="clip"` con `data-start` y `data-duration` en segundos, y se ve en [inicio, inicio + duración). El orden de pintura lo da `z-index`.
6. Nunca animes `display`, `visibility` ni `autoAlpha` de un `.clip`; anima un hijo.
7. Usa `fromTo`, no `from`, porque el motor salta hacia atrás y hacia adelante. **Pero solo el primer tween de cada propiedad de un elemento es `fromTo`:** los siguientes sobre esa misma propiedad (la salida de un título, el segundo cambio de color del fondo) van con `tl.to(…)`. Un `fromTo` posterior pinta su punto de partida al armarse y tapa el cuadro 0: el fondo sale con el color de la mitad del video y los textos que salen después aparecen encimados al inicio. No pongas `transform` en el CSS de algo que GSAP transforma. Anima `x`, `y`, `scale`, `rotation`, `opacity`, `filter` y `clipPath`, nunca `left`, `top`, `width`, `height` ni `letterSpacing`.
8. Pon cada tween en un segundo absoluto: `tl.fromTo(el, {…}, {…}, 2.4)`.
9. La composición no tiene red: nada de URL, CDN, fuentes remotas ni iframes. Las rutas son relativas y sin `/` al inicio (`assets/fotos/x.jpg`), y la carpeta no puede tener enlaces simbólicos.
10. Fuentes. Sin archivo funcionan dos grupos, siempre con una de respaldo:
    - las que la app incluye sin red (solo estilo normal, sin cursiva): `Inter`, `Montserrat`, `Outfit`, `Nunito`, `Poppins`, `Roboto`, `Lato`, `Playfair Display` (pesos 400, 700 y 900); `Oswald`, `Open Sans`, `EB Garamond`, `Space Mono`, `IBM Plex Mono`, `JetBrains Mono`, `Source Code Pro`, `Noto Sans JP` (400 y 700); `League Gothic` y `Archivo Black` (solo 400). Otro peso se simula y se ve distinto;
    - las comunes a Mac y Windows: `Arial`, `Arial Black`, `Verdana`, `Tahoma`, `Trebuchet MS`, `Georgia`, `Times New Roman`, `Courier New` o `Impact`.
    - Otra fuente necesita `@font-face` a un archivo de `assets/fonts/` que ya esté en el proyecto o que entregó la persona (en Chat no se pueden enviar archivos de fuente).
    - `line-height` va entre 1.15 y 1.25 (Arial Black necesita más).
11. Los IDs son únicos. Escribe tus sujetos en HTML; las piezas solo añaden sus detalles de vapor, reloj, mapa y composición al construir la escena.

## Movimiento real: usa las piezas

**Si el pedido trae horario, apertura o dirección, usa `reloj`, `cartelAbierto` y `pinMapa` para esos datos. Si trae comida o bebida, haz actuar al producto con `dorar`, `vapor` o `servir` en una escena propia, no de fondo.**

**Receta obligatoria por escena:** usa `escenaFoto` para cámara con movimiento continuo durante toda la escena, una pieza que cambie el estado del producto y `transformarEn` para entrada y salida con causa. Cierra con `escenaCierre`. Escribe animaciones a mano solo para lo que no cubra una pieza; los detalles están en `references/movimiento.md`.

Carga después de GSAP `<script src="assets/vendor/lazunox-piezas.js"></script>`. La app sirve la biblioteca con licencia MIT, sin red; no la copies ni la bajes. Usa `const P = LazunoxPiezas`. Todas reciben `(tl, elementoOSelector, opciones)` y devuelven el elemento. `inicio` es un segundo absoluto (por defecto 0); `duracion` es positiva. Nunca crean otra línea de tiempo ni la reproducen.

| Pieza | Para qué | Ejemplo |
| --- | --- | --- |
| `dorar` | Foto o figura que toma color, volumen, brillo y calor | `P.dorar(tl,'#pan',{inicio:0,duracion:3})` |
| `vapor` | Tres columnas que suben y se disipan | `P.vapor(tl,'#taza',{inicio:1,duracion:4})` |
| `servir` | Caída con rebote; sombra opcional por selector | `P.servir(tl,'#pan',{sombra:'#sombra'})` |
| `armar` | Junta los hijos `data-parte` en su posición final | `P.armar(tl,'#producto',{duracion:3})` |
| `llenar` | Recorta el líquido desde abajo y vierte un chorro | `P.llenar(tl,'#vaso',{color:'#a25a2a',nivel:88})` |
| `sellar` | Cierra hijos `data-pliegue`, o solapa y sello | `P.sellar(tl,'#bolsa',{inicio:6,duracion:2})` |
| `cartelAbierto` | Gira el cartel de CERRADO a ABIERTO | `P.cartelAbierto(tl,'#cartel',{inicio:1})` |
| `reloj` | Dibuja reloj, mueve ambas agujas y muestra la hora | `P.reloj(tl,'#reloj',{desde:8,hasta:20})` |
| `pinMapa` | Dibuja calles sin red y deja caer un pin con onda | `P.pinMapa(tl,'#mapa',{inicio:4,duracion:2})` |
| `contador` | Cuenta cifras; admite prefijo, sufijo y decimales | `P.contador(tl,'#precio',{hasta:2490,prefijo:'$'})` |
| `transformarEn` | El objeto crece hasta cubrir y revelar otra escena | `P.transformarEn(tl,'#pan',{inicio:4.7,duracion:.8,siguiente:'#cierre',color:'#183e35'})` |
| `escenaFoto` | Foto a sangre, cámara y titular en la zona segura inferior | `P.escenaFoto(tl,'#escena',{titulo:'Pan recién hecho',rotulo:'PANADERÍA',duracion:5})` |
| `escenaCierre` | Marca, dato y llamado repartidos en el alto | `P.escenaCierre(tl,'#cierre',{inicio:10,duracion:5,marca:'La marca',dato:'Tu dato',llamada:'Ven a conocernos'})` |

- Escribe los elementos en HTML con su tamaño y posición finales. `dorar` admite un hijo `data-superficie`; `llenar`, un hijo `data-liquido`. Si faltan, las piezas usan el elemento o añaden sus detalles al construir la composición. No añadas esos detalles a mano.
- `escenaFoto` necesita una foto o figura hija `data-foto`; la recorta y adapta al lienzo. Las dos escenas detectan vertical, cuadrado u horizontal según su caja. Opciones comunes: `fondo`, `tinta`, `fuente`. No coloques texto adicional encima del titular.
- No animes con dos piezas la misma propiedad del mismo elemento a la vez. Para combinar cámara y producto, usa elementos distintos (como abajo). La transformación final conserva el estado que ya alcanzó el objeto.
- **Nunca un cuadro vacío:** conserva fondos y solapa escenas 0,2–0,6 s; `siguiente` debe tener su `.clip` y empezar durante la transformación. El primer titular ya se lee en el segundo 0.
- Un título asentado queda fijo; la cámara, producto o fondo sigue actuando. La última línea se sostiene al menos 2 s. Comprueba los avisos de quietud y mira también los cambios de estado, no solo las entradas de texto.

## Formatos y márgenes

| Formato | Tamaño | Cuándo | Texto mínimo cuerpo/título | Margen |
| --- | --- | --- | --- | --- |
| `vertical` | 1080×1920 | Reels, historias, TikTok, o sin destino | 48/80 px | 90 px a los lados; texto y sujeto entre 200 y 1330 px de alto; debajo, solo decoración |
| `cuadrado` | 1080×1080 | Una publicación cuadrada | 48/80 px | 54 px |
| `horizontal` | 1920×1080 | YouTube, pantallas, presentaciones | 40/72 px | 54 px |

Sigue el destino que nombren. La duración por defecto es 15 s y la máxima, 120 s, a 30 fps. Usa como máximo 2 familias tipográficas y contraste fuerte. Cada escena lleva un elemento visual además del texto: una forma, un dibujo en CSS o SVG, o una foto. Si la cobertura baja del 60 %, abre el diseño hacia los bordes con algo que tenga caja.

## Fotos

Para comida, un local o un producto real, busca 2–3 fotos del sujeto antes de componer, aunque no pidan fotos. Una foto genérica del producto (pan, empanadas, café) es justo lo que se quiere; no tiene que ser del negocio ni de la ciudad exactos. Si la persona pide fotos o un lugar real, también usa imágenes reales: primero las de la persona; si faltan, busca en la web. Para video vale cualquier licencia, sin créditos; la responsabilidad del uso es del dueño del video.

1. Fotos sin personas reconocibles en primer plano, salvo que la persona las pida explícitamente o las entregue. Define sujeto y orientación. Usa fotos genéricas del tema (café, pan, interior); nunca presentes lugares, locales o personas reconocibles como propios de la persona, salvo fotos aportadas o una identidad solicitada (como Fortnite).
2. Busca con `documentos_imagenes_buscar`, `uso:"video"`, 2–3 consultas y requisitos (en Code, `carpeta`). Usa el buscador general elegido en Ajustes: Serper (Google Imágenes) o Brave. Compara la hoja numerada, amplía 1–2 finalistas con `documentos_imagenes_ver` y prepara la elegida con `documentos_imagenes_usar` y `evaluation:{mode:"visual",observed,meets:[],doubts}`. Usa su id. Puedes elegir ninguna.
3. Sin clave, insiste antes de rendirte: la herramienta reintenta consultas cortas del sujeto en inglés y español en catálogos públicos. Si sigue sin fotos, prueba otra búsqueda corta y luego `websearch`, `webfetch` o el navegador en fuentes que respondan sin clave (Wikimedia, Openverse). No uses el buscador de Unsplash: requiere clave y Source fue retirado. Obtén la URL HTTPS del archivo original JPG/PNG/WebP/GIF. No raspes buscadores de imágenes ni eludas restricciones de descarga.
4. Mira la foto antes de elegirla; no uses miniaturas ni marcas de agua. Descarta las que no muestran el producto, pero no una foto útil solo por ser genérica. No afirmes una variedad regional que no puedes verificar. Pasa la URL en `fotos[].origen`; la app descarga desde main (20 MiB, 40 megapíxeles), valida y guarda en `assets/`. La extensión de `destino` debe coincidir con el tipo real. La URL queda como dato de procedencia; el HTML sigue sin red.

**Cómo entra la foto (igual en Chat, Code y Overdrive):** en `video_cuadros` pasa `fotos: [{"origen": "<id de documentos_imagenes_usar>", "destino": "assets/fotos/pan.jpg"}]`.
- `origen` puede ser la URL HTTPS pública del archivo original, el id que aprobó `documentos_imagenes_usar`, el nombre o id de una foto que adjuntó la persona en Chat, o la ruta relativa de una foto que ya está en el proyecto o la tarea.
- `destino` va siempre dentro de `assets/` y termina en `.jpg`, `.jpeg`, `.png`, `.webp` o `.gif`. Hasta 24 fotos.
- La app copia la foto junto a la composición y la conserva para las llamadas siguientes: no hace falta repetir `fotos` si no cambias de foto.
- En la composición úsala con `<img src="assets/fotos/pan.jpg" alt="…">` y `object-fit: cover`, dentro de un envoltorio que recorta, con un hijo que se mueve.
- En el HTML nunca pongas una URL remota, una miniatura ni un base64 pegado a mano: usa la ruta local de `destino`.
- Sin visión, sin red o sin una candidata válida, hazlo con formas, color y tipografía, y explica la ausencia. No cambies una foto real por un dibujo sin avisar.

## Audio

- El audio de la persona tiene prioridad; si no hay, busca música adecuada con `video_musica_buscar` (1 o 2 palabras en inglés de género o ánimo, por ejemplo `{"consulta":"acoustic","limite":6}`). Una promo lleva música por defecto, salvo que la persona diga que no. Elige una pista con duración suficiente y pasa su `origen` HTTPS en `audio` con recorte y fundidos. No descargues de plataformas que lo impiden, no generes voces ni hagas sonido con código.
- Música de cualquier licencia, igual que las fotos: no descartes una pista por licencia; la responsabilidad es del dueño del video. Solo si `noComercial` es true menciona en una línea la `licenciaFrase` exacta que devuelve la búsqueda, sin reinterpretarla ni bloquear el video.
- Formatos: `.mp3`, `.m4a`, `.wav`, `.aac` o `.ogg`, hasta 16 pistas (50 MiB por descarga web). `video_render` las mezcla en el MP4 (AAC). `video_cuadros` no suena: admite `audio` para preparar los archivos, y debes repetir la lista en `video_render` para mezclarlos.
- **Forma principal (sirve en los tres modos):** en `video_render` pasa `audio: [{"origen": "…", "inicio": 0, "desde": 8, "hasta": 23, "volumen": 0.8, "fundidoEntrada": 0.4, "fundidoSalida": 1.5}]`.
  - `origen`: URL HTTPS pública devuelta por la búsqueda, o en Chat, el nombre o id del archivo que adjuntó la persona; en Code y Overdrive, la ruta relativa del archivo en el proyecto o la tarea.
  - `inicio`: segundo del video en que empieza a sonar (menor que la duración). `desde` y `hasta`: el tramo del archivo que suena (`hasta` es un segundo del archivo, no una duración). `volumen`: de 0 a 3.98, 1 = sin cambio. Fundidos en segundos. Todo es opcional salvo `origen`.
- **Otra forma (Code y Overdrive):** con el archivo dentro de `assets/audio/` de la composición, un `<audio id="…" class="clip" src="assets/audio/x.mp3">` con `data-start`, `data-duration`, `data-media-start` (el recorte), `data-volume` y `data-fade-in`/`data-fade-out`. Nunca uses `play()` ni `pause()`. No mezcles las dos formas para la misma pista: sonaría dos veces.
- Detalle, sincronía y niveles: `references/sonido.md`.
- La respuesta de `video_render` trae `audio` (códec y duración) cuando el MP4 tiene sonido. Si no lo trae, salió mudo: díselo a la persona y conserva su archivo intacto.
- Si la persona pide silencio, respétalo. Si falla una descarga, prueba otra pista. Si la búsqueda sigue sin pistas o el MP4 quedó mudo, explícalo.

## Sin créditos

- No pongas créditos ni pies de foto, salvo que la persona los pida.
- No agregues subtítulos ni logos inventados. Sin el archivo del logo, escribe el nombre.
- No uses videos generados por modelos.
- Días, precios, horarios y cifras: solo los que dio la persona; si faltan, déjalos fuera. Nunca inventes «todos los días».
- Escribe en español neutro con «tú», o en la variante que usa la persona. Si no usó voseo, escribe «Ven», «Pasa», «Pruébalo», «Tienes»; evita «Vení», «Pasá», «Probalo», «Tenés».

## Ejemplo completo: 15 s con piezas

Funciona tal cual con figuras originales, sin fotos ni audio. Para un pedido con fotos, cambia las figuras `data-foto` por `<img data-foto src="assets/fotos/pan.jpg" alt="Pan">` y prepara `fotos` con la herramienta. En una promo agrega la pista en `video_render`. Ejemplo para una panadería que anuncia apertura, horario de 8 a 20 y dirección Av. Siempre Viva 742: el pan se dora en su escena propia; después actúan el cartel, el reloj y el pin. Usa esos datos solo si vienen en el pedido.

```html
<!doctype html><html lang="es"><head><meta charset="utf-8">
<style>
*{box-sizing:border-box}html,body{margin:0;width:1080px;height:1920px;overflow:hidden}
#main{position:relative;width:1080px;height:1920px;overflow:hidden;background:#183e35}
.clip{position:absolute;inset:0}.producto{position:absolute;left:20%;top:28%;width:60%;height:34%}
#pan{border-radius:48% 48% 20% 20%;background:radial-gradient(ellipse at 40% 30%,#ffdf9b,#b97736);box-shadow:0 35px 30px #0004}
#pan span{position:absolute;top:22%;left:22%;width:56%;height:40%;border-top:18px solid #ffe6ac;border-bottom:18px solid #ffe6ac;border-radius:50%}
#cartel{position:absolute;left:12%;top:18%;width:76%;height:18%}#hora{position:absolute;left:26%;top:38%;width:48%;height:27%}#mapa{position:absolute;left:60%;top:46%;width:31%;height:18%}
</style></head><body>
<div id="main" data-composition-id="main" data-start="0" data-width="1080" data-height="1920" data-duration="15" data-fps="30">
<section id="horno" class="clip" data-start="0" data-duration="5.5" style="z-index:1">
<svg data-foto viewBox="0 0 1080 1920"><rect width="1080" height="1920" fill="#853e2c"/><path d="M80 1100V720a460 460 0 0 1 920 0v380" fill="#231810" stroke="#b56138" stroke-width="60"/><path d="M120 1090h840" stroke="#efa44e" stroke-width="24"/></svg>
<div id="pan" class="producto"><span></span></div>
</section>
<section id="mesa" class="clip" data-start="5.1" data-duration="5.5" style="z-index:2">
<svg data-foto viewBox="0 0 1080 1920"><rect width="1080" height="1920" fill="#9b592e"/><path d="M0 1400Q540 1150 1080 1400v520H0" fill="#713d25"/></svg>
<div id="cartel"></div><div id="hora"></div>
</section>
<section id="cierre" class="clip" data-start="10.2" data-duration="4.8" style="z-index:3"><div id="mapa"></div></section>
</div>
<script src="assets/vendor/gsap.min.js"></script>
<script src="assets/vendor/lazunox-piezas.js"></script>
<script>
const P=LazunoxPiezas,tl=gsap.timeline({paused:true});
P.escenaFoto(tl,'#horno',{titulo:'Pan recién hecho',rotulo:'PANADERÍA',duracion:5.5});
P.dorar(tl,'#pan',{inicio:0,duracion:3.8});
P.vapor(tl,'#pan',{inicio:1.5,duracion:3.8});
P.transformarEn(tl,'#pan',{inicio:4.7,duracion:.8,siguiente:'#mesa',color:'#9b592e'});
P.escenaFoto(tl,'#mesa',{inicio:5.1,duracion:5.5,titulo:'',rotulo:'DE 8 A 20'});
P.cartelAbierto(tl,'#cartel',{inicio:5.6,duracion:2});
P.reloj(tl,'#hora',{inicio:6,duracion:3.5,desde:8,hasta:20});
P.transformarEn(tl,'#cartel',{inicio:9.8,duracion:.8,siguiente:'#cierre',color:'#183e35'});
P.escenaCierre(tl,'#cierre',{inicio:10.2,duracion:4.8,marca:'Tu panadería',dato:'Av. Siempre Viva 742',llamada:'Ven a probarlo'});
P.pinMapa(tl,'#mapa',{inicio:10.8,duracion:3});
window.__timelines={main:tl};
</script></body></html>
```

## Si faltan piezas

La herramienta pide el consentimiento de descarga a través de la app.

- Si la persona elige «Ahora no», responde: `No se instalaron las piezas de video: elegiste «Ahora no». Puedes pedirlo de nuevo cuando quieras instalarlas.`
- Si la instalación no termina: `Faltan piezas de video; no se pudo completar la instalación.`
- Si falta el runtime: `Falta el Node de la app para renderizar video.`
- También puede decir: `El video no está disponible en este equipo.`

Explica el motivo con palabras simples y ofrece reintentar desde la app cuando corresponda. No uses la terminal, instaladores globales ni rutas alternativas para instalar. Una cancelación o un tiempo agotado no produjo un video terminado.

## Qué leer

| El pedido | Lee |
| --- | --- |
| Promo, lanzamiento, anuncio, una función, un negocio | `references/types/promo.md` |
| Vertical o clip para redes | `references/types/vertical.md` |
| Explicativo, tutorial, «cómo funciona» | `references/types/explicativo.md` |
| Números, gráficos, datos | `references/types/datos.md` |
| Un video que cuenta algo (más de unos 10 s) | `references/historia.md` |
| Pasar el pedido a números y planos | `references/especificacion.md` |
| Movimiento: eases, títulos, transiciones, ritmo, cambios que pide la persona | `references/movimiento.md` |
| El estilo de una marca o de una referencia; paleta y fuentes | `references/estilo.md` |
| Tipografía cinética, un lugar real, un sitio web, un cambio de código | `references/cine.md` |
| Tarjetas sobre un video de una persona hablando | `references/overlays.md` |
| Escenas en archivos, atributos, fuentes, GSAP, CSS, canvas, medios, errores de la herramienta | `references/formato.md` |
| Música buscada, audio de la persona, voz o efectos | `references/sonido.md` |
| Cómo revisar los cuadros y escribir la nota de entrega | `references/revision.md` |

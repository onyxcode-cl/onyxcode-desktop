# Animación original con HTML, CSS y JavaScript

Empieza por la idea que debería quedar en la memoria. Busca una acción que la exprese. En un velero, la ráfaga infla la vela, el casco gana velocidad y la estela se alarga. En una batería, el nivel y la cifra cambian juntos. En un anuncio de software, una operación real puede explicar más que una lista de funciones.

## Del guion al movimiento

Elige cómo contar la idea según el público. Puedes empezar por un resultado sorprendente y descubrir cómo se logró, acompañar una transformación o comparar dos estados. Si hay una referencia, estudia cómo guía la vista y adapta el recurso al mensaje. Diseña la composición a medida, incluso si solo lleva palabras y formas.

- **Encuadre.** Decide qué se reconoce en el primer cuadro, qué cambia durante el plano y qué queda al cortar. Varía escala, perspectiva y duración cuando cambie la intención. Conserva un elemento que oriente al pasar de un plano a otro.
- **Jerarquía editorial.** Separa el titular, el detalle y la acción por tamaño, peso y espacio. Un acento puede destacar la palabra que cambia el sentido. Al comparar cifras confirmadas, revélalas por etapas con sus unidades y deja tiempo para verlas juntas.
- **Coreografía.** Decide qué inicia el movimiento y qué responde. Puedes variar la amplitud y la densidad de una onda para expresar intensidad o prolongar un trazo hacia la escena siguiente. Una onda decorativa solo representa el audio si se calcula con datos reales. Deja quieto el texto mientras se lee.
- **Uniones.** Si dos piezas se tocan, calcula su punto de contacto en cada instante a partir de la misma variable de progreso. Agrupa las piezas que se desplazan juntas. Comprueba el cuadro intermedio y el instante en que aparece cada pieza. Si una parte queda flotando, corrige su origen y su tiempo de entrada.
- **Cierre.** Resuelve la idea con el resultado visible. Si escribir forma parte de la acción, puedes revelar el texto al teclear y sostenerlo completo. En un ciclo continuo comprueba la unión con el inicio sin duplicar el primer cuadro.

Si piden voz, escribe para el oído. La locución puede explicar por qué importa lo que vemos. Haz coincidir cada acción con la frase correspondiente de `narracion` o los tiempos conocidos de la grabación. Si piden subtítulos, usa esos mismos intervalos en los `.clip` del texto, con espacio y contraste propios. Sin voz, ajusta el ritmo a la lectura y a la acción. Revisa si el resultado se entiende en silencio.

## Demostrar una interfaz

Usa capturas reales mediante `fotos` o, solo en Code y Overdrive, una grabación local autorizada en `assets/video/`. Conserva etiquetas, estados y datos. Si falta una pantalla indispensable, pide la captura concreta. Si basta con explicar el concepto, ilústralo como esquema y aclara su alcance. Nunca presentes una maqueta o un resultado inventado como parte del producto real.

Muestra contexto suficiente para ubicar el control. Para acercarte, mueve el contenedor que agrupa captura y cursor. Comprueba que el puntero llegue al control correcto y que el cambio de estado ocurra después de la acción. Detén la cámara para leer la respuesta. En vertical, recorta el área útil sin perder las etiquetas necesarias.

## Elegir el medio

Usa HTML y CSS para distribuir textos y mantenerlos en el DOM, donde se revisan tamaño y márgenes. Usa SVG para trazos y formas articuladas, Canvas 2D para muchos elementos que se redibujan. En un mecanismo conserva las uniones. En un salto anticipa el impulso, dibuja el arco y ajusta la sombra al aterrizaje. Para filamentos con código propio consulta [Hilo](hilo.md).

## Componer con una foto real de internet

Identifica primero qué debe poder reconocer quien mira. Para una especie contrasta la ficha y el animal visible. Para un monumento contrasta el nombre, la ciudad y los rasgos arquitectónicos. Para un paisaje confirma el lugar y el encuadre. Una foto tomada en una reserva llamada «Pingüino de Humboldt» puede mostrar otro animal. Un edificio cercano a la Torre Eiffel puede aparecer en los resultados sin que la torre sea visible.

### Ejemplo de búsqueda

Para «un pingüino de Humboldt de perfil en la costa, sin personas», envía estos campos a `chat_fotos_imagenes_buscar` en Chat o a `documentos_imagenes_buscar` en Overdrive. En Code añade `carpeta` en cada paso. Ajusta el tamaño al área de la foto después del recorte y al mayor acercamiento previsto.

```json
{
  "uso": "video",
  "queries": [
    "pingüino de Humboldt perfil costa sin personas",
    "Humboldt penguin side view rocky shore"
  ],
  "requirements": {
    "subject": "pingüino de Humboldt",
    "usage": "Plano de perfil con espacio hacia donde mira el animal",
    "required": ["pingüino de Humboldt", "perfil", "costa"],
    "excluded": ["personas", "ilustración", "marca de agua"],
    "realPhoto": true,
    "orientation": "horizontal"
  },
  "minWidth": 1400,
  "minHeight": 900
}
```

Compara la hoja numerada y amplía una o dos finalistas con `imagenes_ver` del mismo servidor. Usa los identificadores reales en `ids`. La posición en la hoja no es un identificador. Revisa la ficha de origen, el sujeto, las exclusiones, la nitidez y el espacio libre para la composición. Si el pedido dice «sin personas», descarta incluso las que aparecen a lo lejos. Una foto rotulada con otra especie se descarta aunque se parezca.

Prepara la foto ampliada con `imagenes_usar` del mismo servidor y `uso: "video"`. Escribe en `evaluation.observed` lo que ves, en `evaluation.meets` qué requisitos verificaste y en `evaluation.doubts` cualquier duda pendiente. Si la duda afecta a la identidad o a una exclusión, vuelve a buscar antes de preparar la foto. Si se pidió una toma exacta y solo aparecen otras del mismo lugar, solicita el enlace o el archivo de la toma.

### Del recurso a la escena

1. En `video_cuadros` vincula la foto preparada mediante `fotos[].origen`. En Chat conserva el `source` con el prefijo `imagen:`. En Code y Overdrive usa el `id` o `path` entregado. Elige un `destino` como `assets/fotos/costa.jpg` y usa esa ruta relativa en `<img>`.
2. Dibuja el plano a partir de la imagen. En una composición vertical una foto horizontal puede ocupar una ventana ancha. Ajusta `object-position` al ojo del animal, deja aire frente al pico y reserva el espacio inferior para la gráfica. Si el sujeto no cabe con `cover`, usa `contain` sobre un fondo que continúe la paleta. Evita deformar anatomía o arquitectura.
3. Da a la animación una función. Por ejemplo, extiende en SVG la curva de la orilla hacia el siguiente plano mientras la cámara recorre la costa. Para un monumento puedes trazar el perfil de un arco. Para un paisaje puedes revelar el relieve por planos. Si se pidió una toma limpia, conserva la foto sin rótulos ni adornos. Distingue el movimiento de cámara sobre una foto de una filmación real.
4. Comprueba el cuadro inicial, el máximo acercamiento, la transición y el cierre. En los cuatro debe quedar claro qué se está mostrando. Corrige recortes que oculten el rasgo distintivo, texto sobre la cara o el motivo y pérdida de nitidez. Revisa de nuevo después de exportar.

## Un solo reloj

- Monta los elementos una sola vez. Registra la línea de tiempo pausada de GSAP con la duración completa en `window.__timelines.main`. Los estilos estáticos y los colores van en CSS. Usa GSAP para los movimientos que puedas describir con interpolaciones.
- Para una curva, una simulación o un dibujo propio, define en el documento raíz la función opcional `window.lazunoxFrame(t)`. El motor la ejecuta después de mover la línea de tiempo. `t` es el tiempo absoluto del video en segundos, incluso si el plano empieza más tarde. Para tiempo local usa `Math.max(0, t - inicio)`.
- Si prefieres `@keyframes` o Web Animations API, añade `data-lazunox-clock="css"` a la raíz `data-composition-id="main"`. Crea las animaciones una sola vez, con duración finita y relleno `both`. Después de ejecutar la función, el motor pausa las animaciones del documento y fija su `currentTime` en `t * 1000` milisegundos. Programa los retrasos desde el segundo cero del video.
- La función es síncrona. Calcula cada posición directamente desde `t` y los datos iniciales. El motor puede saltar de 4 s a 1 s y volver a 4 s. Evita acumular desplazamientos, leer el reloj, disparar temporizadores, pedir datos o devolver una promesa. Asigna cada propiedad a un único responsable, GSAP o la función. No dupliques el dibujo con otro evento.
- Si usas Canvas, fija su resolución interna al tamaño del lienzo, restaura la transformación y limpia el cuadro antes de dibujar. Precalcula los valores aleatorios con una semilla fija. Si todos los objetos se dibujan en la función, `tl.to({}, {duration: D}, 0)` da al reloj la duración `D`.

## Ejemplo autónomo de seis segundos

Una ilustración cuadrada de un velero. La silueta ocupa más del 40 % del ancho. La costa se desplaza lentamente mientras las olas cercanas pasan más rápido. La altura y el ángulo del casco salen de la misma curva que dibuja el agua. Adapta la técnica al tema, la paleta y el ritmo que pida la persona.

```html
<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <title>Una ráfaga en la bahía</title>
  <style>
    html, body, #main { margin: 0; width: 1080px; height: 1080px; overflow: hidden; }
    #main { position: relative; background: #ffc699; }
    svg { display: block; width: 100%; height: 100%; }
    .tinta { fill: #143844; }
    .lona { fill: #fff6d9; }
    .espuma { fill: none; stroke: #b8f5df; stroke-width: 9; stroke-linecap: round; }
  </style>
</head>
<body>
<div id="main" data-composition-id="main" data-start="0" data-duration="6"
     data-width="1080" data-height="1080" data-fps="30">
  <svg class="clip" data-start="0" data-duration="6" viewBox="0 0 1080 1080"
       role="img" aria-label="Velero de casco rojo cruzando una bahía al atardecer">
    <circle cx="824" cy="240" r="174" fill="#ffed9b"/>
    <path id="costa" fill="#bd6560"
          d="M0 390 Q130 308 246 433 L440 524 Q600 536 706 452 Q945 298 1210 440 V754 H0Z"/>
    <path fill="#584962" d="M0 467 Q145 420 320 555 T720 549 Q916 492 1080 506 V744 H0Z"/>
    <path id="bahia" fill="#278782"/>
    <g id="barco">
      <path id="estela" class="espuma"/>
      <path class="tinta" d="M-14 -438 H-3 V-70 H-14Z"/>
      <path fill="#e34929" d="M-3 -438 L86 -414 L-3 -394Z"/>
      <path id="vela" class="lona"/>
      <path fill="#ff962e" d="M14 -365 Q76 -210 184 -122 L14 -122Z"/>
      <path class="tinta" d="M-231 -98 Q-12 -65 231 -108 L151 40 H-159Z"/>
      <path fill="#ed492c" d="M-209 -76 Q-18 -43 209 -85 L149 32 H-153Z"/>
      <path class="lona" d="M-190 -53 Q-18 -20 190 -62 L181 -46 Q-18 -7 -182 -38Z"/>
    </g>
    <path id="ola" fill="#0a5a68"/>
    <path id="primerPlano" fill="#063c4c"/>
  </svg>
</div>
<script src="assets/vendor/gsap.min.js"></script>
<script>
  const tl = gsap.timeline({ paused: true })
  tl.fromTo('#costa', { x: 0 }, { x: -118, duration: 6, ease: 'none' }, 0)
  window.__timelines = { main: tl }

  const nodo = id => document.getElementById(id)
  const { sin, cos, atan, PI } = Math
  const agua = (x, t) => 724 + 31 * sin(x / 124 + 2.7 * t) + 9 * cos(x / 61 + 3.2 * t)
  function superficie(id, altura) {
    let d = 'M0 1080'
    for (let x = 0; x <= 1080; x += 12) d += ' L' + x + ' ' + altura(x).toFixed(2)
    nodo(id).setAttribute('d', d + ' L1080 1080Z')
  }
  window.lazunoxFrame = function (t) {
    const u = t / 6
    const viento = sin(PI * u) ** 2
    const x = 330 + 420 * (u - sin(2 * PI * u) / (2 * PI))
    const y = agua(x, t)
    const giro = atan((agua(x + 130, t) - agua(x - 130, t)) / 260) * 180 / PI
    nodo('barco').setAttribute('transform', 'translate(' + x + ' ' + y + ') rotate(' + giro + ')')
    const pliegue = 94 + 130 * viento
    nodo('vela').setAttribute('d', 'M-26 -411 Q-' + pliegue + ' -250 -209 -123 L-26 -112Z')
    const cola = 250 + 110 * viento
    nodo('estela').setAttribute('d', 'M-167 -17 Q-216 -38 -' + cola + ' -28')
    superficie('bahia', px => 577 + 14 * sin(px / 142 + 1.3 * t))
    superficie('ola', px => agua(px, t))
    superficie('primerPlano', px => 918 + 58 * sin(px / 109 + 3.8 * t))
  }
  window.lazunoxFrame(0)
</script>
</body>
</html>
```

## Revisar y exportar

En Chat envía el documento en `html` de `video_cuadros`. Si separas el diseño y la animación, usa `archivos` con `index.html`, `estilo.css` y `escena.js`, enlazados mediante rutas relativas. En Code y Overdrive guarda esos archivos en la carpeta del video y pasa la ruta relativa de `index.html` en `composicion`. En Code incluye además `carpeta` en ambas llamadas.

Revisa la hoja de contactos para detectar planos repetidos y tramos muertos. Para un cambio difícil pide `segundos` justo antes, durante y después. Comprueba continuidad, contraste y legibilidad mientras se cruzan las capas y que el cierre se mantenga el tiempo necesario. Si el texto compite con la acción, separa sus entradas o simplifica el encuadre.

Para este ejemplo usa `formato: "cuadrado"` y `segundos: [0, 1, 2.4, 3, 4.8, 5.9666666667]`. Compara los cuadros y la hoja de contactos. A los 3 s la vela debe estar más hinchada y la estela más larga. Revisa que el casco toque el agua, que la bandera no salga del cuadro y que el mar continúe moviéndose al final. Corrige los avisos y vuelve a mirar los cuadros, sobre todo si hay Canvas, cuyo contenido interno escapa a la revisión de elementos HTML.

Con la misma `composicion` llama a `video_render` con `formato: "cuadrado"`, `duracion: 6`, `fps: 30` y `nombre: "bahia"`. Comprueba los tres cuadros de control y los avisos antes de compartir la ruta al MP4. El resultado esperado son 180 cuadros, del 0 al 179.

## Gráfica animada opcional

Reserva `grafica` para una plantilla solicitada o una pieza simple que encaje por completo en el esquema. Por ejemplo, si piden dos frases sobre recortes de papel en cinco segundos, puedes enviar esto a `video_cuadros` en Chat y Overdrive. En Code añade `carpeta` con la ruta absoluta del proyecto.

```json
{
  "formato": "cuadrado",
  "segundos": [0, 1.2, 2.5, 3.8, 4.9666666667],
  "grafica": {
    "duracion": 5,
    "estilo": "papel",
    "paleta": "solar",
    "escenas": [{"texto": "Papel suelto."}, {"texto": "Ideas en vuelo.", "entrada": "subir"}]
  }
}
```

Omite `composicion`, `html`, `archivos`, `montaje` y `fotos` en esta llamada. Consulta las opciones en [Formato](formato.md). Si cambias la gráfica, vuelve a pedir cuadros. En `video_render` usa la última `composicion` revisada, el mismo `formato`, la `duracion` total, `fps: 30` y `nombre`. Solo en Code incluye `carpeta`. La grabación en `audio` o la voz local en `narracion` siguen las reglas de [Sonido](sonido.md).

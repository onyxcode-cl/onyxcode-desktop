# Sonido

El audio de la persona tiene prioridad. En un video hablado añade música de fondo solo si la piden. Para una promo sin voz usa música por defecto, salvo que pidan silencio. La responsabilidad por la licencia musical es del dueño del video. Solo si es no comercial, repite en una línea la `licenciaFrase` exacta de la herramienta, sin bloquear. No sintetices sonido con código.

## 1. Cuándo hay sonido

- **La persona entregó audio** (una canción, una locución grabada, efectos) y quiere usarlo en el video: colócalo como dice este archivo.
- **Si hace falta música y falta el archivo**, busca con `video_musica_buscar`, por ejemplo `{"consulta":"warm acoustic instrumental","limite":6}`. Devuelve título, duración en segundos, géneros, etiquetas, licencia como dato y `origen` descargable. Elige una pista adecuada y suficientemente larga. Pásala por URL en `audio` con recorte y fundidos. Si el enlace ya no funciona, prueba otra pista. No bajes de plataformas que lo impiden.
- **Nadie habló de sonido:** una promo lleva música por defecto. Si el pedido exige silencio, respétalo. El texto y las imágenes también deben contar el video al verlo silenciado.
- **Si piden locución o un video hablado**, puedes usar voz sintética local. Si piden la voz de alguien, usa su grabación en `audio` o solicita el archivo. No la clones ni le atribuyas una voz sintética.

Si la respuesta de `video_render` no trae `audio`, el MP4 salió mudo: no prometas el sonido, entrega el video, conserva el archivo de la persona tal cual y dilo en una línea.

## 2. Cómo entra el audio

### Narración local

Añade este campo únicamente en `video_render`, junto a `composicion`, `formato`, `duracion`, `fps`, `nombre` y, en Code, `carpeta`. Ejemplo para un clip de ocho segundos.

```json
{
  "narracion": [
    {"texto": "Cierra los ojos.", "inicio": 0.2, "hasta": 3, "idioma": "es"},
    {"texto": "Escucha cómo cambia la ciudad.", "inicio": 3.5, "hasta": 7.8}
  ]
}
```

Usa de 1 a 12 frases, cada una con `texto` de 1 a 240 caracteres. `inicio` y `hasta` son segundos absolutos del video. Ordénalas sin solapamientos y dentro del video. Reserva al menos medio segundo por frase. Elige `es` (por defecto) o `en` en `idioma`. El total de pistas de `audio` y frases de `narracion` no puede superar 16.

Escribe para el oído y deja aire entre frases. Si el texto no cabe, amplía el intervalo o abrevia sin alterar textos literales pedidos. Si no se puede generar la voz, informa del problema. Comprueba la presencia de audio en la respuesta e indica que la voz es sintética local. No afirmes haber escuchado la mezcla si solo verificaste la pista.

### Archivos de sonido

Formatos: `.mp3`, `.m4a`, `.wav`, `.aac` o `.ogg`, hasta 32 MiB locales o 50 MiB por descarga HTTPS y 16 pistas en total. `video_render` mezcla todo en el MP4 (AAC, 48 kHz) con un limitador suave. Puedes preparar `audio` en `video_cuadros` y repetir la lista en `video_render` para mezclarla. Hay dos formas de incorporar archivos.

**A. La lista `audio` de `video_render`** (sirve en Chat, Code y Overdrive; en Chat es la única):

```json
"audio": [{ "origen": "cancion.mp3", "inicio": 0, "desde": 12, "hasta": 27, "volumen": 0.8, "fundidoEntrada": 0.4, "fundidoSalida": 1.5 }]
```

| Campo | Qué hace | Equivale a |
| --- | --- | --- |
| `origen` | Una URL HTTPS pública de archivo directo (la app la guarda en assets/), o en Chat, el nombre o id del archivo que adjuntó la persona. En Code y Overdrive, la ruta relativa del archivo en el proyecto o la tarea | `src` |
| `inicio` | Segundo del video en que empieza a sonar (menor que la duración) | `data-start` |
| `desde` | Desde qué segundo del archivo empieza (el recorte de entrada) | `data-media-start` |
| `hasta` | Segundo del archivo donde deja de sonar (no es una duración; mayor que `desde`). Sin él, suena hasta el final del archivo o del video | `data-media-start` + `data-duration` |
| `volumen` | 0 a 3.98; 1 = sin cambio | `data-volume` |
| `fundidoEntrada`, `fundidoSalida` | Segundos de fundido lineal | `data-fade-in`, `data-fade-out` |

Solo `origen` es obligatorio. Lo que pasa del final del video se corta.

**B. Un `<audio>` en la composición** (solo Code y Overdrive, con el archivo copiado dentro de `assets/audio/` de la carpeta de la composición):

```html
<audio id="musica" class="clip" src="assets/audio/musica.mp3"
       data-start="0" data-duration="15" data-media-start="12"
       data-volume="0.8" data-fade-in="0.4" data-fade-out="1.5"></audio>
```

| Atributo | Qué hace |
| --- | --- |
| `id` | Obligatorio (la revisión oficial marca un `<audio>` sin `id`) |
| `src` | Ruta relativa a un archivo local (en `assets/`). Nunca una URL |
| `data-start` | Segundo del video en que empieza a sonar |
| `data-duration` | Cuánto suena, en segundos. Sin él suena el archivo entero |
| `data-media-start` | Desde qué segundo del archivo empieza (el recorte de entrada) |
| `data-volume` | Ganancia: `1` = sin cambio, `0` = silencio, más de `1` sube (hasta `3.98`, +12 dB) |
| `data-fade-in`, `data-fade-out` | Fundidos lineales al inicio y al final del clip, en segundos |

Reglas:

- Usa una sola forma por pista: si el mismo archivo va en la lista `audio` y en un `<audio>`, suena dos veces.
- Sin `crossorigin` en `<audio>` ni `<video>`.
- Nunca llames `play()`, `pause()` ni cambies `currentTime` de un medio: el motor lo controla.
- Con un solo `index.html`, los `<audio>` van dentro del contenedor `data-composition-id="main"`. Con escenas en `compositions/`, la música y la voz van en el `index.html` raíz (el raíz contiene solo los anfitriones de escena, los medios y el audio); los `data-start` de un medio dentro de una escena cuentan desde el inicio de esa escena.
- Un `<video>` de la persona va siempre `muted`: la app no mezcla el sonido propio de un `<video>`. Si la persona quiere ese sonido, pídele el audio como archivo aparte. La música, la voz o un sonido de reemplazo van como audio aparte (forma A o B).
- Conserva siempre el archivo original de la persona sin modificarlo.

## 3. El reloj

- **Con voz.** Coordina cada acción con la frase que la explica. Los titulares resumen la idea. Los subtítulos conservan las palabras de la voz y sus tiempos. Destaca una palabra al pronunciarla solo si conoces su tiempo. Si cuentas con los tiempos de cada frase, sincroniza por frase. Si debes estimarlos, indícalo al entregar.
- **Solo música:** la música manda. Si la persona te dice el tempo (bpm) o dónde están los golpes, un tiempo dura `60 / bpm` segundos (120 bpm = 0,5 s): pon el remate y la marca sobre tiempos fuertes. Los cortes siguen al movimiento, no a la batería. Si no sabes dónde están los golpes, no los inventes: no sincronices al golpe y dilo.
- Un movimiento que debe caer en un golpe empieza entre 40 y 190 ms antes; una reacción empieza entre 0 y 45 ms después. El golpe mismo es un `tl.set` de 0 ms: suavizar un golpe lo mata.
- Una palabra pensada para leerse dura al menos un tiempo de la música. Cualquier tratamiento se gasta a los ~6 s: alarga una sección con una pausa o un tratamiento nuevo, nunca haciendo más lentos los movimientos.
- Si encaja, deja que el sonido actúe la historia: la parte «de antes» casi en silencio y la música abre cuando aparece el producto, o la música se contiene hasta el remate. Esto solo con volumen, fundidos e inicio (`volumen`/`data-volume`, fundidos, `inicio`/`data-start`): no edites el archivo.

## 4. Música

- Usa el tema de la persona tal como lo dio. Si hace falta otra pista, elige música de la búsqueda. La app guarda URL y hash como procedencia, sin agregar créditos al video.
- Entra en la parte más fuerte del tema, no en una introducción tranquila, **si la persona te dijo dónde está** (`desde` o `data-media-start`). Si no lo sabes, empieza en el segundo 0 del archivo; no adivines.
- Fundidos: entrada de 0,4 s y salida de 1,5 s bajo la tarjeta final. El audio termina cuando termina el video (lo que sobra se corta; el fundido de salida se aplica al final del tramo que suena).
- Si el tema es más corto que el video, no lo estires ni lo aceleres. Puedes poner una segunda pista del mismo archivo que empiece donde termina la primera, con fundidos que se crucen, o decirle a la persona que el tema no alcanza. Avisa siempre en la nota.

## 5. Efectos

Solo si la persona entregó archivos de efectos. Pocos y exactos: cada efecto tiene una causa en pantalla; demasiados suenan a plantilla.

| Sonido | Solo en |
| --- | --- |
| clic | un clic real de cursor en pantalla |
| whoosh (barrido) | un corte de escena, o una tarjeta grande que se mueve rápido |
| tecla suave | texto que llega letra a letra o línea a línea |
| pop | una insignia, etiqueta o número que aterriza |
| subida que termina en impacto | el remate o la marca, una sola vez en el video |

- Coloca el efecto para que su pico caiga un cuadro (1/30 s) después de su imagen: la luz llega antes que el sonido, y un sonido adelantado se nota más que uno atrasado. Muchos archivos tienen el pico un poco después de su inicio; si no sabes dónde, empiézalo justo en el cuadro de la imagen.
- Si el mismo sonido se repite y la persona dio varias tomas, altérnalas; el mismo whoosh en cada corte es la señal más común de plantilla.
- Con música fuerte, un video con mucho texto escrito puede prescindir de clics y teclas.
- Nunca tonos, campanitas ni pitidos sintetizados.

## 6. Niveles

Solo puedes ajustar volumen (`volumen` o `data-volume`) y fundidos. No puedes medir ni normalizar el audio, así que sé prudente:

- Música bajo una voz: volumen alrededor de `0.14`. Voz en `1`.
- Cada efecto suena de 3 a 6 dB por encima de la música: en ganancia, de ~1,4 a 2 veces el volumen de la música (música en `0.5` → efecto entre `0.7` y `1`). La app pone un limitador al final para que la suma no sature, pero no reemplaza un buen balance.
- No subas por encima de `1` salvo que la persona diga que un archivo está muy bajo: subir puede saturar.
- Una música con casi toda su energía por debajo de 150 Hz no se oye en el parlante de un teléfono; si la persona te lo comenta, díselo.

## 7. Lo que tienes que decir

En la nota de entrega (`revision.md` §7), en una línea: qué audio usaste, desde qué segundo del archivo, con qué volumen y fundidos, y que **quedó colocado y mezclado, pero no lo escuchaste**. Si la respuesta de `video_render` informa algo del audio (si hay pista, su duración), cítalo; si no informa nada, no afirmes que suena bien.

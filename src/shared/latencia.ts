/**
 * Medición de latencia OPTATIVA y LOCAL (`LAZUNOX_MEDIR_LATENCIA=<ruta absoluta .jsonl>`; apagada por defecto). Contrato compartido por la
 * ventana y main. Puro. El saneado y la escritura viven en `src/main/diagnostics/latencia.ts`; el resumen, en `scripts/latencia/resumen.mjs`.
 *
 * Lo que solo sabe el motor NO tiene hito aquí a propósito: cuándo sale la petición al proveedor, por qué transporte y con qué clase de
 * servicio. `vuelta` es la creación del mensaje del asistente, anterior a esa petición.
 */

/** Argumento con el que main avisa a la ventana principal de que se está midiendo. Sin él, la ventana no mide nada. */
export const LATENCIA_ARG = '--lazunox-latencia'

export const MODOS_LATENCIA = ['chat', 'code', 'tasks'] as const
export type ModoLatencia = (typeof MODOS_LATENCIA)[number]

/** Hitos que puede mandar la ventana. */
export const HITOS_VENTANA = [
  /** La persona pulsó enviar (hora del evento de entrada). */
  'clic',
  /** Justo antes de `prompt_async`. Modelo y variante PEDIDOS. */
  'envio',
  /** El motor aceptó `prompt_async`. Es un acuse: no cuenta como respuesta del modelo. */
  'admision',
  /** El envío no se aceptó; `motivo` dice dónde se quedó. Con `previo` puede no haber sesión ni turno. */
  'rechazo',
  /** El motor abrió un mensaje del asistente. Modelo y variante que el motor DECLARA; `n` = número de vuelta. */
  'vuelta',
  /** El motor cambió el modelo de la vuelta `n` (respaldo por cuota o fallo). Lo anuncia al final: vale para toda esa vuelta. */
  'cambio_modelo',
  /** El motor avisa de un reintento; `n` = intento. */
  'reintento',
  /** Los tres primeros llevan en `n` la vuelta que los produjo. */
  'primer_razonamiento',
  'primer_texto',
  'primera_herramienta',
  /** Primer cuadro con texto de la respuesta dentro de la zona que se ve, con la ventana a la vista. `espero` si no fue enseguida. */
  'primer_visible',
  /** La sesión volvió a reposo. */
  'fin',
  /** Lo mismo para la tarjeta del MP4 de este turno (al menos media tarjeta). */
  'tarjeta_visible'
] as const

/** Hitos de main (servidor de video). `t` es el final del tramo y `ms` su duración. */
export const HITOS_VIDEO = [
  /** De la llamada a la herramienta hasta lanzar el proceso de render (validación, piezas, narración). */
  'video_preparacion',
  /** Arranque del proceso, Chromium y carga de la composición. */
  'video_navegador',
  'video_revision',
  /** Captura de cuadros, H.264 y audio. */
  'video_codificacion',
  /** ffprobe, cuadros de control del MP4, cuadros vacíos y ajuste de las imágenes. */
  'video_verificacion',
  /** `video_cuadros` completo, ya publicado. */
  'video_previsualizacion',
  /** `video_render` completo: MP4 validado y publicado. */
  'video_mp4',
  /** La llamada terminó sin publicar (avisos, error, cancelación). */
  'video_sin_entrega'
] as const

/** `http`: el motor respondió con error. `red`: no hubo respuesta. `previo`: no salió de la app (validación, cancelación). */
export const MOTIVOS_RECHAZO = ['http', 'red', 'previo'] as const
/** Por qué el contenido ya disponible no se vio enseguida: ventana oculta, o fuera de la zona visible (desplazamiento, plegado, otra vista). */
export const ESPERAS = ['oculta', 'fuera'] as const

export type HitoVentana = (typeof HITOS_VENTANA)[number]
export type HitoVideo = (typeof HITOS_VIDEO)[number]

/** Lo que manda la ventana. Los nombres de modelo ya llegan como `otro` si su destino no es el oficial. `sesion` llega con su id real y main lo cambia por un contador antes de escribir. */
export interface MarcaVentana {
  hito: HitoVentana
  /** Epoch en ms (`Date.now()`: el mismo reloj en la ventana y en main). */
  t: number
  modo: ModoLatencia
  /** Falta solo en un `rechazo` previo a tener turno. */
  sesion?: string
  /** Clave del turno dentro de la ventana; main la cambia por un contador. */
  turno?: number
  n?: number
  aceptado?: boolean
  motivo?: (typeof MOTIVOS_RECHAZO)[number]
  espero?: (typeof ESPERAS)[number]
  /** Esta vuelta la responde un modelo distinto del pedido (se sabe aunque ambos nombres salgan como `otro`). */
  distinto?: boolean
  proveedor?: string
  modelo?: string
  variante?: string
}

export interface MarcaVideo {
  hito: HitoVideo
  t: number
  ms: number
  operacion: 'cuadros' | 'render'
  modo?: ModoLatencia
  sesion?: string
}

export type MarcaLatencia = MarcaVentana | MarcaVideo

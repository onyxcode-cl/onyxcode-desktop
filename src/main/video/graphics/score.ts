/** Un único vocabulario para el esquema que recibe el modelo y el validador en tiempo de ejecución. */
const pick = <T extends string>(...values: T[]) => ({ type: 'string', enum: values }) as const
const number = (minimum: number, maximum: number) => ({ type: 'number', minimum, maximum }) as const
const text = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength }) as const
const hex = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' } as const
const duration = number(1.5, 120)
const style = {
  estilo: pick('luz', 'papel', 'geometrico', 'tipografia', 'pulso'),
  paleta: {
    anyOf: [pick('cobalto', 'aurora', 'solar', 'perla'), { type: 'array', items: hex, minItems: 4, maxItems: 4 }],
    description: 'Nombre o [fondo,tinta,primario,secundario] en #RRGGBB con texto contrastante.'
  },
  tipografia: pick('editorial', 'palo', 'mono'),
  transicion: pick('morfosis', 'barrido', 'fundido', 'corte')
} as const
const layer = {
  type: 'object',
  additionalProperties: false,
  required: ['tipo'],
  properties: {
    tipo: pick('filamentos', 'recortes', 'modulos', 'particulas', 'reticula', 'espectro'),
    opacidad: number(0, 1),
    escala: number(0.4, 2),
    x: number(0, 1),
    y: number(0, 1),
    color: hex,
    velocidad: number(0.25, 3)
  }
} as const
const datum = {
  type: 'object',
  additionalProperties: false,
  required: ['etiqueta', 'valor'],
  properties: {
    etiqueta: text(24),
    valor: number(-1e12, 1e12),
    rotulo: {
      ...text(16),
      description: 'Cómo se escribe el valor en pantalla, igual que lo dio la persona (por ejemplo "$1.990" o "117 %").'
    }
  }
} as const
const data = {
  type: 'object',
  additionalProperties: false,
  required: ['tipo', 'valores'],
  description:
    'Cifras que dio la persona, dibujadas en lugar del arte: barras o linea comparan de 2 a 8 valores; cifra destaca el primero. Nunca inventes ni redondees datos.',
  properties: {
    tipo: pick('barras', 'linea', 'cifra'),
    valores: { type: 'array', minItems: 1, maxItems: 8, items: datum },
    unidad: { ...text(10), description: 'Se añade a cada valor sin rótulo, por ejemplo "%" o "kg".' }
  }
} as const
const shot = {
  type: 'object',
  additionalProperties: false,
  required: ['texto'],
  properties: {
    texto: { ...text(64), description: 'Titular final visible en pantalla, dirigido al público.' },
    detalle: {
      ...text(84),
      description: 'Subtítulo visible en pantalla. Omítelo si no aporta información. Las notas de producción quedan fuera del video.'
    },
    duracion: duration,
    ...style,
    forma: pick('espiral', 'onda', 'infinito', 'halo', 'orbita', 'flor', 'nudo', 'vortice'),
    posicion: pick('izquierda', 'derecha', 'centro'),
    entrada: pick('enfoque', 'subir', 'deslizar', 'letras'),
    datos: data,
    capas: {
      type: 'array',
      minItems: 1,
      maxItems: 4,
      items: layer,
      description: 'Orden de dibujo en lugar del arte automático. Coordenadas desde la esquina superior izquierda.'
    }
  }
} as const
export const graphicsSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['duracion', 'escenas'],
  description:
    'Plantilla opcional de tipografía y formas prediseñadas, sin HTML ni fotos. Mínimo 1.5 s por escena. Reparte el total o da todas sus duraciones exactas. Los estilos de cada escena prevalecen.',
  properties: {
    duracion: duration,
    ...style,
    marca: text(24),
    ritmo: pick('suave', 'dinamico'),
    escenas: { type: 'array', minItems: 1, maxItems: 12, items: shot }
  }
} as const

type Field = {
  readonly type?: string
  readonly enum?: readonly string[]
  readonly anyOf?: readonly Field[]
  readonly properties?: Record<string, Field>
  readonly required?: readonly string[]
  readonly items?: Field
  readonly minItems?: number
  readonly maxItems?: number
  readonly minimum?: number
  readonly maximum?: number
  readonly pattern?: string
  readonly maxLength?: number
}
type Value<T> = T extends { enum: readonly (infer S)[] }
  ? S
  : T extends { anyOf: readonly (infer A)[] }
    ? Value<A>
    : T extends { type: 'object'; properties: infer P; required: readonly (infer R)[] }
      ? { [K in keyof P as K extends R ? K : never]: Value<P[K]> } & { [K in keyof P as K extends R ? never : K]?: Value<P[K]> }
      : T extends { type: 'array'; items: infer I }
        ? Value<I>[]
        : T extends { type: 'number' }
          ? number
          : string
type Score = Value<typeof graphicsSchema>

function validate(schema: Field, v: unknown, key: string): void {
  if (schema.anyOf) return validate(schema.anyOf[Array.isArray(v) ? 1 : 0]!, v, key)
  if (schema.properties) {
    if (!v || typeof v !== 'object' || Array.isArray(v) || ![Object.prototype, null].includes(Object.getPrototypeOf(v)))
      throw Error('Usa un objeto en ' + key + '.')
    for (const prop of schema.required ?? []) if (!Object.hasOwn(v, prop)) throw Error('Falta ' + key + '.' + prop + '.')
    for (const [k, x] of Object.entries(v)) {
      if (!Object.hasOwn(schema.properties, k)) throw Error('Campo no admitido en ' + key + '.')
      validate(schema.properties[k]!, x, key + '.' + k)
    }
    return
  }
  if (schema.items) {
    if (!Array.isArray(v) || v.length < schema.minItems! || v.length > schema.maxItems!)
      throw Error(key + ' requiere entre ' + schema.minItems + ' y ' + schema.maxItems + ' elementos.')
    for (let i = 0; i < v.length; i++) validate(schema.items, v[i], key + '[' + i + ']')
    return
  }
  if (schema.type === 'number') {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < schema.minimum! || v > schema.maximum!)
      throw Error(key + ' debe estar entre ' + schema.minimum + ' y ' + schema.maximum + '.')
    if (schema === duration && Math.abs(v * 30 - Math.round(v * 30)) > 1e-6) throw Error('Usa pasos de 1/30 s en ' + key + '.')
    return
  }
  if (
    typeof v !== 'string' ||
    !v.trim() ||
    /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(v) ||
    (schema.maxLength && Array.from(v).length > schema.maxLength) ||
    (schema.pattern && !/^#[0-9a-f]{6}$/i.test(v)) ||
    (schema.enum && !schema.enum.includes(v))
  )
    throw Error(
      key +
        ' requiere ' +
        (schema.enum?.join(', ') ?? (schema.pattern ? 'un color #RRGGBB' : 'texto de hasta ' + schema.maxLength + ' caracteres')) +
        '.' +
        (schema.pattern && typeof v === 'string' && /^#[0-9a-f]{3}$/i.test(v)
          ? ` Escribe ${v.replace(/[^#]/g, '$&$&')} en vez de ${v}.`
          : '')
    )
}
const palettes = {
  cobalto: ['#040614', '#F8FAFF', '#3D80FF', '#9C78FF'],
  aurora: ['#061918', '#E7FFF3', '#72F3CF', '#AC8CFF'],
  solar: ['#FFF1CE', '#241333', '#FC572A', '#FFAC12'],
  perla: ['#F5F3EE', '#191920', '#3245D7', '#EA5F76']
}
function luminance(color: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const x = parseInt(color.slice(i, i + 2), 16) / 255
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
  })
  return r! * 0.2126 + g! * 0.7152 + b! * 0.0722
}
const contrast = (a: string, b: string): number => {
  const [x, y] = [luminance(a), luminance(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}
/** Tinta legible para un fondo: la que más contrasta de la propia paleta o, si ninguna llega a 4,5:1, blanco o casi negro. */
const inkFor = (background: string, palette: readonly string[]): string => {
  const best = (colors: readonly string[]): string => colors.reduce((a, b) => (contrast(background, b) > contrast(background, a) ? b : a))
  const own = best(palette)
  return contrast(background, own) >= 4.5 ? own : best(['#ffffff', '#000000'])
}
/** Sin separador de miles inventado: el número tal como llega, con coma decimal. */
function formatValue(v: number): string {
  return String(Math.round(v * 1000) / 1000).replace('.', ',')
}
export function parseGraphics(raw: unknown) {
  validate(graphicsSchema, raw, 'grafica')
  const score = raw as Score
  const n = score.escenas.length,
    frames = Math.round(score.duracion * 30)
  const custom = score.escenas.some((s) => s.duracion !== undefined)
  if (frames < 45 * n) throw Error('Reserva al menos 1.5 s para cada escena de grafica.')
  let at = 0
  const scenes = score.escenas.map((s, i) => {
    if (custom && s.duracion === undefined) throw Error('Indica la duración de todas las escenas o de ninguna.')
    const start = at
    at = custom ? at + Math.round(s.duracion! * 30) : Math.round((frames * (i + 1)) / n)
    const style = s.estilo ?? score.estilo ?? 'luz'
    const palette =
      s.paleta ??
      score.paleta ??
      ({ papel: 'solar', geometrico: 'perla', luz: 'cobalto', pulso: 'aurora', tipografia: 'perla' } as const)[style]
    const colors = Array.isArray(palette) ? palette : palettes[palette]
    if (contrast(colors[0]!, colors[1]!) < 4.5)
      throw Error(
        `Aumenta el contraste entre fondo y tinta en la escena ${i + 1}. La paleta va en orden [fondo,tinta,primario,secundario]: con fondo ${colors[0]} usa tinta ${inkFor(colors[0]!, colors.slice(1))}.`
      )
    const type = s.tipografia ?? score.tipografia ?? (style === 'luz' || style === 'papel' ? 'editorial' : 'palo')
    const transition = s.transicion ?? score.transicion ?? (style === 'luz' ? 'morfosis' : style === 'geometrico' ? 'barrido' : 'fundido')
    const shape = s.forma ?? (i === n - 1 && n > 1 ? 'halo' : shot.properties.forma.enum[i % 8])
    const position = s.posicion ?? (style === 'tipografia' || shape === 'halo' ? 'centro' : i % 2 ? 'derecha' : 'izquierda')
    const entrance = s.entrada ?? (style === 'luz' ? 'enfoque' : style === 'tipografia' ? 'letras' : 'subir')
    const data = s.datos && {
      kind: s.datos.tipo,
      values: s.datos.valores.map((v) => ({
        label: v.etiqueta.trim(),
        value: v.valor,
        text: v.rotulo?.trim() || formatValue(v.valor) + (s.datos!.unidad ? ' ' + s.datos!.unidad.trim() : '')
      }))
    }
    if (data && data.kind !== 'cifra' && data.values.length < 2)
      throw Error('En la escena ' + (i + 1) + ', datos de tipo ' + data.kind + ' necesita al menos 2 valores; para uno usa cifra.')
    const art = ({ luz: 'filamentos', papel: 'recortes', geometrico: 'modulos', pulso: 'espectro', tipografia: 'reticula' } as const)[style]
    return {
      start: start / 30,
      end: at / 30,
      style,
      colors,
      type,
      transition,
      shape,
      position,
      entrance,
      title: s.texto.trim(),
      detail: s.detalle?.trim() ?? '',
      data: data || null,
      layers: s.capas ?? [{ tipo: art, opacidad: style === 'tipografia' ? 0.22 : 1 }]
    }
  })
  if (at !== frames) throw Error('Las duraciones de las escenas deben sumar la duración total de grafica.')
  return { duration: frames / 30, brand: score.marca?.trim() ?? '', fast: score.ritmo === 'dinamico', scenes }
}

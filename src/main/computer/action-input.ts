import { sanitizeTypeText } from './type-text-sanitize'

type Field = { type: string; enum?: string[] }
type Contract = { name: string; inputSchema: Record<string, unknown> }
type Args = Record<string, unknown>

export function isArguments(value: unknown): value is Args {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Validación local del contrato publicado. Nunca convertir una instrucción incompleta en otra acción. */
export function assertActionArguments(tool: Contract, args: Args, inBatch: boolean): void {
  const fields = tool.inputSchema.properties as Record<string, Field>
  const required = tool.inputSchema.required as string[]
  if (inBatch && 'screenshot' in args) throw new Error('Indica screenshot solo en el lote, fuera de los pasos.')
  for (const key of Object.keys(args)) {
    if (!Object.hasOwn(fields, key)) {
      const allowed = Object.keys(fields).filter((k) => !inBatch || k !== 'screenshot')
      throw new Error(`${tool.name} solo admite estos campos: ${allowed.join(', ')}.`)
    }
  }
  for (const key of required) {
    if (!Object.hasOwn(args, key)) throw new Error(`Falta ${key} en ${tool.name}.`)
  }
  for (const [key, value] of Object.entries(args)) {
    const field = fields[key]
    const valid =
      field.type === 'array'
        ? Array.isArray(value)
        : field.type === 'number'
          ? Number.isFinite(value)
          : field.type === 'boolean'
            ? typeof value === 'boolean'
            : field.type === 'string' && typeof value === 'string'
    if (!valid) {
      if (field.type === 'boolean') throw new Error(`${key} exige true o false.`)
      throw new Error(`${tool.name} exige ${key} de tipo ${field.type}.`)
    }
    if (field.enum && !field.enum.includes(value as string)) throw new Error(`${key} debe ser una de: ${field.enum.join(', ')}`)
    if (typeof value === 'string' && key !== 'value' && key !== 'text' && !value.trim()) throw new Error(`${key} vacío`)
  }
  if (Object.hasOwn(fields, 'element')) {
    if ('element' in args) {
      if ('x' in args || 'y' in args) throw new Error('Indica solo element o el par x e y, nunca ambos.')
      if (!Number.isSafeInteger(args.element) || Number(args.element) < 1) throw new Error('element debe ser un entero positivo.')
      if ('capture' in args && (!Number.isSafeInteger(args.capture) || Number(args.capture) < 1))
        throw new Error('capture debe ser un entero positivo.')
    } else if (!('x' in args && 'y' in args) || 'capture' in args) {
      throw new Error('Indica el par x e y o un element de la última captura. Usa capture únicamente con element.')
    }
  }
  for (const key of ['x', 'y', 'start_x', 'start_y', 'end_x', 'end_y', 'seconds']) {
    if ((inBatch || key === 'seconds') && typeof args[key] === 'number' && args[key] < 0) throw new Error(`${key} no puede ser negativo.`)
  }
  if (tool.name === 'app_menu') {
    const path = args.path as unknown[]
    if (path.length < 2 || path.length > 6 || path.some((s) => typeof s !== 'string' || !s.trim()))
      throw new Error('path debe tener entre 2 y 6 tramos de texto no vacío.')
  }
  if (tool.name === 'type_text') {
    const { text } = sanitizeTypeText(args.text as string)
    if (!text) throw new Error('text vacío')
    if (text.length > 5000) throw new Error('Texto demasiado largo (máx. 5000 caracteres)')
  }
}

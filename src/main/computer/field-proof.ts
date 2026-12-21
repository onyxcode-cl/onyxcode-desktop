import { createHmac, randomBytes } from 'node:crypto'

export type FieldProof = { version: 1; campo: true } | { version: 2; campo: true; id: string }

const key = randomBytes(32)

/** Una pista de progreso acotada al servidor, sesión y modo. La referencia incluye la ventana del árbol.
 * Nunca usar valores del campo, texto enviado, título, número de captura o coordenadas como identidad.
 * Una referencia de accesibilidad puede cambiar. La marca no autoriza una acción ni demuestra el objetivo. */
export function fieldId(
  session: string | undefined,
  isolated: boolean,
  bundleId?: string,
  ref?: string,
  automationId?: string
): string | undefined {
  if (!session || !bundleId || !ref || ref.length > 512 || !/^w\d+(?:\.\d+)+$/.test(ref)) return
  // Una edición puede cambiar el índice. Solo se admite el AutomationId ya validado como único en la ventana.
  const target = automationId ? [ref.split('.')[0], automationId] : ref
  return createHmac('sha256', key)
    .update(JSON.stringify([session, isolated, bundleId, target]))
    .digest('hex')
    .slice(0, 32)
}

export function fieldProof(id?: string): FieldProof {
  return id ? { version: 2, campo: true, id } : { version: 1, campo: true }
}

/**
 * ¿Esta sesión es una columna de una comparación sin elegir? Lo sabe `features/compare/store`, que es solo de escritorio y no puede entrar
 * en el arranque del celular: se registra aquí al cargarse. Hasta entonces, una sesión marcada cuenta como columna y no se contesta sola.
 */
type Marked = { id: string; metadata?: Record<string, unknown> | undefined }

let check = (session: Marked): boolean => typeof session.metadata?.compare === 'string'

export function setLiveColumnCheck(next: (session: Marked) => boolean): void {
  check = next
}

export function isLiveColumn(session: Marked | undefined): boolean {
  return !!session && check(session)
}

/**
 * Última navegación de la persona en Overdrive: abrir una tarea, empezar una nueva o ir a otra carpeta o modo. Conectar tarda; lo que
 * quedó esperando solo sigue si nadie ha ido después a otro sitio. Que el motor se reinicie donde ya se está no es navegar.
 */
let last = 0

/** ¿Sigue siendo la última navegación la que había al llamar? */
export function sinceNow(): () => boolean {
  const mine = last
  return () => last === mine
}

/** Anota una navegación y devuelve si sigue siendo la última. */
export function navigate(): () => boolean {
  last++
  return sinceNow()
}

let chosen = 0

/**
 * Anota lo que la persona acaba de elegir cuando aún hay que comprobarlo (una carpeta) y devuelve si sigue siendo lo último. Todavía no
 * es ir allí: lo que ya estaba conectando termina, por si la comprobación falla.
 */
export function choose(): () => boolean {
  const mine = ++chosen
  const here = sinceNow()
  return () => chosen === mine && here()
}

let trip: Promise<void> | null = null

/** La conexión en curso, o null si ya se está donde se quería. La lleva `store.ts`. */
export const currentTrip = (): Promise<void> | null => trip
export const setTrip = (next: Promise<void> | null): void => void (trip = next)

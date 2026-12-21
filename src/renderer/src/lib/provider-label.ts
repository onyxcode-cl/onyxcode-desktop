export const GO_LABEL = 'Go'

/** Solo cambia el nombre de catálogo conocido. Un nombre personalizado conserva su valor. */
export function providerLabel(id: string, name?: string | null): string {
  const canonical = name?.trim().toLowerCase()
  if (id === 'opencode-go' && (!canonical || ['opencode-go', 'opencode', 'opencode go', GO_LABEL.toLowerCase()].includes(canonical)))
    return GO_LABEL
  if (id === 'opencode' && (!canonical || ['opencode', 'opencode zen', 'zen'].includes(canonical))) return 'Zen'
  return name ?? id
}

/** Presenta una referencia sin modificar el identificador que se guarda o se envía al motor. */
export function providerRefLabel(ref: string): string {
  const slash = ref.indexOf('/')
  return slash < 0 ? ref : providerLabel(ref.slice(0, slash)) + ref.slice(slash)
}

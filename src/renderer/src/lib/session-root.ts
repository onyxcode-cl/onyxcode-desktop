/** El límite evita bucles si el motor devuelve una cadena de padres circular o incompleta. */
export function rootOf(
  sessions: Readonly<Record<string, { parentID?: string | null } | undefined>>,
  sessionID: string,
  maxDepth = 20
): string {
  let id = sessionID
  for (let i = 0; i < maxDepth; i++) {
    const parent = sessions[id]?.parentID
    if (!parent) return id
    id = parent
  }
  return id
}

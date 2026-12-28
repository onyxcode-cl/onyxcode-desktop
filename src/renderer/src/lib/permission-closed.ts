/** La respuesta puede adelantarse a permission.replied. Solo un 404 o el error tipado acreditan que el permiso ya no existe. */
export function permissionClosed(result: unknown): boolean {
  if (!result || typeof result !== 'object') return false
  const { status, response, error } = result as { status?: number; response?: { status?: number }; error?: unknown }
  if (status === 404 || response?.status === 404) return true
  const payload = (error ?? result) as { _tag?: string; name?: string }
  return payload._tag === 'PermissionNotFoundError' || payload.name === 'PermissionNotFoundError'
}

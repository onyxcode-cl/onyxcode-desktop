import { nextMacPermission, type MacPermission, type MacPermissionState } from '@shared/mac-permissions'

export interface RequestPermsDeps {
  status: () => Promise<MacPermissionState>
  mainGranted: (permission: MacPermission) => boolean
  prompt: (permission: MacPermission) => Promise<void | 'pending'>
  openPane: (permission: MacPermission) => Promise<void>
}

/** Un permiso por acción. No abrir un panel sobre otro aviso ni repetir el de un permiso ya concedido. */
export async function requestMacPermissions(d: RequestPermsDeps): Promise<void> {
  const permission = nextMacPermission(await d.status())
  if (!permission || d.mainGranted(permission)) return
  if ((await d.prompt(permission).catch(() => undefined)) === 'pending') return
  const after = await d.status()
  if (nextMacPermission(after) !== permission || d.mainGranted(permission)) return
  await d.openPane(permission)
}

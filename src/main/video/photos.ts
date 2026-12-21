/** Reuses scope-bound photo authority; permissive video records never authorize documents. */
import type { FreeImageRegistry } from '../documents/free-image-registry'
import type { FreeImageProvenance, ImageUse } from '../documents/free-images'
import { publicHttpsUrl } from '../util/public-https'

export interface PreparedVideoPhoto {
  bytes: Buffer
  ext: 'jpg'
  provenance: {
    origen: string
    urlFinal: string
    tipo: 'photo'
    sha256: string
    proveedor: FreeImageProvenance['provider']
    uso: ImageUse
  }
}

export async function resolveVideoPhoto(registry: FreeImageRegistry, root: string, origin: string): Promise<PreparedVideoPhoto | null> {
  const id = origin.replace(/^imagen:/, '')
  const photo =
    (await registry.findId(root, id, 'video')) ??
    (await registry.findPath(root, origin, 'video')) ??
    (await registry.findId(root, id)) ??
    (await registry.findPath(root, origin))
  if (!photo) return null
  // El registro privado comprobó los bytes, el uso y el ámbito. El JSON del proyecto nunca autoriza una foto.
  // Publicar la página fuente, sin firmas de descarga, búsquedas, evaluaciones, créditos ni rutas del equipo.
  const { asset, sha } = photo
  const source = new URL(asset.provenance.source)
  source.search = ''
  source.hash = ''
  const referencia = /^[A-Za-z0-9_-]{1,200}$/.test(photo.id) ? photo.id : `preparada-${sha}`
  return {
    bytes: asset.bytes,
    ext: asset.ext,
    provenance: {
      origen: `imagen:${referencia}`,
      urlFinal: publicHttpsUrl(source.href).href,
      tipo: 'photo',
      sha256: sha,
      proveedor: asset.provenance.provider,
      uso: asset.provenance.uso ?? 'documento'
    }
  }
}

import path from 'node:path'

/** Exact allowlist; URL paths always use '/', even when the host filesystem uses '\\'. */
export function vendorAsset(rel, modules, resources, paths = path) {
  if (['node_modules/gsap/dist/gsap.min.js', 'composition/node_modules/gsap/dist/gsap.min.js', 'composition/assets/vendor/gsap.min.js'].includes(rel))
    return paths.join(modules, 'gsap', 'dist', 'gsap.min.js')
  if (rel === 'composition/assets/vendor/lazunox-piezas.js') return paths.join(resources, 'lazunox-piezas.js')
  return undefined
}

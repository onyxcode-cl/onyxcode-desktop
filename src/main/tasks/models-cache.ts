/**
 * Catálogo de modelos para el servidor de una carpeta (sandbox).
 *
 * OpenCode guarda el catálogo (`models.json`) en `$XDG_CACHE_HOME/opencode` y lo descarga de internet. El servidor de
 * una carpeta tiene su PROPIO caché, vacío al crearse, y su salida a la red solo llega a los proveedores del usuario:
 * sin el catálogo, la primera tarea falla con «Model not found» aunque la clave sea válida. Se copia el del
 * servidor principal (datos públicos, sin claves) a la config de la app y el servidor lo lee con `OPENCODE_MODELS_PATH`.
 *
 * 1.8.18 (corrección tras la revisión 1): macOS hace lo mismo que WSL. Antes se copiaba a la caché PRIVADA de la tarea
 * (`seedModelsCache`, y `seedBinaries` copiaba `bin/rg`), que la tarea controla: un proceso suyo podía cambiar `cache/opencode` por un
 * enlace mientras el proceso principal escribía. Ya no se escribe nada ahí; el `rg` incluido va en el PATH del motor (1.8.17).
 */
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** Caché de OpenCode del servidor principal (el sin sandbox, que sí descarga el catálogo). */
export function mainOpencodeCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'opencode')
}

/** Subcarpeta de la config de la app donde los backends WSL y Seatbelt dejan la copia del catálogo (solo lectura para el servidor). No es
 * `catalogo`, la de versiones anteriores: esas copias llevan la hora de la copia y podrían pasar por una descarga reciente. */
export const CONFIG_CATALOG_DIR = 'catalogo-motor'

/** Cada cuánto se mira si el servidor principal bajó un catálogo nuevo (un `stat` de cada archivo; solo se copia si cambió). */
export const CATALOG_SYNC_MS = 15_000

/** La misma comprobación que hace el motor con lo que descarga. */
function isCatalog(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const providers = Object.values(value as Record<string, { models?: unknown } | null>)
  return providers.length > 0 && providers.every((p) => typeof p?.models === 'object' && p.models !== null)
}

/**
 * La copia lleva la fecha del ORIGINAL (la hora de la descarga buena): el motor solo confirma que un modelo es gratis con un catálogo
 * reciente, y copiar no lo renueva. Por eso se copia cuando la fecha DIFIERE, no solo cuando es más vieja. Temporal + `rename` en la
 * misma carpeta: el motor nunca lee medio archivo. No se siguen enlaces en ninguno de los tres archivos, y del original solo pasa algo
 * con forma de catálogo: la copia la puede leer la tarea.
 */
function copyCatalog(src: string, dest: string): void {
  const source = lstatSync(src)
  if (!source.isFile()) return
  const { mtime, mtimeMs } = source
  const current = lstatSync(dest, { throwIfNoEntry: false })
  // Menos de 1 ms: `utimes` no conserva las fracciones de la fecha original.
  if (current?.isFile() && Math.abs(current.mtimeMs - mtimeMs) < 1) return
  const data = readFileSync(src)
  if (!isCatalog(JSON.parse(data.toString('utf8')))) return // a medio escribir (lanza) o dañado: se conserva la copia anterior
  if (lstatSync(src).mtimeMs !== mtimeMs) return // cambió mientras se leía: esa fecha ya no es la de estos datos
  mkdirSync(dirname(dest), { recursive: true })
  const tmp = `${dest}.tmp`
  rmSync(tmp, { force: true })
  writeFileSync(tmp, data, { flag: 'wx' })
  utimesSync(tmp, mtime, mtime)
  renameSync(tmp, dest)
}

/**
 * Backend WSL (Windows) y Seatbelt (macOS, 1.8.18): el catálogo viaja por la carpeta de config de la app (de solo lectura para el
 * servidor de la tarea; en WSL su caché ni siquiera se puede escribir desde Windows) y el servidor lo lee con `OPENCODE_MODELS_PATH`.
 * Pone al día `<configDir>/catalogo/models.json` con el `models.json` del caché principal y devuelve SIEMPRE su ruta (del sistema
 * anfitrión), aunque aún no exista: el motor usa su catálogo incluido y adopta el archivo cuando aparezca (`syncConfigModels`). Nunca
 * lanza. `configDir` está en `userData`: la tarea no puede escribirla.
 */
export function seedConfigModels(configDir: string, mainCacheDir: string = mainOpencodeCacheDir()): string {
  const dest = join(configDir, CONFIG_CATALOG_DIR, 'models.json')
  try {
    copyCatalog(join(mainCacheDir, 'models.json'), dest)
  } catch {
    /* sin catálogo principal, o no se pudo copiar: queda lo que hubiera, con su fecha */
  }
  return dest
}

const synced = new Map<string, { servers: number; timer: NodeJS.Timeout }>()

/**
 * Mantiene al día la copia mientras haya servidores de tareas vivos: uno por llamada, con un solo sondeo por carpeta de config. Devuelve
 * la función que lo suelta (repetirla no hace nada); al soltar el último, el sondeo se detiene. No impide cerrar la app.
 */
export function syncConfigModels(configDir: string, mainCacheDir?: string): () => void {
  let entry = synced.get(configDir)
  if (!entry) {
    entry = { servers: 0, timer: setInterval(() => seedConfigModels(configDir, mainCacheDir), CATALOG_SYNC_MS) }
    entry.timer.unref()
    synced.set(configDir, entry)
  }
  const current = entry
  current.servers++
  let released = false
  return () => {
    if (released) return
    released = true
    if (--current.servers > 0) return
    clearInterval(current.timer)
    synced.delete(configDir)
  }
}

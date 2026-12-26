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
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, utimesSync, watch, writeFileSync, type FSWatcher } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

/** Caché de OpenCode del servidor principal (el sin sandbox, que sí descarga el catálogo). */
export function mainOpencodeCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'opencode')
}

/** Subcarpeta de la config de la app donde los backends WSL y Seatbelt dejan la copia del catálogo (solo lectura para el servidor). No es
 * `catalogo`, la de versiones anteriores: esas copias llevan la hora de la copia y podrían pasar por una descarga reciente. */
export const CONFIG_CATALOG_DIR = 'catalogo-motor'

/**
 * Respaldo de la vigilancia: cada cuánto se mira si el servidor principal bajó un catálogo nuevo (un `stat` de cada archivo; solo se
 * copia si cambió). Donde el sistema no avisa, es lo más que una tarea en curso puede seguir viendo la tarifa anterior.
 */
export const CATALOG_SYNC_MS = 2_000

/** Reemplazar el archivo da varios avisos seguidos: se mira con el primero y otra vez cuando paran. */
const CATALOG_SETTLE_MS = 50

/** Esperas entre intentos al confirmar la copia: en Windows el motor puede estar leyéndola justo al reemplazarla. */
const CATALOG_RETRY_MS = [50, 200]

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
 *
 * Devuelve si la copia quedó al día. Sin original solo lo está si tampoco hay copia: el motor decide con su catálogo incluido.
 */
function copyCatalog(src: string, dest: string): boolean {
  const source = lstatSync(src, { throwIfNoEntry: false })
  if (!source) return !lstatSync(dest, { throwIfNoEntry: false })
  if (!source.isFile()) return false
  const { mtime, mtimeMs } = source
  const current = lstatSync(dest, { throwIfNoEntry: false })
  // Menos de 1 ms: `utimes` no conserva las fracciones de la fecha original.
  if (current?.isFile() && Math.abs(current.mtimeMs - mtimeMs) < 1) return true
  const data = readFileSync(src)
  if (!isCatalog(JSON.parse(data.toString('utf8')))) return false // a medio escribir (lanza) o dañado: se conserva la copia anterior
  if (lstatSync(src).mtimeMs !== mtimeMs) return false // cambió mientras se leía: esa fecha ya no es la de estos datos
  mkdirSync(dirname(dest), { recursive: true })
  const tmp = `${dest}.tmp`
  rmSync(tmp, { force: true })
  writeFileSync(tmp, data, { flag: 'wx' })
  utimesSync(tmp, mtime, mtime)
  renameSync(tmp, dest)
  return true
}

const configCatalog = (configDir: string): string => join(configDir, CONFIG_CATALOG_DIR, 'models.json')

/**
 * Backend WSL (Windows) y Seatbelt (macOS, 1.8.18): el catálogo viaja por la carpeta de config de la app (de solo lectura para el
 * servidor de la tarea; en WSL su caché ni siquiera se puede escribir desde Windows) y el servidor lo lee con `OPENCODE_MODELS_PATH`.
 * Pone al día `<configDir>/catalogo/models.json` con el `models.json` del caché principal y devuelve SIEMPRE su ruta (del sistema
 * anfitrión), aunque aún no exista: el motor usa su catálogo incluido y adopta el archivo cuando aparezca (`syncConfigModels`). Nunca
 * lanza. `configDir` está en `userData`: la tarea no puede escribirla.
 */
export function seedConfigModels(configDir: string, mainCacheDir: string = mainOpencodeCacheDir()): string {
  const dest = configCatalog(configDir)
  try {
    copyCatalog(join(mainCacheDir, 'models.json'), dest)
  } catch {
    /* no se pudo copiar: queda lo que hubiera, con su fecha */
  }
  return dest
}

/**
 * Antes de cada envío o compactación con «Solo gratis» a un motor aislado: pone la copia al día y lo CONFIRMA. El motor mira la copia en
 * cada llamada al modelo; con una atrasada daría por gratis uno que ya es de pago. `false`: no se puede asegurar, no hay que enviar.
 */
export async function confirmConfigModels(configDir: string, mainCacheDir: string = mainOpencodeCacheDir()): Promise<boolean> {
  for (const wait of [0, ...CATALOG_RETRY_MS]) {
    if (wait) await sleep(wait)
    try {
      if (copyCatalog(join(mainCacheDir, 'models.json'), configCatalog(configDir))) return true
    } catch {
      /* a medio escribir, o la copia en uso: se reintenta */
    }
  }
  return false
}

/**
 * Llama a `look` cuando algo toca el `models.json` del caché principal, lo escriba quien lo escriba, y además cada `everyMs`: el sistema
 * puede no avisar, o la carpeta no existir aún. Se vigila la carpeta porque el motor reemplaza el archivo entero. `look` debe ser barata
 * si nada cambió. Devuelve la función que lo detiene. No impide cerrar la app.
 */
function onMainCatalog(look: () => void, everyMs: number, mainCacheDir: string): () => void {
  let watcher: FSWatcher | null = null
  let settle: NodeJS.Timeout | undefined
  const arm = (): void => {
    if (watcher) return
    try {
      const own = watch(mainCacheDir, { persistent: false }, (_event, name) => {
        if (name !== null && name !== 'models.json') return
        look()
        clearTimeout(settle)
        settle = setTimeout(look, CATALOG_SETTLE_MS)
      })
      own.on('error', () => {
        own.close()
        if (watcher === own) watcher = null
      })
      watcher = own
    } catch {
      /* la carpeta aún no existe: se reintenta con el temporizador */
    }
  }
  arm()
  const timer = setInterval(() => {
    arm()
    look()
  }, everyMs)
  timer.unref()
  return () => {
    clearInterval(timer)
    clearTimeout(settle)
    watcher?.close()
  }
}

/** Respaldo del aviso a la ventana, que además consulta por su cuenta al volver a ella y cada minuto. */
export const CATALOG_NOTICE_MS = 15_000

/** Llama a `onChange` una vez por cada versión nueva del catálogo del motor principal. Devuelve la función que lo detiene. */
export function followMainCatalog(onChange: () => void, mainCacheDir: string = mainOpencodeCacheDir()): () => void {
  const version = (): number | undefined => {
    try {
      return lstatSync(join(mainCacheDir, 'models.json'), { throwIfNoEntry: false })?.mtimeMs
    } catch {
      return undefined
    }
  }
  let seen = version()
  return onMainCatalog(
    () => {
      const now = version()
      if (now === undefined || now === seen) return
      seen = now
      onChange()
    },
    CATALOG_NOTICE_MS,
    mainCacheDir
  )
}

const synced = new Map<string, { servers: number; stop: () => void }>()

/**
 * Mantiene al día la copia mientras haya servidores de tareas vivos, para las llamadas de una tarea ya en marcha (`confirmConfigModels`
 * cubre el envío). Uno por llamada, con una sola vigilancia por carpeta de config. Devuelve
 * la función que lo suelta (repetirla no hace nada); al soltar el último, el sondeo se detiene. No impide cerrar la app.
 */
export function syncConfigModels(configDir: string, mainCacheDir: string = mainOpencodeCacheDir()): () => void {
  let entry = synced.get(configDir)
  if (!entry) {
    entry = { servers: 0, stop: onMainCatalog(() => seedConfigModels(configDir, mainCacheDir), CATALOG_SYNC_MS, mainCacheDir) }
    synced.set(configDir, entry)
  }
  const current = entry
  current.servers++
  let released = false
  return () => {
    if (released) return
    released = true
    if (--current.servers > 0) return
    current.stop()
    synced.delete(configDir)
  }
}

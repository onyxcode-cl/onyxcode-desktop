/**
 * Reserva derecha para los controles de ventana de Windows (`titleBarOverlay`): la barra de 48 px se extiende bajo ellos, así que las
 * cabeceras dejan ese hueco libre. Usa `navigator.windowControlsOverlay` cuando existe y, si no, el ancho por defecto. 0 fuera de Windows.
 */
import { useEffect, useState } from 'react'
import { controlsInsetRight, TITLEBAR_HEIGHT, WIN_CONTROLS_FALLBACK_WIDTH } from '@shared/window-chrome'
import { currentPlatform, isMacPlatform, isWindowsPlatform } from './platform'

interface OverlayApi {
  visible: boolean
  getTitlebarAreaRect(): { x: number; width: number }
  addEventListener(type: 'geometrychange', cb: () => void): void
  removeEventListener(type: 'geometrychange', cb: () => void): void
}

const overlayApi = (): OverlayApi | null => {
  try {
    return (globalThis.navigator as unknown as { windowControlsOverlay?: OverlayApi }).windowControlsOverlay ?? null
  } catch {
    return null
  }
}

/** Reserva actual en px (plataforma y API inyectables para probar). */
export function readControlsInset(
  platform: string = currentPlatform(),
  api: Pick<OverlayApi, 'visible' | 'getTitlebarAreaRect'> | null = overlayApi(),
  viewportWidth: number = globalThis.window?.innerWidth ?? 0,
  scale = 1
): number {
  try {
    return controlsInsetRight(
      platform,
      api ? api.getTitlebarAreaRect() : null,
      viewportWidth,
      api ? api.visible : true,
      Math.ceil(WIN_CONTROLS_FALLBACK_WIDTH * scale)
    )
  } catch {
    return controlsInsetRight(platform, null, viewportWidth, true, Math.ceil(WIN_CONTROLS_FALLBACK_WIDTH * scale))
  }
}

/** El ancho de la ventana se mide en puntos del sistema y el del lienzo en píxeles CSS.
 * Al alejar el zoom, los botones nativos no se encogen con el resto de la interfaz. */
export function controlsScale(inner: number, outer: number): number {
  return outer > 0 && inner > outer ? inner / outer : 1
}

function readControls() {
  const scale = controlsScale(window.innerWidth, window.outerWidth)
  const right = readControlsInset(currentPlatform(), undefined, window.innerWidth, scale)
  const mac = isMacPlatform()
  return {
    right,
    band: right ? Math.ceil(TITLEBAR_HEIGHT * scale) : 0,
    left: mac ? Math.ceil(84 * scale) : 0,
    top: mac ? Math.ceil(50 * scale) : 0
  }
}

export function useWindowControls(): ReturnType<typeof readControls> {
  const [controls, setControls] = useState(readControls)
  useEffect(() => {
    if (!isMacPlatform() && !isWindowsPlatform()) return
    const api = isWindowsPlatform() ? overlayApi() : null
    const update = (): void => {
      const next = readControls()
      setControls((prev) =>
        prev.right === next.right && prev.band === next.band && prev.left === next.left && prev.top === next.top ? prev : next
      )
    }
    // En Electron el tamaño exterior puede actualizarse después del resize del contenido.
    // Actualizar al instante y confirmar una vez al terminar el cambio de tamaño o zoom.
    let settle: ReturnType<typeof setTimeout>
    const resize = (): void => {
      update()
      clearTimeout(settle)
      settle = setTimeout(update, 100)
    }
    resize()
    api?.addEventListener('geometrychange', resize)
    window.addEventListener('resize', resize)
    return () => {
      clearTimeout(settle)
      api?.removeEventListener('geometrychange', resize)
      window.removeEventListener('resize', resize)
    }
  }, [])
  return controls
}

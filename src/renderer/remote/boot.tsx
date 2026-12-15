import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { DISPLAY_NAME } from '@shared/brand'
import { MobileShell } from '@renderer/app/mobile/MobileShell'
import { useAppRuntime } from '@renderer/app/useAppRuntime'
import { LangRoot } from '@renderer/app/LangRoot'
import { initLang, useLang } from '@renderer/lib/i18n'
import { installModalFocus } from '@renderer/lib/modal-focus'
import { watchThemeSync } from '@renderer/app/mobile/theme-sync'
import '@renderer/app/globals.css'
import '@renderer/app/mobile/mobile-tokens.css'
import { setMissingKeyHandler } from '@shared/i18n'
import { loadEsRest } from 'virtual:lazunox-es-rest'
import type { RemoteLink } from '@shared/remote/link'
import { applyHostPlatform, readCachedHostPlatform, syncHostPlatform } from './host-platform'
import { mark } from './perf'
import { loadHljs } from './shims/hljs-deferred'

/** Ejecuta `fn` cuando el navegador está ocioso (con `setTimeout` de respaldo, p. ej. Safari). */
function idle(fn: () => void): void {
  const w = globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => void }
  if (w.requestIdleCallback) w.requestIdleCallback(fn, { timeout: 3000 })
  else setTimeout(fn, 1500)
}

function RemoteApp(): React.JSX.Element {
  useAppRuntime()
  return <MobileShell />
}

/**
 * Monta la MISMA interfaz de escritorio (`src/renderer/src`). Lazunox no tiene cuentas ni inicio de sesión.
 */
export function mountRemoteApp(): void {
  document.title = DISPLAY_NAME
  initLang()
  // Textos «tu PC»/«tu Mac»: lo último que se vio en este celular, para acertar desde el primer cuadro (se confirma abajo).
  applyHostPlatform(readCachedHostPlatform())
  installModalFocus()
  // Recuerda el tema del Mac (para la capa ligera) y ajusta `theme-color`: ver docs/MOBILE-UI.md.
  watchThemeSync()
  let host = document.getElementById('root')
  if (!host) {
    host = document.createElement('div')
    host.id = 'root'
    document.body.append(host)
  }
  const root = createRoot(host)
  let n = 0
  const render = (): void =>
    root.render(
      <StrictMode>
        <LangRoot key={n} render={() => <RemoteApp />} />
      </StrictMode>
    )
  // Red de seguridad del diccionario partido (`i18n-split.ts`): si alguna vez una clave no está en el núcleo del arranque, se
  // baja el resto del diccionario y se vuelve a pintar una vez (en vez de dejar la clave cruda en pantalla).
  let restAsked = false
  setMissingKeyHandler(() => {
    if (restAsked) return
    restAsked = true
    void loadEsRest().then(() => {
      n++
      render()
    })
  })
  render()
  // Sistema del equipo (`app:info.hostPlatform`): si es Windows, las variantes `.win`. Si no se puede leer ahora (bloqueado,
  // sin conexión), se reintenta cada vez que el enlace vuelve a estar en línea. Un Mac antiguo no manda el campo: nada cambia.
  const api = (globalThis as { window?: { api?: { invoke?: (c: 'app:info') => Promise<{ ok: boolean; data?: unknown }> } } }).window?.api
  if (api?.invoke) {
    const invoke = api.invoke.bind(api)
    const again = (): void => {
      n++
      render()
    }
    void syncHostPlatform(invoke, again).then((done) => {
      if (done) return
      const link = (globalThis as { __lazunoxLink?: RemoteLink }).__lazunoxLink
      const off = link?.onStatus((st) => {
        if (st !== 'online') return
        void syncHostPlatform(invoke, again).then((ok) => ok && off?.())
      })
    })
  }
  // Avisa al arranque ligero cuando ya pintó (retira su pantalla de carga).
  const g = globalThis as { __lazunoxAppMounted?: () => void }
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      mark('painted')
      g.__lazunoxAppMounted?.()
      idle(() => {
        // Ya pintó: baja en un rato ocioso el Markdown y el resaltado, para que al abrir una conversación estén listos.
        void import('@renderer/components/Markdown').then((m) => m.preloadHighlight())
        void loadHljs()
      })
    })
  )
  // Si más tarde se cambia a inglés (el diccionario inglés va aparte), se baja y se vuelve a pintar una vez.
  const repaintEnglish = (): void => {
    void import('./en-dict')
      .then((m) => m.installEnglish())
      .then(() => {
        if (useLang.getState().lang !== 'en') return
        n++
        render()
      })
      .catch(() => undefined)
  }
  useLang.subscribe((s, prev) => {
    if (s.lang === 'en' && prev.lang !== 'en') repaintEnglish()
  })
}

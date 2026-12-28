import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { buildWindowApi } from './window-api'
import { capsFlagsFromArgv } from '@shared/caps-argv'
import { LATENCIA_ARG } from '@shared/latencia'

// `main` pasa las banderas de capacidades como argumento de la ventana (solo la principal): `--lazunox-caps=tasksWin`.
contextBridge.exposeInMainWorld('api', buildWindowApi(ipcRenderer, process.platform, capsFlagsFromArgv(process.argv)))

// Solo cuando main está midiendo latencias (`LAZUNOX_MEDIR_LATENCIA`): la ventana anota sus hitos por `diag:latency`.
if (process.argv.includes(LATENCIA_ARG)) contextBridge.exposeInMainWorld('lzxLatencia', true)

// Ruta real de un archivo/carpeta arrastrado a la ventana (`File.path` ya no existe en Electron moderno). Solo la ventana principal; la ruta
// se valida en main antes de usarse (`tasks:folders:check`).
contextBridge.exposeInMainWorld('lzxPaths', {
  forFile: (file: File): string => {
    try {
      return webUtils.getPathForFile(file)
    } catch {
      return ''
    }
  }
})

import { create } from 'zustand'
import { DEFAULT_SETTINGS, type Settings } from '@shared/types'
import { api, call } from '../lib/api'

interface SettingsState {
  settings: Settings
  loaded: boolean
  init: () => () => void
  update: (patch: Partial<Settings>) => Promise<void>
}

export const useSettings = create<SettingsState>((set) => {
  // Solo publicar escrituras confirmadas. Una respuesta tardía no sustituye a una notificación o escritura posterior.
  let request = 0
  let applied = 0
  return {
    settings: DEFAULT_SETTINGS,
    loaded: false,
    init: () => {
      const initial = ++request
      let active = true
      void call('settings:get').then((settings) => {
        if (active && initial > applied) {
          applied = initial
          set({ settings, loaded: true })
        }
      })
      const off = api.on('settings:changed', (settings) => {
        applied = ++request
        set({ settings, loaded: true })
      })
      return () => {
        active = false
        off()
      }
    },
    update: async (patch) => {
      const id = ++request
      const settings = await call('settings:set', patch)
      if (id > applied) {
        applied = id
        set({ settings, loaded: true })
      }
    }
  }
})

import { deferView } from '@renderer/components/defer-view'
import type { SettingsViewProps } from './impl/SettingsView'

export const SettingsView = deferView<SettingsViewProps>(() => import('./impl/SettingsView').then((m) => m.SettingsView))

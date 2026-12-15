import { useEffect } from 'react'
import { Cpu, SlidersHorizontal } from 'lucide-react'
import type { SettingsSectionId } from './SettingsView'
import { ConnectionCard } from '../../../app/mobile/ConnectionCard'
import { ListGroup, ListRow } from '../../../components/mobile/List'
import { useT } from '../../../lib/i18n'
import { initExtrasPrefs } from './extras'
import { GeneralSection } from './GeneralSection'
import { ModelsSection } from './ModelsSection'

const SECTIONS = [
  { id: 'general', label: 'settings.nav.general', icon: SlidersHorizontal, View: GeneralSection },
  { id: 'models', label: 'settings.nav.models', icon: Cpu, View: ModelsSection }
] as const

export function MobileSettings({
  initial,
  onOpen
}: {
  initial?: SettingsSectionId
  onOpen: (id: SettingsSectionId) => void
}): React.JSX.Element {
  const t = useT()
  useEffect(() => initExtrasPrefs(), [])
  const current = initial ? SECTIONS.find((s) => s.id === initial) : undefined
  if (current) {
    const Current = current.View
    return (
      <div className="px-[var(--m-gutter)] pt-2 pb-6">
        <Current />
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-6 px-[var(--m-gutter)] py-4" data-m="settings-list">
      <ConnectionCard />
      <ListGroup title={t('mobile.more.group.general')} footer={t('mobile.settings.moreOnMac')}>
        {SECTIONS.map(({ id, label, icon }) => (
          <ListRow key={id} icon={icon} label={t(label)} onClick={() => onOpen(id)} />
        ))}
      </ListGroup>
    </div>
  )
}

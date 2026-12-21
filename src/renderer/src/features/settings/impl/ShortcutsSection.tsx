import { useEffect, useState } from 'react'
import { Keyboard, RotateCcw, X, Zap } from 'lucide-react'
import { t as tr } from '@shared/i18n'
import { normalizeBinding } from '@shared/keybindings'
import { displayParts, kbPlatform } from '../../../keybindings/bindings'
import { suspendKeybindings } from '../../../keybindings/dispatch'
import { defaultQuickEntryShortcut } from '@shared/ipc-extras'
import { Button } from '../../../components/Button'
import { useT } from '../../../lib/i18n'
import { currentPlatform, isMacPlatform } from '../../../lib/platform'
import { getExtras, useExtrasPrefs } from './extras'
import { KeybindingsList } from './KeybindingsList'
import { Card, ErrorText, Row, SectionHeader, SubTitle } from './ui'

/** Usa las mismas teclas visibles que la barra lateral y conserva aceleradores heredados. */
export function acceleratorParts(acc: string): string[] {
  if (!acc) return []
  const binding = normalizeBinding(acc, kbPlatform())
  if (binding) return displayParts(binding)
  return acc.split('+').map((key) => (key === 'Super' ? 'Win' : key))
}

/** KeyboardEvent → acelerador de Electron (usa `code` para ignorar caracteres de Option). */
function toAccelerator(e: KeyboardEvent): string | null {
  const key = codeToKey(e.code)
  if (!key) return null
  const mods: string[] = []
  if (e.metaKey) mods.push(isMacPlatform() ? 'Command' : 'Super')
  if (e.ctrlKey) mods.push('Control')
  if (e.altKey) mods.push('Alt')
  if (e.shiftKey) mods.push('Shift')
  const isFn = /^F\d{1,2}$/.test(key)
  if (!mods.length && !isFn) return null
  // Shift solo + tecla normal no es un atajo global razonable.
  if (mods.length === 1 && mods[0] === 'Shift' && !isFn) return null
  return [...mods, key].join('+')
}

function codeToKey(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3)
  if (/^Digit\d$/.test(code)) return code.slice(5)
  if (/^F\d{1,2}$/.test(code)) return code
  const map: Record<string, string> = {
    Space: 'Space',
    Enter: 'Return',
    Tab: 'Tab',
    Backspace: 'Backspace',
    Delete: 'Delete',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    Minus: '-',
    Equal: '=',
    BracketLeft: '[',
    BracketRight: ']',
    Backslash: '\\',
    Semicolon: ';',
    Quote: "'",
    Comma: ',',
    Period: '.',
    Slash: '/',
    Backquote: '`',
    Home: 'Home',
    End: 'End',
    PageUp: 'PageUp',
    PageDown: 'PageDown'
  }
  return map[code] ?? null
}

export function Keys({ accelerator }: { accelerator: string }): React.JSX.Element {
  const t = useT()
  const parts = acceleratorParts(accelerator)
  if (!parts.length) return <span className="text-xs text-muted">{t('settings.shortcuts.off')}</span>
  return (
    <span className="inline-flex gap-1">
      {parts.map((p, i) => (
        <kbd
          key={i}
          className="min-w-6 rounded-md border border-border-strong bg-bg px-1.5 py-0.5 text-center font-sans text-xs shadow-[0_1px_0_var(--border-strong)]"
        >
          {p}
        </kbd>
      ))}
    </span>
  )
}

export function ShortcutsSection(): React.JSX.Element {
  const t = useT()
  const { prefs, shortcutError, update, error } = useExtrasPrefs()
  const [target, setRecording] = useState<string | null>(null)
  const recording = target === 'quickEntryShortcut'
  const fallback = defaultQuickEntryShortcut(currentPlatform())
  const [hint, setHint] = useState<string | null>(null)

  useEffect(() => {
    if (!recording) return
    const release = suspendKeybindings()
    const extras = getExtras()
    void extras?.invoke('extras:suspendShortcut', { suspended: true })
    const onKey = (e: KeyboardEvent): void => {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        setRecording(null)
        setHint(null)
        return
      }
      if (['Meta', 'Control', 'Alt', 'Shift'].includes(e.key)) return
      const acc = toAccelerator(e)
      if (!acc) {
        setHint(tr('settings.shortcuts.needModifier'))
        return
      }
      setRecording(null)
      setHint(null)
      void update({ quickEntryShortcut: acc })
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      release()
      void extras?.invoke('extras:suspendShortcut', { suspended: false })
    }
  }, [recording, update])

  return (
    <div>
      <SectionHeader title={t('settings.shortcuts.title')} description={t('settings.shortcuts.subtitle')} />
      <section aria-label="Quick Entry" className="mb-3">
        <Card>
          <Row
            label={
              <span className="flex items-center gap-2">
                <Zap size={15} /> Quick Entry
              </span>
            }
            layout="stack-narrow"
            description={t('settings.shortcuts.quick.description')}
          >
            <div className="flex items-center gap-2">
              {recording ? (
                <span className="rounded-lg border border-accent bg-accent-soft px-3 py-1 text-xs text-accent">
                  {t('settings.shortcuts.recording')}
                </span>
              ) : (
                <Keys accelerator={prefs.quickEntryShortcut} />
              )}
              <Button
                disabled={!!target && !recording}
                onClick={() => {
                  setRecording(recording ? null : 'quickEntryShortcut')
                  setHint(null)
                }}
              >
                <Keyboard size={14} /> {recording ? t('settings.shortcuts.cancel') : t('settings.shortcuts.change')}
              </Button>
            </div>
          </Row>
          <Row layout="stack-narrow" label={t('settings.shortcuts.actions')}>
            <div className="flex gap-1">
              <Button variant="ghost" disabled={!!target} onClick={() => void getExtras()?.invoke('extras:quickToggle')}>
                {t('settings.shortcuts.try')}
              </Button>
              <Button
                variant="ghost"
                disabled={!!target || prefs.quickEntryShortcut === fallback}
                onClick={() => void update({ quickEntryShortcut: fallback })}
              >
                <RotateCcw size={14} /> {t('settings.shortcuts.reset')}
              </Button>
              <Button
                variant="ghost"
                disabled={!!target || !prefs.quickEntryShortcut}
                onClick={() => void update({ quickEntryShortcut: '' })}
              >
                <X size={14} /> {t('settings.shortcuts.disable')}
              </Button>
            </div>
          </Row>
        </Card>
        {recording && hint && <p className="mt-2 text-xs text-muted">{hint}</p>}
        {shortcutError && (
          <div className="mt-3">
            <ErrorText>{shortcutError}</ErrorText>
          </div>
        )}
      </section>
      {error && <ErrorText>{error}</ErrorText>}

      <KeybindingsList recording={recording ? null : target} setRecording={setRecording} disabled={recording} />

      <SubTitle>{t('settings.shortcuts.inQuick')}</SubTitle>
      <Card>
        <Row label={t('settings.shortcuts.sendToChat')}>
          <Keys accelerator="Return" />
        </Row>
        <Row label={t('settings.shortcuts.clearClose')}>
          <kbd className="rounded-md border border-border-strong bg-bg px-1.5 py-0.5 text-xs">Esc</kbd>
        </Row>
      </Card>
    </div>
  )
}

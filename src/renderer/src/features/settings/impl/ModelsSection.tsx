import { providerLabel } from '../../../lib/provider-label'
import { useEffect, useMemo, useRef, useState, type ComponentProps } from 'react'
import { FlaskConical, Loader2, RefreshCw, Unplug } from 'lucide-react'
import type { ModelMode } from '@shared/ipc-extras'
import { MODE_LABELS } from '@shared/labels'
import type { ModelRef } from '@shared/types'
import { Button } from '../../../components/Button'
import { confirmDialog } from '../../../components/ConfirmDialog'
import { useT } from '../../../lib/i18n'
import { errorMessage } from '../../../lib/opencode'
import { useProviders } from '../../../stores/providers'
import { useServer } from '../../../stores/server'
import { useDefaultModelSave } from './useDefaultModelSave'
import { useSettings } from '../../../stores/settings'
import { useUi } from '../../../stores/ui'
import { withRoleModel, type PlanExecModels, type PlanExecRole } from '@shared/plan-exec-models'
import { useExtrasPrefs, withModeModel } from './extras'
import { modeAvailable } from '@shared/platform-caps'
import { currentFlags, currentPlatform, isRemoteSurface } from '../../../lib/platform'
import { ModelFallbackBlock } from './ModelFallbackBlock'
import { ModelSelect, modelLabel, sortProviders } from './ModelSelect'
import { canDisconnect, useProviderCatalog, useProviderConnect, unconnectedProviders, type ProviderCatalog } from './providerCatalog'
import { reconcileAfterProviderChange, snapshotProviderIds, type SwitchNotice } from './reconcileModels'
import { SwitchNoticeBar } from './SwitchNoticeBar'
import { KeyTestNotice } from './KeyTestNotice'
import { ProviderKeyForm } from './ProviderKeyForm'
import { Badge, Card, ErrorText, Row, SectionHeader, SubTitle, TextInput } from './ui'
import { useKeyTests } from './useKeyTest'

const EMPTY_ROLES: PlanExecModels = {}

function modes(t: ReturnType<typeof useT>): { id: ModelMode; label: string; description: string }[] {
  const all: { id: ModelMode; label: string; description: string }[] = [
    { id: 'chat', label: MODE_LABELS.chat, description: t('models.mode.chat.description') },
    { id: 'code', label: MODE_LABELS.code, description: t('models.mode.code.description') },
    { id: 'tasks', label: MODE_LABELS.tasks, description: t('models.mode.tasks.description') }
  ]
  return all.filter((m) => modeAvailable(m.id, currentPlatform(), currentFlags()))
}

export function ModelsSection(): React.JSX.Element {
  const t = useT()
  const client = useServer((s) => s.client)
  const { providers, loading, error, load } = useProviders()
  const { settings, update } = useSettings()
  const globalSave = useDefaultModelSave(update)
  const modelsByMode = useExtrasPrefs((s) => s.prefs.modelsByMode)
  const planExecModels = useExtrasPrefs((s) => s.prefs.planExecModels ?? EMPTY_ROLES)
  const updatePrefs = useExtrasPrefs((s) => s.update)
  const preferencesError = useExtrasPrefs((s) => s.error)

  const { catalog, error: loadError, reload: loadCatalog } = useProviderCatalog(isRemoteSurface() ? null : client)
  const [removeError, setRemoveError] = useState<string | null>(null)
  const [removing, setRemoving] = useState(false)
  const [removeNotice, setRemoveNotice] = useState<SwitchNotice | null>(null)

  useEffect(() => {
    if (client) void load(client)
  }, [client, load])

  // «Conectar una IA» abre esta sección con el foco en Proveedores: desplazarse hasta allí una sola vez.
  const focus = useUi((s) => s.settingsFocus)
  const providersRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (focus !== 'providers') return
    providersRef.current?.scrollIntoView({ block: 'start' })
    useUi.getState().clearSettingsFocus()
  }, [focus])

  const refresh = async (): Promise<void> => {
    if (!client) return
    setRemoveError(null)
    await Promise.all([load(client, true), loadCatalog()])
  }

  const connect = useProviderConnect(client, refresh)
  const catalogError = connect.error ?? removeError ?? loadError
  // El login pendiente en el navegador (`connect.oauthPending`) NO bloquea guardar la clave de otro proveedor.
  const busy = connect.busy || removing
  const notice = removeNotice
  const closeNotice = (): void => setRemoveNotice(null)

  const setModeModel = (mode: ModelMode, value: ModelRef | null): void => {
    void updatePrefs({ modelsByMode: withModeModel(modelsByMode, mode, value) }, { selectedMode: mode })
  }

  const setRole = (role: PlanExecRole, value: ModelRef | null): void => {
    void updatePrefs({ planExecModels: withRoleModel(planExecModels, role, value) })
  }

  return (
    <div>
      <SectionHeader title={t('models.title')} description={t('models.subtitle')} />

      {!client && <p className="text-sm text-muted">{t('models.waitingServer')}</p>}
      {error && <ErrorText>{error}</ErrorText>}
      {preferencesError && <ErrorText>{preferencesError}</ErrorText>}
      {globalSave.failed && (
        <div role="alert">
          <ErrorText>
            {t('models.default.label')} · {t('merr.dialog.saveFailed')}
          </ErrorText>
        </div>
      )}

      <Card>
        <Row label={t('models.default.label')} description={t('models.default.description')} layout="stack-narrow">
          <ModelSelect
            allowFreeOnly={!isRemoteSurface()}
            aria-label={t('models.default.aria')}
            className="w-80 desk:@max-[34rem]:w-full"
            providers={providers}
            value={settings.defaultModel}
            onChange={(v) => v && void globalSave.save(v)}
          />
        </Row>
        {modes(t).map((m) => (
          <Row key={m.id} label={m.label} description={m.description} layout="stack-narrow">
            <ModelSelect
              allowFreeOnly={!isRemoteSurface()}
              aria-label={t('models.forMode.aria', { mode: m.label })}
              className="w-80 desk:@max-[34rem]:w-full"
              providers={providers}
              value={modelsByMode[m.id] ?? null}
              defaultLabel={t('models.useDefaultNamed', { model: modelLabel(providers, settings.defaultModel) })}
              onChange={(v) => setModeModel(m.id, v)}
            />
          </Row>
        ))}
      </Card>
      {modeAvailable('code', currentPlatform(), currentFlags()) && (
        <>
          <SubTitle>{t('models.planExec.title')}</SubTitle>
          <p className="mb-2 text-xs text-muted">{t('models.planExec.description')}</p>
          <Card>
            {(['plan', 'exec'] as const).map((role) => (
              <Row
                key={role}
                label={t(`models.planExec.${role}.label`)}
                description={t(`models.planExec.${role}.description`)}
                layout="stack-narrow"
              >
                <ModelSelect
                  aria-label={t(`models.planExec.${role}.aria`)}
                  className="w-80 desk:@max-[34rem]:w-full"
                  providers={providers}
                  value={planExecModels[role] ?? null}
                  defaultLabel={t('models.planExec.useConversation')}
                  onChange={(v) => setRole(role, v)}
                />
              </Row>
            ))}
          </Card>
        </>
      )}
      <div className="mt-2 flex items-center gap-2">
        <Button variant="ghost" className="mr-0 desk:h-7 desk:px-2.5" onClick={() => void refresh()} disabled={!client || loading}>
          {loading ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />} {t('models.refreshList')}
        </Button>
      </div>

      {!isRemoteSurface() && <ModelFallbackBlock providers={providers} modelsByMode={modelsByMode} />}

      {/* Celular (PWA): las claves y cuentas de los proveedores se gestionan desde el Mac (no se ofrecen aquí). */}
      {!isRemoteSurface() && (
        <div id="settings-providers" ref={providersRef}>
          <SubTitle>{t('models.providers')}</SubTitle>
        </div>
      )}
      {!isRemoteSurface() && catalogError && <ErrorText>{catalogError}</ErrorText>}
      {!isRemoteSurface() && <SwitchNoticeBar notice={notice} onClose={closeNotice} />}
      {!isRemoteSurface() && catalog && (
        <ProvidersList
          catalog={catalog}
          busy={busy}
          onDisconnect={async (id) => {
            if (!client) return
            const ok = await confirmDialog({
              title: t('models.removeCreds.title'),
              message: t('models.removeCreds.message', { id }),
              confirmLabel: t('models.removeCreds.confirm'),
              danger: true
            })
            if (!ok) return
            setRemoving(true)
            try {
              const before = await snapshotProviderIds(client)
              const r = await client.auth.remove({ providerID: id })
              if (r.error) throw new Error(errorMessage(r.error))
              await client.global.dispose()
              await refresh()
              // Las elecciones de este proveedor pasan a un modelo gratuito verificado, si lo hay (con aviso y «Deshacer»).
              setRemoveNotice(await reconcileAfterProviderChange(client, before, id, (err) => setRemoveError(errorMessage(err))))
            } catch (err) {
              setRemoveError(errorMessage(err))
            } finally {
              setRemoving(false)
            }
          }}
          onSetKey={connect.setKey}
          onOauthStart={connect.oauthStart}
          onOauthFinish={connect.oauthFinish}
          onOauthCancel={connect.cancelOauth}
        />
      )}
    </div>
  )
}

function ProvidersList({
  catalog,
  busy,
  onDisconnect,
  onSetKey,
  onOauthStart,
  onOauthFinish,
  onOauthCancel
}: {
  catalog: ProviderCatalog
  busy: boolean
  onDisconnect: (id: string) => Promise<void>
  onSetKey: (id: string, key: string) => Promise<void>
  onOauthStart: ComponentProps<typeof ProviderKeyForm>['onOauthStart']
  onOauthFinish: ComponentProps<typeof ProviderKeyForm>['onOauthFinish']
  onOauthCancel: () => void
}): React.JSX.Element {
  const t = useT()
  const connected = useMemo(() => sortProviders(catalog.all.filter((p) => catalog.connected.includes(p.id))), [catalog])
  const others = useMemo(() => unconnectedProviders(catalog), [catalog])
  const tests = useKeyTests((s) => s.entries)
  const [changing, setChanging] = useState<string | null>(null)

  return (
    <>
      <Card>
        {connected.length === 0 && <Row label={t('models.noProviders.label')} description={t('models.noProviders.description')} />}
        {connected.map((p) => {
          const entry = tests[p.id]
          const needsNewKey = entry?.phase === 'done' && (entry.result.status === 'invalid' || entry.result.status === 'forbidden')
          return (
            <div
              key={p.id}
              className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-b border-border px-4 py-3 last:border-b-0 desk:px-5 desk:py-3.5 desk:border-border/60"
            >
              <div className="min-w-48 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                  {providerLabel(p.id, p.name)}
                  <Badge tone="ok">{t('models.badge.connected')}</Badge>
                  {p.id === 'opencode-go' && <Badge tone="accent">{t('models.badge.recommended')}</Badge>}
                </div>
                <div className="mt-0.5 text-xs text-muted">
                  {t('models.modelsSource', { count: Object.keys(p.models).length, source: sourceLabel(t, p.source) })}
                  <KeyTestNotice
                    providerID={p.id}
                    providerName={providerLabel(p.id, p.name)}
                    className="mt-1"
                    action={
                      needsNewKey && changing !== p.id ? (
                        <Button size="sm" variant="ghost" onClick={() => setChanging(p.id)}>
                          {t('models.changeKey')}
                        </Button>
                      ) : undefined
                    }
                  />
                  {changing === p.id && (
                    <ChangeKeyInline
                      providerName={providerLabel(p.id, p.name)}
                      busy={busy}
                      onCancel={() => setChanging(null)}
                      onSave={async (key) => {
                        await onSetKey(p.id, key)
                        setChanging(null)
                      }}
                    />
                  )}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  variant="ghost"
                  disabled={busy || entry?.phase === 'testing'}
                  aria-label={t('models.test.aria', { name: providerLabel(p.id, p.name) })}
                  onClick={() => void useKeyTests.getState().run(p.id)}
                >
                  {entry?.phase === 'testing' ? <Loader2 size={14} className="animate-spin" /> : <FlaskConical size={14} />}{' '}
                  {t('models.test')}
                </Button>
                {canDisconnect(p) && (
                  <Button variant="ghost" disabled={busy} onClick={() => void onDisconnect(p.id)}>
                    <Unplug size={14} /> {t('models.disconnect')}
                  </Button>
                )}
              </div>
            </div>
          )
        })}
      </Card>

      <ProviderKeyForm
        providers={others}
        auth={catalog.auth}
        busy={busy}
        onSetKey={onSetKey}
        onOauthStart={onOauthStart}
        onOauthFinish={onOauthFinish}
        onOauthCancel={onOauthCancel}
        showTestResult={false}
      />
    </>
  )
}

function sourceLabel(t: ReturnType<typeof useT>, source: string): string {
  switch (source) {
    case 'env':
      return t('models.source.env')
    case 'config':
      return t('models.source.config')
    case 'custom':
      return t('models.source.custom')
    case 'api':
      return t('models.source.api')
    default:
      return source
  }
}

/** «Cambiar clave»: reemplaza la clave guardada del proveedor (se prueba sola al guardar). */
function ChangeKeyInline({
  providerName,
  busy,
  onSave,
  onCancel
}: {
  providerName: string
  busy: boolean
  onSave: (key: string) => Promise<void>
  onCancel: () => void
}): React.JSX.Element {
  const t = useT()
  const [key, setKey] = useState('')
  return (
    <form
      className="mt-2 flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        if (!busy && key.trim())
          void onSave(key.trim()).then(
            () => setKey(''),
            () => undefined
          )
      }}
    >
      <TextInput
        type="password"
        autoComplete="off"
        aria-label={t('models.newKey.aria', { name: providerName })}
        placeholder={t('models.newKey.placeholder')}
        value={key}
        onChange={(e) => setKey(e.target.value)}
        className="max-w-xs"
      />
      <Button size="sm" variant="primary" type="submit" disabled={busy || !key.trim()}>
        {t('models.save')}
      </Button>
      <Button size="sm" variant="ghost" onClick={onCancel}>
        {t('models.cancel')}
      </Button>
    </form>
  )
}

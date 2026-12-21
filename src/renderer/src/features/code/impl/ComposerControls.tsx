/**
 * Controles de la barra inferior del compositor de Code (estilo de los clientes de escritorio de referencia):
 * carpeta del proyecto, modo de permisos, selectores de modelo y esfuerzo y medidor de uso.
 * Los menús se abren hacia arriba porque el compositor vive al fondo de la ventana.
 */
import { useDismiss } from '../../../lib/use-dismiss'
import { useEffect, useState } from 'react'
import {
  AtSign,
  CircleSlash,
  FolderOpen,
  FolderPlus,
  FolderSearch,
  Hammer,
  ListChecks,
  MoreHorizontal,
  Paperclip,
  PencilLine,
  Shield,
  Wand2
} from 'lucide-react'
import type { MsgKey } from '@shared/i18n'
import type { ModelRef } from '@shared/types'
import { useT } from '../../../lib/i18n'
import { hintText, useEffectiveBindings } from '../../../keybindings/bindings'
import { isRemoteSurface, platformCaps } from '../../../lib/platform'
import { baseName, tildify } from '../../../lib/paths'
import { ChipMenu, type ChipMenuOption } from '../../../components/ChipMenu'
import { ModelPicker } from '../../../components/ModelPicker'
import { EffortPicker } from '../../../components/EffortPicker'
import { UsageMeter } from '../../../components/UsageMeter'
import { useAiGate, type AiGate } from '../../../lib/ai-gate'
import { useModeModel } from '../../settings/preferences'
import { CompareControls } from '../../compare'
import { useCode } from './store'
import { useRoleModels } from './PlanExecStrip'
import { roleOfAgent } from '@shared/plan-exec-models'
import { sameModel } from '@shared/model-change'
import { nativeCode } from './client'
import { sameDir } from './open-projects'
import { pickAndOpenFolder } from './new-code-session'
import { useVisibleFsVersion } from './useVisibleFsVersion'
import type { PermissionMode } from './types'

const PERMISSION_MODES: { id: PermissionMode; label: MsgKey; hint: MsgKey; short: MsgKey; icon: React.JSX.Element }[] = [
  { id: 'manual', label: 'code.mode.manual', hint: 'code.mode.manual.hint', short: 'code.mode.manual.short', icon: <Shield size={14} /> },
  {
    id: 'acceptEdits',
    label: 'code.mode.acceptEdits',
    hint: 'code.mode.acceptEdits.hint',
    short: 'code.mode.acceptEdits.short',
    icon: <PencilLine size={14} />
  },
  { id: 'plan', label: 'code.mode.plan', hint: 'code.mode.plan.hint', short: 'code.mode.plan.short', icon: <ListChecks size={14} /> },
  { id: 'auto', label: 'code.mode.auto', hint: 'code.mode.auto.hint', short: 'code.mode.auto.short', icon: <Wand2 size={14} /> },
  {
    id: 'bypass',
    label: 'code.mode.bypass',
    hint: 'code.mode.bypass.hint',
    short: 'code.mode.bypass.short',
    icon: <CircleSlash size={14} />
  }
]

/** Modelo pedido (el elegido en Code o el predeterminado) resuelto contra las IA conectadas. */
export function useCodeAiGate(): AiGate & { wanted: ModelRef; roleModel?: ModelRef } {
  const model = useCode((s) => s.model)
  const modeModel = useModeModel('code')
  const agent = useCode((s) => s.agent)
  const sessionID = useCode((s) => s.activeSessionID)
  const conversation = model ?? modeModel
  const configured = useRoleModels(sessionID)[roleOfAgent(agent)]
  const roleModel = conversation.freeOnly ? undefined : configured
  const wanted = roleModel ?? conversation
  const gate = useAiGate(wanted, { conversation: roleModel ? conversation : undefined })
  return { ...gate, wanted, roleModel }
}

/** Permisos cede el texto antes que Hacer/Planear y esfuerzo; `aria-label`/`title` conservan siempre «ajuste: valor». */
export function PermissionChip(): React.JSX.Element {
  const t = useT()
  const mode = useCode((s) => s.permissionMode)
  const current = PERMISSION_MODES.find((m) => m.id === mode) ?? PERMISSION_MODES[0]
  const pick = (id: string): void => {
    void useCode.getState().setPermissionMode(id as PermissionMode)
  }
  return (
    <ChipMenu
      name={t('code.mode.title')}
      valueLabel={t(current.label)}
      icon={current.icon}
      value={mode}
      tone={mode === 'bypass' ? 'danger' : undefined}
      collapseClass="inline desk:@max-[56rem]:sr-only"
      shortClass="hidden desk:@max-[56rem]:inline desk:@max-[48rem]:sr-only"
      chevronClass="block desk:@max-[48rem]:hidden"
      testId="permission-chip"
      allowReselect
      note={t('code.mode.note')}
      options={PERMISSION_MODES.map((m) => ({
        id: m.id,
        label: t(m.label),
        hint: t(m.hint),
        shortLabel: t(m.short),
        icon: m.icon,
        tone: m.id === 'bypass' ? 'danger' : undefined
      }))}
      onSelect={pick}
    />
  )
}

// El título del botón y la ayuda del compositor deben mostrar la misma combinación, incluso si se desactiva.
export function useAgentShortcut(): string {
  const bindings = useEffectiveBindings()
  return isRemoteSurface() ? '' : hintText(bindings['code.togglePlanBuild']).replace('⇥', 'Tab')
}

export function AgentChip({ agent, onChange }: { agent: 'build' | 'plan'; onChange: (a: 'build' | 'plan') => void }): React.JSX.Element {
  const shortcut = useAgentShortcut()
  const t = useT()
  return (
    <ChipMenu
      name={t('code.agent.title')}
      valueLabel={agent === 'plan' ? t('code.agent.plan') : t('code.agent.build')}
      icon={agent === 'plan' ? <ListChecks size={14} /> : <Hammer size={14} />}
      value={agent}
      tone={agent === 'plan' ? 'accent' : undefined}
      collapseClass="inline desk:@max-[36rem]:sr-only"
      chevronClass="block desk:@max-[36rem]:hidden"
      chipShortcut={shortcut}
      testId="agent-chip"
      options={[
        { id: 'build', label: t('code.agent.build'), hint: t('code.agent.build.hint'), icon: <Hammer size={14} /> },
        { id: 'plan', label: t('code.agent.plan'), hint: t('code.agent.plan.hint'), icon: <ListChecks size={14} /> }
      ]}
      onSelect={(id) => onChange(id as 'build' | 'plan')}
    />
  )
}

/** Rama de la carpeta (se refresca cuando cambian archivos). `undefined` mientras carga o si no es un repositorio. */
function useFolderBranch(dir: string | null): string | undefined {
  const fsVersion = useVisibleFsVersion()
  const [branch, setBranch] = useState<string | undefined>(undefined)
  useEffect(() => {
    setBranch(undefined)
    const native = nativeCode()
    if (!dir || !native) return
    let cancelled = false
    void native.git
      .currentBranch(dir)
      .then((b) => !cancelled && setBranch(b ?? undefined))
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [dir, fsVersion])
  return branch
}

/**
 * Carpeta EFECTIVA de ESTA sesión (la de la sesión abierta, que puede ser un worktree distinto del proyecto con foco) y su rama.
 * La cabecera ya tiene el menú del proyecto con foco (pasa, cierra, recientes…); este chip aporta lo que ve la caja: DÓNDE va a
 * trabajar el mensaje que se está escribiendo, y cambia de proyecto abierto, agrega otro o abre la carpeta en el explorador.
 * Solo escritorio (en el celular hay un solo proyecto y la barra no tiene sitio).
 */
export function ProjectChip(): React.JSX.Element | null {
  const t = useT()
  const directory = useCode((s) => s.directory)
  const sessionDir = useCode((s) => (s.activeSessionID ? s.sessions[s.activeSessionID]?.directory : undefined))
  const openDirectories = useCode((s) => s.openDirectories)
  const effective = sessionDir || directory
  const branch = useFolderBranch(effective)
  if (isRemoteSurface() || !effective) return null
  const native = nativeCode('dialogs')
  const dialogs = platformCaps().nativeDialogs
  const projects = openDirectories.some((d) => sameDir(d, effective)) ? openDirectories : [effective, ...openDirectories]
  const options: ChipMenuOption[] = [
    ...projects.map((d) => ({ id: d, label: baseName(d), hint: tildify(d), icon: <FolderOpen size={14} aria-hidden /> })),
    {
      id: '__add',
      label: t('code.chip.project.add'),
      icon: <FolderPlus size={14} aria-hidden />,
      action: true,
      separatorBefore: true
    },
    ...(native && dialogs
      ? [{ id: '__reveal', label: t('code.menu.reveal'), icon: <FolderSearch size={14} aria-hidden />, action: true }]
      : [])
  ]
  const current = projects.find((d) => sameDir(d, effective)) ?? effective
  const onSelect = (id: string): void => {
    if (id === '__add') void (dialogs ? pickAndOpenFolder() : useCode.getState().showProjectPicker())
    else if (id === '__reveal') void native?.dialog.revealInFinder(effective)
    else void useCode.getState().focusProject(id)
  }
  return (
    <ChipMenu
      name={t('code.chip.project.title')}
      valueLabel={baseName(effective)}
      detail={branch ? `${t('code.chip.project.branch')} ${branch}` : undefined}
      detailClass="hidden desk:@min-[56rem]:inline desk:max-w-[9rem] truncate"
      labelClass="truncate"
      icon={<FolderOpen size={14} className="shrink-0" aria-hidden />}
      options={options}
      value={current}
      collapseClass="inline desk:@max-[44rem]:sr-only"
      chevronClass="block desk:@max-[44rem]:hidden"
      className="min-w-0 shrink desk:max-w-[13rem] desk:@max-[20rem]:hidden"
      testId="project-chip"
      onSelect={onSelect}
    />
  )
}

/** Grupo derecho de la barra: modelo · esfuerzo · uso. */
export function ModelControls(): React.JSX.Element {
  const setModel = useCode((s) => s.setModel)
  const activeSessionID = useCode((s) => s.activeSessionID)
  const messages = useCode((s) => (activeSessionID ? s.messages[activeSessionID] : undefined))
  const modeModel = useModeModel('code')
  const gate = useCodeAiGate()
  const effective = gate.effective ?? gate.wanted
  const directory = useCode((s) => s.directory)
  const variant = useCode((s) => (sameModel(effective, s.model ?? modeModel) ? s.variant : null))
  const setVariant = useCode((s) => s.setVariant)
  // D2: con modelo propio para planear/ejecutar, el selector muestra y cambia el del paso actual (solo en esta conversación).
  const agent = useCode((s) => s.agent)
  const setRoleModel = useCode((s) => s.setRoleModel)
  const role = roleOfAgent(agent)
  const roleModel = gate.roleModel
  const t = useT()

  return (
    <div className="flex items-center gap-0.5 desk:ml-auto desk:min-w-0 desk:shrink">
      {/* «Comparar modelos…»: solo el ícono, y solo con sitio (en la barra de escritorio). No existe en el celular. */}
      <div className="block desk:@max-[40rem]:hidden">
        <CompareControls mode="code" directory={directory} current={effective} variant={variant} align="right" iconOnly />
      </div>
      {/* El nombre largo se acorta con «…» solo cuando ya cedieron permisos y Hacer/Planear; el esfuerzo va pegado a su derecha. */}
      <div
        title={
          roleModel
            ? t('code.planExec.picker.title', {
                role: t(role === 'plan' ? 'code.planExec.role.plan' : 'code.planExec.role.exec').toLowerCase()
              })
            : undefined
        }
        className="no-drag desk:max-w-[15rem] desk:min-w-[4.5rem] desk:shrink [&_.absolute]:right-0 [&_.absolute]:left-auto [&_.absolute]:origin-bottom-right"
      >
        <ModelPicker
          value={effective}
          onChange={roleModel ? (m) => setRoleModel(role, m) : setModel}
          placement="top"
          effort={roleModel ? undefined : { variant, onChange: setVariant }}
        />
      </div>
      {!roleModel && (
        <EffortPicker
          model={effective}
          variant={variant}
          onChange={setVariant}
          collapseClass="inline desk:@max-[24rem]:sr-only"
          chevronClass="block desk:@max-[24rem]:hidden"
        />
      )}
      <div className="block desk:@max-[34rem]:hidden">
        <UsageMeter messages={messages ?? []} model={effective} />
      </div>
    </div>
  )
}

/** «⋯» de la barra de escritorio: solo aparece cuando el compositor es muy angosto y reúne lo que no guarda estado (mencionar, adjuntar). */
export function ComposerMoreMenu({ onMention, onAttach }: { onMention: () => void; onAttach: () => void }): React.JSX.Element {
  const t = useT()
  const [open, setOpen] = useState(false)
  const ref = useDismiss(open, () => setOpen(false))
  const item = 'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] font-medium hover:bg-hover'
  return (
    <div ref={ref} className="relative hidden desk:@max-[34rem]:block">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        title={t('code.composer.more')}
        aria-label={t('code.composer.more')}
        className={`no-drag flex h-7 w-7 items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-fg ${open ? 'bg-hover text-fg' : ''}`}
      >
        <MoreHorizontal size={14} />
      </button>
      {open && (
        <div
          role="menu"
          className="absolute bottom-full left-0 z-50 mb-2 w-52 animate-pop-in origin-bottom-left rounded-xl border border-border bg-elevated p-1 shadow-xl"
        >
          <button
            type="button"
            role="menuitem"
            className={item}
            onClick={() => {
              setOpen(false)
              onMention()
            }}
          >
            <AtSign size={14} /> {t('code.composer.mention')}
          </button>
          <button
            type="button"
            role="menuitem"
            className={item}
            onClick={() => {
              setOpen(false)
              onAttach()
            }}
          >
            <Paperclip size={14} /> {t('code.composer.attach')}
          </button>
        </div>
      )}
    </div>
  )
}

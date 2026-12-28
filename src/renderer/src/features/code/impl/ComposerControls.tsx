/**
 * Controles del compositor de Code: modo de permisos, modelo y esfuerzo en su fila; carpeta del proyecto y modo de trabajo como filas
 * del «+» y, si no son los de siempre, también a la vista.
 * Los menús se abren hacia arriba porque el compositor vive al fondo de la ventana.
 */
import { useEffect, useState } from 'react'
import { FolderOpen, FolderPlus, FolderSearch, Hammer, ListChecks } from 'lucide-react'
import { ApprovalModeChip } from '../../../components/ApprovalModeChip'
import type { ModelRef } from '@shared/types'
import { useT } from '../../../lib/i18n'
import { hintText, useEffectiveBindings } from '../../../keybindings/bindings'
import { isRemoteSurface, platformCaps } from '../../../lib/platform'
import { baseName, tildify } from '../../../lib/paths'
import { ChipMenu, type ChipMenuOption } from '../../../components/ChipMenu'
import type { ComposerAction } from '../../../components/composer/ComposerPlus'
import { ModelPicker } from '../../../components/ModelPicker'
import { EffortPicker } from '../../../components/EffortPicker'
import { UsageMeter } from '../../../components/UsageMeter'
import { useAiGate, type AiGate } from '../../../lib/ai-gate'
import { conversationModel, useAutomaticMode, useModeModel } from '../../settings/preferences'
import { useCode } from './store'
import { useRoleModels } from './PlanExecStrip'
import { roleOfAgent } from '@shared/plan-exec-models'
import { sameModel } from '@shared/model-change'
import { nativeCode } from './client'
import { sameDir } from './open-projects'
import { pickAndOpenFolder } from './new-code-session'
import { useVisibleFsVersion } from './useVisibleFsVersion'

const NO_MESSAGES: never[] = []

/** Modelo pedido (el elegido en Code o el predeterminado) resuelto contra las IA conectadas. */
export function useCodeAiGate(): AiGate & { wanted: ModelRef; roleModel?: ModelRef } {
  const model = useCode((s) => s.model)
  const modeModel = useModeModel('code')
  const agent = useCode((s) => s.agent)
  const sessionID = useCode((s) => s.activeSessionID)
  const conversation = conversationModel(model, modeModel)
  const configured = useRoleModels(sessionID)[roleOfAgent(agent)]
  const roleModel = conversation.freeOnly ? undefined : configured
  const wanted = roleModel ?? conversation
  const automatic = useAutomaticMode('code')
  const gate = useAiGate(wanted, { strict: true, automatic: automatic && !model, conversation: roleModel ? conversation : undefined })
  return { ...gate, wanted, roleModel }
}

export function PermissionChip(): React.JSX.Element {
  const mode = useCode((s) => s.permissionMode)
  const directory = useCode((s) => s.directory)
  const sessionID = useCode((s) => s.activeSessionID)
  return (
    <ApprovalModeChip
      key={JSON.stringify([directory, sessionID])}
      value={mode}
      onSelect={(next) => void useCode.getState().setPermissionMode(next)}
      testId="permission-chip"
      scope="code"
      plain={!isRemoteSurface()}
    />
  )
}

// El título del botón y la ayuda del compositor deben mostrar la misma combinación, incluso si se desactiva.
export function useAgentShortcut(): string {
  const bindings = useEffectiveBindings()
  return isRemoteSurface() ? '' : hintText(bindings['code.togglePlanBuild']).replace('⇥', 'Tab')
}

type Agent = 'build' | 'plan'

function useAgentOptions(): ChipMenuOption[] {
  const t = useT()
  return [
    { id: 'build', label: t('code.agent.build'), hint: t('code.agent.build.hint'), icon: <Hammer size={14} /> },
    { id: 'plan', label: t('code.agent.plan'), hint: t('code.agent.plan.hint'), icon: <ListChecks size={14} /> }
  ]
}

/** Fila «Modo de trabajo» (Hacer / Planear) del «+» del compositor, con su atajo vigente. */
export function useAgentAction(agent: Agent, onChange: (a: Agent) => void): ComposerAction {
  const t = useT()
  const shortcut = useAgentShortcut()
  const options = useAgentOptions()
  return {
    id: 'agent',
    label: t('code.agent.title'),
    icon: agent === 'plan' ? <ListChecks size={15} aria-hidden /> : <Hammer size={15} aria-hidden />,
    value: t(agent === 'plan' ? 'code.agent.plan' : 'code.agent.build'),
    shortcut: shortcut || undefined,
    testId: 'agent-action',
    menu: { options, value: agent, onSelect: (id) => onChange(id as Agent) }
  }
}

/** Planear no edita archivos: mientras está puesto se ve junto al permiso. Hacer es lo de siempre y vive en el «+». */
export function AgentChip({ agent, onChange }: { agent: Agent; onChange: (a: Agent) => void }): React.JSX.Element {
  const shortcut = useAgentShortcut()
  const t = useT()
  const options = useAgentOptions()
  return (
    <ChipMenu
      name={t('code.agent.title')}
      valueLabel={agent === 'plan' ? t('code.agent.plan') : t('code.agent.build')}
      icon={agent === 'plan' ? <ListChecks size={14} /> : <Hammer size={14} />}
      value={agent}
      plain
      tone={agent === 'plan' ? 'accent' : undefined}
      collapseClass="inline desk:@max-[24rem]:sr-only"
      chipShortcut={shortcut}
      testId="agent-chip"
      options={options}
      onSelect={(id) => onChange(id as Agent)}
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

interface CodeFolder {
  name: string
  label: string
  branch?: string
  elsewhere: boolean
  menu: NonNullable<ComposerAction['menu']>
}

/**
 * Carpeta EFECTIVA de ESTA sesión (la de la sesión abierta, que puede ser un worktree distinto del proyecto con foco) y su rama.
 * La cabecera ya tiene el menú del proyecto con foco (pasa, cierra, recientes…); esto aporta lo que ve la caja: DÓNDE va a trabajar
 * el mensaje que se está escribiendo, y cambia de proyecto abierto, agrega otro o abre la carpeta en el explorador.
 * Solo escritorio (en el celular hay un solo proyecto y la barra no tiene sitio). Consulta la rama: la caja la pide UNA vez y la
 * reparte entre la fila del «+» y el aviso.
 */
export function useCodeFolder(): CodeFolder | null {
  const t = useT()
  const directory = useCode((s) => s.directory)
  const sessionDir = useCode((s) => (s.activeSessionID ? s.sessions[s.activeSessionID]?.directory : undefined))
  const openDirectories = useCode((s) => s.openDirectories)
  const effective = sessionDir || directory
  const branch = useFolderBranch(isRemoteSurface() ? null : effective)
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
  const onSelect = (id: string): void => {
    if (id === '__add') void (dialogs ? pickAndOpenFolder() : useCode.getState().showProjectPicker())
    else if (id === '__reveal') void native?.dialog.revealInFinder(effective)
    else void useCode.getState().focusProject(id)
  }
  return {
    name: t('code.chip.project.title'),
    label: baseName(effective),
    branch: branch && `${t('code.chip.project.branch')} ${branch}`,
    elsewhere: !!sessionDir && !!directory && !sameDir(sessionDir, directory),
    menu: { options, value: projects.find((d) => sameDir(d, effective)) ?? effective, onSelect }
  }
}

/** Fila «Proyecto» del «+»: la carpeta de esta sesión y su rama. */
export function folderAction(folder: CodeFolder | null): ComposerAction | null {
  if (!folder) return null
  return {
    id: 'project',
    label: folder.name,
    icon: <FolderOpen size={15} aria-hidden />,
    value: folder.label,
    title: folder.branch ? `${folder.label} · ${folder.branch}` : folder.label,
    testId: 'project-action',
    menu: { ...folder.menu, note: folder.branch }
  }
}

/** A la vista sobre el texto solo si la sesión trabaja en OTRA carpeta que la del proyecto con foco (la que dice la cabecera). */
export function ProjectChip({ folder }: { folder: CodeFolder | null }): React.JSX.Element | null {
  if (!folder?.elsewhere) return null
  return (
    <ChipMenu
      name={folder.name}
      valueLabel={folder.label}
      detail={folder.branch}
      detailClass="max-w-[9rem] truncate"
      labelClass="truncate"
      icon={<FolderOpen size={14} className="shrink-0" aria-hidden />}
      options={folder.menu.options}
      value={folder.menu.value}
      className="min-w-0 shrink"
      testId="project-chip"
      onSelect={folder.menu.onSelect}
    />
  )
}

/** Modelo y esfuerzo vigentes. En el celular, también el medidor de uso (en escritorio está en el «+»). */
export function ModelControls(): React.JSX.Element {
  const setModel = useCode((s) => s.setModel)
  const activeSessionID = useCode((s) => s.activeSessionID)
  const messages = useCode((s) => (activeSessionID ? s.messages[activeSessionID] : undefined))
  const modeModel = useModeModel('code')
  const gate = useCodeAiGate()
  const effective = gate.effective ?? gate.wanted
  const variant = useCode((s) => (sameModel(effective, s.model ?? modeModel) ? s.variant : null))
  const setVariant = useCode((s) => s.setVariant)
  // D2: con modelo propio para planear/ejecutar, el selector muestra y cambia el del paso actual (solo en esta conversación).
  const agent = useCode((s) => s.agent)
  const setRoleModel = useCode((s) => s.setRoleModel)
  const role = roleOfAgent(agent)
  const roleModel = gate.roleModel
  const t = useT()

  const remote = isRemoteSurface()
  return (
    <div className="flex items-center gap-0.5 desk:min-w-0 desk:shrink desk:gap-0">
      {/* El nombre largo se acorta con «…»; el esfuerzo va pegado a su derecha. */}
      <div
        title={
          roleModel
            ? t('code.planExec.picker.title', {
                role: t(role === 'plan' ? 'code.planExec.role.plan' : 'code.planExec.role.exec').toLowerCase()
              })
            : undefined
        }
        className="no-drag desk:max-w-[20rem] desk:min-w-0 desk:shrink [&_.absolute]:right-0 [&_.absolute]:left-auto [&_.absolute]:origin-bottom-right"
      >
        <ModelPicker
          value={effective}
          onChange={roleModel ? (m) => setRoleModel(role, m) : setModel}
          placement="top"
          effort={roleModel ? undefined : { variant, onChange: setVariant }}
          plain={!remote}
        />
      </div>
      {!roleModel && (
        <EffortPicker model={effective} variant={variant} onChange={setVariant} collapseClass="inline desk:@max-[24rem]:sr-only" plain />
      )}
      <UsageMeter messages={messages ?? NO_MESSAGES} model={effective} onlyHigh={!remote} />
    </div>
  )
}

/**
 * Píldora flotante de control del equipo: paso actual, Ver chat y Detener (kill-switch
 * `computer:stop`, igual que Cmd+Shift+Escape). Arrastrable (región -webkit-app-region: drag).
 *
 * También es el lugar PRIMARIO donde se responde una tarjeta `request_access` (plan inicial de la
 * tarea, o una app extra a mitad de tarea): mientras está pendiente, la sesión queda en pausa SIN
 * LÍMITE DE TIEMPO (no hay "sin respuesta ⇒ denegado") y la píldora se agranda para mostrar el
 * plan y un selector de nivel por app. Aprobar/Denegar desde aquí NUNCA activa la ventana
 * principal de Lazunox (`showInactive`, ver `computer/overlay.ts`). Solo la traen al frente los
 * botones "Ver chat" durante el control y "Editar en Lazunox" en la tarjeta.
 *
 * Nunca escala ni baja permisos en silencio: se preselecciona `defaultAccessDecision` (lo que declara
 * el agente, sin bajar de lo ya concedido); ✕, Esc y "Cancelar" envían `cancel` (no tocan ninguna
 * concesión) y solo el "Denegar" explícito por app (o "Denegar todo" en tarjetas sin plan) deniega.
 */
import '../src/lib/page-lang'
import { t, type MsgKey } from '@shared/i18n'
import { DISPLAY_NAME } from '@shared/brand'
import {
  APP_TIER_RANK,
  defaultAccessDecision,
  type AccessDecision,
  type AccessRequest,
  type AccessRequestApp,
  type ComputerOverlayMessage
} from '@shared/ipc-tasks'
import { tasks, describeStep } from './shared'
import './pill.css'

const controlTitle = t('ovl.pill.title', { app: DISPLAY_NAME })
const waitingTitle = t('ovl.pill.waiting', { app: DISPLAY_NAME })
const TIERS: Array<{ v: AccessDecision; label: MsgKey }> = [
  { v: 'view', label: 'ovl.tier.view' },
  { v: 'click', label: 'ovl.tier.click' },
  { v: 'full', label: 'ovl.tier.full' },
  { v: 'deny', label: 'ovl.tier.deny' }
]
const TIER_LABELS: Record<'view' | 'click' | 'full', MsgKey> = {
  view: 'ovl.tierLabel.view',
  click: 'ovl.tierLabel.click',
  full: 'ovl.tierLabel.full'
}
document.title = controlTitle

const root = document.getElementById('root') as HTMLDivElement
root.innerHTML = `
  <div class="pill">
    <span class="logo" aria-hidden="true"><span class="logo-core"></span></span>
    <span class="texts" role="status" aria-live="polite">
      <span class="title">${controlTitle}</span>
      <span class="details">
        <span class="step"></span>
        <kbd class="hint" id="stop-hint" title="${t('ovl.pill.hint')}" hidden></kbd>
      </span>
    </span>
    <button type="button" class="chat">${t('ovl.pill.chat')}</button>
    <button type="button" class="stop">${t('ovl.pill.stop')}</button>
  </div>
  <div class="request" hidden role="region" aria-labelledby="req-title">
    <div class="request-head">
      <span class="request-title" id="req-title"></span>
      <button type="button" class="req-close" title="${t('ovl.req.close')}">✕</button>
    </div>
    <p class="request-reason"></p>
    <ol class="request-plan"></ol>
    <p class="request-note request-noapps" hidden>${t('ovl.req.noApps')}</p>
    <p class="request-note request-unresolved" hidden></p>
    <ul class="request-apps"></ul>
    <div class="request-actions">
      <button type="button" class="req-deny">${t('ovl.req.denyAll')}</button>
      <button type="button" class="req-edit">${t('ovl.req.edit', { app: DISPLAY_NAME })}</button>
      <button type="button" class="req-approve">${t('ovl.req.approveStart')}</button>
    </div>
    <p class="request-error"></p>
  </div>
`
const pill = root.querySelector('.pill') as HTMLDivElement
const title = root.querySelector('.title') as HTMLSpanElement
const step = root.querySelector('.step') as HTMLSpanElement
const chatBtn = root.querySelector('.chat') as HTMLButtonElement
const stopBtn = root.querySelector('.stop') as HTMLButtonElement
const stopHint = root.querySelector('#stop-hint') as HTMLElement
const request = root.querySelector('.request') as HTMLDivElement
const reqTitle = root.querySelector('.request-title') as HTMLSpanElement
const reqReason = root.querySelector('.request-reason') as HTMLParagraphElement
const reqPlan = root.querySelector('.request-plan') as HTMLOListElement
const reqApps = root.querySelector('.request-apps') as HTMLUListElement
const reqNoApps = root.querySelector('.request-noapps') as HTMLParagraphElement
const reqUnresolved = root.querySelector('.request-unresolved') as HTMLParagraphElement
const reqApprove = root.querySelector('.req-approve') as HTMLButtonElement
const reqDeny = root.querySelector('.req-deny') as HTMLButtonElement
const reqEdit = root.querySelector('.req-edit') as HTMLButtonElement
const reqClose = root.querySelector('.req-close') as HTMLButtonElement
const reqError = root.querySelector('.request-error') as HTMLParagraphElement

let currentStep = t('ovl.pill.working')
let activeRequest: AccessRequest | null = null
let promptWaiting = false
step.textContent = currentStep

function renderStatus(): void {
  const stopped = pill.classList.contains('stopped')
  const waiting = promptWaiting || !!activeRequest
  pill.classList.toggle('waiting', waiting)
  document.title = stopped ? t('ovl.pill.stoppedTitle') : waiting ? waitingTitle : controlTitle
  title.textContent = document.title
  step.textContent = stopped ? t('ovl.pill.stoppedStep') : waiting ? t('ovl.pill.paused') : currentStep
}

function reset(label?: string): void {
  pill.classList.remove('stopped', 'stopping')
  stopBtn.disabled = false
  stopBtn.textContent = t('ovl.pill.stop')
  currentStep = label?.trim() || t('ovl.pill.working')
  renderStatus()
}

stopBtn.addEventListener('click', () => {
  if (stopBtn.disabled) return
  stopBtn.disabled = true
  stopBtn.textContent = t('ovl.pill.stopping')
  pill.classList.add('stopping')
  void tasks?.invoke('computer:stop').then((r) => {
    if (!r.ok) {
      stopBtn.disabled = false
      stopBtn.textContent = t('ovl.pill.stop')
      pill.classList.remove('stopping')
      step.textContent = t('ovl.pill.stopFailed', { error: r.error })
    }
  })
})

// ───────────────────────────── tarjeta "Plan y permisos" / request_access ─────────────────────────────

let choices: Record<string, AccessDecision> = {}
let busy = false

/** Línea informativa de una app: "Pide: X · Ahora: Y · Denegada antes" (+ aviso si la elección queda por debajo de lo concedido). */
function renderMeta(app: AccessRequestApp, meta: HTMLElement): void {
  const parts = [t('ovl.meta.asks', { tier: t(TIER_LABELS[app.requested ?? 'click']) })]
  if (app.current) parts.push(t('ovl.meta.now', { tier: t(TIER_LABELS[app.current]) }))
  if (app.denied) parts.push(t('ovl.meta.denied'))
  if (app.alreadyOpen) parts.push(t('ovl.meta.alreadyOpen'))
  const choice = choices[app.bundleId]
  // Aprobar nunca baja un nivel ya concedido (main aplica el máximo): se avisa si la elección queda por debajo.
  if (app.current && choice && choice !== 'deny' && APP_TIER_RANK[choice] < APP_TIER_RANK[app.current]) {
    parts.push(t('ovl.meta.keeps', { tier: t(TIER_LABELS[app.current]) }))
  }
  meta.textContent = parts.join(' · ')
}

function renderTierButtons(app: AccessRequestApp, meta: HTMLElement): HTMLDivElement {
  const wrap = document.createElement('div')
  wrap.className = 'req-tiers'
  const requested = app.requested ?? 'click'
  for (const tier of TIERS) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.textContent = t(tier.label)
    btn.className = `req-tier req-tier-${tier.v}`
    btn.classList.toggle('active', choices[app.bundleId] === tier.v)
    btn.classList.toggle('requested', tier.v === requested)
    btn.addEventListener('click', () => {
      choices[app.bundleId] = tier.v
      wrap.querySelectorAll('.req-tier').forEach((b, i) => b.classList.toggle('active', TIERS[i]?.v === tier.v))
      renderMeta(app, meta)
    })
    wrap.appendChild(btn)
  }
  return wrap
}

function renderRequest(req: AccessRequest, collapsed = false): void {
  request.hidden = collapsed
  // Un cambio de foco solo pliega la tarjeta. Conserva los niveles elegidos y cualquier respuesta en curso.
  if (activeRequest?.id === req.id) return
  activeRequest = req
  renderStatus()
  reqError.textContent = ''
  setBusy(false)
  request.scrollTop = 0
  choices = Object.fromEntries(req.apps.map((a) => [a.bundleId, defaultAccessDecision(a)]))
  request.classList.toggle('takeover', req.kind === 'takeover')
  // Tarjeta "¿Tomar el control de la pantalla?" (request_full_control): sin plan, sin selector de
  // nivel por app (siempre "full" implícito), solo dos botones binarios.
  if (req.kind === 'takeover') {
    reqTitle.textContent = t('ovl.takeover.title')
    reqReason.textContent = t('ovl.takeover.reason', { app: req.apps[0]?.name ?? t('ovl.takeover.anApp') })
    reqReason.hidden = false
    reqPlan.innerHTML = ''
    reqPlan.hidden = true
    reqNoApps.hidden = true
    reqUnresolved.textContent = ''
    reqUnresolved.hidden = true
    reqApps.innerHTML = ''
    reqApps.hidden = true
    reqDeny.textContent = t('ovl.takeover.deny')
    reqDeny.hidden = false
    reqApprove.textContent = t('ovl.takeover.approve')
    return
  }
  const hasApps = req.apps.length > 0
  reqTitle.textContent = req.plan
    ? hasApps
      ? t('ovl.req.planAndPerms')
      : t('ovl.req.planOnly')
    : req.apps.length === 1
      ? t('ovl.req.allowOne', { app: req.apps[0]?.name ?? '' })
      : t('ovl.req.allowMany')
  reqReason.textContent = req.reason ?? ''
  reqReason.hidden = !req.reason
  reqPlan.innerHTML = ''
  if (req.plan?.length) {
    for (const planStep of req.plan) {
      const li = document.createElement('li')
      li.textContent = planStep
      reqPlan.appendChild(li)
    }
  }
  reqPlan.hidden = !req.plan?.length
  // Sin apps: «este plan no controla ninguna app». Con apps y plan: aviso de que el clic/control total usa el ratón y teclado reales.
  reqNoApps.textContent = hasApps ? t('ovl.req.mouseKeyboard') : t('ovl.req.noApps')
  reqNoApps.hidden = hasApps && !req.plan
  reqUnresolved.textContent = req.unresolved?.length ? t('ovl.req.unresolved', { apps: req.unresolved.join(', ') }) : ''
  reqUnresolved.hidden = !req.unresolved?.length
  reqApps.innerHTML = ''
  reqApps.hidden = !hasApps
  for (const a of req.apps) {
    const li = document.createElement('li')
    li.className = 'req-app'
    const name = document.createElement('span')
    name.className = 'req-app-name'
    name.textContent = a.name
    const meta = document.createElement('span')
    meta.className = 'req-app-meta'
    renderMeta(a, meta)
    li.appendChild(name)
    li.appendChild(renderTierButtons(a, meta))
    li.appendChild(meta)
    reqApps.appendChild(li)
  }
  // Con plan, el botón izquierdo es "Cancelar" (`cancel`: no toca nada); sin plan es "Denegar todo" (deniega de verdad).
  reqDeny.textContent = req.plan ? t('ovl.req.cancel') : t('ovl.req.denyAll')
  reqDeny.hidden = false
  reqApprove.textContent = req.plan ? t('ovl.req.approveStart') : t('ovl.req.approve')
}

function hideRequest(): void {
  activeRequest = null
  request.hidden = true
  renderStatus()
}

function setBusy(v: boolean): void {
  busy = v
  for (const b of [reqApprove, reqDeny, reqEdit, reqClose]) b.disabled = v
}

type ResponseExtra = { feedback?: string; approvePlan?: boolean; cancel?: boolean; scope?: 'session' | 'always'; alsoBlock?: boolean }

async function respond(
  decisions: Array<{ bundleId: string; name: string; decision: AccessDecision }>,
  extra: ResponseExtra = {}
): Promise<void> {
  const req = activeRequest
  if (!req || busy) return
  setBusy(true)
  const r = await tasks?.invoke('computer:respondAccess', { id: req.id, decisions, ...extra })
  // Main puede haber presentado ya la siguiente tarjeta antes de resolver esta invocación.
  if (activeRequest !== req) return
  if (r && !r.ok) {
    reqError.textContent = t('ovl.req.respondFailed', { error: r.error })
    setBusy(false)
    return
  }
  // La píldora vuelve a su tamaño normal cuando llegue `waitingCleared` (o de inmediato aquí, por
  // si el mensaje se perdiera): evita quedar "grande" colgada.
  hideRequest()
}

/** Esc, ✕ y "Cancelar": no toca ninguna concesión ni aprueba el plan. */
function cancelRequest(): void {
  void respond([], { cancel: true })
}

reqApprove.addEventListener('click', () => {
  const req = activeRequest
  if (!req) return
  // Takeover: "Permitir" aprueba sin decisiones por app (el nivel "full" ya lo declaró request_full_control).
  if (req.kind === 'takeover') {
    void respond([], { approvePlan: true })
    return
  }
  void respond(
    req.apps.map((a) => ({ bundleId: a.bundleId, name: a.name, decision: choices[a.bundleId] ?? defaultAccessDecision(a) })),
    { approvePlan: !!req.plan, scope: 'session' }
  )
})
reqDeny.addEventListener('click', () => {
  const req = activeRequest
  if (!req) return
  // Takeover: "Seguir en segundo plano" no toca ninguna concesión (el agente sigue con app_*).
  if (req.kind === 'takeover') {
    cancelRequest()
    return
  }
  // Con plan el botón es "Cancelar" (sin efecto sobre las concesiones); sin plan es una denegación explícita.
  if (req.plan) cancelRequest()
  else void respond(req.apps.map((a) => ({ bundleId: a.bundleId, name: a.name, decision: 'deny' as const })))
})
reqClose.addEventListener('click', cancelRequest)
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !request.hidden) cancelRequest()
})
// Mostrar la conversación no detiene el control ni responde una tarjeta pendiente.
function showMainWindow(): void {
  void tasks?.invoke('computer:showMainWindow')
}
chatBtn.addEventListener('click', showMainWindow)
reqEdit.addEventListener('click', showMainWindow)

function handle(msg: ComputerOverlayMessage): void {
  switch (msg.type) {
    case 'show':
      stopHint.hidden = msg.shortcutRegistered !== true
      stopHint.textContent = stopHint.hidden ? '' : t('tasksComputer.shortcut')
      if (stopHint.hidden) stopBtn.removeAttribute('aria-describedby')
      else stopBtn.setAttribute('aria-describedby', stopHint.id)
      promptWaiting = !!msg.promptWaiting
      reset(msg.label)
      document.body.classList.add('on')
      return
    case 'hide':
      document.body.classList.remove('on')
      return
    case 'stopped':
      promptWaiting = false
      pill.classList.remove('stopping')
      pill.classList.add('stopped')
      stopBtn.disabled = true
      stopBtn.textContent = t('ovl.pill.stopped')
      hideRequest()
      return
    case 'promptWaiting':
      promptWaiting = msg.waiting
      renderStatus()
      return
    case 'waiting':
      document.body.classList.add('on')
      if (pill.classList.contains('stopped')) reset()
      renderRequest(msg.request, msg.collapsed)
      return
    case 'waitingCleared':
      hideRequest()
      return
    case 'action': {
      if (pill.classList.contains('stopped')) return
      const ev = msg.action
      // Las capturas automáticas tras cada acción no cambian el texto del paso.
      if (ev.tool === 'screenshot' && ev.auto) return
      if (ev.phase === 'end' && ev.ok === false) {
        currentStep = t('ovl.pill.stepFailed', { step: describeStep(ev) })
      } else if (ev.phase !== 'end') currentStep = describeStep(ev)
      if (!activeRequest && !promptWaiting) step.textContent = currentStep
      return
    }
  }
}

tasks?.on('computer:overlay', handle)

if (location.hash === '#demo') {
  document.body.classList.add('on')
  step.textContent = 'Escribiendo “informe trimestral”'
}
if (location.hash === '#demo-request') {
  document.body.classList.add('on')
  renderRequest({
    id: 'demo',
    // i18n-ignore: datos de demostración (#demo-*), solo en desarrollo
    reason: 'Abrir Discord y unirme al canal “pega”',
    // i18n-ignore: datos de demostración (#demo-*), solo en desarrollo
    plan: ['Abrir Spotlight y buscar Discord', 'Abrir el canal #pega', 'Escribir un saludo'],
    apps: [
      { bundleId: 'com.hnc.Discord', name: 'Discord', requested: 'full', current: null },
      { bundleId: 'com.apple.Spotlight', name: 'Spotlight', requested: 'click', current: 'full' },
      { bundleId: 'com.apple.Notes', name: 'Notas', requested: 'view', current: 'view', denied: true }
    ],
    unresolved: ['Slack']
  })
}
// Tarjeta "¿Tomar el control de la pantalla?" (request_full_control desde el modo segundo plano).
if (location.hash === '#demo-takeover') {
  document.body.classList.add('on')
  renderRequest({
    id: 'demo-takeover',
    kind: 'takeover',
    // i18n-ignore: datos de demostración (#demo-*), solo en desarrollo
    reason: 'Necesita pulsar un atajo de teclado que app_press no puede reproducir',
    apps: [{ bundleId: 'com.hnc.Discord', name: 'Discord', requested: 'full', current: null }]
  })
}
// Plan sin apps (terminal, archivos o web): sin lista de apps; "Cancelar" en lugar de "Denegar todo".
if (location.hash === '#demo-plan-only') {
  document.body.classList.add('on')
  renderRequest({
    id: 'demo-plan-only',
    // i18n-ignore: datos de demostración (#demo-*), solo en desarrollo
    reason: 'Buscar el precio del dólar hoy y guardarlo en dolar.md',
    // i18n-ignore: datos de demostración (#demo-*), solo en desarrollo
    plan: ['Buscar en la web el precio del dólar', 'Escribir el resultado en dolar.md'],
    apps: []
  })
}

/**
 * Qué acción real provocaría un clic o una tecla, y si hay que confirmarla (B.6 punto 6).
 *
 * El nombre del elemento señalado no basta: un icono sin nombre activa el botón que lo contiene, Enter en un campo envía su
 * formulario y Espacio pulsa lo que tenga el foco. Aquí se calcula, dentro de la página, qué controles se activan; todas las
 * herramientas que pulsan algo pasan por este módulo. La confirmación queda ligada a esos mismos nodos: `assertStillPlanned` los
 * recalcula justo antes de actuar y exige que nada haya cambiado.
 */
import type { CdpSession } from './api'
import { isolatedWorldId } from './cdp'
import type { AXNode } from './snapshot'

/**
 * Empieza en límite de palabra: «Apagar» o «Display» no son un pago. Por la derecha no, para no perder «payment» o «comprarlo».
 */
const SENSITIVE_ACTION_RE =
  /(?<![\p{L}\p{N}])((pre)?pagar|(re)?comprar|confirmar (compra|pedido|pago)|finalizar compra|place order|buy now|(pre|re|auto)?pay|checkout|transferir|eliminar (cuenta|repositorio)|delete (account|repository)|enviar pago)/iu

/** Para el destino de un envío solo valen palabras completas y sin «checkout», que también es el nombre de pasos inofensivos. */
const SENSITIVE_PATH_RE =
  /(?<![\p{L}\p{N}])(pagar|comprar|confirmar (compra|pedido|pago)|finalizar compra|place order|buy now|pay|transferir|eliminar (cuenta|repositorio)|delete (account|repository)|enviar pago)(?![\p{L}\p{N}])/iu

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim()
/** «btnPayNow», «place-order» → palabras sueltas. */
const words = (s: string): string => squash(s.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').replace(/[^\p{L}\p{N}]+/gu, ' '))

export function isSensitiveActionName(name: string): boolean {
  return SENSITIVE_ACTION_RE.test(squash(name))
}

/** Lo que se va a hacer: pulsar un nodo (el que hay de verdad en el punto) o una tecla sobre lo que tenga el foco. */
export type Trigger = { kind: 'click'; backendNodeId: number } | { kind: 'key'; key: string; command: boolean }

interface ControlInfo {
  labels: string[]
  /** Pistas para un control sin ningún nombre: id, destino… */
  hints: string[]
  /** Ruta a la que envía por POST, si envía un formulario. */
  posts: string
  /** Host de destino, si no es el de la página. */
  otherHost: string
  /** Esquema del enlace si abriría otra aplicación (`mailto:`, `tel:`…). Nunca la dirección. */
  external: string
}

export interface ActionPlan {
  /** Nombre de la acción sensible, o null si es inofensiva. */
  sensitive: string | null
  otherHost: string
  external?: string
  /** Se pulsa un campo de texto: enfoca, no ejecuta nada. */
  field: boolean
  /** Objeto vivo en el mundo aislado con los nodos planeados. Solo si es sensible. */
  record?: string
}

/**
 * Corre en el mundo aislado: la página no puede alterarlo ni ver lo que devuelve. `this` es el nodo pulsado (o el documento, para
 * una tecla). Los valores de los campos solo se comparan aquí dentro: nunca salen de la página.
 */
const PLAN = `function (trigger) {
  const BUTTON = 'button,input[type=submit],input[type=image],input[type=button],input[type=reset]'
  const STRONG = BUTTON + ',a[href],area[href],summary,input[type=checkbox],input[type=radio],input[type=file],input[type=color],iframe,frame'
  const ROLE = /^(button|link|menuitem|menuitemcheckbox|menuitemradio|option|tab|switch|checkbox|radio|treeitem)$/
  const CONTAINER = /^(dialog|alertdialog|region|main|tabpanel|group|listbox|grid|tree|application|document|form|toolbar|none|presentation)$/
  const NOT_TEXT = /^(submit|image|button|reset|checkbox|radio|file|color|range|hidden)$/
  const SECRET = /(^|\\s)(cc-\\S*|one-time-code|current-password|new-password)(\\s|$)/
  /** Cambian solos sin cambiar la acción: comparar esto anularía cualquier confirmación. */
  const VOLATILE = /csrf|token|nonce|captcha|time|viewstate/i, UI_STATE = /state|focus|hover|active|press|open|loading|highlight/i
  const roleOf = (e) => (e.getAttribute('role') || '').trim().toLowerCase().split(/\\s+/)[0]
  const isField = (e) => e.isContentEditable || e.localName === 'textarea' || e.localName === 'select' ||
    (e.localName === 'input' && !NOT_TEXT.test(e.type))
  const isStrong = (e) => e.matches(STRONG) || ROLE.test(roleOf(e))
  const isSubmit = (e) => (e.localName === 'button' && e.type === 'submit') || (e.localName === 'input' && /^(submit|image)$/.test(e.type))
  const up = (n) => n.assignedSlot || n.parentElement || (n.getRootNode().host || null)
  const pointer = (e) => !!e && e.ownerDocument.defaultView.getComputedStyle(e).cursor === 'pointer'
  /** Clicable sin decirlo con su etiqueta ni su rol: así son muchos «botones» hechos con un div. */
  const isLoose = (e, parent) => e.hasAttribute('onclick') || (e.hasAttribute('tabindex') && e.tabIndex >= 0 && !CONTAINER.test(roleOf(e))) ||
    (pointer(e) && !pointer(parent))
  const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim()
  const own = (e) => {
    let out = ''
    const visit = (n) => {
      if (n.nodeType === 3) out += n.data + ' '
      else if (n.nodeType === 1 && !(n !== e && (isStrong(n) || isField(n))) && (!n.checkVisibility || n.checkVisibility()))
        for (const c of n.childNodes) visit(c)
    }
    visit(e)
    return clean(out)
  }
  const nameParts = (e) => [e.getAttribute('aria-label'),
    (e.getAttribute('aria-labelledby') || '').split(/\\s+/).filter(Boolean).map((id) => { const l = e.getRootNode().getElementById && e.getRootNode().getElementById(id); return l ? l.textContent : '' }).join(' '),
    e.getAttribute('title'), e.localName === 'input' ? e.value : '', e.getAttribute('alt')]
  const describe = (e, first) => {
    const strong = isStrong(e), form = isSubmit(e) ? e.form : e.localName === 'form' ? e : null
    const text = strong && first ? clean(e.innerText || e.textContent) : e === form ? '' : own(e)
    const images = strong && first ? [...e.querySelectorAll('img[alt],[aria-label],title')].map((i) => i.getAttribute('alt') || i.getAttribute('aria-label') || i.textContent) : []
    const labels = [...nameParts(e), strong || text.length <= 80 ? text : '', ...images].map(clean).filter(Boolean)
    // Se leen los atributos: un campo llamado «action» tapa la propiedad del formulario.
    const attr = (n) => (form !== e && e.getAttribute('form' + n)) || (form && form.getAttribute(n)) || ''
    let url = null
    try { url = new URL(form ? attr('action') : e.getAttribute('href') || e.getAttribute('src') || '', e.baseURI) } catch (_) {}
    const goes = url && (form || e.hasAttribute('href') || e.hasAttribute('src')) && /^https?:$/.test(url.protocol) ? url : null
    const last = goes ? goes.pathname.split('/').filter(Boolean).pop() || '' : ''
    const post = !!form && attr('method').toLowerCase() === 'post'
    return {
      info: {
        labels, hints: [e.id, e.getAttribute('name'), e.getAttribute('data-testid'), last, goes && e.localName === 'iframe' ? goes.host : ''].map(clean).filter(Boolean),
        posts: post ? last : '', otherHost: goes && goes.host !== location.host ? goes.host : '',
        external: url && !form && e.hasAttribute('href') && !/^(https?|about|javascript|blob|data):$/.test(url.protocol) ? url.protocol : ''
      },
      stamp: [e.localName, e.type || '', roleOf(e), labels, String(url), attr('method'), attr('target'), e.getAttribute('target'),
        [...e.attributes].filter((a) => /^(name|value|onclick)$/.test(a.name) || (a.name.startsWith('data-') && !UI_STATE.test(a.name))).map((a) => [a.name, a.value])], form
    }
  }
  const clickPath = (node) => {
    const start = node.nodeType === 1 ? node : node.parentElement
    const found = []
    let field = false
    for (let e = start; e; e = up(e)) {
      if (isField(e)) { field = true; continue }
      if (e.localName === 'label' && e.control && !found.length && !field) {
        if (isField(e.control)) field = true
        else found.push(e.control)
      }
      if (e === document.body || e === document.documentElement) break
      if (isStrong(e) || (!field && isLoose(e, up(e)))) { if (!found.includes(e)) found.push(e) }
    }
    return { controls: found, field }
  }
  const formPath = (form) => {
    const submit = [...form.getRootNode().querySelectorAll('button,input')].find((b) => b.form === form && isSubmit(b))
    if (submit) return submit.disabled ? [] : clickPath(submit).controls
    const blocking = [...form.elements].filter((e) => e.localName === 'input' && !NOT_TEXT.test(e.type))
    return blocking.length <= 1 ? [form] : []
  }
  const focused = () => {
    let e = document.activeElement
    for (;;) {
      let inner = e && e.shadowRoot && e.shadowRoot.activeElement
      try { if (!inner && e && e.contentDocument) inner = e.contentDocument.activeElement } catch (_) {}
      if (!inner) return e
      e = inner
    }
  }
  const keyPath = (e) => {
    if (!e || e === e.ownerDocument.body || !/^(Enter| )$/.test(trigger.key)) return { controls: [], field: false }
    const enter = trigger.key === 'Enter'
    if (isField(e)) {
      const multiline = e.isContentEditable || e.localName === 'textarea'
      // En un campo de varias líneas Enter escribe un salto; con Control o Cmd, muchas páginas envían.
      const sends = enter && e.form && e.localName !== 'select' && (!multiline || trigger.command)
      return { controls: sends ? formPath(e.form) : [], field: true }
    }
    if (enter && e.localName === 'input' && /^(checkbox|radio|range)$/.test(e.type)) return { controls: e.form ? formPath(e.form) : [], field: false }
    if (!enter && e.matches('a[href],area[href]')) return { controls: [], field: false }
    return clickPath(e)
  }
  const compute = (node) => {
    const focus = trigger.kind === 'key' ? focused() : null
    const { controls, field } = trigger.kind === 'key' ? keyPath(focus) : clickPath(node)
    const seen = controls.map((c, i) => describe(c, i === 0))
    const values = (skip) => [...new Set(seen.map((s) => s.form).filter(Boolean))].map((f) => [...f.elements]
      .filter((e) => e !== skip && 'value' in e && !(e.type === 'hidden' && VOLATILE.test(e.name + ' ' + e.id)) && e.type !== 'password' && !SECRET.test(e.getAttribute('autocomplete') || ''))
      .map((e) => [e.name, e.type, e.value, e.checked === true]))
    return { controls, field, focus, infos: seen.map((s) => s.info), stamp: JSON.stringify(seen.map((s) => s.stamp)), all: JSON.stringify(values(null)), rest: JSON.stringify(values(focus)) }
  }
  const plan = compute(this)
  /** ¿Sigue siendo exactamente la misma acción? \`typed\`: el campo con foco acaba de recibir el texto pedido y no se compara. */
  plan.same = (node, typed) => {
    const now = compute(node)
    return now.controls.length === plan.controls.length && now.controls.every((c, i) => c === plan.controls[i] && c.isConnected) &&
      now.focus === plan.focus && now.stamp === plan.stamp && (typed ? now.rest === plan.rest : now.all === plan.all)
  }
  return plan
}`

interface Evaluated<T> {
  result?: { value?: T; objectId?: string }
  exceptionDetails?: { text?: string }
}

async function callOn<T>(cdp: CdpSession, objectId: string, fn: string, args: object[] = [], byValue = true): Promise<Evaluated<T>> {
  const res = await cdp.send<Evaluated<T>>('Runtime.callFunctionOn', {
    objectId,
    functionDeclaration: fn,
    arguments: args,
    returnByValue: byValue
  })
  if (res?.exceptionDetails) throw new Error('No se pudo comprobar qué acción se haría: no se actuó.')
  return res
}

const release = (cdp: CdpSession, objectId?: string): Promise<unknown> =>
  objectId ? cdp.send('Runtime.releaseObject', { objectId }).catch(() => undefined) : Promise.resolve()

/** Objeto del mundo aislado desde el que se calcula: el nodo pulsado, o el documento si es una tecla. */
async function originOf(cdp: CdpSession, trigger: Trigger): Promise<string> {
  const contextId = await isolatedWorldId(cdp)
  const res =
    trigger.kind === 'click'
      ? (await cdp.send<{ object?: { objectId?: string } }>('DOM.resolveNode', {
          backendNodeId: trigger.backendNodeId,
          executionContextId: contextId
        }))!.object
      : (await cdp.send<Evaluated<unknown>>('Runtime.evaluate', { contextId, expression: 'document' }))!.result
  if (!res?.objectId) throw new Error('No se pudo comprobar qué acción se haría: no se actuó.')
  return res.objectId
}

/** Nombre accesible que Chromium da al control: es lo que lee la persona con un lector y lo que vio el agente. */
async function accessibleName(cdp: CdpSession, record: string, nodes?: AXNode[]): Promise<string> {
  const { result } = await callOn(cdp, record, 'function () { return this.controls[0] }', [], false)
  try {
    const { node } = await cdp.send<{ node: { backendNodeId?: number } }>('DOM.describeNode', { objectId: result!.objectId })
    const tree = nodes ?? (await cdp.send<{ nodes: AXNode[] }>('Accessibility.getFullAXTree')).nodes
    return squash(String(tree.find((n) => n.backendDOMNodeId === node.backendNodeId && !n.ignored)?.name?.value ?? ''))
  } finally {
    await release(cdp, result?.objectId)
  }
}

function judge(controls: ControlInfo[], axName: string): string | null {
  for (const [i, c] of controls.entries()) {
    const labels = i === 0 && axName ? [axName, ...c.labels] : c.labels
    const named = labels.find(isSensitiveActionName)
    if (named) return named
    if (c.posts && SENSITIVE_PATH_RE.test(words(c.posts))) return labels[0] ? `${labels[0]} (envía a ${c.posts})` : c.posts
    if (!labels.length) {
      const hint = c.hints.find((h) => isSensitiveActionName(words(h)))
      if (hint) return hint
    }
  }
  return null
}

/**
 * Calcula la acción. Si es sensible, el plan retiene los nodos: hay que soltarlo con `releasePlan`.
 * `targetName`: nombre del elemento que pidió el agente; cuenta aunque no se reconozca ningún control (un div con su propio script).
 */
export async function planAction(
  cdp: CdpSession,
  trigger: Trigger,
  opts: { nodes?: AXNode[]; targetName?: string } = {}
): Promise<ActionPlan> {
  const origin = await originOf(cdp, trigger)
  let record: string | undefined
  try {
    record = (await callOn(cdp, origin, PLAN, [{ value: trigger }], false)).result?.objectId
    if (!record) throw new Error('No se pudo comprobar qué acción se haría: no se actuó.')
    const { infos, field } = (
      await callOn<{ infos: ControlInfo[]; field: boolean }>(cdp, record, 'function () { return { infos: this.infos, field: this.field } }')
    ).result!.value!
    const named = !field && isSensitiveActionName(opts.targetName ?? '') ? squash(opts.targetName!) : null
    const sensitive = (infos.length ? judge(infos, await accessibleName(cdp, record, opts.nodes)) : null) ?? named
    const plan: ActionPlan = {
      sensitive,
      field,
      otherHost: infos.find((c) => c.otherHost)?.otherHost ?? '',
      external: infos.find((c) => c.external)?.external
    }
    if (!sensitive) return plan
    plan.record = record
    record = undefined
    return plan
  } finally {
    await release(cdp, origin)
    await release(cdp, record)
  }
}

export const releasePlan = (cdp: CdpSession, plan: ActionPlan): Promise<unknown> => release(cdp, plan.record)

/** Se llama justo antes de actuar. Lanza si la acción ya no es la planeada (y confirmada, si era sensible). */
export async function assertStillPlanned(
  cdp: CdpSession,
  plan: ActionPlan,
  trigger: Trigger,
  opts: { nodes?: AXNode[]; typed?: boolean } = {}
): Promise<void> {
  if (!plan.record) {
    const now = await planAction(cdp, trigger, { nodes: opts.nodes })
    await releasePlan(cdp, now)
    if (now.sensitive)
      throw new Error(`Ahora esa acción es "${now.sensitive.slice(0, 80)}" y necesita confirmación: no se hizo. Vuelve a pedirla.`)
    return
  }
  let same = false
  // Si la página navegó, el objeto ya no existe: también es un cambio.
  const origin = await originOf(cdp, trigger).catch(() => undefined)
  if (origin) {
    const res = await callOn<boolean>(cdp, plan.record, 'function (node, typed) { return this.same(node, typed) }', [
      { objectId: origin },
      { value: opts.typed === true }
    ]).catch(() => undefined)
    same = res?.result?.value === true
    await release(cdp, origin)
  }
  if (!same)
    throw new Error(
      `La página cambió desde que se confirmó "${plan.sensitive!.slice(0, 80)}": no se actuó. Mira la página y vuelve a pedirlo.`
    )
}

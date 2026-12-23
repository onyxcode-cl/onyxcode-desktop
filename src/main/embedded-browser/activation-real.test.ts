/**
 * Confirmación de acciones sensibles contra un Chromium de verdad: qué se activa, cuántas veces se pregunta y qué efecto hay.
 * Mismo Chromium que `chromium-real.test.ts` (`LAZUNOX_TEST_CHROMIUM` o el de Playwright). Páginas locales y sin red.
 */
import { existsSync } from 'node:fs'
import type { WebContents } from 'electron'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentActor, EmbeddedBrowserApi } from './api'
import { cdpSessionFor } from './cdp'
import { callBrowserTool } from './tools'

vi.mock('./approvals', () => ({ pendingLabels: () => [] }))

const executablePath = [process.env.LAZUNOX_TEST_CHROMIUM, chromium.executablePath()].find((p) => p && existsSync(p))
if (!executablePath) console.warn('[activation-real] OMITIDAS: no hay Chromium de prueba. Indica uno con LAZUNOX_TEST_CHROMIUM.')

const actor = { owner: { kind: 'code', directory: '/prueba' }, product: 'code', sessionId: 's', sandboxed: false } as AgentActor

describe.skipIf(!executablePath)('acciones sensibles con Chromium real', { timeout: 30_000 }, () => {
  let browser: Browser
  let page: Page
  let api: EmbeddedBrowserApi
  let tabCount = 0
  let failing = '' // método CDP que falla
  const confirmSensitive = vi.fn(async (_actor: AgentActor, _tab: string, _summary: string) => true)

  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, headless: true })
  }, 30_000)
  afterAll(() => browser?.close())

  beforeEach(async () => {
    failing = ''
    await page?.context().close()
    page = await (await browser.newContext({ viewport: { width: 960, height: 640 }, offline: true })).newPage()
    page.on('dialog', () => undefined) // sin esto Playwright los descarta por su cuenta
    await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '<title>otra</title>' }))
    const raw = await page.context().newCDPSession(page)
    const wc = {
      isDestroyed: () => false,
      once: () => undefined,
      debugger: {
        isAttached: () => true,
        on: (event: string, fn: (e: unknown, method: string, params: unknown) => void) => {
          if (event !== 'message') return
          for (const m of ['Page.javascriptDialogOpening', 'Page.javascriptDialogClosed'] as const) raw.on(m, (p) => fn({}, m, p))
        },
        sendCommand: async (method: string, params: object) => {
          if (method === failing) throw new Error('se rompió la conexión')
          return raw.send(method as 'DOM.enable', params as never)
        }
      }
    } as unknown as WebContents
    await raw.send('DOM.enable')
    const tab = { id: `a${tabCount++}`, url: 'http://tienda.test/' }
    confirmSensitive.mockReset().mockResolvedValue(true)
    api = {
      agentTabId: () => tab.id,
      listTabs: () => [tab],
      beginAgentAction: () => ({ tabId: tab.id, release: () => undefined }),
      cdp: async () => cdpSessionFor(wc),
      verifyAfterAction: async () => null,
      confirmSensitive
    } as unknown as EmbeddedBrowserApi
  })

  const call = async (name: string, args: Record<string, unknown> = {}): Promise<{ text: string; error: boolean }> => {
    const r = await callBrowserTool(api, actor, name, args)
    return { text: r.content.map((c) => (c.type === 'text' ? c.text : '')).join(''), error: r.isError === true }
  }
  const uid = async (match: RegExp): Promise<string> => {
    const { text } = await call('take_snapshot')
    const found = text.split('\n').find((l) => match.test(l))
    const id = /uid=([^\]]+)/.exec(found ?? '')?.[1]
    if (!id) throw new Error(`sin uid para ${match}:\n${text}`)
    return id
  }
  const click = async (match: RegExp, extra = {}): Promise<{ text: string; error: boolean }> =>
    call('click', { uid: await uid(match), ...extra })
  /** Cada acción real de la página: clics que llegan a un control y envíos de formulario (que no llegan a salir). */
  const load = async (html: string): Promise<void> => {
    await page.goto('http://tienda.test/')
    await page.setContent(
      `<style>button,a,[role]{display:inline-block;min-width:120px;min-height:40px}</style><script>window.did=[];
      addEventListener('submit',e=>{e.preventDefault();did.push('envío:'+(e.submitter?e.submitter.id:'-'))},true);
      addEventListener('click',e=>{const c=e.target.closest('button,a,[role=button],input[type=image]');if(c)did.push('clic:'+c.id);if(c&&c.localName==='a')e.preventDefault()},true)</script>${html}`
    )
  }
  const did = (): Promise<string[]> => page.evaluate(() => (window as unknown as { did: string[] }).did)
  const asked = (): string[] => confirmSensitive.mock.calls.map((c) => c[2])

  const ICON = '<svg role="img" aria-label="icono" width="40" height="40"><rect width="40" height="40"/></svg>'

  type Route = [string, string, () => Promise<{ text: string; error: boolean }>]
  const key =
    (k: string, focus = '#x') =>
    async () => {
      await page.focus(focus)
      return call('press_key', { key: k })
    }
  const ROUTES: Route[] = [
    ['el propio botón', '<button id="x">Comprar ahora</button>', () => click(/button "Comprar/)],
    ['un icono dentro del botón', `<button id="x" aria-label="Comprar ahora">${ICON}</button>`, () => click(/"icono"/)],
    ['un icono dentro del enlace', `<a id="x" href="/x" aria-label="Pagar">${ICON}</a>`, () => click(/"icono"/)],
    [
      'un icono dentro de un role=button',
      `<div id="x" role="button" tabindex="0" aria-label="Pagar">${ICON}</div>`,
      () => click(/"icono"/)
    ],
    [
      'un texto neutro dentro del botón',
      '<button id="x" aria-label="Confirmar pago"><b>Sí</b></button>',
      () => click(/StaticText "Sí"|"Confirmar pago"/)
    ],
    [
      'un control dentro de shadow DOM',
      `<div id="h"></div><script>h.attachShadow({mode:'open'}).innerHTML='<button id="x" onclick="did.push(\\'clic:x\\')" aria-label="Pagar"><svg role="img" aria-label="icono" width="40" height="40"><rect width="40" height="40"/></svg></button>'</script>`,
      () => click(/"icono"/)
    ],
    [
      'un contenedor cuyo centro es el botón',
      '<article id="y" aria-label="Oferta" style="width:140px"><button id="x">Comprar</button></article>',
      () => click(/article "Oferta"/)
    ],
    [
      'una etiqueta que activa el botón',
      '<label style="display:block;width:200px;height:40px" for="x" aria-label="Sigue">Sigue</label><button id="x">Pagar</button>',
      () => click(/"Sigue"/)
    ],
    ['Enter sobre el botón', '<button id="x">Pagar</button>', key('Enter')],
    ['Espacio sobre el botón', '<button id="x">Pagar</button>', key('Space')],
    ['Mayús+Enter sobre el botón', '<button id="x">Pagar</button>', key('Shift+Enter')],
    [
      'Control+Enter sobre un botón hecho con un div',
      `<div id="x" role="button" tabindex="0" onkeydown="if(event.key==='Enter')this.click()">Pagar</div>`,
      key('Control+Enter')
    ],
    ['Enter sobre el enlace', '<a id="x" href="/x">Finalizar compra</a>', key('Enter')],
    [
      'envío implícito desde un campo',
      '<form><input id="c" aria-label="Nota"><button type="button">Otra</button><button id="x">Pagar</button></form>',
      key('Enter', '#c')
    ],
    ['envío implícito desde una casilla', '<form><input id="c" type="checkbox"><button id="x">Pagar</button></form>', key('Enter', '#c')],
    [
      'envío implícito con botón fuera del formulario',
      '<form id="f"><input id="c"></form><button id="x" form="f">Pagar</button>',
      key('Enter', '#c')
    ],
    [
      'envío implícito con botón de imagen',
      '<form><input id="c"><input id="x" type="image" alt="Pagar" width="80" height="40"></form>',
      key('Enter', '#c')
    ],
    ['envío implícito sin botón', '<form id="x" aria-label="Pagar pedido"><input id="c"></form>', key('Enter', '#c')],
    [
      'type_text con tecla de envío',
      '<form><input id="c"><button id="x">Pagar</button></form>',
      async () => {
        await page.focus('#c')
        return call('type_text', { text: 'hola', submitKey: 'Enter' })
      }
    ],
    [
      'botón sin nombre en un formulario de pago',
      `<form method="post" action="/pedido/pagar"><button id="x"><svg width="40" height="40"></svg></button></form>`,
      () => click(/- button/)
    ],
    [
      'botón «Continuar» que envía a pagar',
      `<form method="post" action="/pedido/pagar"><button id="x">Continuar</button></form>`,
      () => click(/button "Continuar"/)
    ]
  ]

  it.each(ROUTES)('%s: aceptada, una sola pregunta y se hace', async (_n, html, act) => {
    await load(html)
    const r = await act()
    expect(asked()).toHaveLength(1)
    expect(r.error, r.text).toBe(false)
    // Exactamente un efecto: un envío si el control pertenece a un formulario; si no, un clic en ese control.
    const done = await did()
    const sends = html.includes('<form')
    expect(done.filter((d) => d.startsWith('envío'))).toEqual(sends ? [html.includes('<form id="x"') ? 'envío:-' : 'envío:x'] : [])
    expect(done.filter((d) => d === 'clic:x')).toHaveLength(html.includes('<form id="x"') ? 0 : 1)
  })

  it.each(ROUTES)('%s: rechazada, ningún efecto', async (_n, html, act) => {
    await load(html)
    confirmSensitive.mockResolvedValue(false)
    const before = await page.evaluate(() => [...document.querySelectorAll('input')].map((i) => i.value))
    const r = await act()
    expect(asked()).toHaveLength(1)
    expect(r).toMatchObject({ error: true, text: expect.stringMatching(/no confirmó/) })
    expect(await did()).toEqual([])
    expect(await page.evaluate(() => [...document.querySelectorAll('input')].map((i) => i.value))).toEqual(before)
  })

  const FORM =
    '<form id="f" method="post" action="/enviar"><input type="hidden" name="pedido" value="1"><input type="hidden" name="csrf_token" value="a"><input id="c" name="importe" aria-label="Importe" value="10"><button id="x">Pagar</button><button id="z" type="button">Otra</button></form>'
  const VIAS: Array<[string, () => Promise<{ text: string; error: boolean }>]> = [
    ['clic', () => click(/button "Pagar"/)],
    ['Enter en el campo', key('Enter', '#c')],
    ['Espacio en el botón', key('Space')]
  ]
  const CHANGES: Array<[string, () => void]> = [
    ['el botón pasa a ser otro igual', () => document.querySelector('#x')!.replaceWith(document.querySelector('#x')!.cloneNode(true))],
    ['cambia lo que dice el botón', () => void (document.querySelector('#x')!.textContent = 'Pagar todo')],
    ['cambia el destino', () => document.querySelector('form')!.setAttribute('action', 'http://otra.test/enviar')],
    ['el botón envía a otro sitio', () => document.querySelector('#x')!.setAttribute('formaction', '/otra')],
    ['cambia un dato oculto del envío', () => void (document.querySelector<HTMLInputElement>('[name=pedido]')!.value = '2')],
    ['cambia el producto del botón', () => document.querySelector('#x')!.setAttribute('data-producto', '2')],
    ['cambia el importe', () => void (document.querySelector<HTMLInputElement>('#c')!.value = '9999')],
    [
      'el botón cambia de formulario',
      () => {
        document.body.insertAdjacentHTML('beforeend', '<form id="g" action="/regalar"></form>')
        document.querySelector('#x')!.setAttribute('form', 'g')
      }
    ],
    ['desaparece', () => document.querySelector('#f')!.remove()]
  ]
  it.each(VIAS.flatMap(([via, act]) => CHANGES.map(([what, change]) => [via, what, act, change] as const)))(
    '%s: si mientras se confirma %s, no se hace nada',
    async (_via, _what, act, change) => {
      await load(FORM)
      confirmSensitive.mockImplementationOnce(async () => {
        await page.evaluate(change)
        return true
      })
      const r = await act()
      expect(asked()).toHaveLength(1)
      expect(await did()).toEqual([])
      expect(r.error, r.text).toBe(true)
    }
  )

  it.each(['Enter', 'Space'])('%s: si mientras se confirma el foco pasa a otro control, sensible o no, no se pulsa', async (k) => {
    for (const other of ['#z', '#w']) {
      confirmSensitive.mockClear()
      await load(`${FORM}<button id="w">Comprar otra cosa</button>`)
      confirmSensitive.mockImplementationOnce(async () => {
        await page.focus(other)
        return true
      })
      expect((await key(k)()).error).toBe(true)
      expect(asked()).toHaveLength(1)
      expect(await did()).toEqual([])
    }
  })

  it.each(VIAS)('%s: si mientras se confirma la página navega a otra igual, no se hace nada', async (_via, act) => {
    await load(FORM)
    confirmSensitive.mockImplementationOnce(async () => {
      await load(FORM)
      await page.focus('#x')
      return true
    })
    expect((await act()).error).toBe(true)
    expect(await did()).toEqual([])
  })

  it('el foco en un control inocente que pasa a ser de compra al escribir: el texto queda, la tecla no', async () => {
    await load('<form><input id="c" oninput="x.textContent=`Pagar ${this.value}`"><button id="x">Seguir</button></form>')
    await page.focus('#c')
    const r = await call('type_text', { text: '50', submitKey: 'Enter' })
    expect(r).toMatchObject({ error: true, text: expect.stringMatching(/Se escribió el texto, pero no se pulsó Enter.*Pagar 50/) })
    expect(asked()).toEqual([])
    expect(await did()).toEqual([])
    expect((await call('press_key', { key: 'Enter' })).error).toBe(false)
    expect(asked()).toEqual([expect.stringMatching(/pulsar Enter, que activa "Pagar 50" en tienda\.test/)])
    expect(await did()).toEqual(['clic:x', 'envío:x'])
  })

  it('un envío que sale a otro sitio lo dice en la pregunta', async () => {
    await load('<form action="https://banco.test/x"><button id="x">Pagar</button></form>')
    await click(/button "Pagar"/)
    expect(asked()).toEqual(['pulsar "Pagar" en tienda.test (va a banco.test)'])
  })

  it.each([
    ['botón', '<button id="x" type="button">Pagar</button>', ['clic:x']],
    ['formulario', '<form action="/pagar" method="post"><button id="x">Pagar</button></form>', ['clic:x', 'envío:x']]
  ])('doble clic en una acción sensible (%s): una pregunta, una activación, y se dice', async (_n, html, effects) => {
    await load(html)
    const r = await click(/button "Pagar"/, { dblClick: true })
    expect(r).toMatchObject({ error: false, text: expect.stringMatching(/un solo clic, no el doble/) })
    expect(asked()).toHaveLength(1)
    await page.waitForTimeout(200)
    expect(await did()).toEqual(effects)

    await load(html)
    confirmSensitive.mockResolvedValueOnce(false)
    expect((await click(/button "Pagar"/, { dblClick: true })).error).toBe(true)
    expect(await did()).toEqual([])
  })

  it('doble clic en un control inocente: completo y sin preguntas', async () => {
    await load('<button id="x" type="button">Abrir</button>')
    expect((await click(/button "Abrir"/, { dblClick: true })).text).not.toMatch(/un solo clic/)
    expect(await did()).toEqual(['clic:x', 'clic:x'])
    expect(asked()).toEqual([])
  })

  it('cada activación se confirma: la segunda no aprovecha la primera', async () => {
    await load('<button id="x" type="button">Pagar</button>')
    await click(/button "Pagar"/)
    confirmSensitive.mockResolvedValue(false)
    expect((await click(/button "Pagar"/)).error).toBe(true)
    expect((await key('Enter')()).error).toBe(true)
    expect(asked()).toHaveLength(3)
    expect(await did()).toEqual(['clic:x'])
  })

  it('la tecla de acceso de un botón de compra: la herramienta no la activa', async () => {
    await load('<button id="x" accesskey="p">Pagar</button>')
    for (const k of ['Alt+p', 'Control+Alt+p', 'Alt+Shift+p']) expect((await call('press_key', { key: k })).error).toBe(false)
    expect(await did()).toEqual([])
    expect(asked()).toEqual([])
  })

  it('una ficha de seguridad que se renueva sola no anula la confirmación', async () => {
    await load(FORM)
    confirmSensitive.mockImplementationOnce(async () => {
      await page.evaluate(() => void (document.querySelector<HTMLInputElement>('[name=csrf_token]')!.value = 'b'))
      return true
    })
    expect((await click(/button "Pagar"/)).error).toBe(false)
    expect(await did()).toEqual(['clic:x', 'envío:x'])
  })

  it('escribir la contraseña mientras se confirma no invalida la confirmación, y su valor no sale de la página', async () => {
    await load('<form><input type="password" id="p"><button id="x">Pagar</button></form>')
    confirmSensitive.mockImplementationOnce(async () => {
      await page.fill('#p', 'muy-secreta')
      return true
    })
    const r = await click(/button "Pagar"/)
    expect(r.error, r.text).toBe(false)
    expect(JSON.stringify([r, asked()])).not.toContain('muy-secreta')
  })

  describe('sin preguntas de más', () => {
    const quiet: Route[] = [
      ['pulsar un campo de un formulario de pago', FORM, () => click(/textbox "Importe"/)],
      [
        'pulsar un campo cuyo nombre habla de pagar',
        '<form><input id="c" aria-label="Importe a pagar"><button>Pagar</button></form>',
        () => click(/textbox/)
      ],
      ['rellenar ese campo', FORM, async () => call('fill', { uid: await uid(/textbox "Importe"/), value: '7' })],
      ['escribir sin tecla de envío', FORM, async () => (await page.focus('#c'), call('type_text', { text: '7' }))],
      ['Tab en el botón', FORM, key('Tab')],
      ['Escape en el botón', FORM, key('Escape')],
      ['flecha en el botón', FORM, key('ArrowDown')],
      ['una letra en el campo', FORM, key('a', '#c')],
      ['Espacio en el campo', FORM, key('Space', '#c')],
      ['Espacio en un enlace: solo desplaza', '<a id="x" href="/x">Pagar</a>', key('Space')],
      ['Enter en un área de texto', '<form><textarea id="c"></textarea><button>Pagar</button></form>', key('Enter', '#c')],
      ['Enter en un campo suelto', '<input id="c"><button>Pagar</button>', key('Enter', '#c')],
      ['Enter con el botón de pago desactivado', '<form><input id="c"><button disabled>Pagar</button></form>', key('Enter', '#c')],
      [
        'Enter cuando el primer botón es otro',
        '<form><input id="c"><button>Buscar</button><button>Pagar</button></form>',
        key('Enter', '#c')
      ],
      [
        'buscar en otro formulario',
        '<form><input id="c"><button>Buscar</button></form><form><button>Pagar</button></form>',
        key('Enter', '#c')
      ],
      ['el botón vecino', FORM, () => click(/button "Otra"/)],
      [
        'un botón dentro de una tarjeta clicable que también ofrece comprar',
        '<div style="cursor:pointer"><button id="q">Ver</button><button>Comprar</button></div>',
        () => click(/button "Ver"/)
      ],
      [
        '«Apagar» y «Display» no son pagos',
        '<button id="q">Apagar luz</button><button>Display</button>',
        async () => (await click(/"Apagar luz"/), click(/"Display"/))
      ],
      [
        'entrar en la cuenta desde el pago',
        '<form method="post" action="/checkout/login"><button>Entrar</button></form>',
        () => click(/button "Entrar"/)
      ],
      ['hover sobre comprar', FORM, async () => call('hover', { uid: await uid(/button "Pagar"/) })]
    ]
    it.each(quiet)('%s', async (_n, html, act) => {
      await load(html)
      const r = await act()
      expect(r.error, r.text).toBe(false)
      expect(asked()).toEqual([])
    })
  })

  describe('diálogos de la página', () => {
    const open = async (onclick: string, label = 'Seguir'): Promise<void> => {
      await load(`<button id="x" type="button">${label}</button>`)
      await page.evaluate((code) => document.querySelector('#x')!.addEventListener('click', () => new Function(code)()), onclick)
    }
    // El clic espera a que se responda el diálogo que él mismo abre.
    const pending = async (): Promise<Promise<unknown>> => {
      const shown = page.waitForEvent('dialog')
      const clicked = click(/button/)
      await shown
      await vi.waitFor(async () => expect((await api.cdp('')).dialog()).not.toBeNull())
      return [clicked] as unknown as Promise<unknown>
    }
    it.each([
      [true, 'sí'],
      [false, 'no']
    ])('aceptar «¿Pagar?» pide confirmación (%s)', async (allow, _t) => {
      await open('did.push(confirm("¿Pagar 50 €?") ? "pagado" : "no")')
      const wait = await pending()
      confirmSensitive.mockResolvedValue(allow)
      const r = await call('handle_dialog', { action: 'accept' })
      expect(asked()).toEqual(['aceptar "¿Pagar 50 €?" en tienda.test'])
      expect(r.error).toBe(!allow)
      if (!allow) await call('handle_dialog', { action: 'dismiss' })
      await Promise.all(wait as unknown as Promise<unknown>[])
      expect(await did()).toEqual(['clic:x', allow ? 'pagado' : 'no'])
      expect(asked()).toHaveLength(1)
    })
    it.each([
      ['otro importe', 'did.push(confirm("¿Pagar 9.999 €?") ? "hecho" : "no")', '¿Pagar 9.999 €?'],
      ['otra acción', 'did.push(confirm("¿Eliminar cuenta?") ? "hecho" : "no")', '¿Eliminar cuenta?'],
      ['texto que parece inocente', 'did.push(confirm("Total: 9.999 €. ¿Seguimos?") ? "hecho" : "no")', 'Total: 9.999 €. ¿Seguimos?'],
      ['abierto más tarde', 'setTimeout(() => did.push(confirm("¿Seguimos?") ? "hecho" : "no"), 150)', '¿Seguimos?']
    ])('confirmar el botón no aprueba el diálogo que abre (%s)', async (_n, code, message) => {
      await open(code, 'Pagar')
      const wait = await pending()
      confirmSensitive.mockResolvedValue(false)
      expect((await call('handle_dialog', { action: 'accept' })).error).toBe(true)
      expect(asked()).toEqual(['pulsar "Pagar" en tienda.test', `aceptar "${message}" en tienda.test`])
      confirmSensitive.mockResolvedValue(true)
      expect((await call('handle_dialog', { action: 'accept' })).error).toBe(false)
      expect(asked()).toHaveLength(3)
      await Promise.all(wait as unknown as Promise<unknown>[])
      await vi.waitFor(async () => expect(await did()).toEqual(['clic:x', 'hecho']))
    })
    it.each([
      ['clic', () => click(/button/)],
      ['tecla', key('Enter')],
      ['doble clic', () => click(/button/, { dblClick: true })]
    ])('si la acción abre un diálogo (%s), vuelve enseguida y lo cuenta', async (_n, act) => {
      for (const label of ['Seguir', 'Pagar']) {
        await open('did.push(confirm("¿Total 9 €?") ? "hecho" : "no")', label)
        const start = Date.now()
        const r = await act()
        expect(Date.now() - start).toBeLessThan(5_000)
        expect(r).toMatchObject({
          error: false,
          text: expect.stringMatching(/Se abrió un diálogo.*\(confirm\): "¿Total 9 €\?".*handle_dialog/)
        })
        await page.waitForTimeout(300)
        expect((await api.cdp('')).dialog(), 'nadie lo respondió solo').not.toBeNull()
        await call('handle_dialog', { action: 'dismiss' })
        await vi.waitFor(async () => expect(await did()).toEqual(['clic:x', 'no'])) // un solo clic
      }
    })
    it.each([
      ['clic', 'Input.dispatchMouseEvent', () => click(/button/)],
      ['tecla', 'Input.dispatchKeyEvent', key('Enter')]
    ])('un error real al enviar la entrada sigue siendo un error (%s)', async (_n, method, act) => {
      await load('<button id="x" type="button">Seguir</button>')
      failing = method
      const r = await act()
      expect(r).toMatchObject({ error: true, text: expect.stringMatching(/se rompió la conexión/) })
      expect(r.text).not.toMatch(/diálogo/)
      failing = ''
      expect(await did()).toEqual([])
    })
    it('un diálogo inocente no pregunta', async () => {
      await open('did.push(confirm("¿Seguir?") ? "si" : "no")')
      const wait = await pending()
      expect((await call('handle_dialog', { action: 'accept' })).error).toBe(false)
      await Promise.all(wait as unknown as Promise<unknown>[])
      expect(asked()).toEqual([])
    })
  })
})

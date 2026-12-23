/**
 * Las herramientas del navegador contra un Chromium de verdad: lo que se comprueba es el EFECTO en la página, no el mensaje.
 * Usa `LAZUNOX_TEST_CHROMIUM` (ruta de un chrome-headless-shell) o el Chromium de Playwright si está instalado. Sin ninguno se omite a
 * la vista; no se busca el Chrome de la persona a propósito.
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
if (!executablePath) console.warn('[chromium-real] OMITIDAS: no hay Chromium de prueba. Indica uno con LAZUNOX_TEST_CHROMIUM.')

const actor = {
  owner: { kind: 'code', directory: '/prueba' },
  product: 'code',
  sessionId: 's',
  sandboxed: false
} as AgentActor

describe.skipIf(!executablePath)('navegador integrado con Chromium real', { timeout: 30_000 }, () => {
  let browser: Browser
  let page: Page
  let api: EmbeddedBrowserApi
  let commands: string[]
  let tabCount = 0
  const confirmSensitive = vi.fn(async () => true)
  const verifyAfterAction = vi.fn(async (): Promise<string | null> => null)

  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, headless: true })
  }, 30_000)
  afterAll(() => browser?.close())

  beforeEach(async () => {
    await page?.context().close()
    page = await (await browser.newContext({ viewport: { width: 960, height: 640 }, offline: true })).newPage()
    const raw = await page.context().newCDPSession(page)
    commands = []
    // El `cdp.ts` original (con su lista de métodos permitidos) sobre la sesión CDP de esta página.
    const wc = {
      isDestroyed: () => false,
      once: () => undefined,
      debugger: {
        isAttached: () => true,
        on: () => undefined,
        sendCommand: (method: string, params: object) => {
          commands.push(method)
          return raw.send(method as 'DOM.enable', params as never)
        }
      }
    } as unknown as WebContents
    await raw.send('DOM.enable')
    const tab = { id: `t${tabCount++}`, url: 'http://localhost/' }
    confirmSensitive.mockReset().mockResolvedValue(true)
    verifyAfterAction.mockReset().mockResolvedValue(null)
    api = {
      agentTabId: () => tab.id,
      listTabs: () => [tab],
      beginAgentAction: () => ({ tabId: tab.id, release: () => undefined }),
      cdp: async () => cdpSessionFor(wc),
      verifyAfterAction,
      confirmSensitive
    } as unknown as EmbeddedBrowserApi
  })

  const call = async (name: string, args: Record<string, unknown> = {}): Promise<{ text: string; error: boolean; image?: string }> => {
    const r = await callBrowserTool(api, actor, name, args)
    const text = r.content.map((c) => (c.type === 'text' ? c.text : '')).join('')
    const image = r.content.find((c) => c.type === 'image')
    return { text, error: r.isError === true, image: image?.type === 'image' ? image.data : undefined }
  }
  const snapshot = async (args = {}): Promise<string> => (await call('take_snapshot', args)).text
  const lineOf = (text: string, name: string, role = ''): string => text.split('\n').find((l) => l.includes(`${role} "${name}"`)) ?? ''
  const uid = (text: string, name: string, role = 'button'): string => {
    const found = /uid=([^\]]+)/.exec(lineOf(text, name, role))?.[1]
    if (!found) throw new Error(`sin uid para ${role} "${name}":\n${text.slice(0, 2000)}`)
    return found
  }
  /** Cada clic que recibe la página, con el texto de su destino. */
  const LOG =
    '<style>button{height:80px;width:200px;margin:8px}</style><script>window.log=[];for(const t of ["click","dblclick"])document.addEventListener(t,e=>log.push(t+":"+e.target.textContent))</script>'
  const log = (): Promise<string[]> => page.evaluate(() => (window as unknown as { log: string[] }).log)
  const TWO = `${LOG}<section><button>Alfa</button><button>Beta</button></section>`
  /** Ejecuta `fn` en la página cuando se pide el resaltado: el momento exacto entre comprobar y pulsar. */
  const duringHighlight = (fn: () => void): Promise<unknown> => page.evaluate(`setTimeout(${fn.toString()}, 170)`)

  describe('identidad del uid', () => {
    it('al reordenar, el uid sigue siendo el mismo elemento', async () => {
      await page.setContent(TWO)
      const first = await snapshot()
      await page.evaluate(() => document.querySelector('section')!.append(document.querySelector('button')!))
      const second = await snapshot()
      expect(uid(second, 'Alfa')).toBe(uid(first, 'Alfa'))
      expect(uid(second, 'Beta')).toBe(uid(first, 'Beta'))
      await call('click', { uid: uid(first, 'Alfa') })
      expect(await log()).toEqual(['click:Alfa'])
    })

    it('un elemento sustituido por otro igual caduca, se vuelva a mirar la página o no', async () => {
      for (const again of [false, true]) {
        await page.setContent(TWO)
        const old = uid(await snapshot(), 'Alfa')
        await page.evaluate(() => {
          const b = document.querySelector('button')!
          b.replaceWith(b.cloneNode(true))
        })
        if (again) expect(uid(await snapshot(), 'Alfa')).not.toBe(old)
        const r = await call('click', { uid: old })
        expect(r.error).toBe(true)
        expect(r.text).toMatch(/take_snapshot/)
        expect(await log()).toEqual([])
      }
    })

    it('recargar en la misma URL y volver a ella caducan los uids', async () => {
      const url = `data:text/html,${encodeURIComponent(TWO)}`
      await page.goto(url)
      const old = uid(await snapshot(), 'Alfa')
      await page.reload()
      const noLook = await call('click', { uid: old })
      expect(noLook).toMatchObject({ error: true, text: expect.stringMatching(/take_snapshot/) })
      const fresh = await snapshot()
      expect(uid(fresh, 'Alfa')).not.toBe(old)
      await page.goto('data:text/html,<p>otra')
      await page.goto(url)
      expect((await call('click', { uid: uid(fresh, 'Alfa') })).error).toBe(true)
      expect(await log()).toEqual([])
      expect((await call('click', { uid: uid(await snapshot(), 'Alfa') })).error).toBe(false)
      expect(await log()).toEqual(['click:Alfa'])
    })

    it('pushState no caduca nada: es el mismo documento', async () => {
      await page.setContent(TWO)
      const old = uid(await snapshot(), 'Alfa')
      await page.evaluate(() => (location.hash = 'seccion'))
      expect((await call('click', { uid: old })).error).toBe(false)
      expect(await log()).toEqual(['click:Alfa'])
    })
  })

  describe('clic', () => {
    it('si la disposición cambia durante el resaltado, pulsa el elemento donde esté ahora', async () => {
      await page.setContent(TWO)
      const alfa = uid(await snapshot(), 'Alfa')
      await duringHighlight(() => document.querySelector('section')!.append(document.querySelector('button')!))
      expect((await call('click', { uid: alfa })).error).toBe(false)
      expect(await log()).toEqual(['click:Alfa'])
    })

    it.each<[string, () => void, RegExp]>([
      [
        'lo tapa otro',
        () => document.body.insertAdjacentHTML('beforeend', '<div style="position:fixed;inset:0;background:red">Capa</div>'),
        /tapa el objetivo/
      ],
      ['se desactiva', () => void (document.querySelector('button')!.disabled = true), /desactivado/],
      ['desaparece', () => document.querySelector('button')!.remove(), /ya no existe/],
      [
        'se sustituye por otro igual',
        () => document.querySelector('button')!.replaceWith(document.querySelector('button')!.cloneNode(true)),
        /ya no existe/
      ],
      ['pasa a ser otra cosa', () => void (document.querySelector('button')!.textContent = 'Borrar todo'), /cambió: era "Alfa"/],
      [
        'no para de saltar',
        () => {
          const b = document.querySelector('button')!
          let n = 0
          b.style.position = 'fixed'
          setInterval(() => (b.style.left = `${(n++ % 7) * 100}px`), 15)
        },
        /no deja de moverse/
      ]
    ])('si durante el resaltado %s, error y ningún clic', async (_name, change, message) => {
      await page.setContent(TWO)
      const alfa = uid(await snapshot(), 'Alfa')
      await duringHighlight(change)
      const r = await call('click', { uid: alfa })
      expect(r.text).toMatch(message)
      expect(r.error).toBe(true)
      expect(await log()).toEqual([])
    })

    it.each([
      ['disabled', '<button disabled>Alfa</button>'],
      ['fieldset disabled', '<fieldset disabled><button>Alfa</button></fieldset>'],
      ['aria-disabled', '<button aria-disabled="true">Alfa</button>'],
      ['aria-disabled heredado', '<div role="toolbar" aria-disabled="true"><button>Alfa</button></div>']
    ])('desactivado (%s): error sin pulsar', async (_name, html) => {
      await page.setContent(LOG + html)
      const s = await snapshot()
      expect(lineOf(s, 'Alfa', 'button')).toContain('(disabled)')
      const r = await call('click', { uid: uid(s, 'Alfa') })
      expect(r).toMatchObject({ error: true, text: expect.stringMatching(/desactivado/) })
      expect(await log()).toEqual([])
      expect(commands).not.toContain('Input.dispatchMouseEvent')
    })

    it('lo que sigue activo dentro de un fieldset desactivado se puede pulsar', async () => {
      await page.setContent(
        `${LOG}<fieldset disabled><legend><button>Alfa</button></legend><a href="#x" style="display:block">Enlace</a></fieldset>`
      )
      const s = await snapshot()
      await call('click', { uid: uid(s, 'Alfa') })
      await call('click', { uid: uid(s, 'Enlace', 'link') })
      expect(await log()).toEqual(['click:Alfa', 'click:Enlace'])
    })

    it('acción sensible: pulsa solo lo que se confirmó', async () => {
      const buy = `${LOG}<button>Comprar cuaderno</button>`
      await page.setContent(buy)
      confirmSensitive.mockResolvedValueOnce(false)
      expect((await call('click', { uid: uid(await snapshot(), 'Comprar cuaderno') })).error).toBe(true)
      expect(await log()).toEqual([])

      confirmSensitive.mockImplementationOnce(async () => {
        await page.evaluate(() => (document.querySelector('button')!.textContent = 'Comprar coche'))
        return true
      })
      const changed = await call('click', { uid: uid(await snapshot(), 'Comprar cuaderno') })
      expect(changed).toMatchObject({ error: true, text: expect.stringMatching(/Comprar coche/) })
      expect(await log()).toEqual([])

      expect((await call('click', { uid: uid(await snapshot(), 'Comprar coche') })).error).toBe(false)
      expect(await log()).toEqual(['click:Comprar coche'])
      expect(confirmSensitive).toHaveBeenCalledTimes(3)
    })

    it('un botón inocente que pasa a ser de compra no se pulsa sin confirmación', async () => {
      await page.setContent(TWO)
      const alfa = uid(await snapshot(), 'Alfa')
      await page.evaluate(() => (document.querySelector('button')!.textContent = 'Comprar ahora'))
      expect((await call('click', { uid: alfa })).error).toBe(true)
      expect(await log()).toEqual([])
    })

    it('en una página con scroll comprueba el punto que pulsa, no otro', async () => {
      await page.setContent(`${LOG}<div style="height:3000px">alto</div><button>Alfa</button><div style="height:3000px">bajo</div>`)
      expect((await call('click', { uid: uid(await snapshot(), 'Alfa') })).error).toBe(false)
      expect(await log()).toEqual(['click:Alfa'])

      // La capa cubre el centro de un botón alto: 150 px más arriba (el scroll) no hay nada tapándolo.
      await page.setContent(
        `${LOG}<body style="margin:0"><button style="height:500px;margin:0;display:block">Alfa</button>` +
          '<div style="position:absolute;top:220px;left:0;width:300px;height:60px;background:red">Capa</div><div style="height:3000px">'
      )
      await page.evaluate(() => window.scrollTo(0, 150))
      const r = await call('click', { uid: uid(await snapshot(), 'Alfa') })
      expect(await log()).toEqual([])
      expect(r).toMatchObject({ error: true, text: expect.stringMatching(/tapa el objetivo/) })
    })

    it('doble clic: completo si nada cambia; si el primero cambia la página, no hay segundo', async () => {
      await page.setContent(TWO)
      expect((await call('click', { uid: uid(await snapshot(), 'Alfa'), dblClick: true })).error).toBe(false)
      expect(await log()).toEqual(['click:Alfa', 'click:Alfa', 'dblclick:Alfa'])

      const changes = [
        'this.parentNode.append(this)',
        'this.disabled = true',
        'this.replaceWith(this.cloneNode(true))',
        'this.firstChild.data = "Confirmar pago"'
      ]
      for (const change of changes) {
        await page.setContent(TWO)
        const alfa = uid(await snapshot(), 'Alfa')
        await page.evaluate((code) => {
          // En una tarea aparte: el registro anota primero el texto con el que se pulsó.
          document.querySelector('button')!.addEventListener('click', function () {
            queueMicrotask(() => setTimeout(() => new Function(code).call(this)))
          })
        }, change)
        // La acción a medias también pasa por la comprobación del sitio.
        verifyAfterAction.mockClear().mockResolvedValueOnce('Aviso del sitio')
        const r = await call('click', { uid: alfa, dblClick: true })
        expect(await log(), change).toEqual(['click:Alfa'])
        expect(r.error, change).toBe(true)
        expect(r.text).toMatch(/primer clic, pero no el segundo[^]*Aviso del sitio/)
      }
    })
  })

  describe('hover, captura y scroll por uid', () => {
    it('hover señala el elemento en su sitio actual y falla si está tapado', async () => {
      await page.setContent(TWO)
      const alfa = uid(await snapshot(), 'Alfa')
      await page.evaluate(() => {
        const s = document.querySelector('section')!
        s.addEventListener('mouseover', (e) => (document.title = (e.target as HTMLElement).textContent!))
        s.append(s.firstElementChild!)
      })
      expect((await call('hover', { uid: alfa })).error).toBe(false)
      expect(await page.title()).toBe('Alfa')
      await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<div style="position:fixed;inset:0">Capa</div>'))
      expect((await call('hover', { uid: alfa })).error).toBe(true)
    })

    it('la captura por uid en una página con scroll es del elemento', async () => {
      await page.setContent(
        '<div style="height:3000px"></div><button style="background:rgb(255,0,0);width:200px;height:80px;border:0">Alfa</button>'
      )
      const alfa = uid(await snapshot(), 'Alfa')
      await page.evaluate(() => window.scrollTo(0, 9999))
      const { image } = await call('take_screenshot', { uid: alfa })
      const pixel = await page.evaluate(async (data) => {
        const img = new Image()
        img.src = `data:image/jpeg;base64,${data}`
        await img.decode()
        const ctx = document.createElement('canvas').getContext('2d')!
        ctx.drawImage(img, 0, 0)
        return [...ctx.getImageData(5, 5, 1, 1).data]
      }, image)
      expect(pixel[0]).toBeGreaterThan(200)
      expect(pixel[1]).toBeLessThan(60)
    })
  })

  describe('fill', () => {
    const value = (selector: string): Promise<string> =>
      page.evaluate((s) => {
        const e = document.querySelector(s) as HTMLInputElement
        return e.value ?? e.textContent
      }, selector)

    it.each([
      ['input', '<input id="a" aria-label="Alfa" value="viejo">'],
      ['textarea', '<textarea id="a" aria-label="Alfa">viejo</textarea>'],
      ['contenteditable', '<div id="a" role="textbox" aria-label="Alfa" contenteditable>viejo <b>texto</b></div>']
    ])('reemplaza (no añade) y puede vaciar: %s', async (_name, html) => {
      await page.setContent(html)
      const a = uid(await snapshot(), 'Alfa', 'textbox')
      expect((await call('fill', { uid: a, value: 'nuevo' })).error).toBe(false)
      expect(await value('#a')).toBe('nuevo')
      await call('fill', { uid: a, value: '' })
      expect(await value('#a')).toBe('')
    })

    it('un campo dentro de un componente con shadow DOM', async () => {
      await page.setContent('<div id="h"></div>')
      await page.evaluate(
        () =>
          (document.querySelector('#h')!.attachShadow({ mode: 'closed' }).innerHTML =
            '<input aria-label="Alfa" oninput="document.title=this.value">')
      )
      expect((await call('fill', { uid: uid(await snapshot(), 'Alfa', 'textbox'), value: 'nuevo' })).text).toMatch(/rellenado/)
      expect(await page.title()).toBe('nuevo')
    })

    it('si la disposición cambia, escribe en el campo pedido', async () => {
      await page.setContent('<section><input id="a" aria-label="Alfa" value="1"><input id="b" aria-label="Beta" value="2"></section>')
      const a = uid(await snapshot(), 'Alfa', 'textbox')
      await duringHighlight(() => document.querySelector('section')!.append(document.querySelector('input')!))
      expect((await call('fill', { uid: a, value: 'nuevo' })).error).toBe(false)
      expect([await value('#a'), await value('#b')]).toEqual(['nuevo', '2'])
    })

    it.each<[string, string, RegExp]>([
      ['la página se lleva el foco a otro campo', 'onfocus="setTimeout(()=>b.focus())"', /foco no quedó/],
      ['el campo pasa a ser de contraseña', 'onfocus="this.type=\'password\'"', /sensible/],
      ['el campo es de solo lectura', 'readonly', /no admite texto/]
    ])('no escribe nada si %s', async (_name, attrs, message) => {
      await page.setContent(`<input id="a" aria-label="Alfa" value="1" ${attrs}><input id="b" type="password" value="2">`)
      // El foco robado llega justo después del `DOM.focus`: se insiste para que el resultado no dependa de esa carrera.
      if (attrs.includes('b.focus'))
        await page.evaluate(() => setInterval(() => document.activeElement?.id === 'a' && document.getElementById('b')!.focus(), 0))
      const r = await call('fill', { uid: uid(await snapshot(), 'Alfa', 'textbox'), value: 'secreto' })
      expect([await value('#a'), await value('#b')]).toEqual(['1', '2'])
      expect(r.error).toBe(true)
      expect(r.text).toMatch(message)
    })

    it('fill_form dice cuántos campos llegó a rellenar', async () => {
      await page.setContent('<input id="a" aria-label="Alfa"><input id="b" aria-label="Beta" disabled>')
      const s = await snapshot()
      const elements = ['Alfa', 'Beta'].map((n) => ({ uid: uid(s, n, 'textbox'), value: 'x' }))
      const r = await call('fill_form', { elements })
      expect(r).toMatchObject({ error: true, text: expect.stringMatching(/"Beta".*desactivado.*rellenados antes: 1 de 2/) })
      expect(await value('#a')).toBe('x')
    })
  })

  it('tras navegar sigue leyendo la página y sigue negándose a escribir en una contraseña', async () => {
    await page.goto('data:text/html,<p>uno')
    expect((await call('get_page_text')).text).toContain('uno')
    await page.goto('data:text/html,<p>dos</p><input type="password" autofocus>')
    expect((await call('get_page_text')).text).toContain('dos')
    await page.focus('input')
    expect((await call('type_text', { text: 'secreto' })).error).toBe(true)
    expect(await page.inputValue('input')).toBe('')
  })

  describe('contenido de la instantánea', () => {
    it.each([{}, { verbose: true }])('estado marcado, sin marcar y mixto (%o)', async (args) => {
      await page.setContent(
        '<input type="checkbox" aria-label="Si" checked><input type="checkbox" aria-label="No"><input type="checkbox" aria-label="Medio">' +
          '<div role="switch" aria-checked="true" tabindex="0">Llave</div><input type="radio" aria-label="Radio">' +
          '<button aria-pressed="true">Puesto</button><button aria-pressed="false">Quitado</button><button aria-pressed="mixed">Ambos</button>' +
          '<button aria-expanded="false">Menu</button><button>Normal</button>'
      )
      await page.evaluate(() => (document.querySelectorAll('input')[2].indeterminate = true))
      const s = await snapshot(args)
      const flags = Object.fromEntries(
        ['Si', 'No', 'Medio', 'Llave', 'Radio', 'Puesto', 'Quitado', 'Ambos', 'Menu', 'Normal'].map((n) => [
          n,
          /\(([^)]*)\) \[uid/.exec(lineOf(s, n))?.[1] ?? ''
        ])
      )
      expect(flags).toEqual({
        Si: 'checked',
        No: 'checked=false',
        Medio: 'checked=mixed',
        Llave: 'checked',
        Radio: 'checked=false',
        Puesto: 'pressed',
        Quitado: 'pressed=false',
        Ambos: 'pressed=mixed',
        Menu: 'expanded=false',
        Normal: ''
      })
    })

    const rows = (n: number): string => Array.from({ length: n }, (_, i) => `<p>Fila ${i}</p>`).join('')
    it.each([
      ['scroll de la página', `<main>${rows(3000)}<button>Final</button></main>`],
      ['scroll de un panel', `<nav>Menú</nav><main style="height:500px;overflow:auto">${rows(3000)}<button>Final</button></main>`],
      [
        'barra fija al final del documento',
        `<main>${rows(3000)}</main><footer style="position:fixed;bottom:0"><button>Final</button></footer>`
      ]
    ])('página larga (%s): sale el control visible, con topes y aviso, y se puede pulsar', async (_name, html) => {
      await page.setContent(LOG + html)
      await page.evaluate(() => {
        window.scrollTo(0, 1e6)
        document.querySelector('main')!.scrollTop = 1e6
      })
      commands.length = 0
      const s = await snapshot()
      expect(s).toMatch(/truncado/)
      expect(s).toContain('"Fila 0"')
      expect(s.split('\n').filter((l) => l.includes('- ')).length).toBeLessThanOrEqual(1500)
      expect(Buffer.byteLength(s)).toBeLessThanOrEqual(60_100) // 60 000 + el prefijo de «datos no confiables»
      expect(commands.length).toBeLessThan(300)
      expect((await call('click', { uid: uid(s, 'Final') })).error).toBe(false)
      expect(await log()).toEqual(['click:Final'])
    })
  })
})

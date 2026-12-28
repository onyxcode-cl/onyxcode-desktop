/**
 * Contrato con la API de OpenCode, SIN ejecutar el binario ni usar la red:
 *  - las rutas que la app usa (derivadas del código) existen en el SDK fijado;
 *  - la instantánea `resources/opencode-bin/api-routes.json` está alineada con el SDK y contiene las rutas usadas;
 *  - el comparador da 1 (falta ruta usada), 0 (ruta nueva) o 2 (esquema cambiado).
 * La comprobación contra el binario real es `npm run check:opencode`.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { compareContract, directCallsInSource, sdkCallsInSource, sdkRoutes, usedRoutes } from '../../scripts/opencode-contract-lib.mjs'

const sdk = sdkRoutes()
const used = usedRoutes({ sdk })
const snapshot = JSON.parse(readFileSync('resources/opencode-bin/api-routes.json', 'utf8')) as {
  routeCount: number
  routes: string[]
  usedSchemas: Record<string, string>
}

describe('rutas que la app usa', () => {
  it('se derivan del código y existen todas en el SDK fijado', () => {
    expect(used.routes.length).toBeGreaterThan(30)
    expect(used.unmatched).toEqual([])
    for (const r of used.routes) expect(sdk.routes.has(r), r).toBe(true)
  })

  it('cubre llamadas al SDK y peticiones directas al sidecar', () => {
    expect(used.routes).toContain('GET /session/{sessionID}/message') // client.session.messages (renderer)
    expect(used.routes).toContain('GET /session/{sessionID}/children') // run.client.session.children (main)
    expect(used.routes).toContain('GET /session/status') // fetch directo (monitor)
    expect(used.routes).toContain('GET /global/health') // fetch directo (util/net)
    expect(used.routes).toContain('POST /global/dispose')
  })

  it('reconoce la llamada real de compactación y exige la ruta y el método exactos del motor propio', () => {
    const source = readFileSync('src/renderer/src/lib/compactacion.ts', 'utf8')
    const route = 'POST /experimental/session/{sessionID}/compactacion'
    const withRoute = new Set([...sdk.routes, route])
    expect(directCallsInSource(source, withRoute).routes.map((call) => call.route)).toContain(route)
    expect(directCallsInSource(source, sdk.routes).unmatched).toEqual([])
    const request = (action: string, method: string): string =>
      `fetch(baseUrl + '/experimental/session/' + encodeURIComponent(sessionID) + '/${action}', { method: '${method}' })`
    expect(directCallsInSource(request('compactacion', 'GET'), sdk.routes).unmatched).toEqual(['GET /experimental/session/{}/compactacion'])
    expect(directCallsInSource(request('otra', 'POST'), sdk.routes).unmatched).toEqual(['POST /experimental/session/{}/otra'])
  })

  describe('comparar un prefijo no es pedir una ruta', () => {
    const direct = (code: string) => directCallsInSource(`const { baseUrl } = conn\n${code}`, sdk.routes)
    const nothing = { routes: [], unmatched: [] }

    it.each([
      ["if (path.startsWith('/session/')) limpiar(data)"],
      ["if (path?.startsWith('/session/', 0)) limpiar(data)"],
      ["const own = path\n  .startsWith(\n    '/session/'\n  )"],
      ['if (url.startsWith(`${baseUrl}/session/`)) limpiar(data)'],
      ["if (path.startsWith('/session/status')) limpiar(data)"]
    ])('no cuenta: %s', (code) => {
      expect(direct(code)).toEqual(nothing)
    })

    it.each([
      ["fetch(baseUrl + '/session/')", 'GET /session/'],
      ["fetch(`${baseUrl}/session/`, { method: 'POST' })", 'POST ${baseUrl}/session/'],
      ["if (path.startsWith('/session/')) await fetch(baseUrl + '/session/')", 'GET /session/'],
      ["const prefix = '/session/'\nif (path.startsWith(prefix)) await fetch(baseUrl + prefix)", 'GET /session/'],
      ["path.startsWith('/session/' + fetch(baseUrl + '/session/inventada/x'))", 'GET /session/'],
      ["startsWith('/session/')", 'GET /session/'],
      ["api.startsWithRetry('/session/')", 'GET /session/'],
      ["if (path === '/session/') limpiar(data)", 'GET /session/'],
      ["if (path.endsWith('/session/')) limpiar(data)", 'GET /session/']
    ])('sigue denunciando: %s', (code, missing) => {
      expect(direct(code).unmatched).toContain(missing)
    })

    it('una petición real junto a la comparación sigue contando como ruta usada', () => {
      const found = direct("if (path.startsWith('/session/')) await fetch(baseUrl + '/session/status')")
      expect(found.unmatched).toEqual([])
      expect(found.routes.map((r: { route: string }) => r.route)).toEqual(['GET /session/status'])
    })

    it('en el proxy del celular la comparación no estorba y una petición inexistente sí se ve', () => {
      const proxy = readFileSync('src/main/remote/engine-proxy.ts', 'utf8')
      expect(proxy).toContain("path.startsWith('/session/')")
      expect(directCallsInSource(proxy, sdk.routes).unmatched).toEqual([])
      expect(directCallsInSource(`${proxy}\nfetch(baseUrl + '/session/')`, sdk.routes).unmatched).toEqual(['GET /session/'])
    })
  })

  it('el extractor resuelve alias, cadenas multilínea y descarta lo que no es el cliente', () => {
    const src = `
      const a = await client.session.get({ sessionID })
      client
        .find.files({ query })
      const b = getClient()?.global.dispose()
      api.pty.kill(id)
      // client.session.delete({})
      const c = store.session.list()
    `
    const calls = sdkCallsInSource(src, sdk.tree).map((c: { route: string }) => c.route)
    expect(calls.sort()).toEqual(['GET /find/file', 'GET /session/{sessionID}', 'POST /global/dispose'])
  })
})

describe('instantánea api-routes.json', () => {
  it('coincide en número de rutas con el SDK fijado (detecta desalineación al subir el pin)', () => {
    expect(sdk.routes.size).toBe(188)
    expect(snapshot.routeCount).toBe(snapshot.routes.length)
    // Las rutas privadas de Lazunox se comprueban por separado de las del SDK oficial.
    const COMPACTACION = 'POST /experimental/session/{sessionID}/compactacion'
    // Formularios de conectores (`elicitation`): rutas del motor propio; entran en la instantánea al regenerarla con el motor nuevo (antes no están).
    const FORMULARIOS = ['GET /mcp/elicitation', 'POST /mcp/elicitation/{requestID}/reply']
    // Rebobinar por turno: cinco rutas propias del motor (`/turnos` y `/rebobinar`).
    const REBOBINAR = [
      'GET /experimental/session/{sessionID}/rebobinar/{messageID}',
      'GET /experimental/session/{sessionID}/turnos',
      'GET /experimental/session/{sessionID}/turnos/{messageID}/diff',
      'POST /experimental/session/{sessionID}/rebobinar',
      'POST /experimental/session/{sessionID}/rebobinar/deshacer'
    ]
    // Modo objetivo (3A) y contexto fijo (4D): rutas propias del motor.
    const OBJETIVO = [
      'GET /experimental/session/{sessionID}/objetivo',
      'POST /experimental/session/{sessionID}/objetivo',
      'DELETE /experimental/session/{sessionID}/objetivo',
      'GET /experimental/session/{sessionID}/contexto-fijo'
    ]
    // Ola 7: gestionar los «siempre» guardados (7.22) y uso por sesión (7.18): rutas propias del motor.
    const OLA7 = [
      'GET /permission/siempre',
      'DELETE /permission/siempre/{id}',
      'DELETE /permission/siempre',
      'GET /session/{sessionID}/uso'
    ]
    // lazunox.16: confianza de carpetas dentro del motor (dar, quitar y consultar): rutas propias del motor.
    const CONFIANZA = ['GET /lazunox/trust', 'POST /lazunox/trust', 'DELETE /lazunox/trust']
    // V29 (lazunox.28): revisión por IA de un comando dudoso, rutas propias del motor.
    const REVISION = ['POST /permission/{requestID}/review', 'POST /api/session/{sessionID}/permission/{requestID}/review']
    const propias = snapshot.routes.filter(
      (r: string) =>
        /\/experimental\/session\/[^\s]*\/trabajos/.test(r) ||
        r === COMPACTACION ||
        CONFIANZA.includes(r) ||
        REVISION.includes(r) ||
        FORMULARIOS.includes(r) ||
        REBOBINAR.includes(r) ||
        OBJETIVO.includes(r) ||
        OLA7.includes(r)
    )
    const enSnapshot = propias.filter((r: string) => FORMULARIOS.includes(r))
    expect(enSnapshot.length === 0 || enSnapshot.length === FORMULARIOS.length).toBe(true) // las dos o ninguna
    expect(propias.filter((r: string) => !FORMULARIOS.includes(r)).sort()).toEqual(
      [
        COMPACTACION,
        ...REBOBINAR,
        ...OBJETIVO,
        ...OLA7,
        ...CONFIANZA,
        ...REVISION,
        'GET /experimental/session/{sessionID}/trabajos',
        'POST /experimental/session/{sessionID}/trabajos/{id}/terminar',
        'POST /experimental/session/{sessionID}/trabajos/{id}/reanudar'
      ].sort()
    )
    expect(snapshot.routes.length - propias.length).toBe(sdk.routes.size)
    expect([...snapshot.routes].filter((r: string) => !propias.includes(r)).sort()).toEqual([...sdk.routes].sort())
  })

  it('contiene todas las rutas usadas y un resumen de esquema de cada una', () => {
    for (const r of used.routes) {
      expect(snapshot.routes, r).toContain(r)
      expect(snapshot.usedSchemas[r], r).toMatch(/^[0-9a-f]{16}$/)
    }
  })
})

describe('comparador', () => {
  const base = {
    used: ['GET /a', 'POST /b'],
    actual: ['GET /a', 'POST /b', 'GET /c'],
    snapshot: ['GET /a', 'POST /b', 'GET /c'],
    actualSchemas: { 'GET /a': 'h1', 'POST /b': 'h2' },
    snapshotSchemas: { 'GET /a': 'h1', 'POST /b': 'h2' }
  }

  it('sin cambios: 0', () => {
    expect(compareContract(base).code).toBe(0)
  })

  it('ruta usada que falta: 1 (aunque además cambie un esquema)', () => {
    const r = compareContract({ ...base, actual: ['GET /a', 'GET /c'], actualSchemas: { 'GET /a': 'otro' } })
    expect(r.code).toBe(1)
    expect(r.missing).toEqual(['POST /b'])
    expect(r.removed).toEqual(['POST /b'])
  })

  it('ruta nueva (no usada): 0, solo informativo', () => {
    const r = compareContract({ ...base, actual: [...base.actual, 'PUT /nueva'] })
    expect(r.code).toBe(0)
    expect(r.added).toEqual(['PUT /nueva'])
  })

  it('ruta eliminada que la app no usa: 0 e informada', () => {
    const r = compareContract({ ...base, actual: ['GET /a', 'POST /b'] })
    expect(r.code).toBe(0)
    expect(r.removed).toEqual(['GET /c'])
  })

  it('esquema cambiado en una ruta usada: 2 y dice cuál', () => {
    const r = compareContract({ ...base, actualSchemas: { 'GET /a': 'h1', 'POST /b': 'cambiado' } })
    expect(r.code).toBe(2)
    expect(r.changed).toEqual(['POST /b'])
  })
})

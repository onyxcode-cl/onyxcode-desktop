#!/usr/bin/env node
/**
 * Agregador: lee todos los `resultado.json` bajo una o más carpetas y escribe la tabla comparativa por modelo y modo.
 *   node scripts/video/banco/agregar.mjs CARPETA… [--json SALIDA.json] [--md SALIDA.md]
 * Tasa de éxito real = «automático completo» / ensayos que SÍ midieron al modelo y al producto. Los ensayos bloqueados por
 * cuota/disponibilidad y las fallas del banco se cuentan aparte: no son éxito ni fracaso del modelo.
 */
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

export const CLASES = ['automático completo', 'falla de generación', 'falla de render', 'bloqueado por cuota/disponibilidad', 'sin respuesta del proveedor', 'falla del banco']

export function buscarResultados(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) buscarResultados(p, out)
    else if (e.name === 'resultado.json') out.push(p)
  }
  return out
}

export function agregar(resultados) {
  const grupos = new Map()
  for (const r of resultados) {
    const clave = `${r.modelo}|${r.modo}|${r.etiqueta ?? ''}`
    const g = grupos.get(clave) ?? { modelo: r.modelo, modo: r.modo, etiqueta: r.etiqueta ?? '', fidelidad: r.fidelidadModo, ensayos: 0, porClase: Object.fromEntries(CLASES.map((c) => [c, 0])), costeUSD: 0, segundos: 0, vistasValidas: 0, exportaciones: 0, llamadas: 0 }
    g.ensayos++
    g.porClase[r.clasificacion] = (g.porClase[r.clasificacion] ?? 0) + 1
    g.costeUSD += Number(r.costeInformadoUSD) || 0
    g.segundos += r.duracionEnsayoSeg || 0
    g.vistasValidas += r.vistasPreviasValidas || 0
    g.exportaciones += r.intentosExportacion || 0
    g.llamadas += Object.values(r.llamadasHerramientas ?? {}).reduce((a, b) => a + b, 0)
    grupos.set(clave, g)
  }
  const filas = [...grupos.values()].map((g) => {
    const medidos = g.ensayos - g.porClase['bloqueado por cuota/disponibilidad'] - g.porClase['sin respuesta del proveedor'] - g.porClase['falla del banco']
    return { ...g, medidos, tasaExito: medidos ? g.porClase['automático completo'] / medidos : null }
  })
  const total = filas.reduce((a, f) => ({ ensayos: a.ensayos + f.ensayos, medidos: a.medidos + f.medidos, exitos: a.exitos + f.porClase['automático completo'] }), { ensayos: 0, medidos: 0, exitos: 0 })
  return { filas, total: { ...total, tasaExito: total.medidos ? total.exitos / total.medidos : null } }
}

export function tablaMarkdown({ filas, total }) {
  const pct = (x) => (x === null ? 'n/d' : Math.round(x * 100) + ' %')
  const l = ['| Modelo | Modo | Etiqueta | Ensayos | Auto. completo | Falla generación | Falla render | Bloq. cuota/disp. | Sin respuesta prov. | Falla banco | Éxito real (sobre medidos) | Coste USD | Vistas válidas | Exportaciones |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|']
  for (const f of filas.sort((a, b) => (a.modelo + a.modo).localeCompare(b.modelo + b.modo)))
    l.push(`| ${f.modelo} | ${f.modo}${f.fidelidad === 'diagnostico-sin-sandbox' ? ' (diagnóstico)' : ''} | ${f.etiqueta} | ${f.ensayos} | ${f.porClase['automático completo']} | ${f.porClase['falla de generación']} | ${f.porClase['falla de render']} | ${f.porClase['bloqueado por cuota/disponibilidad']} | ${f.porClase['sin respuesta del proveedor']} | ${f.porClase['falla del banco']} | ${f.medidos ? `${f.porClase['automático completo']}/${f.medidos} (${pct(f.tasaExito)})` : 'n/d'} | ${f.costeUSD} | ${f.vistasValidas} | ${f.exportaciones} |`)
  l.push('', `**Total:** ${total.ensayos} ensayos, ${total.medidos} medidos, ${total.exitos} automáticos completos → éxito real ${pct(total.tasaExito)} (los bloqueos por cuota y las fallas del banco no cuentan como muestra).`)
  return l.join('\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values, positionals } = parseArgs({ options: { json: { type: 'string' }, md: { type: 'string' } }, allowPositionals: true })
  if (!positionals.length) {
    console.error('Uso: agregar.mjs CARPETA… [--json salida.json] [--md salida.md]')
    process.exit(1)
  }
  const rs = positionals.flatMap((d) => buscarResultados(resolve(d))).map((p) => JSON.parse(readFileSync(p, 'utf8')))
  const agg = agregar(rs)
  const md = tablaMarkdown(agg)
  console.log(md)
  if (values.json) writeFileSync(values.json, JSON.stringify(agg, null, 2))
  if (values.md) writeFileSync(values.md, md + '\n')
}

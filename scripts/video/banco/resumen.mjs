#!/usr/bin/env node
/**
 * Resumen reproducible de una carpeta de ensayos del banco (solo lectura: no modifica ningún resultado.json).
 *   node scripts/video/banco/resumen.mjs CARPETA [PREFIJO] [--md SALIDA.md] [--json SALIDA.json]
 * Usa lo que dice cada `resultado.json` (clasificación, turnos, medidas). No reclasifica. Si un campo no existe (ensayos
 * anteriores a un cambio del banco) la columna «Campos ausentes» lo dice en vez de inventarlo.
 *
 * Tres tasas, claramente separadas:
 *  (a) estricta: «automático completo» / TODOS los ensayos (un ensayo sin respuesta del proveedor o bloqueado cuenta como pedido sin video);
 *  (b) sobre ensayos en que el modelo respondió: «automático completo» / ensayos con turnosIA > 0 o con alguna llamada a herramienta registrada
 *      (turnosIA de ensayos cortados antes de 2026-12-19 vale 0 aunque hubiera pasos), EXCLUYENDO siempre los clasificados como
 *      bloqueo por cuota/disponibilidad, sin respuesta del proveedor o falla del banco, con independencia de sus turnos;
 *  (c) por modelo y por modo: (a) y (b) calculadas dentro de cada grupo.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

export const AUTONOMO = 'automático completo'
const CAMPOS_ESPERADOS = ['esperado', 'modo', 'modelo', 'clasificacion', 'turnosIA', 'duracionEnsayoSeg', 'llamadasHerramientas', 'tecnica']
// Campos añadidos más tarde: su ausencia se informa, no se rellena.
const CAMPOS_NUEVOS = ['cierre', 'limiteSeg']

export function leerEnsayos(dir, prefijo = '') {
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name.startsWith(prefijo) && existsSync(join(dir, e.name, 'resultado.json')))
    .map((e) => ({ ensayo: e.name, r: JSON.parse(readFileSync(join(dir, e.name, 'resultado.json'), 'utf8')) }))
    .sort((a, b) => a.ensayo.localeCompare(b.ensayo))
}

// Clasificaciones que no dan muestra del modelo: se excluyen de la tasa (b) con independencia de sus turnos
// (un bloqueo por cuota puede tener 1 turno —el del error— o 8 antes de agotarse).
export const EXCLUIDAS_DE_B = ['bloqueado por cuota/disponibilidad', 'sin respuesta del proveedor', 'falla del banco']

export function modeloRespondio(r) {
  if (EXCLUIDAS_DE_B.includes(r.clasificacion)) return { respondio: false, base: 'excluido por clasificación: ' + r.clasificacion }
  if (Number(r.turnosIA) > 0) return { respondio: true, base: 'turnos' }
  const herr = Object.values(r.llamadasHerramientas ?? {}).reduce((a, b) => a + (Number(b) || 0), 0)
  if (herr > 0) return { respondio: true, base: 'herramientas (turnosIA=0)' }
  return { respondio: false, base: Number(r.turnosIA) === 0 ? 'turnosIA=0 y sin herramientas' : 'sin dato' }
}

export function fila({ ensayo, r }) {
  const ausentes = [...CAMPOS_ESPERADOS.filter((c) => !(c in r)), ...CAMPOS_NUEVOS.filter((c) => !(c in r)).map((c) => c + ' (ensayo anterior al supervisor)')]
  const t = r.tecnica
  const resp = modeloRespondio(r)
  return {
    ensayo,
    pedido: r.pedidoId ?? null,
    modo: r.modo ?? null,
    modelo: r.modelo ?? null,
    formatoPedido: r.esperado?.tamano ?? null,
    duracionPedidaSeg: r.esperado?.segundos ?? null,
    medido: t ? { dimensiones: t.dimensiones ?? null, segundos: t.segundos ?? null, fps: t.fps ?? null, cumple: t.cumple ?? null } : null,
    turnosIA: r.turnosIA ?? null,
    modeloRespondio: resp.respondio,
    baseRespuesta: resp.base,
    tiempoSeg: r.duracionEnsayoSeg ?? null,
    clasificacion: r.clasificacion ?? null,
    camposAusentes: ausentes
  }
}

const tasa = (n, d) => ({ n, d, tasa: d ? n / d : null })
function calcular(filas) {
  const a = filas.filter((f) => f.clasificacion === AUTONOMO).length
  const resp = filas.filter((f) => f.modeloRespondio)
  const b = resp.filter((f) => f.clasificacion === AUTONOMO).length
  return { ensayos: filas.length, autonomos: a, estricta: tasa(a, filas.length), respondio: resp.length, sobreRespuesta: tasa(b, resp.length) }
}

export function resumir(ensayos) {
  const filas = ensayos.map(fila)
  const grupo = (clave) => {
    const m = new Map()
    for (const f of filas) m.set(f[clave], [...(m.get(f[clave]) ?? []), f])
    return [...m].sort(([x], [y]) => String(x).localeCompare(String(y))).map(([k, fs]) => ({ [clave]: k, ...calcular(fs) }))
  }
  const porClasificacion = {}
  for (const f of filas) porClasificacion[f.clasificacion] = (porClasificacion[f.clasificacion] ?? 0) + 1
  return { filas, porClasificacion, tasas: { total: calcular(filas), porModelo: grupo('modelo'), porModo: grupo('modo') } }
}

const pct = (t) => (t.tasa === null ? 'n/d' : `${t.n}/${t.d} = ${Math.round(t.tasa * 1000) / 10} %`)

export function markdown(res, titulo = 'Resumen de ensayos') {
  const l = [`# ${titulo}`, '', '| Ensayo | Pedido | Modo | Modelo | Formato pedido | Duración pedida | Medido (ffprobe) | Turnos | ¿Modelo respondió? | Tiempo (s) | Clasificación | Campos ausentes |', '|---|---|---|---|---|---|---|---|---|---|---|---|']
  for (const f of res.filas) {
    const med = f.medido ? `${f.medido.dimensiones ?? '?'} · ${f.medido.segundos ?? '?'} s${f.medido.cumple === false ? ' (no cumple)' : ''}` : 'sin MP4'
    l.push(`| ${f.ensayo} | ${f.pedido ?? 'n/d'} | ${f.modo ?? 'n/d'} | ${f.modelo ?? 'n/d'} | ${f.formatoPedido ?? 'n/d'} | ${f.duracionPedidaSeg ?? 'n/d'} | ${med} | ${f.turnosIA ?? 'n/d'} | ${f.modeloRespondio ? 'sí' : 'no'} (${f.baseRespuesta}) | ${f.tiempoSeg ?? 'n/d'} | ${f.clasificacion ?? 'n/d'} | ${f.camposAusentes.join('; ') || '—'} |`)
  }
  const T = res.tasas.total
  l.push('', '## Clasificaciones (tal como constan en cada resultado.json)', '', ...Object.entries(res.porClasificacion).map(([k, v]) => `- ${k}: ${v}`))
  l.push('', '## Tasas', '')
  l.push(`- **(a) Tasa estricta** — entregas autónomas sobre TODOS los ensayos (incluye bloqueos, sin respuesta del proveedor y fallas del banco): **${pct(T.estricta)}**`)
  l.push(`- **(b) Tasa sobre ensayos en que el modelo respondió al menos un turno** — entregas autónomas / ${T.respondio} ensayos con respuesta: **${pct(T.sobreRespuesta)}**`)
  l.push(`- **Recuento por clasificación** (sobre ${T.ensayos} ensayos): ${Object.entries(res.porClasificacion).map(([k, v]) => `${k} ${v}`).join(' · ')}`)
  l.push('- **(c) Por modelo y por modo** (cada celda: estricta · sobre respuesta):', '')
  const tabla = (clave, rot) => [`| ${rot} | Ensayos | Autónomos | (a) estricta | Con respuesta | (b) sobre respuesta |`, '|---|---|---|---|---|---|', ...res.tasas[clave === 'modelo' ? 'porModelo' : 'porModo'].map((g) => `| ${g[clave]} | ${g.ensayos} | ${g.autonomos} | ${pct(g.estricta)} | ${g.respondio} | ${pct(g.sobreRespuesta)} |`)]
  l.push(...tabla('modelo', 'Modelo'), '', ...tabla('modo', 'Modo'))
  l.push('', 'Notas: los reintentos (`-reintento`) cuentan como ensayos distintos. «¿Modelo respondió?» = turnosIA > 0 o alguna llamada a herramienta registrada (en ensayos cortados antes del arreglo del 19-12-2026, turnosIA vale 0 aunque hubiera pasos), pero la tasa (b) excluye del denominador los ensayos clasificados como bloqueo por cuota/disponibilidad, sin respuesta del proveedor o falla del banco, con independencia de sus turnos; la tasa estricta (a) los cuenta todos. La exportación correcta no acredita calidad visual (revisión humana pendiente).')
  return l.join('\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values, positionals } = parseArgs({ options: { md: { type: 'string' }, json: { type: 'string' } }, allowPositionals: true })
  if (!positionals.length) {
    console.error('Uso: resumen.mjs CARPETA [PREFIJO] [--md salida.md] [--json salida.json]')
    process.exit(1)
  }
  const [dir, prefijo = ''] = positionals
  const ensayos = leerEnsayos(resolve(dir), prefijo)
  if (!ensayos.length) {
    console.error('No hay ensayos con resultado.json en ' + dir + (prefijo ? ' con prefijo ' + prefijo : ''))
    process.exit(1)
  }
  const res = resumir(ensayos)
  const md = markdown(res, 'Resumen de ensayos' + (prefijo ? ` «${prefijo}*»` : ''))
  console.log(md)
  if (values.md) writeFileSync(values.md, md + '\n')
  if (values.json) writeFileSync(values.json, JSON.stringify(res, null, 2) + '\n')
}

#!/usr/bin/env node
/**
 * Banco reproducible de video con IA gratuita. Ver README.md.
 *  node scripts/video/banco/banco.mjs --instalar-piezas
 *  node scripts/video/banco/banco.mjs --catalogo SALIDA/catalogo.json
 *  node scripts/video/banco/banco.mjs --modo chat|code|tasks --modelo ID --pedido "…" --salida CARPETA [--limite-seg 900]
 * Nunca usa el perfil real: HOME, userData, XDG y datos del motor son temporales. Sin claves ni credenciales.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, chmodSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { build } from 'esbuild'
import { evaluateRun } from '../evaluate-run.mjs'
import { clasificar, resumenActividad } from './clasificar.mjs'
import { supervisar } from './supervisor.mjs'
import { calcularFases } from './fases.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../..')
const root = resolve(repo, '..') // …/Lazunox
export const PEDIDO_REFERENCIA =
  'Lazunox es una app de escritorio para trabajar con IA. Crea un video vertical de 15 segundos para TikTok que explique cómo pedirle una tarea y revisar el resultado. Usa una estética cuidada y texto breve en español. Sin voz ni música. Entrégame el MP4.'
const EVIDENCIA = join(root, 'Revision-Lazunox')
const MOTOR_DIR = process.env.BANCO_MOTOR_DIR || join(EVIDENCIA, 'candidata-2026-12-17/motor36')
const PIEZAS = process.env.BANCO_PIEZAS || join(EVIDENCIA, 'continuacion-2026-12-18/banco/piezas')
const MOTOR_REPO = process.env.LAZUNOX_MOTOR_REPO || join(root, 'lazunox-motor')

const sha256 = (path) =>
  new Promise((ok, fail) => {
    const h = createHash('sha256')
    createReadStream(path).on('data', (c) => h.update(c)).on('end', () => ok(h.digest('hex'))).on('error', fail)
  })

/** Descomprime el motor .36 de darwin-arm64 solo si el zip coincide con SHA256SUMS. Devuelve la ruta y la huella del binario. */
export async function prepararMotor() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw Error('El banco cubre darwin-arm64 (Windows/Linux: ver README)')
  const zip = join(MOTOR_DIR, 'lazunox-motor-darwin-arm64.zip')
  const sums = readFileSync(join(MOTOR_DIR, 'SHA256SUMS'), 'utf8')
  const expected = sums.split(/\r?\n/).map((l) => l.trim().split(/\s+/)).find(([, f]) => f === 'lazunox-motor-darwin-arm64.zip')?.[0]
  if (!expected) throw Error('SHA256SUMS no lista el zip de darwin-arm64')
  const actual = await sha256(zip)
  if (actual !== expected) throw Error(`Huella del zip del motor no coincide (${actual} ≠ ${expected})`)
  const dir = join(tmpdir(), 'lazunox-banco-motor-' + expected.slice(0, 12))
  const bin = join(dir, 'opencode')
  const marker = join(dir, '.huella')
  if (!existsSync(bin) || !existsSync(marker) || readFileSync(marker, 'utf8') !== expected) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const r = spawnSync('/usr/bin/unzip', ['-o', '-q', zip, '-d', dir])
    if (r.status !== 0) throw Error('No se pudo descomprimir el motor')
    chmodSync(bin, 0o755)
    writeFileSync(marker, expected)
  }
  return { bin, zipSha256: expected, binSha256: await sha256(bin), tag: JSON.parse(readFileSync(join(MOTOR_DIR, 'release.json'), 'utf8')).tag }
}

/** Huellas de los archivos de video con los que se ejecutó el ensayo, para comparar «antes» y «después». */
export async function huellasVideo() {
  const files = []
  const walk = (dir, filter) => {
    if (!existsSync(dir)) return
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isDirectory()) {
        if (e.name === 'fixtures' || e.name === 'node_modules') continue
        walk(p, filter)
      } else if (filter(e.name, p)) files.push(p)
    }
  }
  const src = join(repo, 'src/main/video')
  for (const e of readdirSync(src, { withFileTypes: true })) if (e.isFile() && /\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name)) files.push(join(src, e.name))
  walk(join(src, 'graphics'), (n) => /\.ts$/.test(n) && !/\.test\.ts$/.test(n))
  walk(join(repo, 'resources/video'), (n) => !/\.test\./.test(n))
  walk(join(repo, 'resources/opencode/skills/video'), () => true)
  files.push(join(repo, 'src/shared/video-intent.ts'))
  const out = {}
  for (const f of files.sort()) out[f.slice(repo.length + 1)] = await sha256(f)
  const all = createHash('sha256').update(Object.entries(out).map(([k, v]) => k + ':' + v).join('\n')).digest('hex')
  return { agregada: all, archivos: out }
}

function buscarHerramienta(nombre) {
  const base = join(PIEZAS, 'video')
  if (!existsSync(base)) return null
  const d = readdirSync(base).find((n) => n.startsWith(nombre + '-'))
  return d ? join(base, d, nombre) : null
}

async function compilar(destino) {
  const salida = join(destino, 'banco.cjs')
  await build({
    entryPoints: [join(here, 'entrada.ts')],
    outfile: salida,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    alias: { '@shared': join(repo, 'src/shared'), '@motor-free': join(MOTOR_REPO, 'packages/opencode/src/provider/free.ts') },
    define: { __BANCO_REPO__: JSON.stringify(repo), __dirname: JSON.stringify(join(repo, 'out/main')) },
    logLevel: 'error'
  })
  return salida
}

async function lanzar({ args, limiteSeg, motor }) {
  const trabajo = mkdtempSync(join(tmpdir(), 'lazunox-banco-'))
  const perfil = join(trabajo, 'perfil')
  mkdirSync(perfil, { mode: 0o700 })
  let codigo = 1
  let cierre = null
  try {
    const cjs = await compilar(trabajo)
    const electron = createRequire(join(repo, 'package.json'))('electron')
    const env = {
      PATH: '/usr/bin:/bin',
      HOME_REAL: homedir(), // solo para ubicar el Node de runtimes (se ejecuta, no se modifica)
      BANCO_MOTOR_SHA256: motor.binSha256,
      TMPDIR: join(perfil, 'tmp-launcher'),
      HOME: join(perfil, 'home-launcher'),
      DO_NOT_TRACK: '1'
    }
    mkdirSync(env.TMPDIR, { recursive: true })
    mkdirSync(env.HOME, { recursive: true })
    // El supervisor cierra el grupo de procesos a limite+90 s pase lo que pase (hijo colgado, suspensión del equipo…).
    cierre = await supervisar({
      comando: electron,
      args: ['--use-mock-keychain', cjs, ...args, '--perfil', perfil, '--motor', motor.bin, '--piezas', PIEZAS, '--limite-seg', String(limiteSeg)],
      env,
      limiteSeg,
      graciaSeg: GRACIA_SEG
    })
    codigo = cierre.codigo
  } finally {
    rmSync(trabajo, { recursive: true, force: true })
  }
  return { codigo, cierre }
}
const GRACIA_SEG = 90

const TAMANOS = { vertical: '1080x1920', cuadrado: '1080x1080', horizontal: '1920x1080' }
/** Pedido del conjunto variado (pedidos.json): lo no indicado se evalúa como «libre». */
export function pedidoVariado(id, archivo = join(here, 'pedidos.json')) {
  const p = JSON.parse(readFileSync(archivo, 'utf8')).pedidos.find((x) => x.id === id)
  if (!p || typeof p.texto !== 'string') throw Error('Pedido desconocido: ' + id)
  if (p.formato !== null && !TAMANOS[p.formato]) throw Error('Formato inválido en ' + id)
  if (p.segundos !== null && !(p.segundos > 0 && p.segundos <= 120)) throw Error('Duración inválida en ' + id)
  return { id: p.id, texto: p.texto, tamano: p.formato === null ? 'libre' : TAMANOS[p.formato], segundos: p.segundos === null ? 'libre' : p.segundos }
}

function hojaDeContacto(mp4, ffmpeg, destino, segundos) {
  // 10 instantes, mosaico 5×2 con cada cuadro a ~180×320 (tamaño de teléfono pequeño).
  const r = spawnSync(
    ffmpeg,
    // El lado corto a 180 px en cualquier formato (vertical 180×320, cuadrado 180×180, horizontal 320×180).
    ['-v', 'error', '-y', '-i', mp4, '-vf', `fps=10/${segundos},scale='if(gt(iw,ih),-2,180)':'if(gt(iw,ih),180,-2)',tile=5x2:padding=6:color=0x222222`, '-frames:v', '1', destino],
    { encoding: 'utf8', timeout: 120000 }
  )
  return r.status === 0 && existsSync(destino)
}

export async function ejecutarEnsayo(opts) {
  const { modo, modelo, pedido, salida, limiteSeg, etiqueta } = opts
  const motor = await prepararMotor()
  mkdirSync(salida, { recursive: true, mode: 0o700 })
  if (readdirSync(salida).length) throw Error('La carpeta de salida debe estar vacía: ' + salida)
  const huellas = await huellasVideo()
  writeFileSync(join(salida, 'huellas-video.json'), JSON.stringify({ motor, ...huellas }, null, 2))
  const t0 = Date.now()
  const { codigo, cierre } = await lanzar({
    args: ['--modo', modo, '--modelo', modelo, '--pedido', pedido, '--salida', salida, ...(opts.tasksDiagnostico ? ['--tasks-diagnostico'] : [])],
    limiteSeg,
    motor
  })
  const ffprobe = buscarHerramienta('ffprobe')
  const ffmpeg = buscarHerramienta('ffmpeg')
  let evaluacion = null
  let errorEval = null
  if (existsSync(join(salida, 'prompt.json')) && existsSync(join(salida, 'actividad.jsonl')) && ffprobe) {
    try {
      evaluacion = await evaluateRun(salida, { seconds: opts.segundos ?? 15, size: opts.tamano ?? '1080x1920', audio: opts.audio ?? 'silent', ffprobe, freeOnly: true })
      writeFileSync(join(salida, 'evaluacion.json'), JSON.stringify(evaluacion, null, 2))
    } catch (e) {
      errorEval = String(e)
    }
  }
  const act = existsSync(join(salida, 'actividad.jsonl')) ? resumenActividad(readFileSync(join(salida, 'actividad.jsonl'), 'utf8')) : null
  const mp4 = evaluacion?.mp4 ? join(salida, evaluacion.mp4.archivo) : null
  let hoja = null
  if (mp4 && ffmpeg && existsSync(mp4)) {
    const h = join(salida, 'hoja-de-contacto.png')
    if (hojaDeContacto(mp4, ffmpeg, h, evaluacion?.tecnica?.segundos > 0 ? evaluacion.tecnica.segundos : opts.segundos === 'libre' ? 15 : (opts.segundos ?? 15))) hoja = 'hoja-de-contacto.png'
  }
  const clasif = clasificar({ codigo, act, evaluacion, errorEval, cierre })
  // Pared por fases: preparación (t0 → ventana), ventana supervisada y evaluación (ventana → fin). Solo advierte; no reclasifica.
  const fases = calcularFases({
    inicioEnsayoMs: t0,
    ventana: cierre?.inicioISO ? { inicioMs: Date.parse(cierre.inicioISO), finMs: Date.parse(cierre.finISO) } : null,
    finEnsayoMs: Date.now()
  })
  const resultado = {
    etiqueta: etiqueta ?? null,
    fecha: new Date().toISOString(),
    pedido,
    pedidoId: opts.pedidoId ?? null,
    esperado: { segundos: opts.segundos ?? 15, tamano: opts.tamano ?? '1080x1920' },
    modo,
    fidelidadModo: modo === 'tasks' ? 'diagnostico-sin-sandbox' : modo === 'code' ? 'app-con-politica-de-permisos' : 'app',
    modelo: 'opencode/' + modelo,
    modelosObservados: evaluacion?.modelosObservados ?? act?.modelos ?? [],
    duracionEnsayoSeg: Math.round((Date.now() - t0) / 100) / 10,
    costeInformadoUSD: evaluacion?.costoReportadoUSD ?? act?.coste ?? null,
    tarifaCompletaCero: evaluacion?.tarifaCompletaCero ?? null,
    turnosIA: act?.turnos ?? 0,
    llamadasHerramientas: act?.herramientas ?? {},
    errores: act?.errores ?? [],
    reintentosMotor: act?.reintentosMotor ?? 0,
    permisosResueltosPorElBanco: act?.permisos ?? null,
    vistasPrevias: evaluacion?.vistasPrevias ?? act?.vistasPrevias ?? 0,
    vistasPreviasValidas: evaluacion?.vistasPreviasValidas ?? null,
    intentosExportacion: evaluacion?.intentosRender ?? act?.exportaciones ?? 0,
    avisosSinCorregir: evaluacion?.avisosSinCorregir ?? null,
    mp4: evaluacion?.mp4 ? { ruta: evaluacion.mp4.archivo, sha256: evaluacion.mp4.sha256, bytes: evaluacion.mp4.bytes } : null,
    tecnica: evaluacion?.tecnica ?? null,
    hojaDeContacto: hoja,
    revisionVisual: mp4 ? 'PENDIENTE: ver el video y la hoja de contacto (la exportación correcta no acredita calidad)' : 'sin MP4',
    evaluador: evaluacion ? { estado: evaluacion.estado, entregaAutonoma: evaluacion.entregaAutonoma, fallosEntrega: evaluacion.fallosEntrega } : { error: errorEval },
    clasificacion: clasif.clasificacion,
    detalleClasificacion: clasif.detalle,
    codigoSalida: codigo,
    limiteSeg,
    cierre: cierre
      ? {
          causa: cierre.causa,
          duracionSeg: cierre.duracionSeg,
          suspensionSeg: cierre.suspensionSeg,
          plazoSeg: cierre.plazoSeg,
          inicioISO: cierre.inicioISO,
          finISO: cierre.finISO,
          paredSeg: cierre.paredSeg,
          congelado: cierre.congelado
        }
      : null,
    fases,
    huellaVideoAgregada: huellas.agregada,
    motor: { tag: motor.tag, zipSha256: motor.zipSha256, binarioSha256: motor.binSha256 }
  }
  writeFileSync(join(salida, 'resultado.json'), JSON.stringify(resultado, null, 2))
  console.log(JSON.stringify({ clasificacion: resultado.clasificacion, detalle: resultado.detalleClasificacion, mp4: resultado.mp4?.ruta ?? null }, null, 2))
  return resultado
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      modo: { type: 'string', default: 'chat' },
      modelo: { type: 'string', default: 'nemotron-3.5-lightning-free' },
      pedido: { type: 'string' },
      'pedido-referencia': { type: 'boolean' },
      'pedido-id': { type: 'string' },
      salida: { type: 'string' },
      'limite-seg': { type: 'string', default: '900' },
      etiqueta: { type: 'string' },
      catalogo: { type: 'string' },
      'solo-arranque': { type: 'boolean' },
      'instalar-piezas': { type: 'boolean' },
      'tasks-diagnostico': { type: 'boolean' },
      segundos: { type: 'string' },
      tamano: { type: 'string' },
      audio: { type: 'string' }
    }
  })
  const limiteSeg = Number(values['limite-seg'])
  try {
    if (values['instalar-piezas']) {
      const motor = await prepararMotor()
      const out = join(PIEZAS, '..', 'instalar-piezas')
      mkdirSync(out, { recursive: true })
      process.exitCode = (await lanzar({ args: ['--instalar-piezas', '--modo', 'chat', '--salida', out], limiteSeg: 1800, motor })).codigo
    } else if (values.catalogo || values['solo-arranque']) {
      const motor = await prepararMotor()
      const out = resolve(values.salida ?? join(tmpdir(), 'banco-arranque-' + Date.now()))
      mkdirSync(out, { recursive: true })
      const args = ['--modo', values.modo, '--salida', out, '--modelo', values.modelo, '--solo-arranque', ...(values.catalogo ? ['--catalogo', resolve(values.catalogo)] : []), ...(values['tasks-diagnostico'] ? ['--tasks-diagnostico'] : [])]
      process.exitCode = (await lanzar({ args, limiteSeg: 120, motor })).codigo
    } else {
      const elegido = values['pedido-id'] ? pedidoVariado(values['pedido-id']) : null
      const pedido = elegido ? elegido.texto : values['pedido-referencia'] ? PEDIDO_REFERENCIA : values.pedido
      if (!pedido || !values.salida) throw Error('Faltan --pedido (o --pedido-referencia o --pedido-id) y --salida')
      const r = await ejecutarEnsayo({
        modo: values.modo,
        modelo: values.modelo,
        pedido,
        salida: resolve(values.salida),
        limiteSeg,
        etiqueta: values.etiqueta,
        tasksDiagnostico: values['tasks-diagnostico'],
        pedidoId: elegido?.id,
        segundos: elegido ? elegido.segundos : values.segundos === 'libre' ? 'libre' : values.segundos ? Number(values.segundos) : undefined,
        tamano: elegido ? elegido.tamano : values.tamano,
        audio: values.audio
      })
      process.exitCode = r.clasificacion === 'automático completo' ? 0 : 2
    }
  } catch (e) {
    console.error(String(e?.message ?? e))
    process.exitCode = 1
  }
}
void statSync

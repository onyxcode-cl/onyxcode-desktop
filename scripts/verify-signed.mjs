#!/usr/bin/env node
// Verifica la distribución YA EMPAQUETADA (no empaqueta nada ni usa la red): firma, identificadores, Gatekeeper y ticket grapado.
//
//   node scripts/verify-signed.mjs --expect adhoc|self|devid [--app ruta.app] [--baseline anterior.app] [--dmg ruta.dmg] [--team ID] [--dry-run]
//
// Modos (lo que se espera de la firma):
//   adhoc : `Signature=adhoc`, sin autoridad ni equipo (build local de `npm run package`).
//   self  : mismo certificado local en la app y los auxiliares, sin Developer ID ni equipo. No cambia la confianza del sistema.
//   devid : Developer ID Application + TeamIdentifier + hardened runtime; además `spctl` del .app y del .dmg
//           («accepted, source=Notarized Developer ID») y `stapler validate` de ambos.
// En los tres: `codesign --verify --deep --strict`, Identifier del .app = APP_ID y de los helpers = HELPER_ID / DISCLAIM_ID (brand.ts).
// `--baseline` comprueba que ambas versiones cumplen los requisitos de firma de la otra y que Keybox conserva su CDHash.
// Esto no consulta permisos TCC ni sustituye la comprobación del certificado fijado en sign-release-mac.sh.
// `--dry-run` imprime los comandos que ejecutaría y no ejecuta ninguno.
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const MODES = ['adhoc', 'self', 'devid']

export function idsFromBrand(root = defaultRoot) {
  const src = readFileSync(join(root, 'src/shared/brand.ts'), 'utf8')
  const alias = /export const AUTHOR_ALIAS = '([^']*)'/.exec(src)?.[1]
  if (!alias) throw new Error('No se encontró AUTHOR_ALIAS en src/shared/brand.ts')
  const appId = `cl.${alias}.lazunox`
  return {
    appId,
    helperId: `cl.${alias}.lazunox.cu-helper`,
    keysId: `cl.${alias}.lazunox.cu-keys`,
    disclaimId: `${appId}.disclaim`,
    motorId: `${appId}.motor`,
    keyboxId: `${appId}.keybox`
  }
}

const defaultRun = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}

/** Lee la salida de `codesign -dvv`: Identifier, Authority (lista), TeamIdentifier, flags y si es ad-hoc. */
export function parseCodesignInfo(text) {
  const one = (re) => re.exec(text)?.[1]?.trim()
  const flags = /^CodeDirectory .*flags=0x[0-9a-f]+\(([^)]*)\)/m.exec(text)?.[1] ?? ''
  const team = one(/^TeamIdentifier=(.*)$/m)
  return {
    identifier: one(/^Identifier=(.*)$/m),
    authorities: [...text.matchAll(/^Authority=(.*)$/gm)].map((m) => m[1].trim()),
    team: team && team !== 'not set' ? team : undefined,
    runtime: flags.split(',').includes('runtime'),
    adhoc: /^Signature=adhoc$/m.test(text) || flags.split(',').includes('adhoc')
  }
}

const keysRel = 'Contents/Resources/computer-use/bin/cu-keys'
const keyboxRel = 'Contents/Resources/keybox/lazunox-keybox'
const motorRel = 'Contents/Resources/opencode/Lazunox Motor.app'

function helpers(app, baseline, ids, required = false) {
  const present = (rel) => required || existsSync(join(app, rel)) || (baseline && existsSync(join(baseline, rel)))
  return [
    ['Contents/Resources/computer-use/bin/cu-helper', ids.helperId],
    // cu-keys solo es opcional cuando falta en ambos paquetes (por ejemplo, sin Xcode).
    ...(present(keysRel) ? [[keysRel, ids.keysId ?? ids.helperId.replace(/cu-helper$/, 'cu-keys')]] : []),
    ['Contents/Resources/launcher/lazunox-disclaim', ids.disclaimId],
    // Para acreditar continuidad de Motor y Keybox hacen falta las dos copias.
    ...(baseline || present(motorRel) ? [[motorRel, ids.motorId ?? `${ids.appId}.motor`]] : []),
    ...(baseline || present(keyboxRel) ? [[keyboxRel, ids.keyboxId ?? `${ids.appId}.keybox`]] : [])
  ]
}

const codesign = '/usr/bin/codesign'
const text = (r) => `${r.stderr}\n${r.stdout}`
const displayArgs = (extended) => (extended ? ['-dvvv', '-r-'] : ['-dvv'])

function signature(run, path, extended) {
  const r = run(codesign, [...displayArgs(extended), path])
  const raw = r.code === 0 ? text(r) : ''
  return {
    path,
    ...parseCodesignInfo(raw),
    // Una firma ad hoc puede llevar «# designated =>» y varios cdhash unidos por «or».
    requirement: /^(?:#[ \t]*)?designated =>[ \t]*(.+)$/m.exec(raw)?.[1].trim(),
    cdhash: /^CDHash=([0-9a-f]{40,64})$/im.exec(raw)?.[1].toLowerCase()
  }
}

function satisfies(run, target, requirement) {
  return Boolean(requirement) && run(codesign, ['--verify', '--strict', `-R=${requirement}`, target.path]).code === 0
}

// Un certificado local sin confianza puede no mostrar Authority. Comprobar el certificado de la firma real (incluso si
// el requisito declarado fuera demasiado amplio) sin instalarlo y sin aceptar el nombre de la autoridad como prueba.
function sameLocalSigner(run, target, leaf) {
  return (
    Boolean(leaf) &&
    !target.adhoc &&
    !target.team &&
    !target.authorities[0]?.startsWith('Developer ID Application:') &&
    satisfies(run, target, `certificate leaf = H"${leaf}"`)
  )
}

/** Ejecuta las comprobaciones y devuelve [{name, ok, detail}] (ok === null: omitida). */
export function verifySigned({ app, baseline, dmg, expect, team, ids, pinnedLeaf, run = defaultRun }) {
  if (!MODES.includes(expect)) throw new Error(`--expect debe ser uno de ${MODES.join(', ')}`)
  if (pinnedLeaf !== undefined && (expect !== 'self' || !/^[a-f0-9]{40}$/.test(pinnedLeaf)))
    throw new Error('Huella del certificado local no válida para esta modalidad.')
  const out = []
  const add = (name, ok, detail = '') => out.push({ name, ok, detail })
  for (const path of baseline ? [app, baseline] : [app]) {
    const v = run(codesign, ['--verify', '--deep', '--strict', '--verbose=2', path])
    add(`codesign --verify --deep --strict${path === app ? '' : ' (anterior)'}`, v.code === 0, v.code === 0 ? '' : text(v).trim())
  }
  const extended = Boolean(baseline) || expect === 'self'
  const info = signature(run, app, extended)
  // Distribución: la raíz de confianza procede del instalador, nunca de la candidata.
  const declared = /\bcertificate leaf\s*=\s*H"([0-9a-fA-F]{40})"/.exec(info.requirement ?? '')?.[1]
  const leaf = pinnedLeaf ?? declared
  add(`Identifier del .app = ${ids.appId}`, info.identifier === ids.appId, `es «${info.identifier}»`)
  const devAuthority = info.authorities[0]?.startsWith('Developer ID Application:') ?? false
  if (expect === 'adhoc') {
    add('firma ad-hoc', info.adhoc && info.authorities.length === 0, info.adhoc ? '' : 'no es ad-hoc')
  } else if (expect === 'self') {
    add(
      'certificado local de Lazunox (sin Developer ID ni equipo)',
      sameLocalSigner(run, info, leaf),
      `autoridad: ${info.authorities[0] ?? 'ninguna'}, equipo: ${info.team ?? 'ninguno'}`
    )
  } else {
    add('Authority = Developer ID Application', devAuthority, `autoridad: ${info.authorities[0] ?? 'ninguna'}`)
    add(
      'TeamIdentifier presente' + (team ? ` = ${team}` : ''),
      Boolean(info.team) && (!team || info.team === team),
      `equipo: ${info.team ?? 'ninguno'}`
    )
    add('hardened runtime (flags: runtime)', info.runtime, info.runtime ? '' : 'falta runtime')
  }

  for (const [rel, id] of [['', ids.appId], ...helpers(app, baseline, ids, Boolean(pinnedLeaf))]) {
    const label = rel.split('/').pop() || 'Lazunox.app'
    const current = rel ? signature(run, join(app, rel), extended) : info
    if (pinnedLeaf) {
      // La identidad que guardará macOS también debe ser estable en la siguiente versión.
      const expected = `identifier "${id}" and certificate leaf = H"${pinnedLeaf}"`
      add(`${label} conserva el requisito de firma histórico`, current.requirement?.toLowerCase() === expected.toLowerCase())
    }
    if (rel) {
      add(`Identifier de ${label} = ${id}`, current.identifier === id, `es «${current.identifier}»`)
      if (expect === 'devid') add(`${label} con hardened runtime`, current.runtime, current.runtime ? '' : 'falta runtime')
      if (expect === 'self') add(`${label} firmado por el mismo certificado local`, sameLocalSigner(run, current, leaf))
    }
    if (!baseline) continue
    const prior = signature(run, join(baseline, rel), true)
    add(`Identifier anterior de ${label} = ${id}`, prior.identifier === id, `es «${prior.identifier}»`)
    if (expect === 'self') add(`${label} anterior firmado por el mismo certificado local`, sameLocalSigner(run, prior, leaf))
    // Comparar el texto no basta: un requisito puede admitir varios certificados o arquitecturas.
    add(`${label} cumple el requisito de la versión anterior`, satisfies(run, current, prior.requirement))
    add(`${label} anterior cumple el requisito de la versión nueva`, satisfies(run, prior, current.requirement))
    if (rel === keyboxRel)
      add('CDHash de Keybox sin cambios', Boolean(prior.cdhash) && prior.cdhash === current.cdhash, 'El Llavero podría volver a preguntar.')
  }

  if (expect === 'devid') {
    const sp = run('/usr/sbin/spctl', ['-a', '-vvv', '-t', 'exec', app])
    add(
      'spctl del .app: accepted, Notarized Developer ID',
      sp.code === 0 && /source=Notarized Developer ID/.test(text(sp)),
      text(sp).trim()
    )
    const st = run('/usr/bin/xcrun', ['stapler', 'validate', app])
    add('stapler validate del .app', st.code === 0, text(st).trim())
    if (dmg) {
      const sd = run('/usr/sbin/spctl', ['-a', '-vvv', '-t', 'open', '--context', 'context:primary-signature', dmg])
      add(
        'spctl del .dmg: accepted, Notarized Developer ID',
        sd.code === 0 && /source=Notarized Developer ID/.test(text(sd)),
        text(sd).trim()
      )
      const sv = run('/usr/bin/xcrun', ['stapler', 'validate', dmg])
      add('stapler validate del .dmg', sv.code === 0, text(sv).trim())
    } else add('spctl y stapler del .dmg', false, 'no se indicó --dmg ni hay un .dmg en dist/')
  } else {
    add('spctl y stapler', null, `omitidos con --expect ${expect} (solo aplican a Developer ID notarizado)`)
  }
  return out
}

function arg(argv, name) {
  const i = argv.indexOf(name)
  return i >= 0 ? argv[i + 1] : undefined
}

/** Imprime los comandos sin ejecutar nada (--dry-run). */
export function plannedCommands({ app, baseline, dmg, expect }) {
  const cmds = [['codesign', '--verify', '--deep', '--strict', '--verbose=2', app]]
  if (baseline) cmds.push(['codesign', '--verify', '--deep', '--strict', '--verbose=2', baseline])
  for (const rel of ['', ...helpers(app, baseline, idsFromBrand()).map(([path]) => path)]) {
    const current = join(app, rel)
    cmds.push(['codesign', ...displayArgs(Boolean(baseline) || expect === 'self'), current])
    if (expect === 'self') cmds.push(['codesign', '--verify', '--strict', '-R=<certificado local>', current])
    if (!baseline) continue
    const prior = join(baseline, rel)
    cmds.push(['codesign', ...displayArgs(true), prior])
    if (expect === 'self') cmds.push(['codesign', '--verify', '--strict', '-R=<certificado local>', prior])
    cmds.push(['codesign', '--verify', '--strict', '-R=<requisito anterior>', current])
    cmds.push(['codesign', '--verify', '--strict', '-R=<requisito nuevo>', prior])
  }
  if (expect === 'devid') {
    cmds.push(['spctl', '-a', '-vvv', '-t', 'exec', app], ['xcrun', 'stapler', 'validate', app])
    if (dmg)
      cmds.push(['spctl', '-a', '-vvv', '-t', 'open', '--context', 'context:primary-signature', dmg], ['xcrun', 'stapler', 'validate', dmg])
  }
  return cmds.map((c) => c.join(' '))
}

export function main(argv = process.argv.slice(2), { run = defaultRun, root = defaultRoot, log = console.log, err = console.error } = {}) {
  const expect = arg(argv, '--expect')
  const previous = arg(argv, '--baseline')
  if (!MODES.includes(expect) || (argv.includes('--baseline') && (!previous || previous.startsWith('--')))) {
    err(
      'Uso: node scripts/verify-signed.mjs --expect adhoc|self|devid [--app ruta.app] [--baseline anterior.app] [--dmg ruta.dmg] [--team ID] [--dry-run]'
    )
    return 2
  }
  const app = resolve(arg(argv, '--app') ?? join(root, 'dist/mac-arm64/Lazunox.app'))
  const baseline = previous && resolve(previous)
  let dmg = arg(argv, '--dmg')
  if (!dmg && existsSync(join(root, 'dist'))) {
    const f = readdirSync(join(root, 'dist')).filter((n) => n.endsWith('.dmg'))
    if (f.length === 1) dmg = join(root, 'dist', f[0])
  }
  if (dmg) dmg = resolve(dmg)
  if (argv.includes('--dry-run')) {
    log(`verify-signed (simulación, no ejecuta nada) — esperado: ${expect}`)
    for (const c of plannedCommands({ app, baseline, dmg, expect })) log(`  ${c}`)
    return 0
  }
  if (!existsSync(app)) {
    err(`verify:signed FALLÓ: no existe ${app} (ejecuta antes \`npm run package\`).`)
    return 1
  }
  if (baseline && !existsSync(baseline)) {
    err(`verify:signed FALLÓ: no existe la versión anterior ${baseline}.`)
    return 1
  }
  const results = verifySigned({
    app,
    baseline,
    dmg,
    expect,
    team: arg(argv, '--team') ?? process.env.APPLE_TEAM_ID,
    ids: idsFromBrand(root),
    run
  })
  for (const r of results)
    log(
      `  ${r.ok === null ? 'omitida' : r.ok ? 'OK     ' : 'FALLA  '} ${r.name}${r.ok === false && r.detail ? `\n           ${r.detail.split('\n').join('\n           ')}` : ''}`
    )
  const failed = results.filter((r) => r.ok === false)
  if (failed.length) {
    err(`verify:signed FALLÓ (${failed.length} de ${results.length})`)
    return 1
  }
  log(`verify:signed OK (--expect ${expect})`)
  return 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main())

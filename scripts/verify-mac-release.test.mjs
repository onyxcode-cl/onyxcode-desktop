// Controles sin red, llaveros, firmas, apps reales ni montajes.
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { appContentHash, checkMacStage, installerIdentity, inspectDmg, needsMacIdentity } from './verify-mac-release.mjs'
import { verifyUpdate } from './verify-update.mjs'
import { publishGithub } from './publish-github.mjs'
import { signUpdate } from './sign-update.mjs'
import { publish } from './publish-update.mjs'
import { buildManifest, readBrand, sha256File } from './update-lib.mjs'
import { fileURLToPath } from 'node:url'

const version = '2.0.0'
const tag = 'v' + version
const zipName = 'Lazunox-2.0.0-arm64.zip'
const dmgName = 'lazunox-2.0.0-arm64.dmg'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'lazunox-mac-prueba-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('la política de distribución de Mac exige el pin histórico desde 2.x y no lo deriva de la candidata', () => {
  for (const version of ['2.0.0', '2.0.0-rc.4', '10.0.0', undefined, '']) assert.equal(needsMacIdentity(version), true)
  for (const version of ['0.4.0', '1.9.2']) assert.equal(needsMacIdentity(version), false)
  const expected = '8446c25f2c710d66701c262f048390d8f6edba31'
  assert.equal(installerIdentity(), expected)
  const line = 'PINNED_CERT_SHA1="' + expected + '"'
  for (const source of ['', line.slice(0, -2) + '"', line + '\n' + line, line + '\n export PINNED_CERT_SHA1=""'])
    assert.throws(() => installerIdentity(source), /PINNED_CERT_SHA1/)
})

test('staging rechaza DMG faltante, extra, alterado e índices ambiguos o con huella de ZIP diferente', async (t) => {
  const dir = fixture(t)
  const dmg = join(dir, dmgName)
  const zip = join(dir, zipName)
  const sums = join(dir, 'SHA256SUMS')
  for (const n of ['update.json', 'update.json.sig', zipName]) writeFileSync(join(dir, n), 'dato')
  const zipHash = await sha256File(zip)
  const check = () => checkMacStage(dir, version, zipHash)
  await assert.rejects(check(), /exactamente/)
  writeFileSync(dmg, 'DMG')
  const hash = await sha256File(dmg)
  const index = hash + '  ' + dmgName + '\n' + zipHash + '  ' + zipName + '\n'
  writeFileSync(sums, index)
  assert.deepEqual(await check(), { dmg, hash })
  writeFileSync(sums, index + index)
  await assert.rejects(check(), /entrada/)
  writeFileSync(sums, index.replace(zipHash, hash))
  await assert.rejects(check(), /difiere/)
  writeFileSync(sums, index)
  writeFileSync(dmg, 'otr')
  await assert.rejects(check(), /difiere/)
  writeFileSync(join(dir, 'otro-arm64.dmg'), 'DMG')
  await assert.rejects(check(), /exactamente/)
})

test('la comparación entre los dos canales distingue bytes, permisos, destino de enlaces y nombres', (t) => {
  const dir = fixture(t)
  const file = join(dir, 'dato')
  writeFileSync(file, 'abc')
  const before = appContentHash(dir)
  writeFileSync(file, 'xbc')
  assert.notEqual(appContentHash(dir), before)
  writeFileSync(file, 'abc')
  assert.equal(appContentHash(dir), before)
  if (process.platform !== 'win32') {
    chmodSync(file, 0o755)
    assert.notEqual(appContentHash(dir), before)
    const link = join(dir, 'enlace')
    symlinkSync('dato', link)
    const after = appContentHash(dir)
    rmSync(link)
    symlinkSync('./dato', link)
    assert.notEqual(appContentHash(dir), after)
  }
  const original = appContentHash(dir)
  mkdirSync(join(dir, 'extra'))
  assert.notEqual(appContentHash(dir), original)
})

test('el montaje aislado siempre desmonta al fallar la identidad y nunca fuerza el desmontaje', (t) => {
  const dmg = join(fixture(t), dmgName)
  writeFileSync(dmg, 'dato')
  const calls = []
  const runner = (cmd, args) => {
    assert.equal(cmd, '/usr/bin/hdiutil')
    calls.push(args)
    return { status: 0 }
  }
  assert.throws(
    () =>
      inspectDmg(
        dmg,
        () => {
          throw new Error('identidad')
        },
        runner
      ),
    /identidad/
  )
  assert.deepEqual(calls[0].slice(0, 5), ['attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint'])
  assert.deepEqual(calls[1], ['detach', calls[0][5]])
  assert.ok(!existsSync(calls[0][5]))
})

test('una carpeta incompleta de Mac nunca ofrece el comando manual de publicación', (t) => {
  const base = fixture(t)
  const dmg = join(base, dmgName)
  writeFileSync(dmg, 'no es una imagen')
  assert.throws(() => publishGithub({ tag, outDir: join(base, 'out'), files: [dmg] }), /falta .*update\.json/)
})

test('el staging requiere etiqueta y no se puede aplicar por error a Windows', async () => {
  await assert.rejects(verifyUpdate({ stagedMac: true }), /plataforma/)
  await assert.rejects(verifyUpdate({ stagedMac: true, tag, platform: 'win32-x64' }), /plataforma/)
})

test('las dos rutas de firma 2.x rechazan entradas inválidas antes de pedir la clave', async (t) => {
  const dir = fixture(t)
  const root = join(dir, 'repo')
  mkdirSync(join(root, 'src/shared'), { recursive: true })
  const { publicKey, keyId, appId } = readBrand(fileURLToPath(new URL('..', import.meta.url)))
  writeFileSync(
    join(root, 'src/shared/brand.ts'),
    "export const AUTHOR_ALIAS = 'bentec'\nexport const UPDATE_PUBLIC_KEY = '" +
      publicKey +
      "'\nexport const UPDATE_KEY_ID = '" +
      keyId +
      "'\n"
  )
  writeFileSync(join(root, 'package.json'), JSON.stringify({ version }))
  const zip = join(dir, zipName)
  writeFileSync(zip, 'dato')
  await assert.rejects(publish({ root, outDir: dir, appPath: zip }), /app real/)
  const sha256 = await sha256File(zip)
  const manifest = buildManifest({ appId, keyId, version, tag, zipName, size: 4, sha256, publishedAt: '2026-12-01T00:00:00.000Z' })
  writeFileSync(join(dir, 'update.json'), JSON.stringify(manifest))
  await assert.rejects(signUpdate({ dir, root }), /listar el ZIP/)
  assert.ok(!existsSync(join(dir, 'update.json.sig')))
})

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { files, releaseSha256, unpackLinux, unpackZip, verifyMotor } from './fork-motor/verificar-motor.mjs'

const src = fileURLToPath(new URL('./fork-motor/', import.meta.url))
const tag = 'v1.19.0-lazunox.42'
const targets = Object.keys(files)
const posix = { skip: process.platform === 'win32', timeout: 30000 }

// Solo la copia privada del script recibe dobles. Cualquier orden distinta falla antes de abrir un proceso.
const doubles = String.raw`
def simular_vps(argv, **kw):
    assert argv[0]=='/usr/bin/ssh' and 'BatchMode=yes' in argv and 'StrictHostKeyChecking=yes' in argv
    assert argv[-2]=='motor-prueba'
    path='/opt/lzx-fork/lote-ABCDEFGHIJKL/'
    assert path in argv[-1]
    if 'DONE-TARGETS' in argv[-1]:
        assert argv[-1].endswith('cat '+path+'DONE-TARGETS')
        return (Path(os.environ['DOBLES'])/'recibo').read_text()
    t=next(t for t in PLATAFORMAS if path+f'out-{t}-1' in argv[-1])
    assert 'cmp -s' in argv[-1]
    name=f'out-{t}-2'
    return huella(Path(os.environ['DOBLES'])/name)+'  '+path+name+'\n'

def simular(argv, **kw):
    assert kw['check'] and kw['timeout']>0
    if argv[0]=='/usr/bin/scp':
        assert argv[-2].startswith('motor-prueba:/opt/lzx-fork/lote-ABCDEFGHIJKL/out-')
        name=argv[-2].split('/')[-1]
        shutil.copyfile(Path(os.environ['DOBLES'])/name,argv[-1])
        if os.getenv('FALLO')=='copia':
            with argv[-1].open('ab') as f: f.write(b'!')
        return
    assert argv[0]=='/usr/bin/codesign' and argv[-1].parent.name=='darwin-arm64'
    assert argv[1:-1] in [['--force','--sign','-'],['--verify','--strict']]
    with (Path.home()/'pasos').open('a') as f: print(*argv[1:-1],file=f)
    if os.getenv('FALLO')==argv[1]: raise OSError('firma simulada fallida')

subprocess.check_output=simular_vps
subprocess.run=simular
`

function binario(target) {
  // El segundo bloque de cotejo queda incompleto en ambos formatos.
  const b = Buffer.alloc(target === 'darwin-arm64' ? 400 : 1024 * 1024 + 11)
  b[b.length - 1] = 1
  if (target === 'darwin-arm64') {
    b.writeUInt32LE(0xfeedfacf)
    b.writeUInt32LE(0x0100000c, 4)
    b.writeUInt32LE(2, 12)
  } else if (target === 'win32-x64') {
    b.write('MZ')
    b.writeUInt32LE(128, 60)
    b.write('PE\0\0\x64\x86', 128, 'latin1')
    b.writeUInt16LE(0x20b, 152)
  } else {
    b.write('\x7fELF\x02\x01', 0, 'latin1')
    b.writeUInt16LE(62, 18)
  }
  return b
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'armar motor-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const scripts = join(dir, 'scripts/fork-motor')
  const resources = join(dir, 'resources/opencode-bin')
  const entrada = join(dir, 'motores')
  for (const p of [scripts, resources, entrada]) mkdirSync(p, { recursive: true })
  const shell = join(scripts, 'armar-release.sh')
  copyFileSync(join(src, 'armar-release.sh'), shell)
  const helper = 'armar_release.py'
  const original = readFileSync(join(src, helper), 'utf8')
  const marker = "if __name__ == '__main__':"
  assert.equal(original.split(marker).length, 2)
  writeFileSync(join(scripts, helper), original.replace(marker, doubles + '\n' + marker))
  const pinPath = join(resources, 'pin.json')
  writeFileSync(pinPath, JSON.stringify({ version: '1.19.0', assets: {} }))
  const input = (target, n) => join(entrada, 'out-' + target + '-' + n)
  for (const target of targets) for (const n of [1, 2]) writeFileSync(input(target, n), binario(target))
  const recibo = join(entrada, 'recibo')
  const lote = 'lote-ABCDEFGHIJKL'
  const revision = 'a'.repeat(40)
  const texto =
    [
      'LZX1 ' + lote + ' ' + revision,
      'b'.repeat(64) + '  bun.lock',
      'c'.repeat(64) + '  models.json',
      ...targets.flatMap((platform) =>
        [1, 2].map((n) => createHash('sha256').update(binario(platform)).digest('hex') + '  out-' + platform + '-' + n)
      )
    ].join('\n') + '\n'
  writeFileSync(recibo, texto)
  function run(out, { vps = false, tz = 'UTC', etiqueta = tag, fallo = '', origen = entrada, config = {} } = {}) {
    const env = { PATH: '/usr/bin:/bin', HOME: dir, TZ: tz, DOBLES: entrada, FALLO: fallo }
    if (!vps) env.LOCAL_BIN_DIR = origen
    else Object.assign(env, { MOTOR_LOTE: lote, MOTOR_COMMIT: revision, MOTOR_SSH: 'motor-prueba' })
    Object.assign(env, config)
    return spawnSync('/bin/bash', [shell, etiqueta, out], { cwd: dir, env, encoding: 'utf8', timeout: 10000 })
  }
  const salida = join(dir, 'ensayo local')
  const pasos = join(dir, 'pasos')
  const reject = (reason, opts) => {
    const r = run(salida, opts)
    assert.equal(r.status, 1, r.stderr)
    assert.match(r.stderr, reason)
    assert.ok(!existsSync(salida))
    assert.ok(!readdirSync(dir).some((p) => p.startsWith('.armando-') || p.startsWith('.motores-')))
  }
  return { dir, run, input, pinPath, pasos, salida, reject, recibo, texto, lote, revision }
}

test('el mismo motor entrega los mismos seis archivos sin depender de origen, zona, fechas o permisos', posix, async (t) => {
  const { dir, run, input, pinPath, pasos, salida } = fixture(t)
  const local = run(salida)
  assert.equal(local.status, 0, local.stderr)
  assert.equal(readFileSync(pasos, 'utf8'), '--force --sign -\n--verify --strict\n')
  const alias = 'lazunox-motor-linux-x64.tar.gz'
  const names = [...Object.values(files), alias, 'SHA256SUMS', 'release.json'].sort()
  assert.deepEqual(readdirSync(salida).sort(), names)
  for (const platform of targets)
    for (const n of [1, 2]) {
      const path = input(platform, n)
      assert.deepEqual(readFileSync(path), binario(platform))
      chmodSync(path, 0o600)
      utimesSync(path, 1520000000, 1520000000)
    }
  const second = join(dir, 'ensayo vps')
  const remote = run(second, { vps: true, tz: 'Pacific/Auckland' })
  assert.equal(remote.status, 0, remote.stderr)
  for (const name of names) assert.deepEqual(readFileSync(join(salida, name)), readFileSync(join(second, name)))
  const sha256 = createHash('sha256')
    .update(readFileSync(join(salida, 'release.json')))
    .digest('hex')
  const pin = await verifyMotor({ tag, dir: salida, sha256, pinPath })
  assert.equal(releaseSha256(pin), sha256)
  for (const target of targets) {
    const path = join(salida, files[target])
    const archive = readFileSync(path)
    if (target === 'linux-x64') {
      assert.deepEqual(unpackLinux(path), binario(target))
      assert.deepEqual(archive, readFileSync(join(salida, alias)))
      assert.equal(archive.readUInt32LE(4), 0)
      const tar = gunzipSync(archive)
      for (const [at, expected] of [
        [100, 0o755],
        [108, 0],
        [116, 0],
        [136, 0]
      ])
        assert.equal(parseInt(tar.toString('ascii', at, at + 8), 8), expected)
      assert.equal(tar.toString('ascii', 257, 262), 'ustar')
    } else {
      assert.deepEqual(unpackZip(archive, target === 'win32-x64' ? 'opencode.exe' : 'opencode'), binario(target))
      assert.equal(archive.readUInt16LE(10), 0)
      assert.equal(archive.readUInt16LE(12), 33)
      assert.equal(archive.readUInt16LE(28), 0)
      const cd = archive.readUInt32LE(archive.length - 6)
      assert.equal(archive[cd + 5], 3)
      assert.equal(archive.readUInt16LE(cd + 40), 0o100755)
    }
  }
})

test('se rechazan etiquetas falsas o ambiguas antes de copiar o firmar', posix, (t) => {
  const { reject, pasos } = fixture(t)
  for (const etiqueta of [
    'v1.20.0-lazunox.42',
    'v1.19.0-lazunox.042',
    'v1.19.0-lazunox.42/otro',
    'v1.19.0-lazunox.42\n',
    'v1.19.0-lazunox.42-rc'
  ])
    reject(/etiqueta debe ser/, { etiqueta })
  assert.ok(!existsSync(pasos))
})

test('no se reutiliza ni reemplaza una salida anterior, vínculo o directorio vacío', posix, (t) => {
  const { run, pasos, salida } = fixture(t)
  mkdirSync(salida)
  assert.match(run(salida).stderr, /ya existe/)
  const data = join(salida, 'previo')
  writeFileSync(data, 'conservar')
  assert.match(run(salida).stderr, /ya existe/)
  assert.equal(readFileSync(data, 'utf8'), 'conservar')
  const link = salida + '-link'
  symlinkSync(salida + '-ausente', link)
  assert.match(run(link).stderr, /ya existe/)
  assert.ok(!existsSync(pasos))
})

test('exige dos compilaciones independientes, completas e idénticas antes de firmar', posix, (t) => {
  const { input, pasos, reject } = fixture(t)
  reject(/LOCAL_BIN_DIR vacío/, { origen: '' })
  for (const target of targets) {
    const a = input(target, 1),
      b = input(target, 2)
    appendFileSync(b, 'otra')
    reject(/NO son idénticas/)
    rmSync(b)
    symlinkSync(a, b)
    reject(/binario normal/)
    rmSync(b)
    linkSync(a, b)
    reject(/independientes/)
    rmSync(b)
    writeFileSync(b, binario(target))
  }
  reject(/NO son idénticas/, { vps: true, fallo: 'copia' })
  assert.ok(!existsSync(pasos))
})

test('comprueba tipo y arquitectura, rechaza rutas personales UTF-8 y UTF-16 y aborta si falla la firma', posix, (t) => {
  const { dir, input, reject, pasos } = fixture(t)
  for (const target of targets) {
    const value = binario(target)
    for (const n of [1, 2]) writeFileSync(input(target, n), Buffer.alloc(400))
    reject(/arquitectura/)
    for (const enc of ['utf8', 'utf16le']) {
      for (const n of [1, 2]) writeFileSync(input(target, n), Buffer.concat([value, Buffer.from(dir, enc)]))
      reject(/rutas personales/)
    }
    for (const n of [1, 2]) writeFileSync(input(target, n), value)
  }
  assert.ok(!existsSync(pasos))
  for (const fallo of ['--force', '--verify']) reject(/firma simulada fallida/, { fallo })
})

test('la descarga exige un lote completo de la revisión pedida antes de firmar', posix, (t) => {
  const { recibo, texto, lote, revision, input, pasos, reject } = fixture(t)
  for (const [key, value] of [
    ['MOTOR_COMMIT', ''],
    ['MOTOR_LOTE', ''],
    ['MOTOR_LOTE', '../anterior'],
    ['MOTOR_SSH', '']
  ])
    reject(new RegExp(key), { vps: true, config: { [key]: value } })
  for (const otro of [texto.replace(lote, 'lote-XXXXXXXXXXXX'), texto.replace(revision, 'f'.repeat(40))]) {
    writeFileSync(recibo, otro)
    reject(/lote o la revisión/, { vps: true })
  }
  writeFileSync(recibo, texto.trimEnd().split('\n').slice(0, -1).join('\n'))
  reject(/Falta un par/, { vps: true })
  writeFileSync(recibo, texto + texto.trimEnd().split('\n').at(-1))
  reject(/Recibo de compilación/, { vps: true })
  writeFileSync(recibo, texto)
  for (const n of [1, 2]) appendFileSync(input('linux-x64', n), 'otro lote')
  reject(/no pertenece al lote/, { vps: true })
  assert.ok(!existsSync(pasos))
})

test('un lote recibido en disco conserva los mismos controles que por SSH', posix, (t) => {
  const { dir, run, lote, revision, texto, input, pasos, salida, reject } = fixture(t)
  const origen = join(dir, lote)
  mkdirSync(origen)
  for (const platform of targets) for (const n of [1, 2]) copyFileSync(input(platform, n), join(origen, 'out-' + platform + '-' + n))
  reject(/MOTOR_LOTE/, { origen })
  const config = { MOTOR_LOTE: lote, MOTOR_COMMIT: revision }
  reject(/recibo válido/, { origen, config })
  writeFileSync(join(origen, 'DONE-TARGETS'), texto)
  reject(/lote o la revisión/, { origen, config: { ...config, MOTOR_COMMIT: 'd'.repeat(40) } })
  assert.ok(!existsSync(pasos))
  const r = run(salida, { origen, config })
  assert.equal(r.status, 0, r.stderr)
})

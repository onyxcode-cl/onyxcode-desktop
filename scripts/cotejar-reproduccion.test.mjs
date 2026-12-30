import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const src = fileURLToPath(new URL('./fork-motor/', import.meta.url))
const posix = { skip: process.platform === 'win32', timeout: 30_000 }

// Repositorio desechable de un blob. Solo se generan cabeceras. No se ejecuta ni firma ningún binario.
const fixture = String.raw`
from pathlib import Path
import hashlib, json, runpy, subprocess, sys, zipfile
src, fallo = sys.argv[1:]
armar = runpy.run_path(str(Path(src) / 'armar_release.py'))
def sha(b): return hashlib.sha256(b).hexdigest()
def git(*args, data=b''):
    return subprocess.check_output(['git', '--git-dir=repo', *args], input=data).decode().strip()

lock = b'contenido de ensayo\n'
git('init', '-q', '--bare', '--template=')
blob = git('hash-object', '-w', '--stdin', data=lock)
tree = git('mktree', data=f'100644 blob {blob}\tbun.lock\n'.encode())
commit = git('commit-tree', tree, '-m', 'ensayo')
git('update-ref', 'HEAD', commit)
fuentes = sha(json.dumps({'bun.lock': sha(lock)}, sort_keys=True).encode())
insumos = {'bun.lock': sha(lock), 'bun': sha(b'bun'), 'catalogo': sha(b'modelos')}
tag, lote = 'v1.19.0-lazunox.' + ('41' if fallo == 'viejo' else '42'), Path('lote')
pares, salidas = {}, {}
for plataforma, (nombre, _) in armar['PLATAFORMAS'].items():
    datos = bytearray(256)
    if plataforma == 'darwin-arm64':
        datos[:8], datos[12] = bytes.fromhex('cffaedfe0c000001'), 2
    elif plataforma == 'win32-x64':
        datos[:2], datos[60], datos[128:134], datos[152:154] = b'MZ', 128, b'PE\0\0\x64\x86', b'\x0b\x02'
    else:
        datos[:6], datos[18] = b'\x7fELF\x02\x01', 62
    p = Path('bin') / plataforma / nombre
    p.parent.mkdir(parents=True)
    p.write_bytes(datos)
    pares[plataforma] = [sha(datos)] * 2
    for i in (1, 2): salidas[f'out-{plataforma}-{i}'] = bytes(datos)
armar['empaquetar'](tag, Path('bin'), lote)
paquetes = {p.name: sha(p.read_bytes()) for p in lote.iterdir()}
for i in (1, 2):
    carpeta = Path(f'r{i}')
    carpeta.mkdir()
    nombre = 'lote-ABCDEFGHIJKL' if i == 1 or fallo == 'repetir' else 'lote-MNOPQRSTUVWX'
    recibo = [f'LZX1 {nombre} {commit}', sha(lock)+'  bun.lock', insumos['catalogo']+'  models.json']
    recibo += [sha(b)+'  '+n for n,b in salidas.items()]
    if fallo == 'recibo' and i == 1: recibo[-1] = recibo[-2]
    (carpeta / 'DONE-TARGETS').write_text('\n'.join(recibo)+'\n')
    obj = dict(commit=commit, arbol=tree, fuentes=fuentes, inventario=1, insumos=insumos,
               constructor=sha((Path(src)/'build-targets-vps.sh').read_bytes()), adaptacion=sha(b'adaptacion'), temporalRetirado=True,
               lote=nombre, pares=pares, paquetes=paquetes)
    if fallo == 'fuentes': obj['fuentes'] = sha(b'otro origen')
    if fallo == 'constructor': obj['constructor'] = sha(b'otro constructor')
    if fallo == 'insumo' and i == 2: obj['insumos']['bun'] = sha(b'otro compilador')
    texto = json.dumps(obj)
    if fallo == 'clave' and i == 2: texto = '{"inventario": 1, ' + texto[1:]
    (carpeta / 'resultado.json').write_text(texto)
with zipfile.ZipFile('r2/pares.zip', 'x') as z:
    for n,b in salidas.items():
        if fallo == 'par' and n == 'out-linux-x64-2': b = b[:-1]+b'!'
        info = zipfile.ZipInfo(n)
        info.external_attr = (0o120777 if fallo == 'zip' and n == 'out-win32-x64-1' else 0o100700) << 16
        z.writestr(info, b)
if fallo == 'alias': (lote / armar['ALIAS_LINUX']).write_bytes(b'otro paquete')
if fallo == 'enlace':
    p = lote / armar['ALIAS_LINUX']
    p.unlink()
    p.symlink_to('opencode-linux-x64.tar.gz')
print(json.dumps(dict(tag=tag, commit=commit, releaseSha256=paquetes['release.json'])))
`

function cotejar(t, fallo = '') {
  const cwd = mkdtempSync(join(realpathSync(tmpdir()), 'cotejo motor-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const env = {
    PATH: dirname(process.execPath) + ':/usr/bin:/bin',
    HOME: cwd,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Prueba',
    GIT_AUTHOR_EMAIL: 'prueba@example.invalid',
    GIT_COMMITTER_NAME: 'Prueba',
    GIT_COMMITTER_EMAIL: 'prueba@example.invalid'
  }
  const python = (...args) => spawnSync('/usr/bin/python3', ['-IBS', ...args], { cwd, env, timeout: 12000, encoding: 'utf8' })
  const prep = python('-c', fixture, src, fallo)
  assert.equal(prep.status, 0, prep.stderr)
  const propuesta = JSON.parse(prep.stdout)
  const ruta = join(src, 'cotejar_reproduccion.py')
  const sha = fallo === 'huella' ? 'a'.repeat(64) : propuesta.releaseSha256
  const resultado = python(
    ruta,
    '--repo',
    'repo',
    '--commit',
    propuesta.commit,
    '--sha256',
    sha,
    '--lote',
    'lote',
    '--primera',
    'r1',
    '--segunda',
    'r2'
  )
  return { propuesta, resultado }
}

test('dos rondas reproducibles producen una propuesta sin habilitar distribución', posix, (t) => {
  const controles = [join(src, 'motor-aprobado.json'), join(src, '../../resources/opencode-bin/pin.json')]
  const estado = () => controles.map((p) => readFileSync(p, 'utf8'))
  const antes = estado()
  const { resultado, propuesta } = cotejar(t)
  assert.equal(resultado.status, 0, resultado.stderr)
  const recibo = JSON.parse(resultado.stdout)
  assert.deepEqual(recibo.propuesta, propuesta)
  assert.equal(recibo.metodo, 'reproduccion-local-v1')
  assert.equal(recibo.salidasCotejadas, 6)
  assert.equal(recibo.informes.length, 2)
  assert.equal(recibo.recibos.length, 2)
  assert.match(recibo.paresZip, /^[a-f0-9]{64}$/)
  assert.equal(recibo.revisionHumana, false)
  assert.equal(recibo.publicacionAutorizada, false)
  assert.deepEqual(estado(), antes)
})

for (const [fallo, motivo] of Object.entries({
  viejo: 'las dos rondas coinciden pero el motor es anterior al mínimo',
  constructor: 'ambos informes indican otro constructor',
  repetir: 'las rondas proceden del mismo lote',
  recibo: 'una entrada repetida suplanta un ejecutable en el primer recibo',
  clave: 'se repite una clave JSON aunque conserve el mismo valor',
  fuentes: 'ambas rondas atribuyen otro inventario al mismo commit',
  insumo: 'el compilador cambia entre rondas',
  par: 'el ZIP es válido pero difiere un byte de la segunda salida de Linux',
  zip: 'un ejecutable del ZIP es un enlace simbólico',
  enlace: 'el alias de Linux enlaza al original aunque sus bytes coincidan',
  alias: 'la copia alternativa del motor Linux está dañada',
  huella: 'la huella esperada no corresponde al manifiesto'
})) {
  test('rechaza el cotejo si ' + motivo, posix, (t) => {
    const { resultado } = cotejar(t, fallo)
    assert.equal(resultado.status, 1, resultado.stderr)
    assert.equal(resultado.stdout.trim(), '')
    assert.match(resultado.stderr, /^.*No se pudo confirmar la reproducción del motor:/m)
    assert.doesNotMatch(resultado.stderr, /Traceback/)
  })
}

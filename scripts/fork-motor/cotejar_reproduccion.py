"""Cotejo local entre Git, dos recibos, los seis ejecutables y el lote. Solo lectura."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import stat
import subprocess
import sys
import tarfile
import zipfile

HERE = Path(__file__).resolve().parent
build = runpy.run_path(str(HERE / 'armar_release.py'))
platforms = build['PLATAFORMAS']
check = build['exigir']
sha = build['huella']
outputs = {f'out-{key}-{n}' for key in platforms for n in (1, 2)}


def unique(fields):
    data = dict(fields)
    check(len(data) == len(fields), 'Clave JSON repetida.')
    return data


def read(path):
    check(build['regular'](path).st_size <= 65536, 'Recibo demasiado grande.')
    return path.read_bytes()


def load(path):
    return json.loads(read(path), object_pairs_hook=unique)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def inventory(repo, commit):
    """Leer objetos del commit exacto, nunca archivos sin seguimiento o del índice."""
    env = dict(PATH=os.environ['PATH'], TMPDIR=os.environ.get('TMPDIR', '/tmp'),
               GIT_NO_REPLACE_OBJECTS='1', GIT_CONFIG_NOSYSTEM='1',
               GIT_CONFIG_GLOBAL=os.devnull, GIT_ALLOW_PROTOCOL='', GIT_NO_LAZY_FETCH='1',
               GIT_OPTIONAL_LOCKS='0', GIT_TERMINAL_PROMPT='0')

    def git(*args, data=None):
        return subprocess.check_output(['git', '-C', repo, *args], env=env, input=data, timeout=90)

    check(re.fullmatch('[0-9a-f]{40}', commit) and git('rev-parse', 'HEAD^{commit}').decode().strip() == commit,
          'El repositorio no está en el commit indicado.')
    tree = git('rev-parse', commit + '^{tree}').decode().strip()
    entries = {}
    for row in git('ls-tree', '-rz', commit).split(b'\0')[:-1]:
        meta, name = row.split(b'\t', 1)
        mode, kind, oid = meta.split()
        check(kind == b'blob' and mode in (b'100644', b'100755', b'120000'), 'Entrada Git no admitida.')
        entries[name.decode()] = oid
    blobs = {}
    ids = sorted(set(entries.values()))
    for offset in range(0, len(ids), 128):
        group = ids[offset:offset + 128]
        buf = git('cat-file', '--batch', data=b'\n'.join(group) + b'\n')
        pos = 0
        for oid in group:
            end = buf.index(b'\n', pos)
            ident, kind, size = buf[pos:end].split()
            blob = buf[end + 1:end + 1 + int(size)]
            check(ident == oid and kind == b'blob' and
                  hashlib.sha1(b'blob ' + size + b'\0' + blob).hexdigest().encode() == oid,
                  'El contenido no corresponde al objeto Git.')
            blobs[oid] = digest(blob)
            pos = end + len(blob) + 2
        check(pos == len(buf), 'Se recibieron objetos de más.')
    files = {name: blobs[oid] for name, oid in entries.items()}
    return tree, digest(json.dumps(files, sort_keys=True).encode()), len(files), files['bun.lock']


def receipt(folder, commit, origin, hashes):
    report = load(folder / 'resultado.json')
    batch = report['lote']
    check(re.fullmatch('[A-Za-z0-9_-]{1,96}', batch), 'Identificador de lote inválido.')
    inputs = report['insumos']
    check(report['commit'] == commit and
          (report['arbol'], report['fuentes'], report['inventario'], inputs['bun.lock']) == origin,
          'Fuentes o commit distintos de los recibos.')
    check(report['paquetes'] == hashes, 'Los paquetes no coinciden con el recibo.')
    check(report['constructor'] == sha(HERE / 'build-targets-vps.sh'), 'El constructor no corresponde al de esta revisión.')
    check({'bun', 'bun.lock', 'catalogo'} <= inputs.keys() and
          all(re.fullmatch('[a-f0-9]{64}', value) for value in
              [*inputs.values(), report['constructor'], report['adaptacion']]), 'Insumos incompletos.')
    data = read(folder / 'DONE-TARGETS')
    sums = build['comprobar_recibo'](data.decode(), batch, commit)
    check(set(sums) == outputs | {'bun.lock', 'models.json'} and sums['bun.lock'] == origin[3] and
          sums['models.json'] == inputs['catalogo'], 'El recibo no corresponde a los insumos.')
    check(report['pares'] == {key: [sums[f'out-{key}-1']] * 2 for key in platforms},
          'El informe discrepa del recibo.')
    return batch, digest(data), (inputs, report['constructor'], report['adaptacion'], sums)


def compare_pairs(folder, archive, sums):
    """Nunca extraer rutas de los archivos ni ejecutar el motor."""
    build['regular'](archive)
    with zipfile.ZipFile(archive) as pairs:
        check(sorted(pairs.namelist()) == sorted(outputs), 'Se requieren exactamente seis salidas.')
        for key, (name, filename) in platforms.items():
            if filename.endswith('.zip'):
                with zipfile.ZipFile(folder / filename) as z:
                    item, = z.infolist()
                    check(item.filename == name and 0 < item.file_size <= 512 * 1024**2,
                          'Contenido ZIP inesperado.')
                    binary = z.read(item)
            else:
                with tarfile.open(folder / filename, 'r:gz') as tar:
                    item, = tar.getmembers()
                    check(item.name == name and item.isfile() and 0 < item.size <= 512 * 1024**2,
                          'Contenido TAR inesperado.')
                    with tar.extractfile(item) as stream:
                        binary = stream.read()
            build['inspeccionar'](binary, key)
            check(digest(binary) == sums[f'out-{key}-1'], 'Ejecutable distinto del recibo en ' + key)
            for n in (1, 2):
                entry = pairs.getinfo(f'out-{key}-{n}')
                check(stat.S_ISREG(entry.external_attr >> 16) and entry.file_size == len(binary),
                      'Tipo o tamaño incorrecto en ' + entry.filename)
                with pairs.open(entry) as stream:
                    build['cotejar'](stream, binary)
            del binary


def packages(folder):
    expected = {name for _, name in platforms.values()} | {build['ALIAS_LINUX'], 'SHA256SUMS', 'release.json'}
    check({p.name for p in folder.iterdir()} == expected, 'Archivos inesperados o ausentes en el lote.')
    result = {}
    for name in sorted(expected):
        build['regular'](folder / name)
        result[name] = sha(folder / name)
    return result


def evidence(args):
    archive = args.segunda / 'pares.zip'
    build['regular'](archive)
    return {'informes': [digest(read(r / 'resultado.json')) for r in (args.primera, args.segunda)],
            'recibos': [digest(read(r / 'DONE-TARGETS')) for r in (args.primera, args.segunda)],
            'paresZip': sha(archive)}


def verify(args):
    sources = evidence(args)
    hashes = packages(args.lote)
    check(hashes['release.json'] == args.sha256, 'El manifiesto no corresponde a la huella de origen.')
    tag = load(args.lote / 'release.json')['tag']
    subprocess.run(['node', HERE / 'comprobar-propuesta.mjs', args.lote, tag, args.commit, args.sha256],
                   check=True, stdout=subprocess.DEVNULL, timeout=120)
    origin = inventory(args.repo, args.commit)
    first = receipt(args.primera, args.commit, origin, hashes)
    second = receipt(args.segunda, args.commit, origin, hashes)
    check(first[0] != second[0] and first[2] == second[2], 'Se requieren lotes distintos con los mismos insumos y salidas.')
    compare_pairs(args.lote, args.segunda / 'pares.zip', second[2][-1])
    check(packages(args.lote) == hashes, 'Cambió el lote durante el cotejo.')
    check(evidence(args) == sources and sources['recibos'] == [first[1], second[1]],
          'Cambiaron las pruebas de reproducción durante el cotejo.')
    return {'metodo': 'reproduccion-local-v1', 'revisionHumana': False, 'publicacionAutorizada': False,
            'propuesta': {'tag': tag, 'commit': args.commit, 'releaseSha256': args.sha256},
            'arbol': origin[0], 'fuentes': origin[1], 'entradas': origin[2],
            **sources, 'insumosDeclarados': len(first[2][0]), 'archivos': hashes, 'salidasCotejadas': len(outputs)}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    for option in ('repo', 'lote', 'primera', 'segunda'):
        parser.add_argument('--' + option, required=True, type=Path)
    parser.add_argument('--commit', required=True)
    parser.add_argument('--sha256', required=True)
    try:
        print(json.dumps(verify(parser.parse_args()), indent=2))
    except (OSError, ValueError, KeyError, TypeError, RuntimeError, subprocess.SubprocessError,
            tarfile.TarError, zipfile.BadZipFile) as error:
        sys.exit(f'No se pudo confirmar la reproducción del motor: {error}')

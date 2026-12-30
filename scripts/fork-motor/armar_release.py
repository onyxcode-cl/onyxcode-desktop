"""Construcción reproducible de los seis archivos del motor. La publicación y su aprobación son pasos aparte."""
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import stat
import struct
import subprocess
import sys
import tarfile
import tempfile
import zipfile

PIN = Path(__file__).resolve().parents[2] / 'resources/opencode-bin/pin.json'
PLATAFORMAS = {
    'darwin-arm64': ('opencode', 'lazunox-motor-darwin-arm64.zip'),
    'win32-x64': ('opencode.exe', 'lazunox-motor-windows-x64.zip'),
    'linux-x64': ('opencode', 'opencode-linux-x64.tar.gz'),
}
ALIAS_LINUX = 'lazunox-motor-linux-x64.tar.gz'
CODESIGN = '/usr/bin/codesign'


def exigir(condicion, mensaje):
    if not condicion:
        raise ValueError(mensaje)


def destino(etiqueta, salida):
    version = json.loads(PIN.read_bytes())['version']
    exigir(isinstance(version, str) and re.fullmatch(r'(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}', version),
           'Versión de motor inválida en pin.json.')
    exigir(re.fullmatch('v' + re.escape(version) + r'-lazunox\.[1-9][0-9]*', etiqueta),
           f'La etiqueta debe ser v{version}-lazunox.N, con N entero positivo.')
    exigir(not os.path.lexists(salida), 'La carpeta de salida ya existe. Usa una ruta nueva.')
    return version


def regular(path):
    st = path.lstat()
    exigir(stat.S_ISREG(st.st_mode) and 0 < st.st_size <= 512 * 1024**2,
           'Se requiere un binario normal, no vacío y de hasta 512 MiB.')
    return st


def inspeccionar(b, plataforma):
    # Solo lectura de cabeceras y metadatos embebidos. Nunca ejecutar un binario recibido.
    if plataforma == 'darwin-arm64':
        ok = (len(b) >= 32 and struct.unpack_from('<II', b) == (0xfeedfacf, 0x0100000c)
              and struct.unpack_from('<I', b, 12)[0] == 2)
    elif plataforma == 'win32-x64':
        pe = int.from_bytes(b[60:64], 'little')
        ok = (pe >= 64 and b[:2] == b'MZ' and b[pe:pe+6] == b'PE\0\0\x64\x86'
              and b[pe+24:pe+26] == b'\x0b\x02')
    else:
        ok = b[:6] == b'\x7fELF\x02\x01' and b[18:20] == b'\x3e\0'
    exigir(ok, 'Formato o arquitectura incorrectos para ' + plataforma)
    home = str(Path.home())
    if len(home) > 3:
        exigir(all(home.encode(enc) not in b for enc in ('utf-8', 'utf-16le')),
               'El motor contiene rutas personales de esta cuenta en ' + plataforma)


def cotejar(fuente, datos):
    # No conservar una segunda copia completa del ejecutable al verificar la compresión.
    esperado = memoryview(datos)
    leidos = 0
    for bloque in iter(lambda: fuente.read(1024**2), b''):
        fin = leidos + len(bloque)
        exigir(bloque == esperado[leidos:fin], 'La extracción no reproduce el ejecutable.')
        leidos = fin
    exigir(leidos == len(datos), 'Ejecutable truncado al extraer.')


def comprimir(nombre, datos, archivo):
    # Especificar los metadatos: nunca copiar uid, mtime, xattrs, rutas ni permisos del origen.
    if archivo.suffix == '.zip':
        ficha = zipfile.ZipInfo(nombre, (1980, 1, 1, 0, 0, 0))
        ficha.create_system = 3
        ficha.external_attr = 0o100755 << 16
        ficha.compress_type = zipfile.ZIP_DEFLATED
        with zipfile.ZipFile(archivo, 'x') as z:
            z.writestr(ficha, datos, compresslevel=9)
        with zipfile.ZipFile(archivo) as z:
            exigir(z.namelist() == [nombre], 'ZIP incoherente.')
            with z.open(nombre) as f:
                cotejar(f, datos)
    else:
        ficha = tarfile.TarInfo(nombre)
        ficha.size, ficha.mode = len(datos), 0o755
        with archivo.open('xb') as f, gzip.GzipFile('', 'wb', 9, f, mtime=0) as gz:
            with tarfile.open(fileobj=gz, mode='w', format=tarfile.USTAR_FORMAT) as tar:
                tar.addfile(ficha, io.BytesIO(datos))
        with tarfile.open(archivo, 'r:gz') as tar:
            items = tar.getmembers()
            exigir(len(items) == 1 and items[0].isreg() and items[0].name == nombre, 'TAR incoherente.')
            with tar.extractfile(items[0]) as f:
                cotejar(f, datos)


def huella(archivo):
    h = hashlib.sha256()
    with archivo.open('rb') as f:
        for bloque in iter(lambda: f.read(1024**2), b''):
            h.update(bloque)
    return h.hexdigest()


def empaquetar(etiqueta, motores, salida):
    """Primitiva de compresión para comparar copias preparadas. No firma ni aprueba una entrega."""
    version = destino(etiqueta, salida)
    salida.parent.mkdir(parents=True, exist_ok=True)
    obra = Path(tempfile.mkdtemp(prefix='.armando-', dir=salida.parent))
    try:
        assets, sumas = {}, []
        for plataforma, (nombre, archivo) in PLATAFORMAS.items():
            ruta = motores / plataforma / nombre
            regular(ruta)
            datos = ruta.read_bytes()
            inspeccionar(datos, plataforma)
            paquete = obra / archivo
            comprimir(nombre, datos, paquete)
            del datos
            exigir(paquete.stat().st_size <= 400 * 1024**2, 'Archivo comprimido demasiado grande.')
            sha = huella(paquete)
            assets[plataforma] = {'file': archivo, 'sha256': sha, 'size': paquete.stat().st_size}
            if plataforma == 'linux-x64':
                # La aplicación WSL y la descarga directa usan dos nombres para los mismos bytes.
                shutil.copyfile(paquete, obra / ALIAS_LINUX)
                exigir(huella(obra / ALIAS_LINUX) == sha, 'Copia de Linux dañada.')
                sumas.append(f'{sha}  {ALIAS_LINUX}\n')
            sumas.append(f'{sha}  {archivo}\n')
        manifiesto = {'tag': etiqueta, 'version': version, 'assets': assets}
        (obra / 'SHA256SUMS').write_bytes(''.join(sumas).encode('ascii'))
        (obra / 'release.json').write_bytes((json.dumps(manifiesto, indent=2) + '\n').encode('ascii'))
        exigir(destino(etiqueta, salida) == version, 'Cambió la versión del motor durante el empaquetado.')
        obra.rename(salida)
    except BaseException:
        shutil.rmtree(obra)
        raise


def comprobar_recibo(texto, lote, revision):
    lineas = texto.splitlines()
    exigir(lineas and lineas[0] == f'LZX1 {lote} {revision}', 'El lote o la revisión no coinciden.')
    huellas = {}
    for linea in lineas[1:]:
        m = re.fullmatch(r'([0-9a-f]{64})  (bun\.lock|models\.json|out-(?:darwin|linux|win32)-(?:arm64|x64)-[12])', linea)
        exigir(m and m[2] not in huellas, 'Recibo de compilación inválido.')
        huellas[m[2]] = m[1]
    exigir('bun.lock' in huellas and 'models.json' in huellas, 'Faltan huellas de los insumos.')
    for plataforma in PLATAFORMAS:
        primero = huellas.get('out-' + plataforma + '-1')
        exigir(primero and primero == huellas.get('out-' + plataforma + '-2'),
               'Falta un par idéntico en el recibo de ' + plataforma)
    return huellas


def opciones_ssh():
    return ['-i', str(Path.home() / '.ssh/lazunox_deploy_ed25519'), '-o', 'IdentitiesOnly=yes',
            '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ClearAllForwardings=yes']


def origen_lote():
    """Un constructor local independiente puede aportar los pares directamente. El del VPS exige recibo."""
    local = os.environ.get('LOCAL_BIN_DIR')
    lote = os.environ.get('MOTOR_LOTE', '')
    revision = os.environ.get('MOTOR_COMMIT', '')
    if local is not None:
        exigir(local.strip(), 'LOCAL_BIN_DIR vacío. No se consultará el VPS.')
        carpeta = Path(local).resolve(strict=True)
        exigir(carpeta.is_dir(), 'LOCAL_BIN_DIR debe ser una carpeta.')
        recibo = carpeta / 'DONE-TARGETS'
        if not (lote or carpeta.name.startswith('lote-') or os.path.lexists(recibo)):
            return carpeta, None, None
        exigir(carpeta.name == lote, 'Indica el MOTOR_LOTE de la carpeta local.')
    exigir(re.fullmatch(r'lote-[a-zA-Z0-9]{12}', lote), 'Falta MOTOR_LOTE válido. No se reutilizan archivos anteriores.')
    exigir(re.fullmatch(r'[0-9a-f]{40}', revision), 'Indica la revisión completa en MOTOR_COMMIT.')
    servidor = None
    if local is not None:
        exigir(not recibo.is_symlink() and recibo.is_file() and recibo.stat().st_size <= 4096, 'Falta un recibo válido.')
        texto = recibo.read_text(encoding='ascii')
    else:
        servidor = os.environ.get('MOTOR_SSH', '')
        exigir(re.fullmatch(r'[a-zA-Z0-9_][a-zA-Z0-9_.-]*(?:@[a-zA-Z0-9][a-zA-Z0-9_.-]*)?', servidor),
               'Indica un alias SSH o usuario@host en MOTOR_SSH.')
        carpeta = Path('/opt/lzx-fork') / lote
        recibo = carpeta / 'DONE-TARGETS'
        cmd = f'test -f {recibo} && test ! -L {recibo} && cat {recibo}'
        texto = subprocess.check_output(['/usr/bin/ssh', *opciones_ssh(), servidor, cmd], timeout=60, text=True)
    return carpeta, servidor, comprobar_recibo(texto, lote, revision)


def obtener(plataforma, origen, copia):
    carpeta, servidor, recibo = origen
    uno, dos = (f'out-{plataforma}-{i}' for i in (1, 2))
    a, b = carpeta / uno, carpeta / dos
    if servidor is None:
        exigir(not os.path.samestat(regular(a), regular(b)), 'Se requieren dos compilaciones independientes.')
        shutil.copyfile(a, copia)
        esperado = huella(b)
    else:
        opciones = opciones_ssh()
        cmd = (f'test -f {a} && test ! -L {a} && test -f {b} && test ! -L {b} && '
               f'test ! {a} -ef {b} && cmp -s {a} {b} && sha256sum {b}')
        respuesta = subprocess.check_output(['/usr/bin/ssh', *opciones, servidor, cmd], timeout=120, text=True)
        exigir(re.fullmatch(r'[0-9a-f]{64}  ' + re.escape(str(b)) + '\n', respuesta), 'Huella del VPS inválida.')
        esperado = respuesta[:64]
        subprocess.run(['/usr/bin/scp', *opciones, '-q', f'{servidor}:{a}', copia], timeout=600, check=True)
    regular(copia)
    exigir(huella(copia) == esperado, f'Las dos compilaciones de {plataforma} NO son idénticas.')
    exigir(recibo is None or recibo[uno] == esperado, 'El ejecutable no pertenece al lote verificado.')
    copia.chmod(0o755)


def main():
    exigir(len(sys.argv) == 3, 'Uso: armar-release.sh vX.Y.Z-lazunox.N <carpeta-nueva>')
    etiqueta, salida = sys.argv[1], Path(sys.argv[2]).absolute()
    version = destino(etiqueta, salida)
    salida.parent.mkdir(parents=True, exist_ok=True)
    origen = origen_lote()
    with tempfile.TemporaryDirectory(prefix='.motores-', dir=salida.parent) as tmp:
        motores = Path(tmp)
        for plataforma, (nombre, _) in PLATAFORMAS.items():
            copia = motores / plataforma / nombre
            copia.parent.mkdir()
            obtener(plataforma, origen, copia)
            inspeccionar(copia.read_bytes(), plataforma)
        mac = motores / 'darwin-arm64/opencode'
        subprocess.run([CODESIGN, '--force', '--sign', '-', mac], check=True, timeout=120)
        subprocess.run([CODESIGN, '--verify', '--strict', mac], check=True, timeout=120)
        exigir(destino(etiqueta, salida) == version, 'Cambió la versión del motor durante la preparación.')
        empaquetar(etiqueta, motores, salida)
    print((salida / 'release.json').read_text(), end='')
    print('Huella de release.json para revisión independiente:', huella(salida / 'release.json'))
    print('Listo en', salida, 'Sin publicar.')


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        sys.exit(f'No se empaquetó el motor: {error}')

#!/usr/bin/env python3
"""Traduce un Word (.docx) CONSERVANDO su formato: cada párrafo se reescribe en su mismo lugar, con su estilo, fuente, tamaño, tablas,
encabezados, pies, listas e imágenes; solo cambia el texto.

Tres pasos (el modelo traduce en el del medio), igual que `translate_pdf.py`:
  1) extraer  doc.docx -o segmentos.json
  2) (el modelo escribe traduccion.json: {"d1-0": "texto traducido", ...})
  3) aplicar  doc.docx -t traduccion.json -o doc-en.docx [--informe informe.json]

Dentro de cada texto hay etiquetas que se deben conservar: <b>…</b> negrita, <i>…</i> cursiva, <u>…</u> subrayado, <c=#rrggbb>…</c> color
y <l=N>…</l> enlace. El tabulador va como \\t y el salto de línea como \\n. Usa python-docx (MIT).
Los elementos no textuales viajan como ⟦N⟧ y el formato mixto como <gN>…</gN>; se reinserta el XML original.
Los cambios controlados se conservan y se informan como pendientes.
"""
from __future__ import annotations

import argparse
import copy
import json
import os
import re
import sys
import zipfile
from types import SimpleNamespace

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "_shared"))
import normalizar_paquete  # noqa: E402  (copia limpia antes de traducir)


def error(msg, codigo=1):
    print("ERROR: %s" % msg, file=sys.stderr)
    sys.exit(codigo)


def exigir_entrada(ruta):
    if not os.path.isfile(ruta):
        error("no existe el archivo %s" % ruta)


def exigir_salida_nueva(ruta):
    if os.path.exists(ruta):
        error("%s ya existe; elige otro nombre (no se sobrescribe)." % ruta)


try:
    import docx
    import docx.document
    from docx.oxml.ns import qn
    from docx.oxml import OxmlElement, parse_xml
    from lxml import etree
    from docx.text.paragraph import Paragraph
except ImportError:  # pragma: no cover
    error("falta python-docx en este Python (pip install python-docx).")

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
_SIN_CONTROL = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]")
TAGS = r"</?[biu]>|<c=#[0-9a-fA-F]{6}>|</c>|<l=\d+>|</l>"


def _traducible(texto):
    return bool(re.search(r"[^\W\d_]", texto))


_PARTES_XML = {}

# ---------------------------------------------------------------- recorrido del documento

def _parrafos_de(contenedor):
    """Párrafos de un contenedor (cuerpo, celda, encabezado) en orden, incluidas las tablas (recursivo)."""
    if hasattr(contenedor, "_pendientes"):
        for texto in contenedor._pendientes:
            el = OxmlElement("w:p")
            r, t = OxmlElement("w:r"), OxmlElement("w:t")
            t.text = texto
            r.append(t)
            el.append(r)
            yield SimpleNamespace(_p=el, _omitido="texto de gráfico, SmartArt o dibujo (se conserva sin traducir)")
        return
    elemento = contenedor.element.body if isinstance(contenedor, docx.document.Document) else contenedor._element
    # Incluye tablas, controles de contenido y párrafos anidados en cuadros de texto, exactamente una vez.
    for el in elemento.iter(W + "p"):
        yield Paragraph(el, contenedor)


def _partes(documento):
    """[(etiqueta, contenedor)] en el orden en que se leen: cuerpo, luego encabezados y pies de cada sección."""
    partes = [("cuerpo", documento)]
    vistos = set()
    for n, sec in enumerate(documento.sections, 1):
        for nombre, parte in (("encabezado", sec.header), ("pie", sec.footer), ("encabezado-1ª", sec.first_page_header),
                              ("pie-1ª", sec.first_page_footer), ("encabezado-par", sec.even_page_header), ("pie-par", sec.even_page_footer)):
            try:
                if parte.is_linked_to_previous or id(parte._element) in vistos:
                    continue
                vistos.add(id(parte._element))
                partes.append(("%s s%d" % (nombre, n), parte))
            except Exception:  # noqa: BLE001
                continue
    for parte in sorted(documento.part.package.parts, key=lambda p: str(p.partname)):
        nombre = str(parte.partname)
        if re.match(r"/word/(footnotes|endnotes|comments)\.xml$", nombre):
            raiz = parte._element if hasattr(parte, "_element") else parse_xml(parte.blob)
            partes.append((nombre, SimpleNamespace(_element=raiz, _parte_xml=parte)))
    # Aún no se reescribe DrawingML de Word. Sus textos también cuentan como pendientes: nunca se ocultan.
    a = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
    c = "{http://schemas.openxmlformats.org/drawingml/2006/chart}"
    for parte in sorted(documento.part.package.parts, key=lambda p: str(p.partname)):
        if not re.match(r"/word/(document|header[^/]*|footer[^/]*|footnotes|endnotes|comments|(?:charts|diagrams|drawings)/[^/]+)\.xml$", str(parte.partname)):
            continue
        raiz = parte._element if hasattr(parte, "_element") else parse_xml(parte.blob)
        textos = [t.text for t in raiz.iter() if t.text and (t.tag == a + "t" or
                  t.tag == c + "v" and any(x.tag in {c + "strCache", c + "strLit", c + "tx"} for x in t.iterancestors()))]
        if textos:
            partes.append((str(parte.partname) + " (pendiente)", SimpleNamespace(_pendientes=textos)))
    # Conserva las raíces genéricas para volver a serializarlas antes del guardado de python-docx.
    _PARTES_XML[id(documento)] = [c for _, c in partes if hasattr(c, "_parte_xml")]
    return partes


def _motivo_omision(p):
    """Por qué un párrafo no se puede reescribir sin dañarlo (None si se puede)."""
    if getattr(p, "_omitido", None):
        return p._omitido
    el = p._p
    if any(n.tag in {W + x for x in ("ins", "del", "moveFrom", "moveTo")} for n in list(el.iter()) + list(el.iterancestors())):
        return "cambios controlados (se conservan sin traducir)"
    for r in el.iter(W + "r"):
        for h in r:
            if h.tag not in (W + "t", W + "rPr") and any(True for _ in h.iter(W + "t")) and not any(True for _ in h.iter(W + "p")):
                return "contenedor de texto no compatible (se conserva sin traducir)"
    if any(re.search(r"⟦\d+⟧|</?g\d+>", t.text or "") for t in el.iter(W + "t")):
        return "texto con marcadores reservados (se conserva sin traducir)"
    return None


# ---------------------------------------------------------------- texto <-> etiquetas

def _activo(e, apagados=("0", "false", "off")):
    return e is not None and e.get(W + "val") not in apagados


def _fmt_run(r):
    """(negrita, cursiva, subrayado, color) de un <w:r> (solo lo que él declara)."""
    rpr = r.find(W + "rPr")
    neg = cur = sub = False
    col = None
    if rpr is not None:
        neg = _activo(rpr.find(W + "b"))
        cur = _activo(rpr.find(W + "i"))
        sub = _activo(rpr.find(W + "u"), ("none", "0", "false", "off"))
        c = rpr.find(W + "color")
        if c is not None and c.get(W + "val") not in (None, "auto"):
            col = c.get(W + "val").lower()
    return neg, cur, sub, col


# propiedades de letra que NO se etiquetan: si cambian dentro de un párrafo, se deja sin traducir antes que perderlas
_PROPS_FIJAS = ("rStyle", "rFonts", "sz", "szCs", "vertAlign", "highlight", "shd", "caps", "smallCaps", "strike", "dstrike")


def _clave_props(r):
    rpr = r.find(W + "rPr")
    if rpr is None:
        return ()
    out = []
    for n in _PROPS_FIJAS:
        for e in rpr.findall(W + n):
            out.append((n, tuple(sorted(e.attrib.items()))))
    return tuple(out)


def _props_mixtas(p):
    claves = {_clave_props(r) for r, _ in _runs_de(p) if _texto_run(r) != ""}
    return len(claves) > 1


def _texto_run(r):
    out = []
    for h in r:
        if h.tag == W + "t":
            out.append(h.text or "")
        elif h.tag == W + "tab":
            out.append("\t")
        elif h.tag in (W + "br", W + "cr"):
            out.append("\n")
        elif h.tag == W + "noBreakHyphen":
            out.append("-")
    return "".join(out)


def _runs_de(p):
    """[(run_element, indice_enlace|None)] en orden, incluyendo los de dentro de hipervínculos."""
    out, k = [], -1
    for hijo in p._p.iterchildren():
        if hijo.tag == W + "r":
            out.append((hijo, None))
        elif hijo.tag == W + "hyperlink":
            k += 1
            for r in hijo.iterchildren(W + "r"):
                out.append((r, k))
    return out


def _hipervinculos(p):
    return [h for h in p._p.iterchildren(W + "hyperlink")]


def _segmento_simple(p):
    """Texto del párrafo con etiquetas: <b> <i> <u> <c=#…> por run y <l=N> por hipervínculo."""
    runs = [(r, k) for r, k in _runs_de(p) if _texto_run(r) != ""]
    if not runs:
        return ""
    partes = []
    for r, k in runs:
        neg, cur, sub, col = _fmt_run(r)
        t = _texto_run(r)
        if neg:
            t = "<b>%s</b>" % t
        if cur:
            t = "<i>%s</i>" % t
        if sub:
            t = "<u>%s</u>" % t
        if col:
            t = "<c=#%s>%s</c>" % (col, t)
        if k is not None:
            t = "<l=%d>%s</l>" % (k, t)
        partes.append(t)
    # unir etiquetas contiguas idénticas: «<b>a</b><b>b</b>» → «<b>ab</b>»
    txt = "".join(partes)
    prev = None
    while prev != txt:
        prev = txt
        txt = re.sub(r"</(b|i|u)><\1>", "", txt)
    return txt


def _necesita_marcadores(p):
    return _props_mixtas(p) or any(
        el.tag not in {W + n for n in ("p", "pPr", "r", "rPr", "t", "hyperlink", "proofErr")} and
        not any(a.tag in (W + "pPr", W + "rPr") for a in el.iterancestors() if a is not p._p)
        for el in p._p.iter() if el is not p._p
    )


def _marcar(p):
    """Serializa texto y guarda plantillas XML por id. Ningún objeto opaco se reconstruye desde texto del modelo."""
    marcas, grupos = {}, {}

    def marca(accion, el):
        clave = "⟦%d⟧" % (len(marcas) + 1)
        marcas[clave] = (accion, copy.deepcopy(el))
        return clave

    def recorrer(el):
        if el.tag == W + "r" and any(h.tag == W + "t" for h in el):
            n = len(grupos) + 1
            grupos[str(n)] = copy.deepcopy(el)
            contenido = "".join((h.text or "") if h.tag == W + "t" else marca("atom", h)
                                for h in el if h.tag != W + "rPr")
            return "<g%d>%s</g%d>" % (n, contenido, n)
        if el.tag in {W + n for n in ("hyperlink", "sdt", "sdtContent", "smartTag", "customXml", "bdo", "dir", "fldSimple")} or (
                any(True for _ in el.iter(W + "t")) and not any(True for _ in el.iter(W + "p")) and el.tag != W + "r"):
            shell = copy.deepcopy(el)
            for h in list(shell):
                shell.remove(h)
            return marca("open", shell) + "".join(recorrer(h) for h in el) + marca("close", shell)
        return marca("atom", el)

    txt = "".join(recorrer(h) for h in p._p if h.tag != W + "pPr")
    return txt, marcas, grupos


def segmento_de(p):
    if _motivo_omision(p):
        return "".join(t.text or "" for t in p._p.iter(W + "t"))
    return _marcar(p)[0] if _necesita_marcadores(p) else _segmento_simple(p)


def _reescribir_marcado(p, traduccion):
    original, marcas, grupos = _marcar(p)
    tokens = r"⟦\d+⟧|</?g\d+>"
    # Conserva también el orden de las etiquetas: no se permite mover texto a otro contenedor/objeto.
    if re.findall(tokens, original) != re.findall(tokens, traduccion):
        return False
    raiz = OxmlElement("w:p")
    pila = [raiz]
    for tok in re.split("(" + tokens + ")", traduccion):
        if not tok:
            continue
        if tok in marcas:
            accion, el = marcas[tok]
            if accion == "close":
                if len(pila) < 2 or pila[-1].tag != el.tag:
                    return False
                pila.pop()
            else:
                nuevo = copy.deepcopy(el)
                pila[-1].append(nuevo)
                if accion == "open":
                    pila.append(nuevo)
        elif tok.startswith("<g"):
            run = copy.deepcopy(grupos[tok[2:-1]])
            for h in list(run):
                if h.tag != W + "rPr":
                    run.remove(h)
            pila[-1].append(run)
            pila.append(run)
        elif tok.startswith("</g"):
            if pila[-1].tag != W + "r":
                return False
            pila.pop()
        else:
            if pila[-1].tag != W + "r":
                if tok.strip():
                    return False
                continue
            t = OxmlElement("w:t")
            t.text = tok
            t.set("{http://www.w3.org/XML/1998/namespace}space", "preserve")
            pila[-1].append(t)
    if len(pila) != 1:
        return False
    for h in list(p._p):
        if h.tag != W + "pPr":
            p._p.remove(h)
    for h in list(raiz):
        p._p.append(h)
    return True


def _tokens(texto):
    """Parte el texto etiquetado en [(trozo, negrita?, cursiva?, subrayado?, color|None, enlace|None)]."""
    out = []
    neg = cur = sub = False
    col = None
    lnk = None
    for tok in re.split("(%s)" % TAGS, texto):
        if tok == "":
            continue
        if tok == "<b>":
            neg = True
        elif tok == "</b>":
            neg = False
        elif tok == "<i>":
            cur = True
        elif tok == "</i>":
            cur = False
        elif tok == "<u>":
            sub = True
        elif tok == "</u>":
            sub = False
        elif tok.startswith("<c="):
            col = tok[4:10].lower()
        elif tok == "</c>":
            col = None
        elif tok.startswith("<l="):
            lnk = int(tok[3:-1])
        elif tok == "</l>":
            lnk = None
        else:
            out.append((tok, neg, cur, sub, col, lnk))
    return out


# ---------------------------------------------------------------- aplicar

def _poner_texto(run_el, texto):
    """Reemplaza el contenido de un run por `texto` (con \\t y \\n como tabulador y salto)."""
    for h in list(run_el):
        if h.tag != W + "rPr":
            run_el.remove(h)
    partes = re.split(r"(\t|\n)", texto)
    for parte in partes:
        if parte == "\t":
            run_el.append(OxmlElement("w:tab"))
        elif parte == "\n":
            run_el.append(OxmlElement("w:br"))
        elif parte != "":
            t = OxmlElement("w:t")
            t.text = parte
            t.set("{http://www.w3.org/XML/1998/namespace}space", "preserve")
            run_el.append(t)


# orden de los hijos de <w:rPr> según el esquema de Word (un orden distinto hace que Word lo repare o lo rechace)
_ORDEN_RPR = ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline", "shadow", "emboss", "imprint",
              "noProof", "snapToGrid", "vanish", "webHidden", "color", "spacing", "w", "kern", "position", "sz", "szCs", "highlight", "u",
              "effect", "bdr", "shd", "fitText", "vertAlign", "rtl", "cs", "em", "lang", "eastAsianLayout", "specVanish", "oMath"]


def _insertar_en_rpr(rpr, el):
    nombre = el.tag.replace(W, "")
    pos = _ORDEN_RPR.index(nombre) if nombre in _ORDEN_RPR else len(_ORDEN_RPR)
    for i, hijo in enumerate(list(rpr)):
        n = hijo.tag.replace(W, "")
        if (_ORDEN_RPR.index(n) if n in _ORDEN_RPR else len(_ORDEN_RPR)) > pos:
            rpr.insert(i, el)
            return
    rpr.append(el)


def _formatear(r, neg, cur, sub, col):
    rpr = r.find(W + "rPr")
    if rpr is None:
        rpr = OxmlElement("w:rPr")
        r.insert(0, rpr)
    if neg:
        _insertar_en_rpr(rpr, OxmlElement("w:b"))
    if cur:
        _insertar_en_rpr(rpr, OxmlElement("w:i"))
    if sub:
        u = OxmlElement("w:u")
        u.set(qn("w:val"), "single")
        _insertar_en_rpr(rpr, u)
    if col:
        c = OxmlElement("w:color")
        c.set(qn("w:val"), col)
        _insertar_en_rpr(rpr, c)


def reescribir(p, traduccion):
    """Reemplaza el texto del párrafo `p` por `traduccion` (con etiquetas). Cada trozo parte del primer run (fuente, tamaño…) sin
    negrita/cursiva/subrayado/color/idioma y recibe solo el formato que pide su etiqueta; los enlaces se conservan."""
    if _necesita_marcadores(p):
        return _reescribir_marcado(p, traduccion)
    runs = [(r, k) for r, k in _runs_de(p) if _texto_run(r) != ""]
    if not runs:
        return False
    plantilla = copy.deepcopy(runs[0][0])
    rpr0 = plantilla.find(W + "rPr")
    if rpr0 is not None:
        # sin `w:lang`: el idioma original (p. ej. en-US) marcaría la traducción como mal escrita
        for n in ("b", "bCs", "i", "iCs", "u", "color", "lang"):
            for e in rpr0.findall(W + n):
                rpr0.remove(e)
    enlaces = _hipervinculos(p)
    # quitar lo viejo (runs, hipervínculos y marcas de ortografía) y conservar el resto (marcadores, propiedades del párrafo)
    for hijo in list(p._p):
        if hijo.tag in (W + "r", W + "hyperlink", W + "proofErr"):
            p._p.remove(hijo)
    contenedor_actual, indice_actual = p._p, None
    for trozo, neg, cur, sub, col, lnk in _tokens(traduccion):
        r = copy.deepcopy(plantilla)
        _poner_texto(r, trozo)
        _formatear(r, neg, cur, sub, col)
        if lnk is not None and lnk < len(enlaces):
            if indice_actual != lnk:
                h = OxmlElement("w:hyperlink")
                for atributo, valor in enlaces[lnk].attrib.items():
                    h.set(atributo, valor)
                p._p.append(h)
                contenedor_actual, indice_actual = h, lnk
            contenedor_actual.append(r)
        else:
            p._p.append(r)
            contenedor_actual, indice_actual = p._p, None
    return True


# ---------------------------------------------------------------- comandos

def _recorrer(documento):
    """Rinde (id, etiqueta_de_parte, párrafo) para cada párrafo con texto traducible, en orden de lectura."""
    n_parte = 0
    for etiqueta, contenedor in _partes(documento):
        n_parte += 1
        i = 0
        for p in _parrafos_de(contenedor):
            txt = segmento_de(p)
            if not txt or not _traducible(re.sub(r"⟦\d+⟧|</?g\d+>|" + TAGS, "", txt)):
                continue
            yield "d%d-%d" % (n_parte, i), etiqueta, p, txt
            i += 1


MAX_DESCOMPRIMIDO = 300 * 1024 * 1024   # un .docx normal pesa unos MB descomprimido; más que esto es una bomba de compresión
MAX_ENTRADAS = 5000


def _revisar_zip(ruta):
    if not zipfile.is_zipfile(ruta):
        error("no es un .docx válido (¿es un .doc antiguo? Guárdalo como .docx).")
    with zipfile.ZipFile(ruta) as z:
        info = z.infolist()
        total = sum(i.file_size for i in info)
        if len(info) > MAX_ENTRADAS or total > MAX_DESCOMPRIMIDO:
            error("el .docx es demasiado grande al descomprimirse (%d archivos, %d MB): no se traduce." % (len(info), total // 1048576))


def _copia_limpia(ruta):
    """Copia normalizada del Word (solo partes con relaciones, ZIP limpio): se traduce y se compara sobre ella; el original no se toca."""
    return normalizar_paquete.preparar_o_salir(ruta, error, quitar_macros=True)


def cmd_extraer(a):
    exigir_entrada(a.docx)
    _revisar_zip(a.docx)
    limpio = _copia_limpia(a.docx)
    try:
        d = docx.Document(limpio.ruta)
    except Exception as e:  # noqa: BLE001
        error("no se pudo abrir %s: %s" % (a.docx, e))
    salida, omitidos = [], {}
    chars = 0
    for sid, etiqueta, p, txt in _recorrer(d):
        motivo = _motivo_omision(p)
        if motivo:
            omitidos[motivo] = omitidos.get(motivo, 0) + 1
        salida.append({"id": sid, "pagina": 1, "parte": etiqueta, "texto": txt, **({"omitido": motivo} if motivo else {})})
        chars += len(txt)
    if not salida:
        print("AVISO: el documento no tiene texto que traducir.", file=sys.stderr)
        sys.exit(2)
    with open(a.salida, "w", encoding="utf-8") as f:
        json.dump({"paginas": 1, "segmentos": salida, "omitidos": omitidos}, f, ensure_ascii=False, indent=1)
    print("OK: %d textos a traducir (%d caracteres) -> %s" % (len(salida), chars, a.salida))
    for m, n in omitidos.items():
        print("AVISO: %d párrafos con %s se dejan sin traducir (no se pueden reescribir sin dañarlos)." % (n, m))
    print('Traduce cada "texto" (id -> traducción) y guarda un JSON {"d1-0": "..."}; conserva las etiquetas <b> <i> <u> <c=#…> <l=N>.')


def cmd_aplicar(a):
    exigir_entrada(a.docx)
    exigir_entrada(a.traduccion)
    exigir_salida_nueva(a.salida)
    _revisar_zip(a.docx)
    limpio = _copia_limpia(a.docx)
    with open(a.traduccion, encoding="utf-8") as f:
        tr = json.load(f)
    if isinstance(tr, dict) and "segmentos" in tr:
        tr = {s["id"]: s.get("traduccion", "") for s in tr["segmentos"] if s.get("traduccion")}
    d = docx.Document(limpio.ruta)
    informe = {"traducidos": 0, "sin_traduccion": [], "iguales": 0, "omitidos": {}, "enlaces_quitados": 0, "formato_perdido": 0,
               "avisos": []}
    usados = set()
    # Los cuadros de texto anidados se actualizan antes de copiar el objeto que los contiene.
    for sid, _etq, p, txt in reversed(list(_recorrer(d))):
        motivo = _motivo_omision(p)
        if motivo:
            informe["omitidos"][motivo] = informe["omitidos"].get(motivo, 0) + 1
            continue
        if sid not in tr or not str(tr[sid]).strip():
            informe["sin_traduccion"].append(sid)
            continue
        usados.add(sid)
        nuevo = _SIN_CONTROL.sub("", str(tr[sid]))   # los caracteres de control no caben en XML: tumbarían todo el documento
        if re.sub(r"\s+", " ", re.sub(TAGS, "", nuevo)).strip() == re.sub(r"\s+", " ", re.sub(TAGS, "", txt)).strip():
            informe["iguales"] += 1   # nombres propios, cifras: se dejan como están
            continue
        # el modelo a veces se come etiquetas (<b>, <c=…>…): el texto se traduce igual, pero ese formato se pierde y se avisa
        etq = lambda t: sorted(re.findall(r"<(?:/?[biu]|c=#[0-9a-fA-F]{6}|/c)>", t))
        if len(etq(nuevo)) < len(etq(txt)):
            informe["formato_perdido"] += 1
        n_enlaces = len(_hipervinculos(p))
        try:
            hecho = reescribir(p, nuevo)
        except Exception:  # noqa: BLE001 — un párrafo malo no debe tumbar el documento entero
            informe["sin_traduccion"].append(sid)
            continue
        if not hecho:
            informe["sin_traduccion"].append(sid)
        if hecho:
            informe["traducidos"] += 1
            usados_l = set(int(m) for m in re.findall(r"<l=(\d+)>", nuevo))
            informe["enlaces_quitados"] += max(0, n_enlaces - len(usados_l))
    extra = sorted(set(tr) - usados)
    if extra:
        informe["ids_desconocidos"] = extra
    guardado = os.path.join(normalizar_paquete._carpeta_temporal(), "guardado.docx")
    for c in _PARTES_XML.pop(id(d), []):
        c._parte_xml._blob = etree.tostring(c._element, xml_declaration=True, encoding="UTF-8", standalone=True)
    d.save(guardado)
    print("OK: %d textos traducidos -> %s" % (informe["traducidos"], a.salida))
    if informe["sin_traduccion"]:
        print("AVISO: %d textos sin traducir (quedan en el idioma original): %s" % (len(informe["sin_traduccion"]), ", ".join(informe["sin_traduccion"][:12])))
    for m, n in informe["omitidos"].items():
        print("AVISO: %d párrafos con %s quedaron sin traducir." % (n, m))
    if informe["formato_perdido"]:
        print("AVISO: %d textos perdieron parte de su formato (negrita, color…) porque la traducción no trajo las etiquetas." % informe["formato_perdido"])
    if informe["enlaces_quitados"]:
        print("AVISO: %d enlaces no se conservaron (faltó la etiqueta <l=N> en la traducción)." % informe["enlaces_quitados"])
    # Entrega: primero el ZIP ORIGINAL con solo el texto cambiado (todo lo demás pasa intacto); si la revisión lo rechaza, la copia limpia.
    # La salida debe tener la MISMA estructura que la copia limpia (solo cambia el texto). GRAVE detiene; AVISO se entrega igual.
    import comparar_estructura
    if a.modo == "limpio":
        vias = iter([("copia limpia", guardado, [])])
    else:
        vias = normalizar_paquete.vias_de_entrega(a.docx, limpio, guardado, abrir=docx.Document)
    elegido, sin_revisar, ultimo_dif = None, None, []
    for via, ruta, extra_av in vias:
        try:
            probado = normalizar_paquete.preparar(ruta).ruta if via == "preservado" else ruta
            dif, avisos, resumen = comparar_estructura.comparar(limpio.ruta, probado)
        except (SystemExit, Exception) as e:  # noqa: BLE001 — si la revisión misma falla, la traducción existe: se avisa en vez de perderla
            sin_revisar = sin_revisar or (via, ruta, extra_av, "no se pudo revisar la estructura del resultado (%s)" % (e if not isinstance(e, SystemExit) else "archivo ilegible"))
            continue
        if dif:
            ultimo_dif = dif
            print("AVISO: la vía «%s» dejó diferencias graves; se prueba la otra: %s" % (via, "; ".join(dif[:2])))
            continue
        elegido = (via, ruta, extra_av, avisos, resumen)
        break
    if elegido is None and sin_revisar is not None:
        via, ruta, extra_av, motivo = sin_revisar
        normalizar_paquete.escribir_nuevo(ruta, a.salida)
        informe["avisos"] = list(limpio.avisos) if via != "preservado" else []
        informe["error"] = {"nivel": "aviso", "motivos": [motivo]}
        _guardar_informe(a, informe)
        print("AVISO: " + motivo)
        sys.exit(4)
    if elegido is None:
        informe["error"] = {"nivel": "grave", "motivos": ultimo_dif[:12], "recuperacion": _recuperacion(a)}
        _guardar_informe(a, informe)
        for x in ultimo_dif:
            print("DIFERENCIA: " + x)
        print("ESTRUCTURA: CAMBIÓ: no se creó %s; revisa la traducción (¿se rompió una etiqueta?)." % a.salida)
        for r in informe["error"]["recuperacion"]:
            print("SI FALLA: " + r)
        sys.exit(1)
    via, ruta, extra_av, avisos, resumen = elegido
    normalizar_paquete.escribir_nuevo(ruta, a.salida)
    informe["avisos"] = (list(limpio.avisos) if via != "preservado" else []) + extra_av + avisos
    informe["via"] = via
    for x in informe["avisos"]:
        print("AVISO: " + x)
    _guardar_informe(a, informe)
    print("ESTRUCTURA: idéntica al original (%s)%s [%s]" % (resumen, " con %d aviso(s)" % len(informe["avisos"]) if informe["avisos"] else "", via))


def _recuperacion(a):
    """Qué puede probar quien lo ejecuta (persona o IA) cuando la revisión detiene la entrega."""
    return [
        "Repite `aplicar` con --modo limpio (guarda sobre la copia limpia en vez de conservar el archivo original).",
        "Si el motivo habla de una etiqueta o de párrafos, corrige esa traducción en el JSON (conserva <b> <i> <u> <c=#…> <l=N>) y vuelve a aplicar con otro nombre de salida.",
        "Crea la copia limpia a mano: python _shared/normalizar_paquete.py %s limpio.docx y traduce esa copia." % a.docx,
    ]


def _guardar_informe(a, informe):
    if a.informe:
        with open(a.informe, "w", encoding="utf-8") as f:
            json.dump(informe, f, ensure_ascii=False, indent=1)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    e = sub.add_parser("extraer", help="lista los textos del Word")
    e.add_argument("docx")
    e.add_argument("-o", "--salida", required=True)
    e.set_defaults(fn=cmd_extraer)
    p = sub.add_parser("aplicar", help="escribe la traducción sobre el mismo Word")
    p.add_argument("docx")
    p.add_argument("-t", "--traduccion", required=True)
    p.add_argument("-o", "--salida", required=True)
    p.add_argument("--informe")
    p.add_argument("--modo", choices=["auto", "limpio"], default="auto",
                   help="auto: conserva el archivo original y solo cambia el texto (si falla, la copia limpia); limpio: solo la copia limpia")
    p.set_defaults(fn=cmd_aplicar)
    a = ap.parse_args()
    try:
        a.fn(a)
    except SystemExit:
        raise
    except Exception as e:  # noqa: BLE001 — nunca un rastro de Python: el motivo real, en una línea
        error("no se pudo procesar el Word (%s: %s)" % (type(e).__name__, e))


if __name__ == "__main__":
    main()

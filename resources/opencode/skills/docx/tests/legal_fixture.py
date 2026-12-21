"""Documentos legales inventados para V37. Nunca lee documentos ni datos de personas."""
import json
import os
import sys
from io import BytesIO
from zipfile import ZipFile, ZIP_DEFLATED

import docx
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Pt
from lxml import etree
import openpyxl
import fitz

PHRASES = {
    'La presente póliza cubre los daños a terceros causados por el asegurado y los gastos de defensa.':
        'This policy covers damage to third parties caused by the insured and defence costs.',
    'El asegurado deberá informar el siniestro por escrito y conservar los antecedentes del contrato.':
        'The insured shall report the loss in writing and retain the records of the contract.',
    'Esta cobertura no incluye ninguna reclamación por hechos anteriores al inicio de la vigencia.':
        'This coverage does not include any claim for events before the effective date.',
    'El límite de la cobertura será UF 50.000 y el plazo de aviso será de 30 días.':
        'The coverage limit shall be UF 50,000 and the notice period shall be 30 days.',
    'Informe de cobertura': 'Coverage report',
    'Nota importante': 'Important note',
    'Cláusula de defensa': 'Defence clause',
    'Comentarios del contrato': 'Contract comments',
    'Cobertura de terceros': 'Third party coverage',
    'Inicio de cobertura': 'Start of coverage',
    'Fecha de vigencia': 'Effective date',
    'Monto asegurado': 'Insured amount'
}


def xml_text(parent, text):
    r = OxmlElement('w:r'); t = OxmlElement('w:t'); t.text = text; r.append(t); parent.append(r)
    return r


def create(directory):
    os.makedirs(directory, exist_ok=True)
    d = docx.Document()
    lines = list(PHRASES)[:4]
    for i in range(350):
        p = d.add_paragraph()
        phrase = lines[i % 4]
        # Más de 1000 caracteres en 30 párrafos y más de 1500 en 5; el resto son cláusulas cortas.
        p.add_run((' '.join([phrase] * (20 if i < 5 else 13))) if i < 30 else phrase)
    d.sections[0].header.paragraphs[0].text = 'Informe de cobertura'
    table = d.add_table(rows=2, cols=2)
    for c, text in zip([c for row in table.rows for c in row.cells], ['Cobertura de terceros', 'Monto asegurado', 'Cláusula de defensa', 'UF 50.000']):
        c.text = text
    p = d.add_paragraph('Nota importante')
    ref = OxmlElement('w:footnoteReference'); ref.set(qn('w:id'), '1'); p.add_run()._r.append(ref)
    p = d.add_paragraph('Comentarios del contrato')
    ref = OxmlElement('w:commentReference'); ref.set(qn('w:id'), '0'); p.add_run()._r.append(ref)
    p = d.add_paragraph('Cláusula de defensa')
    ref = OxmlElement('w:endnoteReference'); ref.set(qn('w:id'), '1'); p.add_run()._r.append(ref)
    p = d.add_paragraph('Inicio de cobertura ')
    r = p.add_run('Nota importante'); r.font.name = 'Courier New'; r.font.size = Pt(10); r.font.superscript = True
    p = d.add_paragraph('Fecha de vigencia ')
    fld = OxmlElement('w:fldSimple'); fld.set(qn('w:instr'), 'DATE'); xml_text(fld, '19/11/2026'); p._p.append(fld)
    p = d.add_paragraph('Cobertura de terceros ')
    p.add_run().add_break(docx.enum.text.WD_BREAK.PAGE)
    p.add_run('Cláusula de defensa')
    # Imagen propia mínima y texto en el MISMO párrafo.
    png = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 4, 4), False); png.clear_with(240)
    p = d.add_paragraph('Informe de cobertura '); p.add_run().add_picture(BytesIO(png.tobytes('png')))
    p = d.add_paragraph('Inicio de cobertura ')
    pict = OxmlElement('w:pict')
    box = etree.SubElement(pict, '{urn:schemas-microsoft-com:vml}shape')
    tx = etree.SubElement(box, '{urn:schemas-microsoft-com:vml}textbox')
    content = OxmlElement('w:txbxContent'); tx.append(content)
    inner = OxmlElement('w:p'); xml_text(inner, 'Cobertura de terceros'); content.append(inner)
    p.add_run()._r.append(pict)
    path = os.path.join(directory, 'legal.docx'); d.save(path)
    # Partes genuinas de notas/comentarios con relaciones y tipos de contenido.
    with ZipFile(path) as z:
        entries = {n: z.read(n) for n in z.namelist()}
    rels = etree.fromstring(entries['word/_rels/document.xml.rels'])
    ct = etree.fromstring(entries['[Content_Types].xml'])
    w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
    for i, (part, node, text) in enumerate([
        ('footnotes', 'footnote', 'Nota importante'), ('endnotes', 'endnote', 'Cláusula de defensa'), ('comments', 'comment', 'Comentarios del contrato')
    ]):
        root = etree.Element('{%s}%s' % (w, part), nsmap={'w': w})
        item = etree.SubElement(root, '{%s}%s' % (w, node)); item.set(qn('w:id'), '0' if part == 'comments' else '1')
        if part == 'comments': item.set(qn('w:author'), 'Prueba')
        p = OxmlElement('w:p'); xml_text(p, text); item.append(p)
        entries['word/%s.xml' % part] = etree.tostring(root)
        el = etree.SubElement(rels, '{%s}Relationship' % rels.nsmap[None])
        el.set('Id', 'rIdLegal%d' % i); el.set('Type', 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/' + part); el.set('Target', part + '.xml')
        el = etree.SubElement(ct, '{%s}Override' % ct.nsmap[None]); el.set('PartName', '/word/%s.xml' % part)
        el.set('ContentType', 'application/vnd.openxmlformats-officedocument.wordprocessingml.%s+xml' % part)
    entries['word/_rels/document.xml.rels'] = etree.tostring(rels)
    entries['[Content_Types].xml'] = etree.tostring(ct)
    with ZipFile(path, 'w', ZIP_DEFLATED) as z:
        for n, data in entries.items(): z.writestr(n, data)
    wb = openpyxl.Workbook(); ws = wb.active
    for i in range(40): ws.cell(i + 1, 1).value = lines[i % 4]
    ws['B1'] = '=1+2'; wb.save(os.path.join(directory, 'legal.xlsx'))
    pdf = fitz.open()
    for i in range(4):
        page = pdf.new_page()
        for j in range(10): page.insert_text((40, 40 + j * 60), lines[(i + j) % 4], fontsize=9)
    pdf.save(os.path.join(directory, 'legal.pdf')); pdf.close()
    with open(os.path.join(directory, 'phrases.json'), 'w', encoding='utf-8') as f: json.dump(PHRASES, f, ensure_ascii=False)


if __name__ == '__main__':
    create(sys.argv[1])

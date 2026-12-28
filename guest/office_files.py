"""Documents and tables that look the way a Chinese office expects, in one call: write_document() and write_table().
For the agent's own scripts: install-vm.sh puts this file where the terminal's python3 finds it, guest/rules.txt tells the
model how to call it. Both print what is really in the saved file, so nothing has to be opened again to check it.
Checked by guest/tests/office_files_test.py."""
import math
import os
import re
import subprocess
import sys
import tempfile
import unicodedata
import zipfile
from pathlib import Path

BODY, HEAD, LATIN, CELLS = '宋体', '黑体', 'Times New Roman', '微软雅黑'   # Windows has these; here others stand in for them


def wide(text):
    return sum(2 if unicodedata.east_asian_width(c) in 'WFA' else 1 for c in str(text))


# ---- documents -------------------------------------------------------------------------------------
def _font(run, name, size, bold=None):
    from docx.oxml.ns import qn
    from docx.shared import Pt
    run.font.size, run.font.bold, run.font.name = Pt(size), bold, LATIN
    run._element.get_or_add_rPr().get_or_add_rFonts().set(qn('w:eastAsia'), name)


def _base(document):
    """A4, and the template's fonts and language, which are Japanese on many computers, replaced by Chinese ones."""
    from docx.oxml.ns import qn
    from docx.shared import Cm, Pt
    for page in document.sections:
        page.page_width, page.page_height = Cm(21), Cm(29.7)
        page.top_margin = page.bottom_margin = Cm(2.54)
        page.left_margin = page.right_margin = Cm(3.18)
    styles = document.styles
    for fonts in styles.element.iter(qn('w:rFonts')):
        for name in list(fonts.attrib):
            del fonts.attrib[name]
        for name, value in dict(ascii=LATIN, hAnsi=LATIN, cs=LATIN, eastAsia=BODY).items():
            fonts.set(qn('w:' + name), value)
    for lang in styles.element.iter(qn('w:lang')):
        lang.set(qn('w:eastAsia'), 'zh-CN')
    normal = styles['Normal']
    normal.font.name, normal.font.size = LATIN, Pt(12)
    normal.element.get_or_add_rPr().get_or_add_rFonts().set(qn('w:eastAsia'), BODY)
    normal.paragraph_format.space_before = normal.paragraph_format.space_after = Pt(0)
    normal.paragraph_format.line_spacing = 1.5


def _indent(paragraph):
    """Two characters, whatever the size of the letters."""
    from docx.oxml.ns import qn
    ind = paragraph._p.get_or_add_pPr().get_or_add_ind()
    ind.set(qn('w:firstLineChars'), '200')
    ind.set(qn('w:firstLine'), '480')


def _grid(document, rows):
    from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT, WD_TABLE_ALIGNMENT
    from docx.enum.text import WD_ALIGN_PARAGRAPH as TO
    from docx.shared import Cm, Pt
    columns = max(map(len, rows))
    rows = [[*map(str, r), *[''] * (columns - len(r))] for r in rows]
    table = document.add_table(len(rows), columns, 'Table Grid')
    table.alignment, table.autofit = WD_TABLE_ALIGNMENT.CENTER, False
    need = [max(wide(r[c]) for r in rows) * .23 + .8 for c in range(columns)]
    share = min(1, 14.6 / sum(need))
    for n, row in enumerate(rows):
        for c, text in enumerate(row):
            cell = table.cell(n, c)
            cell.width, cell.vertical_alignment = Cm(need[c] * share), WD_CELL_VERTICAL_ALIGNMENT.CENTER
            p = cell.paragraphs[0]
            p.paragraph_format.line_spacing, p.paragraph_format.space_before, p.paragraph_format.space_after = 1, Pt(3), Pt(3)
            # Right-align numbers followed by Chinese units or a currency sign.
            p.alignment = TO.CENTER if n == 0 else TO.RIGHT if re.fullmatch(r'[¥￥$]?\s?-?[\d,]+(\.\d+)?\s?[%元台个件]?', text.strip()) else TO.LEFT
            _font(p.add_run(text), BODY, 11, n == 0)
    document.add_paragraph().paragraph_format.line_spacing = .5


def write_document(path, title, content, sign=()):
    from docx import Document
    from docx.enum.text import WD_ALIGN_PARAGRAPH as TO
    from docx.shared import Pt
    content, sign = [content] if isinstance(content, str) else list(content), [sign] if isinstance(sign, str) else list(sign)
    document = Document()
    _base(document)
    if title:
        head = document.add_paragraph()
        head.alignment, head.paragraph_format.space_after, head.paragraph_format.keep_with_next = TO.CENTER, Pt(12), True
        _font(head.add_run(title), HEAD, 18, True)
    for n, part in enumerate(content):
        if not isinstance(part, str):
            _grid(document, part)
            continue
        for line in filter(None, map(str.strip, part.split('\n'))):
            p = document.add_paragraph()
            if line.startswith('#'):
                p.paragraph_format.space_before, p.paragraph_format.keep_with_next = Pt(6), True
                _font(p.add_run(line.lstrip('# ')), HEAD, 14, True)
                continue
            p.add_run(line)
            if not (n == 0 and line[-1] in ':：' and wide(line) <= 40):   # whom it is for stands at the edge
                _indent(p)
    for n, line in enumerate(sign):
        p = document.add_paragraph(line)
        p.alignment = TO.RIGHT
        if n == 0:
            p.paragraph_format.space_before = Pt(12)
    document.core_properties.author, document.core_properties.title, document.core_properties.comments = '', title or '', ''
    document.save(path)
    saved = Document(path)
    lines = [p.text for p in saved.paragraphs if p.text]
    print(f'Saved {path}. All text read back from the file, {len(re.sub(chr(92) + "s", "", "".join(lines)))} characters without tables:')
    print('\n'.join(lines))
    for table in saved.tables:
        print('\n'.join(' | '.join(c.text for c in row.cells) for row in table.rows))


# ---- tables ----------------------------------------------------------------------------------------
def _results(path):
    """sheet name -> cell -> what LibreOffice makes of its formulas. The file itself is not touched."""
    from openpyxl import load_workbook
    profile = Path.home() / '.cache/office-files'      # its own settings, so that an open window does not matter
    with tempfile.TemporaryDirectory() as folder:
        subprocess.run(['soffice', '-env:UserInstallation=' + profile.as_uri(), '--headless', '--norestore', '--convert-to', 'xlsx', '--outdir', folder, path],
                       check=True, capture_output=True, timeout=60)
        book = load_workbook(Path(folder) / Path(path).name, data_only=True)
        return {s.title: {c.coordinate: c.value for row in s.iter_rows() for c in row} for s in book.worksheets}


def _keep(path, results):
    """Writes the results next to the formulas, as Excel does. openpyxl can only write one of the two."""
    from openpyxl import load_workbook
    from xml.sax.saxutils import escape
    names, fresh = load_workbook(path).sheetnames, path + '.new'
    with zipfile.ZipFile(path) as old, zipfile.ZipFile(fresh, 'w', zipfile.ZIP_DEFLATED) as new:
        for item in old.infolist():
            data = old.read(item)
            if found := re.fullmatch(r'xl/worksheets/sheet(\d+)\.xml', item.filename):
                values = results.get(names[int(found[1]) - 1], {})

                def filled(cell):
                    value = values.get(cell[1])
                    if value is None:
                        return cell[0]
                    kind = ' t="b"' if isinstance(value, bool) else '' if isinstance(value, (int, float)) else ' t="e"' if str(value).startswith('#') else ' t="str"'
                    return f'<c r="{cell[1]}"{re.sub(chr(32) + "t=" + chr(34) + "[a-z]*" + chr(34), "", cell[2])}{kind}>{cell[3]}<v>{escape(str(int(value) if isinstance(value, bool) else value))}</v></c>'
                data = re.sub(r'<c r="([A-Z]+\d+)"([^>]*)>(<f\b[^>]*>[^<]*</f>)<v\s*(?:/>|></v>)</c>', filled, data.decode()).encode()
            new.writestr(item, data)
    os.replace(fresh, path)


def write_table(path, header, rows, sheet=None, add=False):
    from openpyxl import Workbook, load_workbook
    from openpyxl.styles import Alignment, Border, Font, Side
    from openpyxl.worksheet.properties import PageSetupProperties
    path, rows = str(path), [list(r) for r in rows]
    if add:
        book = load_workbook(path)
        page = book.create_sheet(sheet)
    else:
        book = Workbook()
        page = book.active
        page.title = sheet or 'Sheet1'
    for n, row in enumerate([list(header), *rows], 1):
        page.append([v.replace('{r}', str(n)) if isinstance(v, str) else v for v in row])
    book.calculation.fullCalcOnLoad = True
    book.save(path)
    results, trouble = {}, ''
    if any(c.data_type == 'f' for s in book.worksheets for row in s.iter_rows() for c in row):
        try:
            results = _results(path)
        except (OSError, subprocess.SubprocessError) as error:
            trouble = f' The results of the formulas could not be calculated here ({type(error).__name__}); Excel does it when the file is opened.'
    shown = {c.coordinate: results.get(page.title, {}).get(c.coordinate) if c.data_type == 'f' else c.value for row in page.iter_rows() for c in row}
    # Recognize Chinese total and average rows.
    line, total = Side(style='thin'), re.compile(r'\s*(合计|总计|共计|小计|平均)')
    for column in page.iter_cols():
        letter = column[0].column_letter
        numbers = [v for c in column[1:] if isinstance(v := shown[c.coordinate], (int, float)) and not isinstance(v, bool)]
        cents = any(v != int(v) for v in numbers) and all(abs(v - round(v, 2)) < 1e-9 for v in numbers)
        texts = [f'{v:.2f}' if cents and isinstance(v, (int, float)) else f'{v:.10g}' if isinstance(v, float) else str(v) for c in column if (v := shown[c.coordinate]) is not None]
        page.column_dimensions[letter].width = min(max([wide(part) for t in texts for part in t.split('\n')], default=4) * 1.15 + 3, 50)
        for c in column:
            value, first = shown[c.coordinate], c.row == 1
            number = isinstance(value, (int, float)) and not isinstance(value, bool)
            c.font = Font(name=CELLS, size=11, bold=first or bool(total.match(str(page.cell(c.row, 1).value or ''))))
            c.alignment = Alignment(horizontal='center' if first else 'right' if number else 'left', vertical='center', wrap_text=True)
            c.border = Border(left=line, right=line, top=line, bottom=line)
            if number and cents and c.number_format == 'General':
                c.number_format = '0.00'
    for n in range(1, page.max_row + 1):
        lines = max(sum(max(1, math.ceil(wide(t) * 1.15 / page.column_dimensions[c.column_letter].width)) for t in str(shown[c.coordinate] or '').split('\n')) for c in page[n])
        page.row_dimensions[n].height = 6 + 17 * lines
    page.page_setup.paperSize = 9
    page.page_setup.orientation = 'landscape' if sum(d.width for d in page.column_dimensions.values()) > 90 else 'portrait'
    page.page_setup.fitToWidth, page.page_setup.fitToHeight, page.sheet_properties.pageSetUpPr = 1, 0, PageSetupProperties(fitToPage=True)
    page.print_options.horizontalCentered, page.print_title_rows = True, '1:1'
    book.save(path)
    if results:
        _keep(path, results)
    plain, asked = load_workbook(path, data_only=True)[page.title], load_workbook(path)[page.title]
    print(f'Saved {path}, sheet {page.title}, read back from the file (result, then its formula):{trouble}')
    wrong = []
    for a, b in zip(plain.iter_rows(), asked.iter_rows()):
        print(f'{a[0].row}: ' + ' | '.join(('' if x.value is None else str(x.value)) + (f' ({y.value})' if y.data_type == 'f' else '') for x, y in zip(a, b)))
        wrong += [f'{y.coordinate} {x.value}' for x, y in zip(a, b) if y.data_type == 'f' and str(x.value).startswith('#')]
    if wrong:
        raise SystemExit('Formulas with an error: ' + '; '.join(wrong))

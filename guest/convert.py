"""convert.py FILE: prints {"text", "pictures", "cut"} and leaves the pictures next to the file. Runs in the virtual machine.

Someone checks finished work by this text, so no number may get lost: every sheet and every cell with its calculated value,
tables in documents, headers, footnotes, text boxes, and whatever only shows up in the printed layout (automatic numbering).
Needs poppler-utils, python3-openpyxl and LibreOffice. LibreOffice gets a profile of its own, apart from the open desktop's.
"""
import csv
import datetime
import json
from pathlib import Path
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
import zipfile

# Isolated Python does not add the script directory to the import path.
labels = json.loads(Path(__file__).with_name('convert-zh.json').read_text(encoding='utf-8'))
MAX_TEXT, MAX_PICTURES = 400_000, 10
source = Path(sys.argv[1]).resolve()
here = source.parent
W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
A = '{http://schemas.openxmlformats.org/drawingml/2006/main}'


def run(*args, limit=100):
    return subprocess.run([str(a) for a in args], capture_output=True, check=True, timeout=limit, stdin=subprocess.DEVNULL).stdout


def office(path, to):
    profile, out = here / 'profile', here / f'as-{to}'
    if not profile.exists():   # calculate every formula anew: files written by programs hold no results, or old ones
        (profile / 'user').mkdir(parents=True)
        (profile / 'user/registrymodifications.xcu').write_text('<?xml version="1.0" encoding="UTF-8"?>\n<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
            + ''.join(f'<item oor:path="/org.openoffice.Office.Calc/Formula/Load"><prop oor:name="{n}" oor:op="fuse"><value>0</value></prop></item>' for n in ('OOXMLRecalcMode', 'ODFRecalcMode'))
            + '<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item></oor:items>')
    run('soffice', f'-env:UserInstallation={profile.as_uri()}', '--headless', '--norestore', '--convert-to', to, '--outdir', out, path)
    made = out / (path.stem + '.' + to)
    if not made.exists():
        raise SystemExit('LibreOffice could not open it')
    return made


# ---- documents -------------------------------------------------------------------------------------
def words(node, lines):
    for child in node:
        kind = child.tag
        if kind == W + 'p':
            later = []
            line = inline(child, later)
            if line.strip():
                lines.append(line)
            for box in later:
                words(box, lines)
        elif kind == W + 'tbl':
            lines.append('')
            for row in child.findall(W + 'tr') + child.findall(f'{W}sdt/{W}sdtContent/{W}tr'):   # a table inside a cell comes with the cell
                cells = []
                for cell in row.findall(W + 'tc') + [c for s in row.findall(f'{W}sdt/{W}sdtContent') for c in s.findall(W + 'tc')]:
                    inner = []
                    words(cell, inner)
                    cells.append(' / '.join(x.strip() for x in inner if x.strip()))
                lines.append(' | '.join(cells))
            lines.append('')
        elif not kind.endswith('}Fallback'):
            words(child, lines)


def inline(node, later):
    out = ''
    for child in node:
        name = child.tag.rsplit('}', 1)[-1]
        if name == 't':
            out += child.text or ''
        elif name in ('tab', 'ptab'):
            out += '\t'
        elif name in ('br', 'cr'):
            out += '\n'
        elif name == 'noBreakHyphen':
            out += '-'
        elif name == 'txbxContent':
            later.append(child)
        elif name not in ('Fallback', 'del', 'moveFrom', 'pPr', 'rPr', 'instrText', 'delText'):
            out += inline(child, later)
    return out


def document(path):
    lines = []
    with zipfile.ZipFile(path) as pack:
        names = pack.namelist()
        for title, pattern in (('', r'word/document\d*\.xml'), (labels['header'], r'word/header\d*\.xml'), (labels['footer'], r'word/footer\d*\.xml'), (labels['footnote'], r'word/(foot|end)notes\.xml'), (labels['comment'], r'word/comments\.xml')):
            for name in sorted(n for n in names if re.fullmatch(pattern, n)):
                part = []
                words(ET.fromstring(pack.read(name)), part)
                if any(p.strip() for p in part):
                    lines += [title] * bool(title) + part
    return '\n'.join(lines)


def slides(path):
    lines = []
    with zipfile.ZipFile(path) as pack:
        names = [n for n in pack.namelist() if re.fullmatch(r'ppt/(slides/slide|notesSlides/notesSlide)\d+\.xml', n)]
        for name in sorted(names, key=lambda n: ('notes' in n, int(re.search(r'(\d+)\.xml', n)[1]))):
            lines.append((labels['notes'] if 'notes' in name else labels['slide']) + re.search(r'(\d+)\.xml', name)[1] + labels['page'])
            for node in ET.fromstring(pack.read(name)).iter():
                if node.tag == A + 'tr':
                    lines.append(' | '.join(''.join(t.text or '' for t in cell.iter(A + 't')) for cell in node.findall(A + 'tc')))
                elif node.tag.endswith('}txBody') and node.tag != A + 'txBody':
                    lines += [line for p in node.iter(A + 'p') if (line := ''.join(t.text or '' for t in p.iter(A + 't')).strip())]
    return '\n'.join(lines)


def also_printed(text, pdf):
    """Lines of the printed layout holding a number that the text has nowhere, such as automatic numbering."""
    numbers = re.compile(r'\d+(?:[.,:/-]\d+)*')
    known = set(numbers.findall(text))
    extra = list(dict.fromkeys(line.strip() for line in run('pdftotext', '-layout', pdf, '-').decode(errors='replace').splitlines() if set(numbers.findall(line)) - known))
    return text + (labels['layout'] + '\n'.join(extra) if extra else '')


# ---- tables ----------------------------------------------------------------------------------------
def shown(cell):
    value, style = cell.value, cell.number_format or ''
    if value is None:
        return ''
    if isinstance(value, bool):
        return 'TRUE' if value else 'FALSE'
    if isinstance(value, (int, float)):
        return f'{value * 100:.15g}%' if '%' in style else f'{value:.15g}'
    if isinstance(value, datetime.datetime):
        return value.strftime('%Y-%m-%d' if value.time() == datetime.time() else '%Y-%m-%d %H:%M:%S')
    return str(value).replace('\n', ' / ')


def workbook(path):
    from openpyxl import load_workbook
    from openpyxl.utils import get_column_letter
    lines, asked = [], load_workbook(path)   # the first reading has the results, this one the formulas
    for sheet in load_workbook(path, data_only=True).worksheets:
        lines.append(labels['sheet'].format(sheet.title) + ('' if sheet.sheet_state == 'visible' else labels['hidden']))
        notes, columns = [], 0
        rows = []
        for row in sheet.iter_rows():
            cells = [shown(c) for c in row]
            notes += [labels['cell_comment'].format(c.coordinate, c.comment.text) for c in row if c.comment]
            while cells and not cells[-1]:
                cells.pop()
            if cells:
                rows.append(f'{row[0].row}: ' + ' | '.join(cells))
                columns = max(columns, len(cells))
        if rows:
            first = sheet.min_column
            lines.append(labels['row'] + ' | '.join(get_column_letter(first + i) for i in range(columns)))
        made = [f'{c.coordinate} {getattr(c.value, "text", c.value)}' for row in asked[sheet.title].iter_rows() for c in row if c.data_type == 'f']
        if made:
            notes.append(labels['formula_count'].format(len(made)) + '；'.join(made[:200]) + (labels['more'] if len(made) > 200 else ''))
        elif rows:
            notes.append(labels['no_formulas'])
        lines += rows + notes + ['']
    with zipfile.ZipFile(path) as pack:   # text boxes and chart titles
        drawn = [t for n in pack.namelist() if re.fullmatch(r'xl/(drawings/drawing|charts/chart)\d+\.xml', n) for p in ET.fromstring(pack.read(n)).iter(A + 'p')
                 if (t := ''.join(x.text or '' for x in p.iter(A + 't')).strip())]
    return '\n'.join(lines + [labels['drawing']] * bool(drawn) + drawn)


# ---- the rest --------------------------------------------------------------------------------------
def pages(pdf):
    count = int(re.search(rb'Pages:\s+(\d+)', run('pdfinfo', pdf))[1])
    run('pdftoppm', '-png', '-scale-to', 1400, '-l', MAX_PICTURES, pdf, here / 'page')
    return sorted(p.name for p in here.glob('page-*.png')), count


def trimmed(pdf):
    """The same for sheets, without the empty paper around them: a small table on A4 would be too small to read."""
    from PIL import Image, ImageChops
    names, count = pages(pdf)
    for number, name in enumerate(names, 1):
        with Image.open(here / name) as image:
            size, box = image.size, ImageChops.invert(image.convert('L')).point(lambda v: 255 if v > 8 else 0).getbbox()
        if not box:
            continue
        left, top, right, low = max(0, box[0] - 12), max(0, box[1] - 12), min(size[0], box[2] + 12), min(size[1], box[3] + 12)
        more = min(3, 1600 / max(right - left, low - top))
        run('pdftoppm', '-png', '-singlefile', '-f', number, '-l', number, '-scale-to', round(max(size) * more), '-x', round(left * more), '-y', round(top * more),
            '-W', round((right - left) * more), '-H', round((low - top) * more), pdf, here / name.removesuffix('.png'))
    return names, count


def plain():
    data = source.read_bytes()
    if b'\0' in data[:4096] and not data.startswith((b'\xff\xfe', b'\xfe\xff')):
        raise SystemExit('not a text file')
    for code in ('utf-16',) if data.startswith((b'\xff\xfe', b'\xfe\xff')) else ('utf-8-sig', 'gb18030'):
        try:
            return data.decode(code)
        except UnicodeDecodeError:
            pass
    raise SystemExit('unknown text encoding')


def main():
    kind, text, pictures, count = source.suffix[1:], '', [], 0
    if kind in ('docx', 'docm', 'doc', 'odt', 'rtf', 'wps'):
        path = source if kind in ('docx', 'docm') else office(source, 'docx')
        pdf = office(path, 'pdf')
        text = also_printed(document(path), pdf)
        pictures, count = pages(pdf)
    elif kind in ('xlsx', 'xlsm', 'xls', 'ods', 'et'):
        path = office(source, 'xlsx')
        text = workbook(path)
        pictures, _ = trimmed(office(path, 'pdf'))
    elif kind in ('pptx', 'pptm', 'ppt', 'odp'):
        path = source if kind in ('pptx', 'pptm') else office(source, 'pptx')
        text = slides(path)
        try:
            pictures, count = pages(office(path, 'pdf'))
        except (SystemExit, subprocess.SubprocessError):
            pass   # without LibreOffice Impress there is only the text
    elif kind == 'pdf':
        text = run('pdftotext', '-layout', source, '-').decode(errors='replace').replace('\f', '\n')
        pictures, count = pages(source)
    elif kind in ('png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff'):
        from PIL import Image, ImageOps
        with Image.open(source) as image:
            image = ImageOps.exif_transpose(image).convert('RGB')
            image.thumbnail((1600, 1600))
            image.save(here / 'page-1.png')
        pictures = ['page-1.png']
    elif kind in ('csv', 'tsv'):
        text = '\n'.join(' | '.join(row) for row in csv.reader(plain().splitlines(), delimiter='\t' if kind == 'tsv' else ','))
    else:
        text = plain()
    cut = len(text) > MAX_TEXT or (count > MAX_PICTURES and len(text) < 50 * count)   # the second: scanned pages, where the pictures are all there is
    print(json.dumps(dict(text=text[:MAX_TEXT].strip(), pictures=pictures, cut=cut)))


main()

"""peek.py FILE: prints {"text"} of a document, a table or a text, in short, for the model to compare with what it wrote."""
import json
import sys
from itertools import islice
from pathlib import Path

MOST = 6000
path = Path(sys.argv[1])


def lines():
    kind = path.suffix.lower()
    if kind == '.docx':
        from docx import Document
        document = Document(path)
        for part in document.element.body.iterchildren():
            if part.tag.endswith('}p'):
                yield ''.join(t.text or '' if t.tag.endswith('}t') else '\t' if t.tag.endswith('}tab') else '\n' for t in part.iter() if t.tag.endswith(('}t', '}tab', '}br')))
            elif part.tag.endswith('}tbl'):
                for row in part.iter('{%s}tr' % part.nsmap['w']):
                    yield ' | '.join(''.join(t.text or '' for t in cell.iter('{%s}t' % part.nsmap['w'])) for cell in row.iter('{%s}tc' % part.nsmap['w']))
    elif kind == '.xlsx':
        from openpyxl import load_workbook
        for asked, plain in zip(load_workbook(path), load_workbook(path, data_only=True)):
            yield f'sheet {asked.title}:'
            for a, b in zip(asked.iter_rows(max_row=300, max_col=40), plain.iter_rows(max_row=300, max_col=40)):
                if cells := [f'{x.coordinate}={y.value}' + (f' ({x.value})' if x.data_type == 'f' else ' (text)' if x.data_type == 's' and x.value.replace('.', '').isdigit() else '') for x, y in zip(a, b) if x.value is not None]:
                    yield ' | '.join(cells)
    else:
        with open(path, 'rb') as file:
            data = file.read(MOST * 4)
        if b'\0' in data:
            raise ValueError
        yield data.decode('utf-8', 'replace')


text = ''
try:
    for line in islice(lines(), 2000):
        text += line + '\n'
        if len(text) > MOST:
            break
    said = dict(text=text[:MOST].removesuffix('\n') if len(text) <= MOST else text[:MOST], **dict(cut='only the beginning is shown') if len(text) > MOST else {})
except Exception:
    said = dict(note='Its content cannot be shown here. Look at it in its program.')
print(json.dumps(said, ensure_ascii=False))

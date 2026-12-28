"""Judges the files of tests/windows/whole.ts by reading them, without looking at what the AI says: python3 -I whole.py <folder>
Needs nothing beside Python. Prints one line per check."""
import re, sys, zipfile
from pathlib import Path
from xml.etree import ElementTree

out, bad = Path(sys.argv[1]), 0


def check(name, ok, more=''):
    global bad
    bad += not ok
    print('PASS' if ok else 'FAIL', name, more)


def words(path):
    with zipfile.ZipFile(path) as z:
        root = ElementTree.fromstring(z.read('word/document.xml'))
    ns = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
    return '\n'.join(''.join(t.text or '' for t in p.iter(ns + 't')) for p in root.iter(ns + 'p'))


def sheet(path):
    """Every number and text, also what formulas last gave (the stored value)."""
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        shared = [''.join(t.text or '' for t in s.iter() if t.tag.endswith('}t')) for s in ElementTree.fromstring(z.read('xl/sharedStrings.xml'))] if 'xl/sharedStrings.xml' in names else []
        rows = []
        for n in sorted(x for x in names if re.match(r'xl/worksheets/sheet\d+\.xml', x)):
            for row in ElementTree.fromstring(z.read(n)).iter():
                if row.tag.endswith('}row'):
                    cells = []
                    for c in row:
                        v = next((x.text for x in c.iter() if x.tag.endswith('}v')), None) or ''.join(x.text or '' for x in c.iter() if x.tag.endswith('}t'))
                        f = next((x.text for x in c.iter() if x.tag.endswith('}f')), None)
                        cells.append((shared[int(v)] if c.get('t') == 's' and v else v) + (f' [={f}]' if f else ''))
                    rows.append(cells)
        return rows


def one(name, end):
    found = [p for p in out.iterdir() if name in p.name and p.suffix.lower() == end]
    check(f'Found {name}{end}', len(found) == 1, str([p.name for p in out.iterdir()]) if len(found) != 1 else '')
    return found[0] if found else None


flat = lambda t: re.sub(r'[\s,，]', '', t)
failed = lambda: bad
if len(sys.argv) < 3:
    if p := one('Printer quotes', '.xlsx'):
        rows = sheet(p)
        for who, each, total in (('Acme', 6200, 18600), ('Beacon', 5800, 17400), ('Cedar', 7100, 21300)):
            row = next((r for r in rows if any(who in c for c in r)), [])
            nums = [float(m) for c in row for m in re.findall(r'^-?\d+(?:\.\d+)?', c)]
            stored = total in nums or any('[=' in c for c in row) and each in nums and 3 in nums and not any('[=' in c and c[0] != ' ' for c in row)
            check(f'{who} unit price {each} total {total}', each in nums and stored, str(row))
    if p := one('Meeting notice', '.docx'):
        t = flat(words(p))
        for name, pattern in (('July 3', r'July3|3July'), ('2 pm', r'2(:00)?p[.]?m|14:00'), ('large conference room on the third floor', r'(third|3rd)floor.*(conference|meeting)room|(conference|meeting)room.*(third|3rd)floor'), ('laptop', 'laptop')):
            check(f'Notice includes {name}', re.search(pattern, t, re.I) is not None)
        check('Notice fits one page', 20 < len(t) < 700, f'{len(t)} characters')
    if p := one('Recommendation', '.docx'):
        t = flat(words(p))
        check('Recommendation lists all three totals', all(n in t for n in ('18600', '17400', '21300')))
        check('Recommendation selects the second vendor', re.search(r'(recommend|choose|select)[^.]{0,40}Beacon|Beacon[^.]{0,40}(recommended|lowest|cheapest)', t, re.I) is not None)
        check('Recommendation fills about half a page', 60 < len(t) < 900, f'{len(t)} characters')
    sys.exit(bad > 0)

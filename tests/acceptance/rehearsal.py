"""Judges the files of a rehearsal by reading them: python3 -I rehearsal.py <a|b|c> <folder>. Needs nothing beside Python."""
import re, runpy, sys
from pathlib import Path

scene, out = sys.argv[1], Path(sys.argv[2])
sys.argv = ['whole.py', str(out), 'functions']
f = runpy.run_path(str(Path(__file__).parents[1] / 'windows/whole.py'))
check, words, sheet, one, flat = (f[k] for k in ('check', 'words', 'sheet', 'one', 'flat'))


def said(name, *patterns, most=700):
    p = one(name, '.docx')
    if not p:
        return
    t = flat(re.sub(r'(?<=\d),\s+(?=\d)', '; ', words(p)))
    for what in patterns:
        check(f'{name} includes {what}', re.search(what, t, re.I) is not None)
    check(f'{name} has the expected length', 15 < len(t) < most, f'{len(t)} characters')


def numbers(name, *wanted):
    p = one(name, '.xlsx')
    if not p:
        return
    rows = sheet(p)
    for who, *nums in wanted:
        row = next((r for r in rows if any(re.search(who, c, re.I) for c in r) and all(any(re.match(rf'[$]?{n}(\.0+)?( \[|$)', c.replace(',', '')) for c in r) for n in nums)), None)
        check(f'{name} - {who} {nums}', row is not None, '' if row else str([r for r in rows if any(re.search(who, c, re.I) for c in r)]))


if scene == 'a':
    if p := one('Roster', '.xlsx'):
        rows = [r for r in sheet(p) if any(re.fullmatch(r'G\d{3}', c) for c in r)]
        got = [next(c for c in r if re.fullmatch(r'G\d{3}', c)) for r in rows]
        check('List contains twelve unique entries', sorted(got) == [f'G{n:03}' for n in range(101, 113)], str(got))
        early = {r[0]: r for r in rows}
        dates = [('G103', 'July 1', '46204'), ('G107', 'July 2', '46205'), ('G110', 'July 3', '46206')]
        check('Keep the earliest registration', all(any(day in c or serial in c for c in early.get(who, [])) for who, day, serial in dates), str([early.get(k) for k, _, _ in dates]))
    said('Headcount', r'Sales\D{0,8}5', r'Engineering\D{0,8}4', r'Administration\D{0,8}3', '12')
    said('Training Notice', r'Aug(?:ust)?12', r'(?<!\d)0?9(?::00|am)', r'(second|2nd)floor', 'trainingroom', 'badge')
elif scene == 'b':
    said('Stocktake', r'Sept?(?:ember)?5', r'noship|ship\w{0,12}(?:suspend|pause|stop|halt)|(?:suspend|pause|stop|halt)\w{0,5}ship', 'JamieLee', '8021')
    numbers('Expenses', ('train|rail', 553), ('hotel|lodging|accommodation', 840), ('meal', 300), ('total', 1693))
    said('First Day', r'9(?::00|am)', 'badge', r'10(?::00|am)', 'computer|laptop', r'2(?::00)?pm|14:00', '301', most=900)
elif scene == 'c':
    numbers('Budget', ('bus|coach', 3000), ('lunch', 1440), ('ticket|admission', 2040), ('total', 6480))
    said('Funding Request', '3000', '1440', '2040', '6480', most=900)
    said('Summary', '6480', most=125)
    if p := one('Itinerary', '.xlsx'):
        t = flat(' '.join(' '.join(r) for r in sheet(p))).lower()
        for what in ('meet|gather', 'park', 'lunch', 'return|headback'):
            check(f'Itinerary includes {what}', re.search(what, t) is not None)
sys.exit(f['failed']() > 0)

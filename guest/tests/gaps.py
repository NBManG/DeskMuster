"""python3 guest/tests/gaps.py <daemon log> ...: what happened between one answer of the model and the next question, from the `took:` lines.
The parts of a gap: tools (with the requests to the controllers inside them), and the rest, which is NOCA and the guard."""
from collections import defaultdict
from statistics import median
import sys

for name in sys.argv[1:]:
    rows = []
    for line in open(name, encoding='utf-8'):
        if 'took: ' in line:
            begun, seconds, what = line.split('took: ')[1].strip().split(' ', 2)
            rows.append((float(begun), float(seconds), what))
    rows.sort()
    models = [r for r in rows if r[2] == 'model']
    gaps = [(b[0] - a[0] - a[1], a[0] + a[1], b[0]) for a, b in zip(models, models[1:])]
    if not gaps:
        continue
    sizes = [g[0] for g in gaps]
    print(f'{name}: {len(models)} calls, {sum(m[1] for m in models):.0f} s; {len(gaps)} gaps, {sum(sizes):.0f} s, median {median(sizes):.2f}, longest {max(sizes):.2f}, over 2.5 s: {sum(s > 2.5 for s in sizes)}')
    total = defaultdict(lambda: [0, 0])
    for size, since, until in gaps:
        inside = [r for r in rows if r[2] != 'model' and since - .02 <= r[0] < until]
        for r in inside:
            total[r[2]][0] += 1
            total[r[2]][1] += r[1]
        rest = size - sum(r[1] for r in inside if r[2].startswith('tool '))
        total['rest'][0] += 1
        total['rest'][1] += rest
        if size > 2.5:
            print(f'  {size:.2f} s: rest {rest:.2f}, ' + ', '.join(f'{r[2]} {r[1]:.2f}' for r in inside if r[1] >= .1))
    for what, (n, seconds) in sorted(total.items(), key=lambda x: -x[1][1]):
        print(f'  {what}: {n} times, {seconds:.1f} s, {seconds / n:.2f} each')

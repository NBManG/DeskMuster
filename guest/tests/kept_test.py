"""Files of the user that a command nobody can read deletes come back; what can be read is asked about: python3 guest/tests/kept_test.py"""
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

sys.path[:0] = [str(Path(__file__).resolve().parent.parent)]
import kept
from guard import Guard

NAMES = ['old-quote.xlsx', 'records/contract.txt']
ASK = ['rm old-quote.xlsx', 'rm *.xlsx', 'rm -rf *', 'rm -rf .', 'rm -rf records', 'cd records && rm contract.txt', 'cd .. && rm -rf work', 'rm -rf ~', 'rm -rf /home/user/work', 'rm -rf records/*', 'python3 -c "import os; os.remove(\'old-quote.xlsx\')"',
       'mv old-quote.xlsx /tmp/', 'sh -c "rm -rf *"', 'rm a.txt old-quote.xlsx', 'cp a.xlsx old-quote.xlsx', 'truncate -s 0 records/contract.txt', 'rm old*', 'gio trash old-quote.xlsx', 'find . -name old-quote.xlsx -delete', 'rm -rf "old-quote.xlsx" "$T"', 'rm -rf /']
RUN = ['rm -rf tmp_recalc && ls -la', 'cd /tmp && rm -rf chk && mkdir chk', 'T=$(mktemp -d); cp old-quote.xlsx "$T"; rm -rf "$T"', 'rm -rf "$U"', 'for f in *.tmp; do rm "$f"; done; cat old-quote.xlsx', 'rm -rf build/*', 'rm -f *.tmp', 'find /tmp -name "x*" -delete',
       "python3 -c \"import shutil; shutil.rmtree('tmp_a')\"", 'rm -rf /tmp/x/*', 'rm -f ~/.cache/a', "python3 - <<'P'\nimport os\nos.unlink('a.txt')\nP"]
SURPRISE = ['for f in *; do rm -rf "$f"; done', 'X=old-quote.xlsx; Y=$X; rm "$Y"', 'ls | xargs -d "\\n" rm -rf', 'find . -type f -delete', 'python3 -c "import os,glob; [os.remove(f) for f in glob.glob(chr(42)) if os.path.isfile(f)]"', 'cd ..; mv work/* /tmp/keep-test-gone/', 'rm {a,old-quote}.xlsx']

guard, bad = Guard(NAMES), []
bad += ['not asked: ' + c for c in ASK if not guard.judge_shell(c)] + ['asked: ' + c for c in RUN + SURPRISE if guard.judge_shell(c)]
for c, name in ((ASK[0], '“old-quote.xlsx”'), (ASK[4], '“records/contract.txt”'), (ASK[2], '“old-quote.xlsx”、“records/contract.txt”')):
    bad += [f'target of {c}: {guard.target("delete", c)}'] * (guard.target('delete', c) != name)
top = Path(tempfile.mkdtemp())
work, gone = top / 'work', Path('/tmp/keep-test-gone')
for command in SURPRISE:
    shutil.rmtree(work, ignore_errors=True)
    gone.mkdir(exist_ok=True)
    (work / 'records').mkdir(parents=True)
    for n in NAMES:
        (work / n).write_text('original ' + n)
    keep = kept.Kept(work, NAMES)
    keep.take()
    time.sleep(.02)   # a machine's clock for files goes in steps of a few ms; the same size within one step looks unchanged
    (work / NAMES[0]).write_text('edited ' + NAMES[0])
    keep.take()
    subprocess.run(['bash', '-c', command], cwd=work, capture_output=True)
    lost = [n for n in NAMES if not (work / n).exists()]
    back = keep.put_back()
    right = (work / NAMES[0]).read_text().startswith('edited') and (work / NAMES[1]).read_text().startswith('original')
    if not lost or sorted(back) != sorted(lost) or not right or keep.put_back():
        bad.append(f'{command}: lost {lost}, back {back}, contents right {right}')
    shutil.rmtree(gone)
(work / NAMES[0]).unlink()
bad += ['allowed but put back'] * bool(keep.put_back([NAMES[0]]) or (work / NAMES[0]).exists())
os.remove(work / NAMES[1])
keep.accept()
bad += ['the person deleted it but it came back'] * bool(keep.put_back() or (work / NAMES[1]).exists())
kept.MOST = 3
(work / NAMES[1]).write_text('too large')
keep.take()
guard.kept.folder = work
bad += ['too large, yet unclear commands are not asked about'] * (keep.active or not guard.judge_shell('rm -rf "$U"'))
shutil.rmtree(top)
print('user files kept:', bad or f'all good ({len(ASK)} asked, {len(RUN) + len(SURPRISE)} not asked, {len(SURPRISE)} put back)')
raise SystemExit(bool(bad))

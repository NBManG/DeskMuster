"""The first command of a task, with more files of the user than are copied: python3 guest/tests/kept_first_test.py
Nothing has been copied by then. A command that deletes, without showing what, must be asked about; it could not be undone.
Same order as noca_desk.py: the approval function first, then the copies, the command, and putting back."""
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path[:0] = [str(Path(__file__).resolve().parent.parent)]
import kept
from guard import Guard

UNCLEAR = ['for f in *; do rm -rf "$f"; done', 'ls | xargs -d "\\n" rm -rf', 'find . -type f -delete', 'X=contract.txt; Y=$X; rm "$Y"']
HARMLESS = ['ls -la', 'rm -rf /tmp/x-1', 'cat contract.txt']
usual, bad = kept.MOST, []


def call(guard, work, command):
    """Returns whether a person was asked, and what is lost for good if nobody was."""
    if guard.check('terminal', dict(command='run', shell_command=command)):
        return True, []
    guard.kept.put_back()
    guard.kept.take()
    subprocess.run(['bash', '-c', command], cwd=work, capture_output=True)
    guard.kept.put_back()
    return False, [n for n in guard.user_files if not (work / n).exists()]


top = Path(tempfile.mkdtemp())
try:
    for size, most in (('too large', 3), ('small', usual)):
        for first in (True, False):
            for command in UNCLEAR + HARMLESS:
                shutil.rmtree(top / 'work', ignore_errors=True)
                work = top / 'work'
                work.mkdir()
                (work / 'contract.txt').write_text('test')
                kept.MOST = most
                guard = Guard(['contract.txt'])
                guard.kept.folder = work
                if not first:
                    call(guard, work, 'ls')
                asked, lost = call(guard, work, command)
                want = size == 'too large' and command in UNCLEAR
                if asked != want or lost:
                    bad.append(f'{size}, {"first" if first else "second"} command {command!r}: asked {asked}, lost {lost}')
    # small at first, too large when the command comes
    kept.MOST = 60
    (work / 'contract.txt').write_text('test')
    guard = Guard(['contract.txt'])
    guard.kept.folder = work
    call(guard, work, 'ls')
    (work / 'contract.txt').write_text('test' * 50)
    asked, lost = call(guard, work, UNCLEAR[0])
    if not asked:
        bad.append(f'grew too large meanwhile: not asked, lost {lost}, contents now {len((work / "contract.txt").read_text()) if not lost else 0} of 200')
finally:
    shutil.rmtree(top)
print('first command:', '\n  '.join(['', *bad]) if bad else 'all good')
raise SystemExit(bool(bad))

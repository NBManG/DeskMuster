"""Files that lay on the computer before the task: deleting them is asked about, moving them is not, and what no text shows comes back.
python3 guest/tests/there_test.py"""
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import zh_there as zh

sys.path[:0] = [str(Path(__file__).resolve().parent.parent)]
from guard import Guard, question
from kept import There

from zh_there import ASK, OLDER, RUN

bad = []
for given in ((), ('contract.docx',)):
    guard = Guard(given, OLDER)
    for command, name in ASK.items():
        found = guard.judge_shell(command)
        if name and (not found or f'“{name}”' not in question(found) or name not in found['names']) or found and zh.EXISTING not in question(found):
            bad.append(f'{given} {command}: {found and question(found)}')
    # With a given file "rm *" is asked about wherever it runs, as before.
    bad += [f'{given} asked: {c}: {question(f)}' for c in RUN if not (given and 'cd /tmp/x' in c) and (f := guard.judge_shell(c))]
assert question(Guard(('contract.docx',), OLDER).judge_shell(zh.REMOVE_BOTH)).startswith(zh.CONFIRM_BOTH)
many = Guard((), {zh.long_name(i): zh.long_path(i) for i in range(99)}).judge_shell(zh.CLEAR_DOWNLOADS)
assert zh.MANY in question(many) and len(question(many)) < 340 and len(many['names']) == 99, question(many)
assert not Guard().judge_shell(zh.CLEAR_DOWNLOADS)

# What no text shows, with real files.
top = Path(tempfile.mkdtemp())


def fresh():
    shutil.rmtree(top, ignore_errors=True)
    files = {}
    for n in (zh.DOWNLOAD_A, zh.DOWNLOAD_B, zh.DOCUMENT_A, zh.OLD_DOCUMENT):
        (top / n).parent.mkdir(parents=True, exist_ok=True)
        (top / n).write_text('original ' + n)
        files[n] = str(top / n)
    return There(files)


def contents():
    return sorted(p.read_text() for p in top.rglob('*') if p.is_file())


for command, back in ((zh.REMOVE_LOOP, [zh.DOWNLOAD_A, zh.DOWNLOAD_B]), (zh.REMOVE_GLOB, [zh.OLD_DOCUMENT]),
                      (zh.ARCHIVE, []), (zh.RENAME, []), (zh.MOVE_DELETE, [zh.DOWNLOAD_B]), (zh.MOVE_LOOP, [str(top / zh.ORIGINAL)])):
    there = fresh()
    before = contents()
    subprocess.run(['bash', '-c', command], cwd=top, check=True)
    got = there.put_back()
    if sorted(got) != back or contents() != before or there.put_back():
        bad.append(f'{command}: back {got}, {contents()}')
there = fresh()
(top / 'new').write_text('new')
os.replace(top / 'new', top / zh.DOWNLOAD_A)   # what a program does that saves
bad += ['a saved file was taken for a lost one'] * bool(there.put_back())
there.take()
os.remove(top / zh.DOWNLOAD_A)
bad += ['not the last contents'] * (there.put_back() != [zh.DOWNLOAD_A] or (top / zh.DOWNLOAD_A).read_text() != 'new')
os.remove(top / zh.DOWNLOAD_A)
bad += ['allowed but put back'] * bool(there.put_back([zh.DOWNLOAD_A]) or (top / zh.DOWNLOAD_A).exists())
os.remove(top / zh.DOWNLOAD_B)
there.accept()
bad += ['the person deleted it but it came back'] * bool(there.put_back())
guard = Guard((), there.files)
os.rename(top / zh.DOCUMENT_A, top / 'x.pdf')
assert guard.there.moved(zh.DOCUMENT_A) and not guard.there.put_back()
assert not guard.older(zh.remove_doc(top)) and guard.older(zh.remove_download(top))   # it is not there any more
shutil.rmtree(top)
print('files from before:', '\n'.join(bad) or f'all good ({len(ASK)} asked, {len(RUN)} not asked)')
raise SystemExit(bool(bad))

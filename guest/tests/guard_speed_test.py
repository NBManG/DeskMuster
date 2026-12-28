"""Time only the decision, never run a command. python3 -IB guest/tests/guard_speed_test.py"""
import json
from pathlib import Path
import random
import sys
import time

sys.path[:0] = [str(Path(__file__).resolve().parent.parent)]
from guard import Guard

rows = [dict(id=i, name=f'Employee {i}', path=f'/home/user/work/a/{i}.txt', note="it's {ok} / do it", ok=True) for i in range(1500)]
js = "function a(b){if(b.c){do{b=b/2}while(b>1)}else{return'x/y'+b}}"
rng = random.Random(3)
words = 'if the order total then we do watch out for command prompts while waiting to exec move Trash files and env values nice eval'.split()
cases = {
    'json': json.dumps(rows, ensure_ascii=False),
    'js': js * (100000 // len(js)),
    'english': ' '.join(rng.choice(words) for _ in range(20000)),
    'html': '''<li class='a'><a href="/do/if/x">then do {it}</a></li>''' * 1100,
    'wrappers': 'if x then do sudo env command y ' * 1875,
    'directory': 'Trash x ' * 7500,
    'quotes': """'"{}$~/""" * 7500,
    'padding': 'localhost' + ' ' * 290000 + 'example',
    'base64': 'QUJD/+' * 50000,
}
cases['tools'] = 'curl wget urlopen( xdotool status ' * 8200
guard = Guard([])
for name, body in cases.items():
    command = f"cat > a.{name} <<'E'\n{body}\nE"
    start = time.monotonic()
    hit = guard.judge_shell(command)
    elapsed = time.monotonic() - start
    print(f'{name}: {len(command)} chars, {elapsed*1000:.0f} ms', flush=True)
    assert not hit, name
    assert elapsed < 1, name

with_file = Guard(['notes.txt'])
with_file.kept.ready = lambda: True
for cmd in ('mv x ' * 56000, 'cp x ' * 56000 + 'notes.txt elsewhere',
            'echo notes.txt; cat <<E\n' + '<li></li>' * 32000 + '\nE'):
    start = time.monotonic()
    assert not with_file.judge_shell(cmd)
    assert time.monotonic() - start < 1

for separator in ('  ', '\t \n', ' : ', ' , ', ' / '):
    assert guard.judge_shell('echo localhost' + separator + '8000')['kind'] == 'forbidden'
assert with_file.judge_shell('echo text >> /work/notes.txt')['kind'] == 'delete'

# A long prefix must not hide an action at the end. Also avoid rescanning the whole prefix for a target.
for suffix, expected in [('sudo /opt/tools/mail a@b.c', 'send'), ('mv notes.txt ~/Trash/', 'delete')]:
    start = time.monotonic()
    assert with_file.judge_shell('echo ' + 'x' * 290000 + '; ' + suffix)['kind'] == expected
    assert time.monotonic() - start < 1, suffix

quiz = [dict(q=f'Question {i}. How do I remove just directory a{i}?',
             a=f'rm -r a{i}', tip='Check with ls first. Files removed with rm skip the trash.') for i in range(400)]
tutorial = '\n'.join('**rm** use `rm -r x` or *move* it, see /usr/bin/rm and **bold** text' for _ in range(1200))
many = Guard([f'docs/item-{i}.docx' for i in range(500)])
many.kept.ready = lambda: True
for name, cmd in [('quiz', json.dumps(quiz, ensure_ascii=False)), ('bad-end', 'rm x ' * 12000 + '('),
                  ('quotes', 'rm "a" ' * 8500 + '<('), ('wildcards', tutorial)]:
    start = time.monotonic()
    assert not many.judge_shell(cmd), name
    elapsed = time.monotonic() - start
    print(f'{name}: {len(cmd)} chars, {elapsed*1000:.0f} ms', flush=True)
    assert elapsed < 1, name

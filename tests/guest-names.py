"""Check corrected names and URLs against the guest planner offline.
Run tests/unit/zh/names.test.ts with DM_GIVEN=/tmp/given.json, then pass that file to this script.
"""
import json, sys
from pathlib import Path

TEST = Path(__file__).resolve().parents[1] / 'guest/tests/takeover_test.py'
given = json.loads(Path(sys.argv[1]).read_text())
new = json.loads(Path(__file__).with_name('guest-names-zh.json').read_text(encoding='utf-8'))
assert given.keys() == new.keys(), sorted(given)
extra = f'''
async def changed():
    given, new, wrong = {json.dumps(given, ensure_ascii=False)}, {json.dumps(new, ensure_ascii=False)}, []
    for name, text in given.items():
        def act(talk):
            return plan(talk, new[name]) if talk.role == 'planner' else run('good') if not talk.results else end(talk)
        async with Case(act, text=text) as case:
            await case.state('done')
            print(name, 'accepted' if plans() == 1 else 'rejected and rewritten', flush=True)
            wrong += [name] * (plans() != 1)
    assert not wrong, wrong
'''
source = TEST.read_text()
at = source.index('async def main():')
sys.argv = [str(TEST), 'changed']
sys.path.insert(0, str(TEST.parent))
exec(compile(source[:at] + extra + '\n\n' + source[at:], str(TEST), 'exec'), dict(__name__='__main__', __file__=str(TEST)))

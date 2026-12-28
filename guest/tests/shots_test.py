"""A new task clears the screenshots and history of the ones before; the history NOCA writes down holds no pictures: NOCA_KIT=<opt> python3 -B guest/tests/shots_test.py"""
import asyncio
import io
import os
import tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from batch import guard   # noqa: F401  sets the paths
import daemon
import noca_desk
import pictures
from noca_agent import compaction, executor, visual_tools
from noca_agent.executor import Observation
from noca_agent.store import Store
from PIL import Image
from pydantic_ai import BinaryContent, ModelRetry
from pydantic_ai.messages import ModelMessagesTypeAdapter, ModelRequest, ModelResponse, TextPart, ToolCallPart, ToolReturnPart, UserPromptPart

BIG = io.BytesIO()
Image.frombytes('RGB', (300, 200), os.urandom(180000)).save(BIG, 'PNG')
BIG = BIG.getvalue()


def shots(folder, count, first=0):
    folder.mkdir(parents=True, exist_ok=True)
    names = [f'obs-{i:032x}-0.png' for i in range(first, first + count)]
    for i, name in enumerate(names, first):
        (folder / name).write_bytes(BIG)
        os.utime(folder / name, (1000 + i, 1000 + i))
    return names


def test_kept():
    """The last screenshot of a finished step stays: the model may copy it into the work folder much later. Of a step that failed only what it cites."""
    desk = object.__new__(daemon.Desk)
    desk.task, desk.keep, desk.journal = dict(id='t', plan=[dict(id='a', text='a'), dict(id='b', text='b')]), lambda: None, SimpleNamespace(add=lambda *_, **__: None)
    for ident, status, latest in (('a', 'completed', 'obs-1'), ('b', 'failed', 'obs-2')):
        desk.latest = latest
        desk.watch('saved', plan=None, started=(), results=[SimpleNamespace(step_id=ident, status=status, output=SimpleNamespace(evidence=['obs-0']))])
    assert desk.task['kept'] == ['obs-0', 'obs-1'], desk.task


def test_thin(top):
    """More than the limit: the oldest go, but not what a step or a question rests on, and NOCA goes on all the same."""
    names = shots(top, 60)
    (top / 'vision-1.json').write_bytes(BIG)
    os.utime(top / 'vision-1.json', (1000, 1000))
    (top / 'context-1.json').write_text('[1, 2]')
    of = lambda name: name.rsplit('-', 1)[0]
    pictures.thin(top, most=61 * len(BIG))
    assert not any(pictures.gone(top / n) for n in names)
    with open(top / names[0], 'rb') as reading:   # somebody is in the middle of it
        reading.read(10)
        pictures.thin(top, [of(names[1]), of(names[3])], most=60 * len(BIG))
        assert BIG[10:] == reading.read()
    left = [n for n in names if not pictures.gone(top / n)]
    assert left == [names[1], names[3], *names[14:]] and all((top / n).is_file() for n in names) and Image.open(top / names[0]).size == (1, 1), left   # 48 of 61 fit
    assert (top / 'vision-1.json').read_text() == '[]' and (top / 'context-1.json').read_text() == '[1, 2]' and len(list(top.iterdir())) == 62   # nothing half written stays
    pictures.thin(top, most=len(BIG))
    assert [n for n in names if not pictures.gone(top / n)] == names[-40:]     # the latest stay whatever they take
    # NOCA misses nothing, and does not show or look at a dot.
    row = lambda name: Observation(of(name), 'computer', 'c', {}, [str(top / name)], artifact_media_types={str(top / name): 'image/png'})
    old, new = row(names[0]), row(names[-1])
    assert not Store._missing(SimpleNamespace(observations=[old, new], archives=[]))
    for module in (executor, visual_tools):
        assert module.select_artifact(new, None) == (0, str(top / names[-1]))
        try:
            module.select_artifact(old, None)
            raise SystemExit('an old screenshot was given out')
        except ModelRetry as said:
            assert 'Take a new one' in str(said)
    desk = object.__new__(noca_desk.DeskOrchestrator)
    desk.plan = SimpleNamespace(steps=[SimpleNamespace(id='s')])
    many = [row(n) for n in names]
    desk.results = dict(s=SimpleNamespace(observations=many, output=SimpleNamespace(evidence=[o.id for o in many[:5] + many[-12:]])))
    assert [path for _, path, _ in desk._evidence_images()] == [str(top / n) for n in names[-8:]]


def test_while_it_works(top):
    """The daemon looks every ten screenshots, by itself, and knows what is used."""
    names, desk, done = shots(top, 60), object.__new__(daemon.Desk), []
    desk.task, desk.journal, desk.guard = dict(id='t', used=dict(actions=0), plan=[dict(id='s')]), SimpleNamespace(add=lambda *a, **k: None), None
    desk.keep = desk.person = lambda: None
    of = lambda name: name.rsplit('-', 1)[0]

    async def go():
        for i, name in enumerate(names[:20]):
            desk.watch('audit', phase='executor', step='s', event=dict(event='tool_finished', tool='computer', artifacts=[str(top / name)]))
            if i == 2:
                desk.show('asking', question=dict(id='q'))
                desk.watch('saved', status='running', reason='x', plan=None, started=(), results=[SimpleNamespace(step_id='s', status='completed', output=SimpleNamespace(evidence=[of(names[5])]))])
        await desk.thinning
    with patch.object(pictures, 'thin', lambda folder, used: done.append((folder, used))):
        asyncio.run(go())
    assert done and all(row == (top, [of(names[2]), of(names[5])]) for row in done), done


def test_archive(top):
    """The archive without pictures reads the same as NOCA's own."""
    picture = BinaryContent(data=BIG, media_type='image/png')
    messages = [ModelRequest(parts=[UserPromptPart('Aufgabe')])]
    for i in range(6):
        messages += [ModelResponse(parts=[TextPart('ok'), ToolCallPart('computer', dict(action='screenshot'), tool_call_id=str(i))]),
                     ModelRequest(parts=[ToolReturnPart('computer', dict(a=[picture, 'x'], text='page'), tool_call_id=str(i)), UserPromptPart(['inspect', picture])])]
    before = ModelMessagesTypeAdapter.dump_json(messages)
    own, ours = 'context-' + 'a' * 32 + '.json', 'context-' + 'b' * 32 + '.json'
    (top / own).write_bytes(before)
    (top / ours).write_bytes(compaction.ModelMessagesTypeAdapter.dump_json(messages))
    assert (top / ours).stat().st_size < 10000 < 12 * len(BIG) < (top / own).stat().st_size and ModelMessagesTypeAdapter.dump_json(messages) == before   # what the model sees is untouched
    for i in range(len(messages)):
        a, b = (compaction.read_archive(top, n, i) for n in (own, ours))
        assert dict(a, archive_id='') == dict(b, archive_id=''), (a, b)

    async def whole():
        async def summarize(prefix):
            return 'summary'
        made = noca_desk.Compaction(20000, top / 'new', summarize, lambda *a, **k: None)
        return await made.process(None, messages * 4)
    after = asyncio.run(whole())
    (archive,) = (top / 'new').glob('context-*.json')
    assert archive.stat().st_size < 40000 and archive.name in compaction.archive_lineage(after) and str(after).count('BinaryContent(') > 0


def test_clear(top):
    """The whole way: three tasks one after the other, and what GET /v1/shots gives."""
    from starlette.testclient import TestClient
    state, mark = top / 'state', b'mine'
    desk = object.__new__(daemon.Desk)
    desk.task = desk.token = desk.guard = None
    desk.store, desk.keep = lambda: SimpleNamespace(list_tasks=lambda: []), lambda: None
    desk.show = lambda what, **_: desk.task.update(state=what)
    desk.begin, desk.older = lambda: None, lambda *a: {}
    history = state / 'noca/history'
    history.mkdir(parents=True)

    def work(name):
        """What NOCA leaves behind."""
        folder = state / f'noca/workspace/{name}.1/artifacts'
        names = shots(folder, 30, dict(t1=0, t2=100, t3=200)[name])
        (folder / 'context-1.json').write_bytes(mark)
        (folder / 'vision-1.json').write_bytes(mark)
        (folder.parent / 'draft.txt').write_bytes(mark)
        (history / f'{name}.json').write_bytes(mark)
        return folder, names

    def left(folder):
        return sorted(p.name for p in folder.iterdir())

    async def start(name):
        await desk.start(dict(id=name, text='x', model=dict(name='m', token='t')))
    with patch.multiple(daemon, STATE=state, THERE=state / 'there.json'):
        asyncio.run(start('t1'))
        one, first = work('t1')
        try:
            asyncio.run(start('t2'))
            raise SystemExit('two tasks at once')
        except daemon.Bad:
            assert len(left(one)) == 32 and (history / 't1.json').exists()   # it is still being worked on: nothing goes
        desk.task['state'] = 'done'
        with open(one / first[0], 'rb') as reading:   # somebody is in the middle of it
            reading.read(10)
            asyncio.run(start('t2'))
            assert reading.read() == BIG[10:]
        assert left(one) == first[-10:] and not list(history.iterdir()) and (one.parent / 'draft.txt').read_bytes() == mark
        two, second = work('t2')
        desk.watchful()   # this program starts anew in the middle: that is no new task
        assert len(left(two)) == 32 and left(one) == first[-10:]
        desk.task['state'] = 'failed'
        asyncio.run(start('t3'))
        three, third = work('t3')
        assert not left(one) and left(two) == second[-10:] and len(left(three)) == 32 and [p.name for p in history.iterdir()] == ['t3.json']
        web = TestClient(daemon.app(desk))
        for name, code in ((first[-1], 404), (second[0], 404), (second[-1], 200), (third[0], 200)):
            answer = web.get('/v1/shots/' + name)
            assert answer.status_code == code and ('no_shot' in answer.text if code == 404 else answer.content == BIG), (name, answer.status_code, answer.text[:80])


with tempfile.TemporaryDirectory() as name:
    test_kept()
    for test in (test_thin, test_while_it_works, test_archive, test_clear):
        (Path(name) / test.__name__).mkdir()
        test(Path(name) / test.__name__)
print('screenshots: those of earlier tasks are cleared, the running one stays under its limit and keeps what is used, the written history holds text only')

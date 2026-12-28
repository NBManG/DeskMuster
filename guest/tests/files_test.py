"""Which files the host gets and which not: the real daemon and its real routes, in a home folder of our own.
NOCA_KIT=<opt> python3 -B guest/tests/files_test.py"""
import asyncio
import json
import os
from pathlib import Path
import shutil
import tempfile
import time
from unittest.mock import patch
from urllib.parse import quote

TOP = Path(tempfile.mkdtemp())
os.environ.update(HOME=str(TOP), XDG_RUNTIME_DIR=str(TOP), DM_STATE=str(TOP / 'state'))
import batch   # noqa: F401  the paths
import daemon
import httpx
from files_zh import desktop, downloads, documents, pictures, cancel, previous

for name in (f'work/{desktop}', f'{desktop}/docs', documents, 'private'):
    (TOP / name).mkdir(parents=True)
for name, text in {'work/a.txt': 'work', f'work/{desktop}/duplicate.txt': 'work copy', f'{desktop}/duplicate.txt': 'desktop copy', f'{desktop}/notice.txt': 'notice', f'{desktop}/docs/inside.txt': 'inside', f'{documents}/b.txt': documents, 'private/sample.txt': 'private'}.items():
    (TOP / name).write_text(text)
(TOP / f'{desktop}/link.txt').symlink_to(TOP / 'private/sample.txt')
(TOP / f'{desktop}/private').symlink_to(TOP / 'private')
(TOP / downloads).symlink_to(TOP / 'private')          # the folder itself is a link
(TOP / 'work/alias.txt').symlink_to(TOP / 'private/sample.txt')


def folder_window():
    """The folder shown at the end: one window for one folder, however many tasks end there."""
    there = {'1': f'1 0 host {desktop}'}

    def run(args, **_):
        return type('Done', (), dict(stdout='\n'.join(there.values())))

    def popen(args, **_):
        there[str(len(there) + 1)] = f"{len(there) + 1} 0 host {args[1].rsplit('/', 1)[1]} - Thunar"
    reading = daemon.reading
    with patch.object(reading.subprocess, 'run', run), patch.object(reading.subprocess, 'Popen', popen), patch.object(reading.time, 'sleep', lambda s: None):
        first = reading.open_folder(f'/x/{downloads}', lambda: True)
        assert first == (f'/x/{downloads}', '2') and reading.open_folder(f'/x/{downloads}', lambda: True, first) == first and len(there) == 2
        assert reading.open_folder(f'/x/{desktop}', lambda: True, first) == (f'/x/{desktop}', '3')
        there['2'] = f'2 0 host {pictures} - Thunar'       # the person went on to another folder in it
        assert reading.open_folder(f'/x/{downloads}', lambda: True, first) == (f'/x/{downloads}', '4')


async def main():
    folder_window()
    # Where the work was done, told from the entries of the folders. The folder that is shown at the end.
    desk = daemon.Desk()
    now = lambda: (time.sleep(.02), time.time(), time.sleep(.02))[1]
    desk.task = dict(started=now())
    assert desk.touched() is None
    for n in ('text', 'tables'):
        (TOP / f'{desktop}/groups' / n).mkdir(parents=True)
        (TOP / f'{desktop}/groups' / n / 'x').write_text(n)
    (TOP / 'work/helper.py').write_text('')
    (TOP / 'work/helper.py').unlink()
    assert desk.touched() == str(TOP / desktop), desk.touched()
    desk.task['started'] = now()
    (TOP / f'{desktop}/groups/text/x').rename(TOP / f'{desktop}/groups/tables/y')      # it keeps its own date
    assert desk.touched() == str(TOP / f'{desktop}/groups'), desk.touched()
    shutil.rmtree(TOP / f'{desktop}/groups')
    desk.task['started'] = now()
    (TOP / f'{documents}/c.txt').write_text('')
    (TOP / f'{documents}/c.txt').unlink()
    assert desk.touched() == str(TOP / documents)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(daemon.app(daemon.Desk())), base_url='http://x') as host:
        async def get(name, route='files'):
            answer = await host.get(f'/v1/{route}/' + quote(name))
            return answer.text if answer.status_code == 200 else answer.status_code

        for folder in ('Desktop', 'Downloads', 'Documents', 'Pictures', 'Music', 'Videos'):
            (TOP / folder).mkdir()
            (TOP / folder / 'sample.txt').write_text(folder)
            assert await get(folder + '/sample.txt') == folder
            assert folder + '/sample.txt' in desk.older([], {})
        # Chromium completes a download by renaming its temporary file.
        partial = TOP / 'Downloads/report.txt.crdownload'
        partial.write_bytes(b'local download')
        desk.task['started'] = now()
        partial.rename(TOP / 'Downloads/report.txt')
        assert desk.touched() == str(TOP / 'Downloads')
        other = (await host.get('/v1/files?more=1&sum=0')).json()['others']
        assert any(row['name'] == 'report.txt' for row in other['Downloads'])
        response = await host.get('/v1/files/Downloads/report.txt')
        assert response.status_code == 200 and response.content == b'local download'

        with patch.object(daemon, 'ENGLISH_DESKTOP', True):
            instructions = daemon.rules(False)
            assert 'an English interface' in instructions and 'choose Cancel' in instructions
            assert str(TOP / 'Downloads') in instructions and 'conclusions in Chinese' in instructions
        with patch.object(daemon, 'ENGLISH_DESKTOP', False):
            instructions = daemon.rules(True)
            assert 'a Chinese interface' in instructions and f'choose {cancel}' in instructions
            assert str(TOP / downloads) in instructions and 'conclusions in English' in instructions

        for name, want in {'a.txt': 'work', f'{desktop}/notice.txt': 'notice', f'{desktop}/docs/inside.txt': 'inside', f'{documents}/b.txt': documents, f'{desktop}/duplicate.txt': 'work copy',
                           f'{desktop}/link.txt': 404, f'{desktop}/private/sample.txt': 404, f'{downloads}/sample.txt': 404, 'alias.txt': 404, 'private/sample.txt': 404, desktop: 404, f'{desktop}/missing.txt': 404,
                           f'{desktop}/../private/sample.txt': (404, 422), 'state/events.jsonl': 404}.items():
            got = await get(name)
            assert got in want if isinstance(want, tuple) else got == want, (name, got)
        for sneaky in ('%E6%A1%8C%E9%9D%A2/%2E/%E9%80%9A%E7%9F%A5.txt', '%2E%2E/%E7%A7%98%E5%AF%86/%E9%92%A5%E5%8C%99.txt', '%E6%A1%8C%E9%9D%A2/%2E%2E/%E7%A7%98%E5%AF%86/%E9%92%A5%E5%8C%99.txt', '%2Fetc%2Fpasswd'):
            answer = await host.send(httpx.Request('GET', httpx.URL('http://x', raw_path=b'/v1/files/' + sneaky.encode())))
            assert answer.status_code in (404, 422), (sneaky, answer.status_code)
        with patch.object(daemon.reading, 'convert', lambda name, data: dict(name=name, text=data.decode())):
            assert json.loads(await get(f'{desktop}/notice.txt', 'read')) == dict(name='notice.txt', text='notice') and await get(f'{desktop}/link.txt', 'read') == 404
        # Written is only into the work folder.
        assert (await host.put('/v1/files/' + quote(f'{documents}/new.txt'), content=b'x')).status_code == 404 and not (TOP / f'{documents}/new.txt').exists()
        assert (await host.put('/v1/files/' + quote(f'{desktop}/new.txt'), content=b'x')).status_code == 200 and (TOP / f'work/{desktop}/new.txt').exists() and not (TOP / f'{desktop}/new.txt').exists()
        # Moved aside: only what is named, or everything. Never by a path.
        work, old = TOP / 'work', TOP / previous
        (work / 'b.txt').write_text('old')
        before = sorted(p.name for p in work.iterdir())
        for wrong in ([f'{desktop}/duplicate.txt'], ['..'], ['b.txt', '../private'], [''], [3], 'b.txt', {'b.txt': 1}):
            assert (await host.post('/v1/tidy', json=dict(names=wrong))).status_code == 422, wrong
        assert (await host.post('/v1/tidy', content=b'[1]')).status_code == 422
        assert (await host.post('/v1/tidy', json=dict(names=[]))).status_code == 200 == (await host.post('/v1/tidy', json=dict(names=['missing.txt']))).status_code
        assert sorted(p.name for p in work.iterdir()) == before and not old.exists()
        assert (await host.post('/v1/tidy', json=dict(names=['b.txt', 'missing.txt']))).status_code == 200
        (work / 'b.txt').write_text('new')          # the same name again within the second: neither is lost
        assert (await host.post('/v1/tidy', json=dict(names=['b.txt']))).status_code == 200
        assert sorted(p.read_text() for p in old.glob('*/b.txt')) == sorted(['old', 'new']) and sorted(p.name for p in work.iterdir()) == [n for n in before if n != 'b.txt']
        # Lists: with checksums as before, without them the same rows and no file is read. Others are answered meanwhile.
        rows = [(await host.get('/v1/files' + more)).json() for more in ('?more=1', '?more=1&sum=0', '')]
        strip = lambda v: [{k: x for k, x in r.items() if k != 'sha256'} for r in v]
        assert strip(rows[0]['files']) == strip(rows[1]['files']) == rows[2]['files'] and {k: strip(v) for k, v in rows[0]['others'].items()} == {k: strip(v) for k, v in rows[1]['others'].items()}
        each = lambda v: [r['sha256'] for r in (*v['files'], *sum(v['others'].values(), []))]
        assert all(each(rows[0])) and len(each(rows[1])) == len(each(rows[0])) and not any(each(rows[1])) and downloads not in rows[0]['others']
        for n in range(6):
            with open(TOP / f'{documents}/large{n}', 'wb') as file:
                file.truncate(90_000_000)
        slow, begun, longest = asyncio.create_task(host.get('/v1/files?more=1')), time.monotonic(), 0
        while not slow.done():
            at = time.monotonic()
            await host.get('/v1/task')
            longest = max(longest, time.monotonic() - at)
            await asyncio.sleep(.005)
        took, begun = time.monotonic() - begun, time.monotonic()
        await host.get('/v1/files?more=1&sum=0')
        without = time.monotonic() - begun
        assert without < .2 and longest < .2, (without, longest)
        assert (await host.post('/v1/tidy')).status_code == 200 and not [*work.iterdir()] and [*old.glob('*/a.txt')]
        print(f'files: all good; 540 MB with checksums {took:.2f} s, without {without:.3f} s, others waited {longest:.3f} s at most')


try:
    asyncio.run(main())
finally:
    shutil.rmtree(TOP)

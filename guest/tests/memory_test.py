"""How much the daemon grows with the work: NOCA_KIT=<opt> python3 -B guest/tests/memory_test.py [looks at the screen per task ...]   (default 100, about a minute)
The real daemon, NOCA and relay adapter in this process; the model in one of its own. Every call looks at the screen, 2560 x 1440. At the end no more than END above the start, at the worst moment no more than PEAK.
Measured on 2026-12-27: 21 to 28 and 68 to 102 MB, the most with other tests beside it; 84 and 158 before the pictures in the history were made smaller."""
import asyncio
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import random
import socket
import subprocess
import sys
import tempfile
import time
from unittest.mock import patch

END, PEAK = 60, 130   # MB


def model(port):
    """Plan, look n times, end. Says nothing about memory: it is another process."""
    import uvicorn
    from PIL import Image
    from starlette.applications import Starlette
    from starlette.responses import JSONResponse
    from starlette.routing import Route
    import re

    async def answer(request):
        body = json.loads(await request.body())
        tools = {t['function']['name'] for t in body.get('tools') or []}
        words = [m['content'] if isinstance(m.get('content'), str) else ' '.join(p.get('text', '') for p in m.get('content') or []) for m in body['messages']]
        looks = sum(m['role'] == 'tool' for m in body['messages'])
        for m in body['messages']:   # what the model sees has the size it reads best
            for p in m.get('content') if isinstance(m.get('content'), list) else []:
                if p.get('type') == 'image_url':
                    assert Image.open(io.BytesIO(base64.b64decode(p['image_url']['url'].partition(',')[2]))).size == (1280, 720)
        want = int(re.search(r'LOOK(\d+)', ' '.join(words))[1])
        if 'propose_plan' in tools:
            call = 'propose_plan', dict(requirements=[], steps=[dict(id='s', profile='computer_use', description=f'LOOK{want}', dependencies=[])])
        elif 'assess' in tools:
            context = json.JSONDecoder().raw_decode(next(w for w in words if w.startswith('{')))[0]['context']
            seen = re.findall('obs-[0-9a-f]{32}', json.dumps(context['results']))[-1:]
            call = 'assess', dict(conclusion='ok', requirements=[dict(requirement_id=r['requirement_id'], status='satisfied', reason='x', evidence=[dict(step_id='s', observation_id=seen[0])]) for r in context['requirements']])
        elif looks < want:
            call = 'computer', dict(action='screenshot')
        else:
            call = 'terminate', dict(status='completed', conclusion='x', evidence=re.findall('obs-[0-9a-f]{32}', ' '.join(words))[-1:], state='')
        return JSONResponse(dict(id='x', object='chat.completion', created=1, model='m', choices=[dict(index=0, finish_reason='tool_calls', message=dict(role='assistant', content=None, tool_calls=[
            dict(id=f'c{time.time_ns()}', type='function', function=dict(name=call[0], arguments=json.dumps(call[1])))]))], usage=dict(prompt_tokens=9, completion_tokens=9, total_tokens=18)))
    uvicorn.run(Starlette(routes=[Route('/{path:path}', answer, methods=['POST'])]), host='127.0.0.1', port=port, log_level='warning')


if sys.argv[1:2] == ['model']:
    model(int(sys.argv[2]))
    raise SystemExit

TOP = Path(tempfile.mkdtemp())
os.environ.update(HOME=str(TOP), XDG_RUNTIME_DIR=str(TOP), DM_STATE=str(TOP / 'state'))
import batch   # noqa: E402,F401  the paths
import daemon   # noqa: E402
import guard   # noqa: E402
import kept   # noqa: E402
import pictures   # noqa: E402
from noca_agent.clients import ServiceClients   # noqa: E402
from PIL import Image, ImageDraw, ImageFont   # noqa: E402
import uvicorn   # noqa: E402

count, FONT = 0, ImageFont.load_default(22)


def screen(n):
    """A desktop with a page of text, about as large as the real ones: 60 to 250 KB, 40 to 100 in the size for the model."""
    rng, image = random.Random(n), Image.new('RGB', (2560, 1440), '#14444a')
    draw = ImageDraw.Draw(image)
    draw.rectangle((40, 40, 1900, 1200), fill='white')
    for y in range(60, 1180, 70):
        draw.text((60, y), ''.join(rng.choice('abcdefghijklmnopqrstuvwxyz     ') for _ in range(70)), fill='#222', font=FONT)
    out = io.BytesIO()
    image.save(out, 'PNG')
    return out.getvalue()


SCREENS = Path(TOP, 'screens')   # on the disk, so that they do not count


async def controller(self, service, method, route, *, data=None, params=None, **_):
    global count
    if route != '/screenshot/':
        return dict(working_directory=str(TOP / 'work'))
    count += 1
    raw = (SCREENS / f'{count % 40}.png').read_bytes()
    ident = f'state_{count:040d}'
    return dict(ok=True, request_id='r', data=dict(state=dict(header=dict(state_id=ident, lane='visual', root_id=None, created_at='x', expires_at='y'), image=dict(disposition='inline', media_type='image/png', decoded_bytes=len(raw),
        sha256=hashlib.sha256(raw).hexdigest(), base64=base64.b64encode(raw).decode()), geometry=dict(image_width_px=2560, image_height_px=1440, capture_bounds_desktop_px=dict(x=0, y=0, width=2560, height=1440)))))


def used():
    return sum(int(line.split()[1]) for line in open('/proc/self/status') if line.startswith(('VmRSS', 'VmSwap'))) / 1024


async def main(tasks):
    global desk
    desk = daemon.Desk()
    desk.guardian = type('G', (), dict(restart=lambda self, name: None))()
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    other = subprocess.Popen([sys.executable, '-B', __file__, 'model', str(port)])
    sock = socket.socket()
    sock.bind(('127.0.0.1', 0))
    asyncio.create_task(uvicorn.Server(uvicorn.Config(pictures.app(f'http://127.0.0.1:{port}'), log_level='warning')).serve([sock]))
    desk.model_url = lambda: f'http://127.0.0.1:{sock.getsockname()[1]}/fit/v1'
    try:
        for _ in range(100):
            with socket.socket() as probe:
                if probe.connect_ex(('127.0.0.1', port)) == 0:
                    break
            await asyncio.sleep(.1)
        start, most, seen = used(), 0, 0
        print(f'at the start {start:.0f} MB', flush=True)
        for n, looks in enumerate(tasks):
            async with desk.lock:
                await desk.start(dict(id=f't{n}', text=f'LOOK{looks}', files=[], model=dict(name='deepseek-x', token='t', coordinate_scale=1000)))
            while desk.task['state'] not in daemon.FINAL:
                await asyncio.sleep(.02)
                most = max(most, used())
                if count >= seen + 10:
                    seen = count
                    print(f'   {count} looks: {used():.0f} MB', flush=True)
            assert desk.task['state'] == 'done', desk.view()
            print(f'after task {n + 1}, {count} looks: {used():.0f} MB, most so far {most:.0f}', flush=True)
        shots = [*(TOP / 'state/noca').glob('workspace/*/artifacts/obs-*.png')]   # and the full picture is still on the disk, for zooming
        assert shots and all(Image.open(f).size == (2560, 1440) for f in shots), shots
        await asyncio.sleep(1)
        if os.environ.get('HELD'):   # who holds it
            import collections, gc
            print('after gc', gc.collect(), f'{used():.0f} MB')
            big = [o for o in gc.get_objects() if type(o).__name__ in ('BinaryContent', 'DeskOrchestrator', 'DeskClients', 'ExecutionResult', 'ModelRequest')]
            print(collections.Counter(type(o).__name__ for o in big), sum(len(o.data) for o in big if type(o).__name__ == 'BinaryContent') // 2**20, 'MB in pictures')
        grown, peak = used() - start, most - start
        print(f'memory: {count} looks, {grown:.0f} MB more than at the start, {peak:.0f} at the worst moment')
        return grown <= END and peak <= PEAK
    finally:
        other.terminate()

SCREENS.mkdir()
for n in range(40):
    (SCREENS / f'{n}.png').write_bytes(screen(n))
print('one screen', os.path.getsize(SCREENS / '1.png') // 1024, 'KB, for the model', len(pictures.resized((SCREENS / '1.png').read_bytes())) // 1024)
with patch.object(ServiceClients, 'request', controller), patch.object(daemon.reading, 'windows', dict), patch.object(daemon.reading, 'open_folder', lambda *a: None), patch.object(guard, 'Kept', lambda folder, names: kept.Kept(TOP / 'work', names)), patch.object(daemon.services, 'wait', lambda *a: None):
    good = asyncio.new_event_loop().run_until_complete(main([int(a) for a in sys.argv[1:]] or [100]))
print('memory:', 'good' if good else 'TOO MUCH', flush=True)
os._exit(not good)

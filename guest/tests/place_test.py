"""The terminal stands in another folder than the work folder: NOCA's own hooks and NOCA's own terminal service with a real shell, real files.
NOCA_KIT=<opt> python3 -B guest/tests/place_test.py"""
import asyncio
import os
import shutil
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import zh_desktop as zh

TOP = Path(tempfile.mkdtemp())
os.environ['HOME'] = str(TOP)   # for ~ in the shell and in the service

KIT, here = Path(os.environ['NOCA_KIT']), list(sys.path)
sys.path[:0] = [str(KIT / d) for d in ('controllers/terminal_controller', 'controllers', 'agent-site')]
from services.terminal_service import AsyncOperation, TerminalService
sys.path[:] = here
for name in ('services', 'models', 'core'):   # ours has a file of this name as well
    sys.modules.pop(name, None)

from batch import DeskClients, DeskHooks, SkipToolExecution, guard
import daemon
from noca_agent.clients import ServiceClients

import shells
TerminalService = shells.several(TerminalService, AsyncOperation)   # as terminal_service.py runs it
WORK = TOP / 'work'
FILES = {zh.INVOICE: 'old invoice', zh.CONTRACT: 'old contract', 'work/contract.docx': 'new contract'}
bad = []


async def controller(self, service, method, route, *, data=None, params=None, **_):
    """What the routes in command_routes.py and operation_routes.py do."""
    if route == '/command/execute':
        return (await self.shell.run_command(data['command'], data['timeout'], data['working_directory'])).model_dump()
    if route == '/command/execute-async':
        assert not data['working_directory'] or self.shell.set_working_directory(data['working_directory'])
        return dict(operation_id=await self.shell.start_async_command(data['command'], data['timeout']))
    assert route == '/command/working-directory', route
    if method == 'POST':
        assert self.shell.set_working_directory(params['path'])
    return dict(working_directory=self.shell.get_working_directory())


class Desk:
    """One task after another on the same shell."""
    def __init__(self):
        self.shell = TerminalService()
        self.count = 0

    async def task(self, start=True):
        self.guard = guard.Guard((), {n: str(TOP / n) for n in FILES if not n.startswith('work')})
        self.guard.browser = None
        client = self.client = object.__new__(DeskClients)
        client.guard, client.shell, client.allowed_step, client.operation_ids = self.guard, self.shell, None, set()
        client.settings = SimpleNamespace(limits=SimpleNamespace(request_timeout_seconds=30))
        client.submitted = client.put_back = lambda *a: None
        client.refused = lambda *a: bad.append(f'refused {a}')
        self.hooks = DeskHooks(10, TOP / 'artifacts', client, None, self.guard.check)
        if start:
            await client.where(WORK)   # as daemon.py does before a new task

    async def call(self, *calls):
        """'ran', 'asked' or 'retry' for each. One response of the model can hold several calls: all are looked at before the first runs."""
        said, queue, ctx = [], [], SimpleNamespace(tool_call_approved=False)
        self.hooks.approval_pending = False
        for command, more in calls:
            self.count += 1
            args = dict(dict(command='run', shell_command=command), **more)
            queue.append(dict(call=SimpleNamespace(tool_name='terminal', tool_call_id=str(self.count)), tool_def=None, args=args))
            await self.hooks.after_tool_validate(ctx, **queue[-1])
        if self.hooks.approval_pending:
            return ['asked']
        for kw in queue:
            try:
                args = await self.hooks.before_tool_execute(ctx, **kw)
            except SkipToolExecution as skipped:
                assert 'retry' in skipped.result
                said.append('retry')
                continue
            await self.hooks.after_tool_execute(ctx, **kw, result=await self.client.terminal(**args))
            said.append('ran')
        return said


def fresh():
    for name in (zh.DOWNLOADS, zh.DOCUMENTS, 'work'):
        shutil.rmtree(TOP / name, ignore_errors=True)
        (TOP / name).mkdir()
    for name, text in FILES.items():
        (TOP / name).write_text(text)


async def case(name, want, *steps):
    fresh()
    desk = Desk()
    await desk.task()
    got = []
    for step in steps:
        if step == 'task':
            await desk.task()
        elif step == 'restart':        # daemon.py starts anew in the middle of a task, the shell goes on
            await desk.task(start=False)
        elif step == 'wait':
            for _ in range(50):
                if not desk.shell._background_tasks:
                    break
                await asyncio.sleep(.1)
        else:
            got += await desk.call(*[(c, {}) if isinstance(c, str) else c for c in (step if isinstance(step, list) else [step])])
    desk.shell._close_session()
    safe = all((TOP / n).exists() and (TOP / n).read_text() == t for n, t in FILES.items() if not n.startswith('work'))
    if got != want or not safe:
        bad.append(f'{name}: {got} instead of {want}, old files {"there" if safe else "LOST"}')


docs, over, down = zh.DOCUMENTS, 'cp ~/work/contract.docx contract.docx', dict(working_directory=str(TOP / zh.DOWNLOADS))


async def main():
    await case('in one command', ['asked'], f'cd ~/{docs} && {over}')
    await case('two commands', ['ran', 'asked'], f'cd ~/{docs}', over)
    await case('two commands, rm', ['ran', 'asked'], zh.CHANGE_DIR, 'rm invoice.pdf')
    await case('two in one response', ['ran', 'retry', 'asked'], [f'cd ~/{docs}', over], over)
    await case('working_directory', ['asked'], ('rm -f *.pdf', down))
    await case('working_directory with ~', ['asked'], (over, dict(working_directory=f'~/{docs}')))
    await case('relative working_directory', ['ran', 'asked'], zh.CHANGE_DIR, (over, dict(working_directory=f'../{docs}/./')))
    await case('working_directory stays', ['ran', 'asked'], ('ls', down), 'rm invoice.pdf')
    await case('set_cwd', ['ran', 'asked'], ('', dict(command='set_cwd', shell_command=None, working_directory=str(TOP / docs))), over)
    await case('in the background', ['ran', 'retry', 'asked'], (f'cd ~/{docs}', dict(command='run_async')), 'wait', over, over)
    await case('a new task', ['ran', 'ran', 'ran'], f'cd ~/{docs}', 'task', 'cp contract.docx copy.docx && rm copy.docx', 'test "$PWD" = "$HOME/work" && touch here')
    assert (WORK / 'here').exists()
    await case('a new task, the same name', ['ran', 'ran'], f'cd ~/{docs}', 'task', 'echo new > a; mv a contract.docx')
    assert (WORK / 'contract.docx').read_text() == 'new\n'
    await case('this program starts anew', ['ran', 'retry', 'asked'], f'cd ~/{docs}', 'restart', over, over)
    await case('its own folder', ['ran', 'ran'], 'mkdir -p x; cd x; touch invoice.pdf contract.docx', 'rm invoice.pdf; mv contract.docx b.docx')
    await case('back in the work folder', ['ran', 'ran', 'ran'], zh.CHANGE_DIR, 'cd ~/work', 'touch invoice.pdf; rm *.pdf')
    # The daemon really does it, and only for a new task.
    source = Path(daemon.__file__).read_text()
    assert source.count('clients.where(WORK)') == 1 and source.index('self.live.resume(name)') < source.index('clients.where(WORK)') < source.index('self.live.run(name')


with patch.object(ServiceClients, 'request', controller), patch.object(guard, 'HOME', TOP):
    asyncio.run(main())
shutil.rmtree(TOP)
print('terminal in another folder:', '\n'.join(bad) or 'all good')
raise SystemExit(bool(bad))

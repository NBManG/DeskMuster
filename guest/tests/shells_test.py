"""The terminal service with a slow command in it, real shells. NOCA_KIT=<opt> python3 -B guest/tests/shells_test.py"""
import asyncio
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

KIT = Path(os.environ['NOCA_KIT'])
sys.path[:0] = [str(KIT / d) for d in ('controllers/terminal_controller', 'controllers', 'agent-site')]
from services.terminal_service import AsyncOperation, TerminalService   # noqa: E402
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import shells   # noqa: E402

alive = lambda words: subprocess.run(['pgrep', '-f', words], capture_output=True).returncode == 0


def over(service, ident):
    """Its processes are gone, and it says so with a word that NOCA takes for over: "cancelled" is none, it would wait for ever."""
    state = service.get_operation_status(ident)
    return state.status == 'failed' and state.result.return_code == 1


async def main():
    top = Path(tempfile.mkdtemp())
    service = shells.several(TerminalService, AsyncOperation)()
    assert service.set_working_directory(str(top))
    said = await service.run_command('export A=1; mkdir b; cd b; echo $A')
    assert said.output == '1' and said.working_directory == str(top / 'b') == service.get_working_directory() and not service.get_active_operations()
    assert (await service.run_command('echo $A')).output == '1' and (await service.run_command('false')).return_code == 1       # one shell as long as nothing is slow

    # Somebody waits for a slow one and gives up: it is found by its command, others run meanwhile in the same folder, its result is kept.
    slow = asyncio.create_task(service.run_command('sleep 2; echo late'))
    await asyncio.sleep(.3)
    (ident, row), = service.get_active_operations().items()
    assert row.command == 'sleep 2; echo late' and service.get_operation_status(ident).status == 'running'
    begun = time.monotonic()
    said = await service.run_command('pwd; cd ..; echo x > there')
    assert said.output == str(top / 'b') and time.monotonic() - begun < 1 and service.get_working_directory() == str(top), said
    assert (await service.read_file('there')).output == 'x\n' and (await service.run_command('pwd')).output == str(top)
    await slow
    row = service.get_operation_status(ident)
    assert row.status == 'completed' and row.result.output == 'late' and service.get_working_directory() == str(top) and list(service.get_active_operations()) == [ident]

    # In the background, and called off: what it started ends, and the terminal works on.
    ident = await service.start_async_command('sleep 61.5; echo never')
    await asyncio.sleep(.3)
    assert list(r.status for r in service.get_active_operations().values()) == ['completed', 'running'] and alive('^sleep 61.5')
    assert (await service.run_command('echo ok')).output == 'ok'
    assert service.cancel_operation(ident)
    await asyncio.sleep(.3)
    assert not alive('^sleep 61.5') and over(service, ident) and (await service.run_command('echo ok')).output == 'ok'

    # The same for one that was waited for.
    slow = asyncio.create_task(service.run_command('sleep 62.5'))
    await asyncio.sleep(.3)
    ident = [i for i, r in service.get_active_operations().items() if r.status == 'running'][0]
    assert service.get_operation_status(ident) and service.cancel_operation(ident)
    await asyncio.wait([slow])
    assert not alive('^sleep 62.5') and over(service, ident) and (await service.run_command('echo ok')).output == 'ok'
    service._close_session()


asyncio.run(main())
print('several shells: all good')

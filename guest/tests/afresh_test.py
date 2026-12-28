"""A controller that ended by itself starts again without the compiled programs on the disk, in case one of them was broken: NOCA_KIT=<opt> python3 -B guest/tests/afresh_test.py"""
import os
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
from unittest.mock import patch

KIT, top = Path(os.environ['NOCA_KIT']), Path(tempfile.mkdtemp())
os.environ.update(HOME=str(top), XDG_RUNTIME_DIR=str(top))
sys.path[:0] = [str(KIT / p) for p in ('agent-site', 'noca_agent')] + [str(Path(__file__).parents[1])]
import gc

import daemon
import services

assert gc.isenabled(), 'the garbage collector is still off after loading'
made = []


def popen(line, env, **_):
    made.append((line[1], env.get('PYTHONPYCACHEPREFIX')))
    return SimpleNamespace(poll=lambda: None, wait=lambda **_: -9)


down = dict(computer=True, browser=True, terminal='ConnectionRefusedError')
with patch.object(services, 'healthy', lambda: down), patch.object(services, 'stop', lambda name: None), patch.object(services, 'commands', lambda: {n: ([n], {}) for n in down}), patch.object(services.subprocess, 'Popen', popen):
    services.RUN.mkdir(parents=True)
    guardian = daemon.Guardian()
    guardian.ensure()
    guardian.ensure()                                        # still loading: left alone
    assert made == [('terminal', None)], made
    guardian.children['terminal'].poll = lambda: 1           # it ended by itself
    guardian.ensure()
    assert made[1:] == [('terminal', '/nonexistent')], made
    guardian.restart('terminal')                             # after a task: nothing is wrong with it
    assert made[2:] == [('terminal', None)], made
    for _ in range(20):                                      # once the API is open the watchdog still acts
        guardian.ensure()
    assert len(made) == 3, made
    guardian.ensure()
    assert made[3:] == [('terminal', None)], made
print('all good')

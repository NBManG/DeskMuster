"""Real credential files, simulated controllers and clock. NOCA_KIT=<opt> python3 -B guest/tests/boot_test.py"""
from collections import Counter
from contextlib import redirect_stderr
from io import StringIO
import json
import os
from pathlib import Path
import ssl
import sys
import tempfile
from types import SimpleNamespace
import urllib.error
from unittest.mock import patch

kit = Path(os.environ['NOCA_KIT'])
sys.path[:0] = [str(kit / p) for p in ('agent-site', 'noca_agent')] + [str(Path(__file__).parents[1])]
home = tempfile.TemporaryDirectory()
os.environ.update(HOME=home.name, XDG_RUNTIME_DIR=home.name)
import daemon
import services

names = ('computer', 'browser', 'terminal')


def boot(folder, *, mismatch=False, task=None, desktop=7, delay=0, inherited=False, stagger=False, crash=False, hang=None):
    starts, stopped, alive = Counter(), [], set()
    now, log = desktop, StringIO()

    def sleep(seconds):
        nonlocal now
        now += seconds
        assert now < 80, 'did not recover'

    def healthy():
        return {n: True if (inherited and n == 'computer') or (n in alive and (now >= delay or stagger and n != 'browser'))
                else 'ConnectionRefusedError' for n in names}

    def start(name, afresh=False):
        starts[name] += 1
        if crash and name == 'terminal' and starts[name] == 1:
            return SimpleNamespace(poll=lambda: 1)
        try:
            ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER).load_cert_chain(cert, key)
        except ssl.SSLError as error:
            assert error.reason == 'KEY_VALUES_MISMATCH'
            return SimpleNamespace(poll=lambda: 1)
        if name != hang or starts[name] > 1:      # the first one lives and never answers
            alive.add(name)
        return SimpleNamespace(poll=lambda: None if name in alive or name == hang else -9, pid=names.index(name) + 1, wait=lambda **_: -9)

    def kill(pid, sig):
        name = names[pid - 1]
        alive.remove(name)
        stopped.append(name)

    def renew(**kwargs):
        if kwargs.get('renew'):
            assert not alive
            assert 20 <= now < 21, now
        return real(**kwargs)

    with patch.object(services, 'RUN', Path(home.name) / folder):
        cert, key, token = services.credentials()
        if mismatch:
            with patch.object(services, 'RUN', Path(home.name) / 'another'):
                services.credentials()[1].replace(key)
        real = services.credentials
        clock = SimpleNamespace(sleep=sleep, monotonic=lambda: now)
        previous = (json.dumps(task) + '\n').encode() if task else b''
        with ((services.RUN / 'task.jsonl').open('w+b') as record, (services.RUN / 'events.jsonl').open('w+b') as events,
              patch.object(daemon, 'time', clock), patch.object(daemon, 'BOOT', dict(task=record, events=events)),
              patch.object(services, 'healthy', healthy), patch.object(services, 'start', start),
              patch.object(services, 'stop', lambda name: None), patch.object(os, 'killpg', kill),
              patch.object(services, 'credentials', side_effect=renew) as credentials, redirect_stderr(log)):
            record.write(previous)
            desk = daemon.Desk()
            assert desk.task == task and desk.worker is None
            desk.guardian = daemon.Guardian()
            desk.guardian.boot()
            record.seek(0)
            assert record.read() == previous and desk.worker is None
            count = sum(c.kwargs.get('renew', False) for c in credentials.call_args_list)
            return count, starts, stopped, log.getvalue()


count, starts, stopped, log = boot('bad', mismatch=True)
assert count == 1 and min(starts.values()) >= 2 and 'exit=1' in log, log
assert all(f'{name} ready' in log for name in names), log
assert boot('slow', delay=18, stagger=True)[:3] == (0, Counter(names), [])
assert boot('late-desktop', desktop=17, delay=28)[:3] == (0, Counter(names), [])
for state in ('done', 'failed', 'stopped', 'waiting_model'):
    assert boot(state, mismatch=True, task={'state': state})[0] == 1
assert boot('only-slow', delay=30)[:3] == (0, Counter(names), [])
assert boot('very-slow', delay=55)[:3] == (0, Counter(names), [])  # even after 20 checks
assert boot('slow', delay=30, crash=True)[:3] == (0, Counter(names + ('terminal',)), [])  # same boot, after ready
assert boot('inherited', delay=30, inherited=True, crash=True)[:3] == (0, Counter(names[1:] + ('terminal',)), [])
for name in names:
    count, starts, stopped, log = boot('hangs-' + name, hang=name)      # that one alone starts again, after a minute
    assert (count, starts, stopped) == (0, Counter((*names, name)), []) and f'{name} stop=1' in log, (name, log)
assert boot('slow-not-hanging', delay=66)[:3] == (0, Counter(names), [])
assert boot('stuck', delay=48, crash=True)[:3] == (1, Counter(names * 2 + ('terminal',)), list(names))

# Neither the system's language nor an exception's text should affect the first start.
with patch.object(services.urllib.request, 'urlopen', side_effect=urllib.error.URLError(ConnectionRefusedError('Connection refused'))):
    assert set(services.healthy().values()) == {'ConnectionRefusedError'}

# The controller's own traceback goes to its private log. Only the class goes into the journal.
import controller_log
with patch.dict(os.environ, DM_USER='user'), patch('syslog.syslog') as journal, patch.object(sys, 'excepthook') as previous:
    controller_log.watch('browser')
    error = ssl.SSLError('private details')
    sys.excepthook(type(error), error, None)
    journal.assert_called_once_with('guardian: browser SSLError')
    previous.assert_called_once_with(type(error), error, None)
print('all good')

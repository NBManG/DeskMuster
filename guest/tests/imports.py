"""Load the actual installed Python extensions and server entry points. No services, credentials or model requests."""
from importlib import import_module
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
import os
import runpy
import subprocess
import sys

guest = Path(__file__).resolve().parents[1]
kit = Path(sys.argv[1]).resolve()
if len(sys.argv) == 2:
    for site in ('agent-site', 'ctl-site'):
        assert not list((kit / site).glob('playwright*')), 'unused Playwright runtime'
        assert not (kit / site / 'bin/playwright').exists(), 'orphaned Playwright command'
    with TemporaryDirectory() as home:
        env = dict(HOME=home, NOCA_KIT=str(kit), PATH='/usr/bin:/bin', LC_ALL='C.UTF-8',
                   NOCA_LOG_DIR=home + '/logs', TERMINAL_USE_RELOAD='false', ANONYMIZED_TELEMETRY='false',
                   BROWSER_USE_CLOUD_SYNC='false', BROWSER_USE_LOGGING_LEVEL='warning')
        for name in ('daemon', 'isolated', 'computer', 'terminal', 'browser'):
            subprocess.run([sys.executable, '-ISB' if name == 'isolated' else '-IB', str(Path(__file__).resolve()), str(kit), name],
                           cwd=home, env=env, check=True, timeout=60)
    raise SystemExit

name = sys.argv[2]
if name in ('daemon', 'isolated'):
    sys.path.insert(0, str(guest))
    import boot_vm
    paths = boot_vm.paths(kit)
    assert paths[1] == str(kit / 'extra') and not any(p.startswith('/usr/local') for p in paths)
    # The offline 3.13 interpreter may be installed under a private prefix.
    sys.path[:] = [str(guest), *(p.replace('/usr/lib/python3.', sys.base_prefix + '/lib/python3.') for p in paths)]
    import daemon
    from websockets.sync import client
    assert Path(client.__file__).is_relative_to(kit / 'extra')
    assert 'Ask in English' in daemon.rules(True) and 'Ask in Chinese' in daemon.rules(False)
    assert 'Enter three quotes' in daemon.rules(True) and '{language}' not in daemon.rules(False)
    assert '{work}' not in daemon.rules(True) and str(daemon.WORK) in daemon.rules(False)
    for english in (True, False):
        rules = daemon.rules(english)
        assert 'If the user names no file' in rules and 'Declining an overwrite' in rules
        assert all(word in rules for word in ('50 characters', 'about 300 characters', '10–20%', 'at most', 'exactly', 'at least'))
    from noca_agent.orchestrator import control_task
    from PIL import _imaging
else:
    root = kit / 'controllers'
    sys.path[:0] = [str(guest), str(root), str(kit / 'ctl-site')]
    sys.argv[1:] = [str(root / 'terminal_controller/run_server.py' if name == 'terminal' else root)]
    with patch('service_transport.uvicorn_tls_kwargs', return_value={}), patch('uvicorn.run') as serve:
        runpy.run_path(str(guest / (name + '_service.py')), run_name='__main__')
        app = serve.call_args.args[0]
        if isinstance(app, str):
            module, attr = app.split(':')
            app = getattr(import_module(module), attr)
        assert callable(app)
# Not in the image (guest/fetch.sh), and MouseInfo would end the whole program where tkinter is missing.
for gone in ('browser_use_sdk', 'pymsgbox', 'mouseinfo', 'pyautogui', 'playwright'):
    assert gone not in sys.modules, gone
print(sys.version.split()[0], name, 'ok')

"""Starts NOCA's three controllers on loopback with a fresh certificate and token. Used by the old desktop and the VM."""
import json
import os
from pathlib import Path
import secrets
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request

import dm_machine

KIT = Path(os.environ.get('NOCA_KIT', '/opt'))
RUN = Path(os.environ.get('XDG_RUNTIME_DIR', '/tmp')) / 'noca'
CDP = 'http://127.0.0.1:35427'
WORK = dm_machine.WORK if dm_machine.IMPORTED or KIT == Path('/opt/noca-kit') else Path.home() / 'work'
_credentials = threading.Lock()


def credentials(*, renew=False):
    """Publish the token last. Only renew after stopping all three controllers."""
    with _credentials:
        RUN.mkdir(mode=0o700, parents=True, exist_ok=True)
        files = RUN / 'cert.pem', RUN / 'key.pem', RUN / 'token'
        if not renew and all(path.is_file() and path.stat().st_size for path in files):
            return files
        with tempfile.TemporaryDirectory(dir=RUN) as folder:
            cert, key, token = (Path(folder) / path.name for path in files)
            generate(cert, key, token)
            files[2].unlink(missing_ok=True)
            for new, dest in zip((cert, key, token), files):
                new.replace(dest)
        return files


def generate(cert, key, token):
    subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-noenc', '-sha256', '-days', '3650',
                    '-keyout', key, '-out', cert, '-subj', '/CN=localhost',
                    '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-addext', 'basicConstraints=critical,CA:FALSE',
                    '-addext', 'extendedKeyUsage=serverAuth'], check=True, capture_output=True)
    key.chmod(0o600)
    token.touch(mode=0o600)
    token.write_text(secrets.token_urlsafe(32) + '\n')


def commands():
    """name -> (arguments, environment additions)."""
    cert, key, token = credentials()
    root = KIT / 'controllers'
    env = dict(PYTHONPATH=f'{root}:{KIT / "ctl-site"}', NOCA_SERVICE_AUTH_TOKEN_FILE=str(token), PYTHONDONTWRITEBYTECODE='1',
               NOCA_SERVICE_TLS_CERT_FILE=str(cert), NOCA_SERVICE_TLS_KEY_FILE=str(key), NOCA_SERVICE_TLS_CA_FILE=str(cert),
               NOCA_SERVICE_AUTH_PUBLIC_DOCS='false', NOCA_LOG_DIR=str(RUN / 'logs'),
               ANONYMIZED_TELEMETRY='false', BROWSER_USE_LOGGING_LEVEL='warning', BROWSER_USE_CLOUD_SYNC='false')
    if (KIT / 'girepository').is_dir():
        env['GI_TYPELIB_PATH'] = str(KIT / 'girepository')
    return dict(
        computer=([str(Path(__file__).with_name('computer_service.py'))], dict(env, COMPUTER_INTERACTION_HOST='127.0.0.1')),
        # NOCA's launcher always listens on every interface. This one is the same application on loopback only.
        browser=([str(Path(__file__).with_name('browser_service.py')), str(root)], dict(
            env, BROWSER_CDP_URL=CDP, BROWSER_CDP_LAUNCHER=str(Path(__file__).with_name('open-chromium')),
            BROWSER_EXECUTABLE_PATH=str(Path(__file__).with_name('open-chromium')) if dm_machine.IMPORTED else dm_machine.DEFAULT,
            BROWSER_USER_DATA_DIR=str(WORK.parent / '.config/chromium-desk'))),
        terminal=([str(Path(__file__).with_name('terminal_service.py')), str(root / 'terminal_controller/run_server.py')], dict(
            env, TERMINAL_HOST='127.0.0.1', TERMINAL_USE_RELOAD='false', TERMINAL_WORKING_DIRECTORY=str(WORK))))


def start(name, afresh=False):
    """afresh: without the compiled programs on the disk, in case one of them is why it ended (image/guest-pack/files/usr/local/lib/deskmuster/compile)."""
    args, extra = commands()[name]
    if afresh:
        extra['PYTHONPYCACHEPREFIX'] = '/nonexistent'
    logs = RUN / 'logs'
    logs.mkdir(exist_ok=True)
    cwd = RUN / name
    cwd.mkdir(exist_ok=True)
    with open(logs / f'{name}.out', 'ab') as log:
        return subprocess.Popen([sys.executable, *args], env={**os.environ, **extra}, cwd=cwd, stdin=subprocess.DEVNULL,
                                stdout=log, stderr=log, start_new_session=True)


def stop(name):
    """Ends this service and what it started, also after another process of ours had started it."""
    import signal
    mark = commands()[name][0][-1 if name != 'browser' else 0]
    for entry in Path('/proc').iterdir():
        try:
            line = (entry / 'cmdline').read_bytes().split(b'\0') if entry.name.isdigit() else []
            if len(line) > 1 and mark.encode() in line[1:4] and int(entry.name) != os.getpid():
                os.killpg(int(entry.name), signal.SIGKILL)
        except (OSError, ValueError):
            pass


def healthy():
    """service -> True, or the reason it is not ready."""
    cert, _, token = credentials()
    context, result = ssl.create_default_context(cafile=str(cert)), {}
    for name, url in dict(computer='8000/health/ready', browser='8001/health', terminal='8002/health').items():
        request = urllib.request.Request('https://localhost:' + url, headers={'Authorization': 'Bearer ' + token.read_text().strip()})
        try:
            with urllib.request.urlopen(request, context=context, timeout=5) as answer:
                body = json.load(answer)
                result[name] = True if name != 'computer' or body.get('data', body).get('ready', True) else 'not ready'
        except OSError as error:
            # A URLError wraps the socket exception. Keep neither response bodies nor localized messages.
            reason = getattr(error, 'reason', None)
            result[name] = type(reason if isinstance(reason, OSError) else error).__name__
    return result


def wait(limit=60):
    end = time.monotonic() + limit
    while (state := healthy()) != dict(computer=True, browser=True, terminal=True):
        if time.monotonic() > end:
            raise TimeoutError(json.dumps(state, ensure_ascii=False)[:2000])
        time.sleep(.3)

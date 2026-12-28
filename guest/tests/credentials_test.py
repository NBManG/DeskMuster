"""Two simultaneous first checks, with real OpenSSL. python3 -IB guest/tests/credentials_test.py [rounds]"""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import ssl
import subprocess
import sys
import tempfile
import threading
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import services


def race(rounds):
    counts = dict(rounds=rounds, duplicate=0, mismatch=0, invalid=0, failed=0)
    together = threading.Barrier(2)

    def first():
        together.wait(timeout=10)
        return services.credentials()

    with ThreadPoolExecutor(2) as pool:
        for i in range(rounds):
            with tempfile.TemporaryDirectory() as folder, patch.object(services, 'RUN', Path(folder) / 'noca'), patch.object(subprocess, 'run', wraps=subprocess.run) as generate:
                both = [pool.submit(first) for _ in range(2)]
                try:
                    (cert, key, token), other = [call.result() for call in both]
                    assert other == (cert, key, token) and token.stat().st_size > 1
                    ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER).load_cert_chain(cert, key)
                except ssl.SSLError as error:
                    counts['mismatch' if error.reason == 'KEY_VALUES_MISMATCH' else 'invalid'] += 1
                except (OSError, subprocess.CalledProcessError):
                    counts['failed'] += 1
                counts['duplicate'] += generate.call_count != 1
            if (i + 1) % 100 == 0 or i + 1 == rounds:
                print(dict(counts, rounds=i + 1), flush=True)
    assert counts == dict(rounds=rounds, duplicate=0, mismatch=0, invalid=0, failed=0)


def interrupted():
    with tempfile.TemporaryDirectory() as folder, patch.object(services, 'RUN', Path(folder)):
        cert, key, token = services.credentials()
        assert key.stat().st_mode & 0o777 == token.stat().st_mode & 0o777 == 0o600
        with patch.object(subprocess, 'run', side_effect=AssertionError('replaced a good pair')):
            assert services.credentials() == (cert, key, token)
        replace = Path.replace

        def publish(src, dest):
            assert not token.exists() and src.stat().st_size
            if dest == key:
                raise InterruptedError
            return replace(src, dest)

        with patch.object(Path, 'replace', publish):
            try:
                services.credentials(renew=True)
            except InterruptedError:
                pass
            else:
                raise AssertionError('expected an interrupted update')
        assert not token.exists()
        services.credentials()
        ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER).load_cert_chain(cert, key)
        assert token.stat().st_size


if __name__ == '__main__':
    race(int(sys.argv[1]) if sys.argv[1:] else 4)
    interrupted()

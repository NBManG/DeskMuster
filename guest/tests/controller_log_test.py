"""A real Uvicorn bind failure on our own temporary loopback port. No VM or browser."""
from contextlib import redirect_stderr
from io import StringIO
import os
from pathlib import Path
import socket
import sys
from unittest.mock import patch

sys.path[:0] = [str(Path(__file__).parents[1]), str(Path(os.environ['NOCA_KIT']) / 'ctl-site')]
import controller_log
import uvicorn

with socket.socket() as taken, patch('syslog.syslog') as journal, redirect_stderr(StringIO()):
    taken.bind(('127.0.0.1', 0))
    taken.listen()
    controller_log.watch('terminal')
    try:
        uvicorn.run(lambda *args: None, host='127.0.0.1', port=taken.getsockname()[1], lifespan='off', ws='none', log_level='warning')
    except SystemExit as error:
        assert error.code == 1
    else:
        raise AssertionError('expected a bind failure')
    journal.assert_called_once_with('guardian: terminal EADDRINUSE')
print('all good')

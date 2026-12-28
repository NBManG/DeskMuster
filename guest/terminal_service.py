"""NOCA's terminal controller with one addition: output that is not whole UTF-8 (`head -c` through a Chinese character, a
picture file) is shown with a replacement character. Without this the thread that reads the output ends and the command
hangs until its time limit, 300 s. NOCA's own files stay as they are. Checked by tests/control.py cut_text.
And a slow command does not hold up the ones after it, see shells.py."""
import os
import runpy
import subprocess
import sys
from pathlib import Path

if os.environ.get('DM_USER'):
    import controller_log
    controller_log.watch('terminal')

import shells

Popen = subprocess.Popen


class Tolerant(Popen):
    def __init__(self, *args, **options):
        if options.get('encoding'):
            options.setdefault('errors', 'replace')
        super().__init__(*args, **options)


subprocess.Popen = Tolerant
sys.path.insert(0, str(Path(sys.argv[1]).parent))   # before ours, which has a services.py as well
from services import terminal_service   # noqa: E402
terminal_service.TerminalService = shells.several(terminal_service.TerminalService, terminal_service.AsyncOperation)
runpy.run_path(sys.argv[1], run_name='__main__')

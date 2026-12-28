"""The helper of the test edition: two more operations, for measurements and tests. The product edition does not have this file."""
import subprocess

import helper


def run(m):
    subprocess.Popen(m['cmd'], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)


def sh(m):
    return dict(out=subprocess.run(['sh', '-c', m['cmd']], capture_output=True, text=True, timeout=60).stdout)


helper.main(run=run, sh=sh)

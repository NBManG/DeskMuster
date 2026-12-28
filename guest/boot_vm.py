"""The first moments in a virtual machine, still as root: takes what the host sent, opens our own records, then becomes the
desktop user for good. The agent's commands run as that same user, so everything it must not reach is settled here:

- The machine token exists only in the host's fw_cfg file (root only) and in this process. Changing the user makes a process
  undumpable: from its first moment as that user, no other program of the user can read its memory, environment or open files.
- Events and the state of the task are in a folder of root's. The files are opened now and stay open.
- The ports belong to systemd, which passes them in. They stay taken while this program is down.
"""
import ctypes
import json
import os
import pwd
from pathlib import Path
import socket
import stat
import sys

import dm_machine

KIT = Path('/opt/noca-kit')


def paths(kit):
    # Even on older (-I only) service units, don't keep directories added by site.
    version = f'python{sys.version_info.major}.{sys.version_info.minor}'
    stdlib = Path('/usr/lib', version)
    return [str(kit / p) for p in ('guest', 'extra', 'agent-site', 'noca_agent')] + [
        str(stdlib), str(stdlib / 'lib-dynload'), '/usr/lib/python3/dist-packages']


def confirm(address):
    """Ask systemd to run the root post-start audit. Keep the control API closed until it succeeds."""
    import time
    marker = Path('/run/dm-checked')
    with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as channel:
        channel.sendto(b'READY=1', '\0' + address[1:] if address.startswith('@') else address)
    for _ in range(200):
        try:
            dm_machine.trusted(marker.lstat(), stat.S_ISREG)
            if marker.read_text() == str(os.getpid()):
                return
        except FileNotFoundError:
            pass
        time.sleep(.05)
    raise SystemExit('No startup audit result')


def begin():
    """-> dict(token, model, sockets, events, task). Before anything of the desktop user's could be imported."""
    who = pwd.getpwnam(dm_machine.USER)
    if not 1000 <= who.pw_uid < 60000 or who.pw_dir != str(dm_machine.WORK.parent):
        raise SystemExit('invalid desktop account')
    try:
        sent = json.loads(Path('/sys/firmware/qemu_fw_cfg/by_name/opt/deskmuster/boot/raw').read_bytes())
    except FileNotFoundError:
        raise SystemExit('The host sent nothing: start QEMU with -fw_cfg name=opt/deskmuster/boot,file=...')
    if sent.get('v') != 1 or len(sent.get('token') or '') < 32 or not str(sent.get('model')).startswith('http://'):
        raise SystemExit('What the host sent has a different format.')
    sockets = []
    for fd in range(3, 3 + int(os.environ.pop('LISTEN_FDS', 0))):
        os.set_inheritable(fd, False)   # or every command of the agent could take calls on our port
        sockets.append(socket.socket(fileno=fd))
    for name in ('LISTEN_PID', 'LISTEN_FDNAMES'):
        os.environ.pop(name, None)
    if len(sockets) != 2:
        raise SystemExit('Start this through deskmuster.socket.')
    place = Path(os.environ['STATE_DIRECTORY'])
    files = [open(place / name, 'a+b') for name in ('events.jsonl', 'task.jsonl')]

    os.environ.update(HOME=who.pw_dir, USER=who.pw_name, LOGNAME=who.pw_name, SHELL=who.pw_shell, XDG_RUNTIME_DIR=f'/run/user/{who.pw_uid}',
                      DBUS_SESSION_BUS_ADDRESS=f'unix:path=/run/user/{who.pw_uid}/bus')
    os.initgroups(who.pw_name, who.pw_gid)
    os.setresgid(who.pw_gid, who.pw_gid, who.pw_gid)
    os.setresuid(who.pw_uid, who.pw_uid, who.pw_uid)
    if ctypes.CDLL(None, use_errno=True).prctl(4, 0, 0, 0, 0) or os.getuid() == 0:   # PR_SET_DUMPABLE; already so, except with unusual kernel settings
        raise SystemExit('could not protect the process')
    os.umask(0o022)
    os.chdir(who.pw_dir)
    sys.path[:] = paths(KIT)
    notify = os.environ.pop('NOTIFY_SOCKET') if dm_machine.IMPORTED else None
    return dict(notify=notify, token=sent['token'], model=sent['model'], sockets=sockets, events=files[0], task=files[1])


def desktop():
    """Waits until the desktop is up: the session's bus and a window manager."""
    import time
    from Xlib import X, display, error
    while True:
        try:
            screen = display.Display()
            try:
                if Path(os.environ['XDG_RUNTIME_DIR'], 'bus').exists() and screen.screen().root.get_full_property(screen.intern_atom('_NET_SUPPORTING_WM_CHECK'), X.AnyPropertyType):
                    return
            finally:
                screen.close()
        except (error.DisplayError, OSError):
            pass
        time.sleep(.2)

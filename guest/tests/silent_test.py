"""A program that does not answer costs one second once and then a fifth, and the others are still listed: NOCA_KIT=<opt> python3 -B guest/tests/silent_test.py
NOCA's real code for the accessibility bus, with programs and a clock of our own. With real programs: dialogs_real.py"""
import os
from pathlib import Path
import runpy
import sys
from types import SimpleNamespace
from unittest.mock import patch

sys.path[:0] = [str(Path(os.environ['NOCA_KIT']) / part) for part in ('controllers', 'ctl-site')]
from computer_controller.platforms.linux import semantic

NOW = [1_000_000_000]
patience = [0]                                  # what set_timeout was given, in ms


class Thing:
    """A program or a window. Silent ones cost the whole patience; most questions then come back empty, as with the real library."""
    silent = False

    def __init__(self, name, role, pid, inside=()):
        self.name, self.role, self.pid, self.inside = name, role, pid, list(inside)

    def asked(self, value, empty=None, error=False):
        if self.silent:
            NOW[0] += patience[0] * 1_000_000
            if error:
                raise RuntimeError('atspi_error: timeout from dbind (1)')
            return empty
        NOW[0] += 100_000
        return value

    get_process_id = lambda self: self.pid      # the bus answers this
    get_role_name = lambda self: self.asked(self.role, error=True)
    get_name = lambda self: self.asked(self.name, '')
    get_child_count = lambda self: self.asked(len(self.inside), -1)
    get_child_at_index = lambda self, i: self.asked(self.inside[i])
    get_state_set = lambda self: SimpleNamespace(get_states=lambda: self.asked([], []))
    get_interfaces = lambda self: self.asked([], [])
    get_accessible_id = lambda self: self.asked('')


def program(name, pid):
    return Thing(name, 'application', pid, [Thing(name + ' window', 'frame', pid)])


editor, files, panel = apps = [program('mousepad', 101), program('Thunar', 102), program('xfce4-panel', 103)]
desktop = Thing('main', 'desktop frame', 1, apps)
with patch.object(runpy, 'run_module'), patch.dict(sys.modules, {'computer_controller.main': SimpleNamespace(), 'hands': SimpleNamespace(computer=lambda backend: None), 'computer_controller.services.input_controller': SimpleNamespace(
        _LinuxXTestBackend=type('Backend', (), dict(_text_key=classmethod(lambda c, k: k), _keysym=None, _keycode=None, supports=None, _bind_scratch=None, key_down=None)))}):
    import computer_controller.services
    computer_controller.services.input_controller = sys.modules['computer_controller.services.input_controller']
    runpy.run_path(str(Path(__file__).parents[1] / 'computer_service.py'))
backend = semantic.PyGObjectAtspiBackend(monotonic_ns=lambda: NOW[0], environ=dict(DBUS_SESSION_BUS_ADDRESS='x', DISPLAY=':0'), process_generation=lambda pid: 7)
backend._atspi, backend._import_error = SimpleNamespace(get_desktop=lambda _: desktop, init=lambda: 0, set_timeout=lambda ms, _: patience.__setitem__(0, ms)), False


def listed(pid=None):
    began = NOW[0]
    roots = backend.enumerate_roots(pid=pid, include_transient=True, deadline_ns=NOW[0] + 10_000_000_000)
    return {(r.app_name, r.kind.value) for r in roots if r.kind.value != 'desktop'}, (NOW[0] - began) / 1e9


everything = {(a.name, kind) for a in apps for kind in ('application', 'window')}
found, seconds = listed()
assert found == everything and seconds < .02, (found, seconds)
for one in apps:                                # wherever it stands in the list
    one.silent = True
    for limit in (1.05, .25, .25):
        found, seconds = listed()
        assert found == {f for f in everything if f[0] != one.name} and seconds < limit, (one.name, found, seconds)
    root = SimpleNamespace(provider=semantic.LINUX_ATSPI_PROVIDER, pid=one.pid, process_generation=7, native_surface_identity=f'application:{one.pid}')
    began = NOW[0]
    try:
        backend.resolve_root(root, NOW[0] + 10_000_000_000)
        raise SystemExit('found a program that does not answer')
    except semantic.LinuxAtspiNativeError as error:
        assert error.category == 'atspi_timeout:program' and NOW[0] - began < 300_000_000, error.category
    one.silent = False
    assert listed()[0] == everything and backend.resolve_root(root, NOW[0] + 10_000_000_000) is one      # it is back
    one.silent = True
    assert listed()[1] > .9                     # and gets the longer time again
    one.silent = False
    listed()
# A program that stops answering in the middle of the list: no windows this time, but the picture still has seven of its ten seconds.
ask = files.get_role_name
files.get_role_name = lambda: (ask(), setattr(files, 'silent', True))[0]
began = NOW[0]
try:
    listed()
    raise SystemExit('a list out of nothing')
except semantic.LinuxAtspiNativeError:
    assert NOW[0] - began < 3_200_000_000, (NOW[0] - began) / 1e9
del files.get_role_name
assert listed()[0] == {f for f in everything if f[0] != 'Thunar'}
# The windows inside a program are not asked twice, and the flag does not stay on after an error.
files.silent = False
assert listed()[0] == everything and not backend.__dict__.get('_listing')
print('silent: a program that does not answer is left out, the others are listed, the picture has its time')

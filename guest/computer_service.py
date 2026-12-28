"""NOCA's computer controller with four additions. NOCA's own files stay as they are.
It also types the full-width space (U+3000), the usual indent of a Chinese paragraph; without this it refuses the whole text. Checked by tests/control.py odd_text.
And it gives a character that is not on the keyboard to a spare key some time before it presses that key. NOCA presses at once, and Chromium
then sometimes still types the character that the key had before. Those spare keys do not repeat; the keys of the user do. Checked by guest/tests/keys_test.py, with real programs by guest/tests/keys_real.py.
And a program that does not answer is left out of the list of windows. NOCA asks every program before each screenshot, and without this one that hangs
takes all of the ten seconds: no picture at all. Checked by guest/tests/silent_test.py.
And it lets go when a person takes over, see hands.py. Between keys that come in one go it waits as long as each of them asks for, checked by guest/tests/row_test.py."""
from dataclasses import replace
import gc
import os
import runpy
import sys
import time

if os.environ.get('DM_USER'):
    import controller_log
    controller_log.watch('computer')

gc.disable()   # nothing to collect while everything loads, and looking costs a tenth of the time
from computer_controller.platforms.linux import semantic
from computer_controller.services import input_controller

SPACE = '\u3000'
Backend = input_controller._LinuxXTestBackend
text_key, keysym = Backend._text_key.__func__, Backend._keysym
Backend._text_key = classmethod(lambda cls, character: SPACE if character == SPACE else text_key(cls, character))
Backend._keysym = lambda self, key: self._character_keysym(SPACE) if key == SPACE else keysym(self, key)

# The keys without any meaning. After a restart they still carry the characters of the last run, and the keys that the user's helper borrows
# (image/guest/device.py) carry characters that will change: neither the free keys nor a character's key can be read from the keyboard then.
SPARE = 8, 93, 97, 103, 120, 132, 149, 154, 168, 178, 183, 184, 197, 202, 217, 219, 222, 230, 248
keycode = Backend._keycode


def own(self, key, *, bind=False):
    if len(key) != 1 or key.isascii():
        return keycode(self, key, bind=bind)
    keysym = self._keysym(key)
    return self._scratch_bound.get(keysym) or (self._bind_scratch(keysym) if bind else -1)


Backend._spare_keycodes, Backend._keycode = lambda self: list(SPARE), own
AHEAD, SETTLED = 1, .012        # characters that get their key early; seconds between the new meaning of a key and pressing it
supports, bind, key_down = Backend.supports, Backend._bind_scratch, Backend.key_down


def borrowed(self, key):
    """Whether this character needs a spare key."""
    return len(key) == 1 and not key.isascii() and (self._keysym(key) in self._scratch_bound or self._keycode(key) < 0)


def coming(self, operation, *, keys=(), text=None):
    """NOCA asks this right before it types a text: the characters that will need a spare key, in order."""
    able = supports(self, operation, keys=keys, text=text)
    if operation == 'type':
        self._coming = [self._keysym(k) for k in map(self._text_key, text) if borrowed(self, k)] if able else []
    return able


def bound(self, keysym):
    keycode = bind(self, keysym)
    if keycode:                 # held up between down and up, X would type it again and again. A new meaning switches that on, so off again each time
        self._display.change_keyboard_control(key=keycode, auto_repeat_mode=self._x.AutoRepeatModeOff)
    self._bound_at = getattr(self, '_bound_at', {}) | {keycode: time.monotonic()}
    return keycode


def press(self, key):
    if borrowed(self, key):
        now, line = self._keysym(key), getattr(self, '_coming', [])
        if line[:1] != [now]:
            line = [now]
        for keysym in line[:1 + min(AHEAD, len(self._spare_keycodes()) - 1)]:
            if keysym in self._scratch_bound:
                self._scratch_used_at[self._scratch_bound[keysym]] = time.monotonic()       # so that the next ones do not take its key
            else:
                self._bind_scratch(keysym)
        del line[0]
        time.sleep(max(0, self._bound_at[self._scratch_bound[now]] + SETTLED - time.monotonic()))
    return key_down(self, key)


Backend.supports, Backend._bind_scratch, Backend.key_down = coming, bound, press

sys.path.append(os.path.dirname(os.path.abspath(__file__)))
import hands   # noqa: E402
it = hands.computer(Backend)

from computer_controller.services import coordinator     # noqa: E402
Coordinator = next(c for c in vars(coordinator).values() if isinstance(c, type) and '_execute_action' in vars(c))
act = Coordinator._execute_action


def paced(self, plan, action_plan, **more):
    """Several keys in one go, see Run in guard.py: each asks for a pause after it. NOCA only knows pauses within one action."""
    before = plan.actions[action_plan.action_index - 1].normalized_action if action_plan.action_index else None
    pause = before.interval_ms / 1000 if getattr(before, 'action', '') == 'key_press' and before.presses == 1 else 0
    until = time.monotonic() + min(pause, .5)
    while (left := until - time.monotonic()) > 0 and not it.off():
        time.sleep(min(left, .02))
    return act(self, plan, action_plan, **more)


Coordinator._execute_action = paced

Programs = semantic.PyGObjectAtspiBackend
children, enumerate_roots, find = Programs.children, Programs.enumerate_roots, Programs._find_application
FIRST, AGAIN = 1_000_000_000, 200_000_000     # ns for an answer; a program that was silent the last time gets less
WINDOWS = 3_000_000_000                       # and for the whole list, so that the picture still has time


def answers(self, program):
    silent = self.__dict__.setdefault('_silent', set())
    try:
        pid = program.get_process_id()     # the bus itself knows this
        # The role: it is asked for anew every time and a timeout is an error. Most others are remembered or come back empty.
        self._call('get_role', self._monotonic_ns() + (AGAIN if pid in silent else FIRST), program.get_role_name)
        silent.discard(pid)
        return True
    except semantic.LinuxAtspiNativeError as error:
        if error.code == semantic.AxWorkerErrorCode.DEADLINE_EXCEEDED or 'timeout' in error.category:
            silent.add(pid)
        return False
    except Exception:
        return False


def answering(self, element, limit, deadline_ns):
    found = children(self, element, limit, deadline_ns)
    if self.__dict__.pop('_listing', False):      # the first question of a list: which programs are there
        found = replace(found, values=tuple(p for p in found.values if answers(self, p)))
    return found


def windows(self, *, pid, include_transient, deadline_ns):
    self._listing = True
    try:
        return enumerate_roots(self, pid=pid, include_transient=include_transient, deadline_ns=min(deadline_ns, self._monotonic_ns() + WINDOWS))
    finally:
        self._listing = False


def one(self, desktop, pid, deadline_ns):
    program = find(self, desktop, pid, deadline_ns)
    if not answers(self, program):
        raise semantic.LinuxAtspiNativeError(code=semantic.AxWorkerErrorCode.NATIVE_ERROR, category='atspi_timeout:program', message='the program does not answer')
    return program


Programs.children, Programs.enumerate_roots, Programs._find_application = answering, windows, one
# NOCA forks a second process that reads windows. It shares the memory of this one until either writes there, and the garbage collector writes everywhere:
# what exists at that moment is taken out of its hands, about 30 MB.
os.register_at_fork(before=lambda: (gc.collect(), gc.freeze()))
import computer_controller.main   # loaded by run_server anyway
gc.enable()
runpy.run_module('computer_controller.run_server', run_name='__main__')

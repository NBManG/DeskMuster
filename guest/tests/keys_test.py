"""A key gets its new character some time before it is pressed, and none is taken away again too early: python3 guest/tests/keys_test.py
Real NOCA code would need X11, so the backend here is as small as computer_service.py needs it, with a clock of its own. With real programs: keys_real.py"""
import runpy
import sys
import time
import types
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import zh_input as zh

CLOCK, CHANGED = [100.0], []


class Backend:
    """What NOCA does: one of 19 spare keys that has rested for 0.25 s gets the character, and is pressed at once."""
    REST, SPARE = .25, 19

    def __init__(self):
        self._scratch_bound, self._scratch_used_at, self.log, self.repeats = {}, {}, [], set()
        self._display, self._x = self, types.SimpleNamespace(AutoRepeatModeOff=0)

    _text_key = classmethod(lambda cls, c: c if c.isprintable() else 'enter' if c == '\n' else None)
    _character_keysym = staticmethod(ord)
    _keysym = lambda self, key: ord(key) if len(key) == 1 else 9
    _spare_keycodes = lambda self: list(range(200, 200 + self.SPARE))

    def _keycode(self, key, *, bind=False):
        keysym = self._keysym(key)
        if len(key) > 1 or key.isascii():
            return 10
        return self._scratch_bound.get(keysym) or (self._bind_scratch(keysym) if bind else -1)

    def supports(self, operation, *, keys=(), text=None):
        return operation != 'type' or all(self._text_key(c) for c in text)

    def _bind_scratch(self, keysym):
        code = min(self._spare_keycodes(), key=lambda c: self._scratch_used_at.get(c, 0))
        CLOCK[0] += max(0, self._scratch_used_at.get(code, 0) + self.REST - CLOCK[0]) + .001
        self._scratch_bound = {k: c for k, c in self._scratch_bound.items() if c != code} | {keysym: code}
        self._scratch_used_at[code] = CLOCK[0]
        self.log.append(('bind', code, keysym, CLOCK[0]))
        self.repeats.add(code)          # X does this with every new meaning
        return code

    def change_keyboard_control(self, *, key, auto_repeat_mode):
        self.repeats.discard(key)

    def sync(self):
        pass

    def key_down(self, key):
        CLOCK[0] += .001
        code = self._keycode(key, bind=True)
        assert not CHANGED or code not in self.repeats, 'a spare key would repeat'
        self.log.append(('press', code, self._keysym(key), CLOCK[0]))

    def key_up(self, key):
        code = self._keycode(key)
        if code >= 200:
            self._scratch_used_at[code] = CLOCK[0]


def typed(text, spare=19):
    """What a program sees that knows a new meaning of a key only 12 ms later, and works on a press up to 200 ms late. And the time for each character."""
    Backend.SPARE, b = spare, Backend()
    assert b.supports('type', text=text)
    start = CLOCK[0]
    for c in text:
        key = b._text_key(c)
        b.key_down(key)
        b.key_up(key)
    out = []
    for what, code, keysym, at in b.log:
        if what == 'press':
            for late in (-.012, .2):
                known = [k for w, c, k, t in b.log if w == 'bind' and c == code and t <= at + late]
                out.append((keysym, known[-1] if known else None) if code >= 200 else (keysym, keysym))
    return [chr(want) for want, got in out if want != got], (CLOCK[0] - start) / len(text)




def service():
    """computer_service.py with this backend, without starting the server."""
    names = ('computer_controller', 'computer_controller.services', 'computer_controller.services.input_controller', 'computer_controller.platforms', 'computer_controller.platforms.linux', 'computer_controller.main')
    for name in names:
        sys.modules[name] = types.ModuleType(name)
    sys.modules[names[4]].semantic = types.SimpleNamespace(PyGObjectAtspiBackend=type('Programs', (), dict(children=0, enumerate_roots=0, _find_application=0)))   # silent_test.py
    sys.modules[names[1]].input_controller = sys.modules[names[2]]
    sys.modules[names[2]]._LinuxXTestBackend = Backend
    sys.modules['hands'] = types.SimpleNamespace(computer=lambda backend: None)     # hands_test.py
    sys.modules[names[1]].coordinator = types.SimpleNamespace(Coordinator=type('Coordinator', (), dict(_execute_action=0)))     # row_test.py
    run, runpy.run_module = runpy.run_module, lambda *a, **k: None
    try:
        runpy.run_path(str(Path(__file__).parents[1] / 'computer_service.py'))
    finally:
        runpy.run_module = run


def now():
    CLOCK[0] += 1e-6
    return CLOCK[0]


time.monotonic, time.sleep = now, lambda s: CLOCK.__setitem__(0, CLOCK[0] + s)
all_new = ''.join(chr(0x4e00 + i) for i in range(400))
before, slow = typed(all_new)
assert len(before) > 300, 'the test does not see the error in NOCA itself'
service()
CHANGED.append(True)
for text, spare in ((all_new, 19), (zh.REPEATED * 40, 19), (zh.STEPS * 20, 19), (zh.PREFIX + 'abc' * 50 + zh.SUFFIX, 19), (all_new, 2), (all_new, 1), (zh.MIXED, 19), ('a', 19)):
    wrong, each = typed(text, spare)
    assert not wrong, (spare, text[:20], wrong[:10])
wrong, each = typed(all_new)
assert each < slow * 1.15, f'{each / slow - 1:.0%} slower'
b = Backend()                   # a text that was stopped half way, then another one
b.supports('type', text=zh.FIRST_GROUP)
b.key_down(zh.FIRST); b.key_up(zh.FIRST)
b.supports('type', text=zh.SECOND_GROUP)
for c in zh.EXTENDED:              # and one that nobody announced
    b.key_down(c); b.key_up(c)
last = {}
for what, code, keysym, at in b.log:
    if what == 'bind': last[code] = keysym, at
    else: assert last[code][0] == keysym and at - last[code][1] > .012, chr(keysym)
print(f'keys: ok, {each * 1000:.1f} ms for each character instead of {slow * 1000:.1f}')

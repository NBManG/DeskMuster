"""Mouse and keyboard of the private X server, through the XTEST extension."""
import math
import time
import unicodedata

from Xlib import X, XK, display, error
from Xlib.ext import xtest
from Xlib.protocol import event as xevent

MODS = dict(ctrl='Control_L', alt='Alt_L', shift='Shift_L', win='Super_L')
NAMED = dict(enter='Return', tab='Tab', esc='Escape', space='space', backspace='BackSpace', delete='Delete',
             insert='Insert', home='Home', end='End', pageup='Prior', pagedown='Next', up='Up', down='Down',
             left='Left', right='Right', **{f'f{i}': f'F{i}' for i in range(1, 13)})
CODES = dict(Enter='Return', NumpadEnter='KP_Enter', Backspace='BackSpace', Space='space', Tab='Tab', Escape='Escape',
             Home='Home', End='End', Delete='Delete', Insert='Insert', CapsLock='Caps_Lock', NumLock='Num_Lock',
             ArrowUp='Up', ArrowDown='Down', ArrowLeft='Left', ArrowRight='Right', PageUp='Prior', PageDown='Next',
             Backquote='grave', Minus='minus', Equal='equal', BracketLeft='bracketleft', BracketRight='bracketright',
             Backslash='backslash', Semicolon='semicolon', Quote='apostrophe', Comma='comma', Period='period',
             Slash='slash', ContextMenu='Menu', NumpadAdd='plus', NumpadSubtract='KP_Subtract',
             NumpadMultiply='KP_Multiply', NumpadDivide='KP_Divide', NumpadDecimal='period',
             ControlLeft='Control_L', ControlRight='Control_R', ShiftLeft='Shift_L', ShiftRight='Shift_R',
             AltLeft='Alt_L', AltRight='Alt_R', MetaLeft='Super_L', MetaRight='Super_R',
             **{f'F{i}': f'F{i}' for i in range(1, 13)}, **{'Key' + c.upper(): c for c in 'abcdefghijklmnopqrstuvwxyz'},
             **{f'Digit{i}': str(i) for i in range(10)}, **{f'Numpad{i}': str(i) for i in range(10)})
BUTTONS = dict(left=1, middle=2, right=3)
# Keys that characters such as Chinese are put on. Chromium looks at the place of a key too: a character on key 180 opens the home page,
# on 166 goes back, on the number pad moves the cursor. On these, checked one by one with tests/quiet_keys.py, nothing happens in any
# program and a web page is told no name. They also are none of the 19 keys without any meaning, which NOCA's keyboard borrows.
BORROWED = (147, 155, 156, 157, 159, 161, 162, 177, 210, 211, 221, 224, 226, 227, 228, 229, 236, 243, 244, 245, 247, 251, 252, 253, 254, 255)


def wording(value):
    if (type(value) is not str or not 1 <= len(value) <= 500
            or any(c not in '\n\t' and unicodedata.category(c) in ('Cc', 'Cs') or ord(c) & 0xfffe == 0xfffe for c in value)):
        raise ValueError('text')
    return value


def apart(c):
    """Writer handles an invisible joiner, and a character beyond U+FFFF, on another path than the letters around it.
    Sent in one run they can change places, so each goes alone."""
    return unicodedata.category(c) == 'Cf' or ord(c) > 0xffff


class Unconfirmed(RuntimeError):
    """Some input was sent, but the program did not confirm that it took all of it."""


class Device:
    def __init__(self, size):
        self.size = size
        self.d = display.Display()
        self.root = self.d.screen().root
        self.view = display.Display()  # reads only, so looking never waits for typing
        self.held = {}
        self.typed = 0.
        self.stamp = 0
        self.atom = {n: self.d.intern_atom(n) for n in (
            '_NET_ACTIVE_WINDOW', '_NET_CLIENT_LIST', '_NET_WM_PING', 'WM_PROTOCOLS', '_NET_WM_WINDOW_TYPE',
            '_NET_WM_WINDOW_TYPE_DOCK', '_NET_WM_WINDOW_TYPE_DESKTOP')}
        # Key symbols and characters are different numbers that overlap: 0xff08 is the BackSpace key as a symbol and
        # a full-width bracket as a character. So each has its own table, and they are never mixed.
        self.keys = {}    # key symbol -> key code, for named keys
        self.plain = {}   # ASCII character -> key code and shift level
        self.extra = {}   # any other character -> key code it was put on
        self.free = []

    # ---- windows -------------------------------------------------------------------------------
    def value(self, window, name):
        row = window.get_full_property(self.atom[name], X.AnyPropertyType)
        return list(row.value) if row else []

    def windows(self):
        rows = {}
        for wid in self.value(self.root, '_NET_CLIENT_LIST'):
            try:
                rows[wid] = self.value(self.d.create_resource_object('window', wid), '_NET_WM_WINDOW_TYPE')
            except Exception:
                continue  # closed in the meantime
        return rows

    def desktop_shown(self):
        kinds = [k for row in self.windows().values() for k in row]
        return self.atom['_NET_WM_WINDOW_TYPE_DOCK'] in kinds and self.atom['_NET_WM_WINDOW_TYPE_DESKTOP'] in kinds

    def no_windows(self):
        own = {self.atom['_NET_WM_WINDOW_TYPE_DOCK'], self.atom['_NET_WM_WINDOW_TYPE_DESKTOP']}
        end = time.monotonic() + 3
        while any(not own & set(kinds) for kinds in self.windows().values()):
            if time.monotonic() > end:
                raise RuntimeError('Windows still open')
            time.sleep(.03)

    # ---- keys ----------------------------------------------------------------------------------
    def prepare(self):
        """Plain US keys stay as they are. Characters such as Chinese go on the borrowed ones."""
        low, high = self.d.display.info.min_keycode, self.d.display.info.max_keycode
        table = self.d.get_keyboard_mapping(low, high - low + 1)
        need = {XK.string_to_keysym(n) for n in {*MODS.values(), *NAMED.values(), *CODES.values()}} - {0}
        ascii = {ord(c): c for c in map(chr, range(32, 127))}  # the one range where both numbers are the same by design
        used = set()
        for code, row in enumerate(table, low):
            for level in (0, 1):
                sym = row[level]
                if level == 0 and sym in need and sym not in self.keys:
                    self.keys[sym] = code
                    used.add(code)
                if sym in ascii and ascii[sym] not in self.plain:
                    self.plain[ascii[sym]] = code, level
                    used.add(code)
        if len(self.plain) != len(ascii):
            raise RuntimeError('Unexpected keyboard')
        for row in self.d.get_modifier_mapping():
            used.update(row)
        self.free = list(BORROWED)
        if used & set(BORROWED):
            raise RuntimeError('Unexpected keyboard')
        self.shift = self.code('Shift_L')
        self.root.change_attributes(event_mask=X.SubstructureNotifyMask)
        self.d.sync()

    def code(self, name):
        return self.keys[XK.string_to_keysym(name)]

    def key(self, code, down):
        slot = 'key', code
        if down:
            self.held[slot] = True
        xtest.fake_input(self.d, X.KeyPress if down else X.KeyRelease, code)
        self.d.sync()
        if not down:
            self.held.pop(slot, None)

    def pointer(self, x, y):
        xtest.fake_input(self.d, X.MotionNotify, x=x, y=y)
        self.d.sync()

    def button(self, number, down):
        slot = 'button', number
        if down:
            self.held[slot] = True
        xtest.fake_input(self.d, X.ButtonPress if down else X.ButtonRelease, number)
        self.d.sync()
        if not down:
            self.held.pop(slot, None)

    def release(self):
        for kind, code in reversed(list(self.held)):
            (self.key if kind == 'key' else self.button)(code, False)

    def held_counts(self):
        keys = sum(bin(b).count('1') for b in self.view.query_keymap())
        return dict(keys=keys, buttons=(self.view.screen().root.query_pointer().mask >> 8) & 7)

    def receiver(self):
        """The window that takes text now, or None on the bare desktop, where text would be lost."""
        active = self.value(self.root, '_NET_ACTIVE_WINDOW')
        if not active or not active[0]:
            return None
        window = self.d.create_resource_object('window', active[0])
        try:
            if self.atom['_NET_WM_WINDOW_TYPE_DESKTOP'] in self.value(window, '_NET_WM_WINDOW_TYPE'):
                return None
            return window if self.atom['_NET_WM_PING'] in self.value(window, 'WM_PROTOCOLS') else None
        except error.XError:
            return None  # closed in the meantime

    def answered(self, window, limit=10.):
        """Asks a window for a sign of life, which it gives after everything typed before. False when it has closed."""
        while self.d.pending_events():
            self.d.next_event()
        self.stamp = stamp = self.stamp % 0x7ffffff0 + 1
        window.send_event(xevent.ClientMessage(window=window, client_type=self.atom['WM_PROTOCOLS'], data=(
            32, [self.atom['_NET_WM_PING'], stamp, window.id, 0, 0])), onerror=error.CatchError())
        self.d.flush()
        end, look = time.monotonic() + limit, time.monotonic() + .05
        while time.monotonic() < end:
            while self.d.pending_events():
                e = self.d.next_event()
                if e.type == X.ClientMessage and list(e.data[1][:2]) == [self.atom['_NET_WM_PING'], stamp]:
                    return True
            if time.monotonic() > look:
                try:
                    window.get_attributes()
                except error.XError:
                    return False
                look = time.monotonic() + .05
            time.sleep(.003)
        raise Unconfirmed('The program did not answer')

    def teach(self, chars, window):
        """Puts characters that no key has onto free key codes. Programs must have read the old ones first."""
        missing = [c for c in chars if c not in self.extra]
        if not missing:
            return
        if len(self.extra) + len(missing) > len(self.free):
            if not self.answered(window):
                raise Unconfirmed('The window closed')
            # Writer can answer before it has worked out which characters the last keys were. NOCA's keyboard waits as long.
            time.sleep(max(0., self.typed + .25 - time.monotonic()))
            self.extra = {}
            missing = list(chars)
        taken = set(self.extra.values())
        for c, code in zip(missing, [c for c in self.free if c not in taken]):
            sym = ord(c) if ord(c) < 256 else 0x1000000 + ord(c)
            self.d.change_keyboard_mapping(code, [[sym, sym]])
            self.extra[c] = code
        self.d.sync()
        time.sleep(.05)

    def pause_before_enter(self):
        """File dialogs ignore Enter while they still look up the name that was just typed."""
        time.sleep(max(0., min(.35, self.typed + .35 - time.monotonic())))

    def type(self, text):
        """Every part must be confirmed by the window it went to, otherwise the outcome counts as unknown."""
        special = {'\n': self.code('Return'), '\t': self.code('Tab')}
        window, at = self.receiver(), 0
        while at < len(text):
            if not window:
                raise Unconfirmed('No program takes text')
            c = text[at]
            if c in special:
                if c == '\n' and at == len(text) - 1:
                    self.pause_before_enter()
                self.key(special[c], True)
                self.key(special[c], False)
                # Moving to another cell or field finishes later than plain typing. Without this pause two tabs in
                # a row, an empty cell, would put the next text into the wrong place.
                if self.answered(window):
                    time.sleep(.02)
                    self.answered(window)
                window = self.receiver()  # Enter may close a dialog or open the next one
                at += 1
                continue
            if c not in self.plain and c not in self.extra:
                chars = {}  # as many of the coming characters as fit onto the free keys at once
                for n in text[at:]:
                    if n not in special and n not in self.plain:
                        chars[n] = True
                        if len(chars) == len(self.free):
                            break
                self.teach(chars, window)
            end = at
            while (end < len(text) and end - at < 120 and text[end] not in special
                   and (text[end] in self.plain or text[end] in self.extra)):
                alone = apart(text[end])
                if alone and end > at:
                    break
                end += 1
                if alone:
                    break
            for c in text[at:end]:
                code, level = self.plain[c] if c in self.plain else (self.extra[c], 0)
                if level:
                    self.key(self.shift, True)
                self.key(code, True)
                self.key(code, False)
                if level:
                    self.key(self.shift, False)
                self.typed = time.monotonic()
                time.sleep(.002)
            now = self.receiver()
            if not self.answered(window) or not now or now.id != window.id:
                raise Unconfirmed('Another window came up while typing')
            at = end
            if apart(c) or apart(text[at:at + 1] or ' '):
                time.sleep(.05)
                self.answered(window)

    # ---- events --------------------------------------------------------------------------------
    def point(self, x, y):
        if not all(type(v) in (int, float) and math.isfinite(v) and 0 <= v <= 1 for v in (x, y)):
            raise ValueError('coordinates')
        return round(x * (self.size[0] - 1)), round(y * (self.size[1] - 1))

    def automatic(self, e):
        """Checks everything first. The returned function only sends."""
        kind, given = e['type'], set(e) - {'type'}
        if kind == 'click' and {'x', 'y'} <= given <= {'x', 'y', 'button', 'count'}:
            at, b, n = self.point(e['x'], e['y']), BUTTONS[e.get('button', 'left')], e.get('count', 1)
            if type(n) is not int or n not in (1, 2):
                raise ValueError('count')

            def act():
                self.pointer(*at)
                time.sleep(.03)
                for _ in range(n):
                    self.button(b, True)
                    time.sleep(.03)
                    self.button(b, False)
                    time.sleep(.04)
        elif kind == 'drag' and given == {'x', 'y', 'x2', 'y2'}:
            (x, y), (u, v) = self.point(e['x'], e['y']), self.point(e['x2'], e['y2'])

            def act():
                self.pointer(x, y)
                time.sleep(.04)
                self.button(1, True)
                time.sleep(.06)
                for i in range(1, 21):
                    self.pointer(x + (u - x) * i // 20, y + (v - y) * i // 20)
                    time.sleep(.012)
                time.sleep(.06)
                self.button(1, False)
        elif kind == 'scroll' and given == {'x', 'y', 'dy'}:
            at, n = self.point(e['x'], e['y']), e['dy']
            if type(n) is not int or not 1 <= abs(n) <= 10:
                raise ValueError('dy')

            def act():
                self.pointer(*at)
                time.sleep(.02)
                for _ in range(abs(n)):
                    self.button(5 if n > 0 else 4, True)
                    self.button(5 if n > 0 else 4, False)
                    time.sleep(.01)
        elif kind == 'text' and given == {'text'}:
            text = wording(e['text'])

            def act():
                self.type(text)
        elif kind == 'key' and given == {'keys'}:
            keys = e['keys']
            if type(keys) is not list or not 1 <= len(keys) <= 5 or not all(type(k) is str for k in keys):
                raise ValueError('keys')
            *mods, last = keys
            if len(set(mods)) != len(mods) or not set(mods) <= set(MODS):
                raise ValueError('keys')
            name = 'Super_L' if keys == ['win'] else NAMED.get(last) or (
                last if len(last) == 1 and last.isascii() and last.isalnum() and last == last.lower() else None)
            if not name:
                raise ValueError('keys')
            codes = [self.code(MODS[m]) for m in mods] + [self.code(name)]

            def act():
                if name == 'Return':
                    self.pause_before_enter()
                for c in codes:
                    self.key(c, True)
                    time.sleep(.012)
                for c in reversed(codes):
                    self.key(c, False)
                    time.sleep(.008)
        else:
            raise ValueError('event')
        return act

    def human(self, e):
        kind, given = e['type'], set(e) - {'type'}
        if kind in ('move', 'down', 'up') and {'x', 'y'} <= given <= {'x', 'y', 'button'}:
            at, b = self.point(e['x'], e['y']), e.get('button', 0)
            if type(b) is not int or b not in (0, 1, 2):
                raise ValueError('button')

            def act():
                self.pointer(*at)
                if kind != 'move':
                    self.button(b + 1, kind == 'down')
        elif kind == 'text' and given == {'text'}:
            text = wording(e['text'])

            def act():
                if self.receiver():
                    self.type(text)
        elif kind in ('keydown', 'keyup') and given == {'key', 'code'}:
            down, name = kind == 'keydown', CODES.get(e['code'])
            if name is None:
                if type(e['key']) is not str or len(e['key']) != 1:
                    raise ValueError('key')
                text = wording(e['key'])
                return (lambda: self.receiver() and self.type(text)) if down else (lambda: None)
            code = self.code(name)

            def act():
                self.key(code, down)
        else:
            raise ValueError('event')
        return act

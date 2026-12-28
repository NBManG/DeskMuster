"""Hands off within a second, whatever a tool is still busy with. After its last key NOCA goes on for seconds: it takes pictures, asks programs for their windows, waits for
a page. The person had to wait for all of that. Now the daemon shuts a gate, sees that nothing is held down, and the computer is theirs; what looks only goes on by itself.

Two locks between the daemon and the controllers, which are other processes. `press` is held by a controller from a key or button going down until it is up. `gate` is held by
the daemon while the hands are to stay off. A controller first takes press and then looks at the gate, the daemon first shuts the gate and then looks at press: one of them
always sees the other. A process that dies lets go of its locks. Nothing here allows anything: it only keeps keys and clicks back."""
import fcntl
import os
from pathlib import Path
import threading
import time

RUN = Path(os.environ.get('XDG_RUNTIME_DIR', '/tmp')) / 'noca'


class Off(RuntimeError):
    """The person has the computer."""


class Lock:
    def __init__(self, name):
        self.path, self.fd = RUN / name, None

    def file(self):
        if self.fd is not None and not os.fstat(self.fd).st_nlink:   # somebody deleted it, the others open a new one
            os.close(self.fd)
            self.fd = None
        if self.fd is None:
            RUN.mkdir(mode=0o700, parents=True, exist_ok=True)
            self.fd = os.open(self.path, os.O_RDWR | os.O_CREAT | os.O_CLOEXEC, 0o600)
        return self.fd

    def take(self, how):
        try:
            fcntl.flock(self.file(), how | fcntl.LOCK_NB)
            return True
        except BlockingIOError:
            return False

    def free(self):
        if self.fd is not None:
            fcntl.flock(self.fd, fcntl.LOCK_UN)     # said aloud: a child that was forked meanwhile holds the same lock


class Gate:
    """For the daemon."""
    def __init__(self):
        self.gate, self.press, self.shut = Lock('gate'), Lock('press'), False

    def close(self, wait=.05):
        """True: nothing is held down, and nothing will be until open(). A controller that is just looking holds the gate for a moment."""
        until = time.monotonic() + wait
        while not self.shut:
            self.shut = self.gate.take(fcntl.LOCK_EX)
            if not self.shut:
                if time.monotonic() > until:
                    return False
                time.sleep(.002)
        if not self.press.take(fcntl.LOCK_EX):
            return False
        self.press.free()
        return True

    def open(self):
        self.shut = False
        self.gate.free()


class Hands:
    """For a controller. What is held down has a name, so that letting go twice or of something else does no harm."""
    def __init__(self):
        self.gate, self.press, self.held, self.since, self.lock = Lock('gate'), Lock('press'), {}, 0, threading.RLock()

    def off(self):
        with self.lock:
            if self.gate.take(fcntl.LOCK_SH):
                self.gate.free()
                return False
            return True

    def down(self, what, longest=None):
        """Before a key or a button goes down. Off is raised when the person has the computer, and it must not go down then. What goes with a key that is held, the s of
        ctrl+s, still goes. longest: seconds after which it counts as let go, if nobody said so."""
        with self.lock:
            first = not self.held
            if first and not self.press.take(fcntl.LOCK_SH):     # the daemon is looking this very moment, so the gate is shut
                raise Off('a person has the computer')
            if first and self.off():
                self.press.free()
                raise Off('a person has the computer')
            self.held[what], self.since = time.monotonic() + longest if longest else None, self.since if self.held else time.monotonic()
            if longest:
                timer = threading.Timer(longest + .02, self.late)
                timer.daemon = True
                timer.start()

    def waits(self):
        """Nothing is held, or something is held for long."""
        with self.lock:
            return not self.held or time.monotonic() > self.since + .25

    def late(self):
        with self.lock:
            for what in [w for w, until in self.held.items() if until and until < time.monotonic()]:
                self.up(what)

    def up(self, what):
        with self.lock:
            if self.held.pop(what, self) is not self and not self.held:
                self.press.free()


def computer(Backend):
    """The computer controller: its keys and buttons one by one, its actions, and what it does without either through the programs themselves."""
    from computer_controller.core.physical_input import PhysicalInputCancelled, PhysicalInputSession
    from computer_controller.services import coordinator, input_controller, semantic
    hands, nothing = Hands(), input_controller._SubmissionState.NOT_SUBMITTED

    def presses(name, what, down=lambda *_, **__: True):
        old = getattr(Backend, name)

        def new(self, *args, **options):
            it = what(*args, **options)
            if not down(*args, **options):
                try:
                    return old(self, *args, **options)
                finally:
                    hands.up(it)
            try:
                hands.down(it)
            except Off:
                return nothing      # certainly nothing happened
            done = old(self, *args, **options)
            if done == nothing:
                hands.up(it)
            return done
        setattr(Backend, name, new)
    up = lambda *_, **__: False
    presses('key_down', lambda key: ('key', key.lower()))
    presses('key_up', lambda key: ('key', key.lower()), up)
    presses('button_down', lambda button: ('button', str(button)))
    presses('button_up', lambda button: ('button', str(button)), up)
    presses('scroll_button', lambda direction, *, horizontal, pressed: ('wheel', direction, horizontal), lambda *_, pressed, **__: pressed)

    move, over, checkpoint = Backend.move, coordinator._cancelled_or_expired, PhysicalInputSession.checkpoint
    Backend.move = lambda self, x, y: nothing if not hands.held and hands.off() else move(self, x, y)
    coordinator._cancelled_or_expired = lambda *args: over(*args) or hands.off()

    def between(self):
        """Between two letters, and in a drag or while a key is held for long. Not between ctrl and s."""
        checkpoint(self)
        if hands.waits() and hands.off():
            raise PhysicalInputCancelled('a person has the computer')
    PhysicalInputSession.checkpoint = between

    Programs = next(c for c in vars(semantic).values() if isinstance(c, type) and 'dispatch_classified' in vars(c))
    dispatch = Programs.dispatch_classified

    def directly(self, *args, **options):
        try:
            hands.down('program')
        except Off as error:
            raise coordinator.SemanticStateUnavailable(str(error)) from None
        try:
            return dispatch(self, *args, **options)
        finally:
            hands.up('program')
    Programs.dispatch_classified = directly
    return hands


MOVES = 'Page.navigate', 'Page.reload', 'Page.navigateToHistoryEntry', 'Target.createTarget', 'Target.closeTarget', 'Target.activateTarget', 'Page.bringToFront', 'DOM.setFileInputFiles', \
    'Input.synthesizeScrollGesture'
KEYS = {'keyDown': True, 'rawKeyDown': True, 'keyUp': False}
CHANGES = ('.click()', '.value =', '.value=', '.focus()', 'dispatchEvent', '.submit()')      # in the scripts the library runs on an element


def browser(Client):
    """The browser controller: everything it does to a page goes through one call."""
    hands, send = Hands(), Client.send_raw

    async def send_raw(self, method, params=None, session_id=None):
        given, kind = params or {}, (params or {}).get('type')
        what, goes, stays = None, True, False
        if method in MOVES and hands.off():     # these can take long, and the page may load on, come to the front, scroll or get a file under the hands of the person
            raise Off('a person has the computer')
        if method == 'Input.dispatchKeyEvent':
            what, goes, stays = ('key', session_id, given.get('code') or given.get('key')), KEYS.get(kind, True), kind in KEYS
        elif method == 'Input.dispatchMouseEvent' and kind != 'mouseMoved':
            what, goes, stays = ('mouse', session_id, given.get('button')), kind != 'mouseReleased', kind == 'mousePressed'
        elif method in ('Input.insertText', 'Input.dispatchDragEvent'):
            what = (method, id(given))
        elif method == 'Runtime.callFunctionOn' and any(c in given.get('functionDeclaration', '') for c in CHANGES):
            what = (method, id(given))
        if what is None:
            return await send(self, method, params, session_id)
        if goes:
            hands.down(what, 2 if stays else .3)     # what is sent has happened long before the page answers, which can wait for a question it has open
        try:
            return await send(self, method, params, session_id)
        finally:
            if not stays or not goes:
                hands.up(what)
    Client.send_raw = send_raw
    return hands

import { ime } from './zh/input.ts';
import { getEventListeners } from 'node:events';
import { afterEach, expect, test, vi } from 'vitest';
import { ClipboardGate, SETTLE } from '../../src/shell/clipboard.ts';
import { KEYS } from '../../src/shell/keys.ts';
import { LiveScreens, TAKEN, type LiveParts } from '../../src/shell/live.ts';
import type { State } from '../../src/contract/index.ts';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const NAMES = new Map(Object.entries(KEYS).map(([name, k]) => [k, name]));
async function screen(paste: () => ReturnType<LiveParts['paste']> = async () => false, copied = vi.fn(), type = async () => true) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
  const handlers = new Map<string, (e: object) => void>();
  const typed: string[] = [], events: string[] = [], result = vi.fn();
  const order: string[] = [], pressed = new Set<number>();
  const buttons: number[] = [], keys: number[] = [], held = new Set<number>();
  const empty = () => {};
  let hidden = false, changed = empty, resized = empty;
  const pace = vi.fn();
  const node = {
    closest: (selector: string) => selector === '.pc' || (selector === '[inert]' && hidden) ? {} : null,
    style: {}, clientWidth: 1920, clientHeight: 1080, getBoundingClientRect: () => ({ left: 0, top: 0, width: 1920, height: 1080 }), setPointerCapture: empty, focus: empty, blur: empty, setAttribute: empty, remove: empty, replaceChildren: empty,
    attachShadow: () => ({ append: empty }), getContext: () => new Proxy({}, { get: () => empty }),
    addEventListener: (name: string, f: (e: object) => void) => handlers.set(name, f),
  };
  const win = new EventTarget();
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', { createElement: () => node, addEventListener: empty });
  vi.stubGlobal('CSSStyleSheet', class { replaceSync = empty; });
  vi.stubGlobal('Image', class { style = {}; });
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resized = callback; }
    observe = empty; unobserve = empty;
  });
  vi.stubGlobal('MutationObserver', class {
    constructor(readonly callback: () => void) {}
    observe() { changed = this.callback; }
    disconnect() { changed = empty; }
  });
  vi.stubGlobal('devicePixelRatio', 1.5);
  const first: [number, number, number, number, number, number, number, 0 | 1 | 2][] = [[0, 0, 1920, 1080, 1, 1920, 1080, 1]];
  vi.stubGlobal('requestAnimationFrame', (f: (now: number) => void) => { if (first.length) f(0); });
  const screens = new LiveScreens({
    join: async () => true, type: async (_pc, text) => { typed.push(text); order.push(`text ${text}`); return type(); }, paste, copied,
    native: {
      open: () => ({ id: 1, main: new Uint8Array(), listen: new Uint8Array() }),
      attach: (_, wake) => { wake(); }, take: () => first.shift() ?? null, cursor: () => null, pointer: (_, x, y) => { events.push('move'); order.push(`to ${x},${y}`); }, pace, close: empty,
      key: (_, k, down) => { events.push(`${down ? '+' : '-'}${k}`); order.push(`${down ? 'down' : 'up'} ${NAMES.get(k)}`); if (down) { keys.push(k); held.add(k); } else held.delete(k); },
      button: (_, b, down) => {
        events.push(`${down ? 'down' : 'up'}${b}`); order.push(`${down ? 'press' : 'release'} ${b}`);
        if (down) { buttons.push(b); pressed.add(b); } else pressed.delete(b);
        if (buttons.length > 40) throw new Error('Wheel event loop at ' + buttons.join(','));
      },
    },
  });
  const view = screens.attach(node as unknown as HTMLElement, 'pc', 123, empty, result);
  view.control(true);
  await Promise.resolve(); await Promise.resolve();
  const send = (name: string, e: object) => handlers.get(name)!({ preventDefault: empty, stopPropagation: empty, ...e });
  const up = (button = 0) => { win.dispatchEvent(Object.assign(new Event('mouseup'), { button })); };
  const hide = (yes: boolean) => { hidden = yes; changed(); };
  const shrink = () => { node.clientWidth = 320; node.clientHeight = 180; resized(); };
  return { send, events, result, buttons, keys, held, typed, view, win, order, pressed, up, hide, shrink, pace };
}

test('Throttle offscreen frames and restore rates on return', async () => {
  const { pace, hide, shrink, view } = await screen();
  expect(pace).toHaveBeenLastCalledWith(1, 0);
  hide(true);
  expect(pace).toHaveBeenLastCalledWith(1, 1000);
  hide(false);
  expect(pace).toHaveBeenLastCalledWith(1, 0);
  shrink();
  expect(pace).toHaveBeenLastCalledWith(1, 30);
  hide(true);
  expect(pace).toHaveBeenLastCalledWith(1, 1000);
  hide(false);
  expect(pace).toHaveBeenLastCalledWith(1, 30);
  view.detach();
  pace.mockClear();
  hide(true);
  expect(pace).not.toHaveBeenCalled();
});

test('Return from a 50-pixel wheel event during takeover', async () => {
  const { buttons, send } = await screen();
  send('wheel', { deltaMode: 0, deltaY: 50 });
  expect(buttons).toEqual([4]);
});

test.each(['KeyC', 'KeyX', 'Insert'])('Track guest copies with Ctrl+%s only', async code => {
  const copied = vi.fn();
  const { send } = await screen(undefined, copied);
  send('keydown', { code, ctrlKey: false });
  send('keydown', { code, ctrlKey: true });
  expect(copied).toHaveBeenCalledExactlyOnceWith('pc');
});

test('Prevent stale paste after clipboard errors', async () => {
  const gate = new ClipboardGate({
    state: () => ({ computers: [{ id: 'pc', state: 'on', control: 'you' }] } as State),
    focused: () => true, read: () => 'new content', write() {}, type: async () => true,
    send: async () => ({ ok: false, why: 'no-link' }),
  });
  const { keys, send } = await screen(() => gate.paste('pc'));
  send('keydown', { code: 'ControlLeft', ctrlKey: true });
  send('keydown', { code: 'KeyV', ctrlKey: true });
  await vi.advanceTimersByTimeAsync(SETTLE + 1);
  expect(keys).toEqual([KEYS.ControlLeft]);
});

test('Release disconnected frames after one minute', async () => {
  const { win, view } = await screen();
  view.detach();
  vi.advanceTimersByTime(61_000);
  expect(getEventListeners(win, 'mouseup')).toHaveLength(0);
});

test('Drop late paste keys after focus loss', async () => {
  const paste = Promise.withResolvers<boolean>();
  const { send, held, keys } = await screen(() => paste.promise);
  send('keydown', { code: 'ControlLeft', ctrlKey: true });
  send('keydown', { code: 'KeyV', ctrlKey: true });
  send('keydown', { code: 'KeyN' });
  await Promise.resolve();
  send('blur', {});
  expect(held.size).toBe(0);
  send('keydown', { code: 'KeyA' });
  send('keyup', { code: 'KeyA' });
  paste.resolve(true);
  await new Promise(ok => setImmediate(ok));
  expect([...held]).toEqual([]);
  expect(keys).toEqual([KEYS.ControlLeft, KEYS.KeyA]);
});

test('Preserve Shift+Insert order for empty or non-text clipboards', async () => {
  const gate = new ClipboardGate({
    state: () => ({ computers: [{ id: 'pc', state: 'on', control: 'you' }] } as State),
    focused: () => true, read: () => '', write() {}, type: async () => true,
    send: async () => { throw new Error('Unexpected text input'); },
  });
  const { send, held, keys } = await screen(() => gate.paste('pc'));
  send('keydown', { code: 'ShiftLeft', shiftKey: true });
  send('keydown', { code: 'Insert', shiftKey: true });
  send('keyup', { code: 'Insert' });
  send('keyup', { code: 'ShiftLeft' });
  await new Promise(ok => setImmediate(ok));
  expect([...held]).toEqual([]);
  expect(keys).toEqual([KEYS.ShiftLeft, KEYS.Insert]);
});

test('Send committed IME text once and suppress composition keys', async () => {
  const { send, typed, keys } = await screen();
  send('keydown', { code: 'KeyN', keyCode: 229 });
  send('input', { isComposing: true, inputType: 'insertCompositionText', data: 'ni' });
  send('compositionend', { data: ime.first });
  await new Promise(ok => setImmediate(ok));
  expect(keys).toEqual([]);
  expect(typed).toEqual([ime.first]);
});

test.each(['reject', 'disconnect', 'timeout'])('Warn once and suppress late paste after %s', async (why) => {
  vi.useFakeTimers();
  const pending = Promise.withResolvers<boolean>();
  const { send, keys, result } = await screen(vi.fn(async () => true).mockImplementationOnce(() => pending.promise));
  send('keydown', { code: 'ControlLeft', ctrlKey: true });
  send('keydown', { code: 'KeyV', ctrlKey: true });
  send('keyup', { code: 'KeyV' });
  send('keyup', { code: 'ControlLeft' });
  send('keydown', { code: 'KeyA' });
  await vi.advanceTimersByTimeAsync(0);
  if (why === 'reject') pending.resolve(false);
  else if (why === 'disconnect') pending.reject(new Error('gone'));
  else {
    await vi.advanceTimersByTimeAsync(9999);
    expect(result).not.toHaveBeenCalled();
    expect(keys).toEqual([KEYS.ControlLeft]);
  }
  await vi.advanceTimersByTimeAsync(1);
  expect(result).toHaveBeenCalledExactlyOnceWith(false);
  pending.resolve(true);
  await vi.advanceTimersByTimeAsync(12_000);
  expect(result).toHaveBeenCalledTimes(1);
  expect(keys).toEqual([KEYS.ControlLeft, KEYS.KeyA]);
  send('keydown', { code: 'KeyV', ctrlKey: true });
  await vi.advanceTimersByTimeAsync(1);
  expect(result).toHaveBeenLastCalledWith(true);
});

test('Preserve pointer and key order after paste', async () => {
  vi.useFakeTimers();
  const paste = Promise.withResolvers<boolean>();
  const { send, up, events } = await screen(() => paste.promise);
  send('keydown', { code: 'ControlLeft', ctrlKey: true });
  send('keydown', { code: 'KeyV', ctrlKey: true });
  send('keyup', { code: 'KeyV' });
  send('keyup', { code: 'ControlLeft' });
  await vi.advanceTimersByTimeAsync(90);
  send('mousedown', { button: 0 }); up();
  send('wheel', { deltaMode: 0, deltaY: 100 });
  send('keydown', { code: 'KeyA' });
  await vi.advanceTimersByTimeAsync(350);
  expect(events).toEqual([`+${KEYS.ControlLeft}`]);
  paste.resolve(true);
  await vi.advanceTimersByTimeAsync(500);
  expect(events).toEqual([`+${KEYS.ControlLeft}`, `+${KEYS.KeyV}`, `-${KEYS.KeyV}`, `-${KEYS.ControlLeft}`, 'move', 'down0', 'move', 'up0', 'move', 'down4', 'up4', `+${KEYS.KeyA}`]);
  send('mousedown', { button: 0 }); up();
  expect(events.slice(-3)).toEqual(['move', 'down0', 'up0']);
});

test.each([90, 650])('Release Ctrl after timeout with a click at %i ms', async ms => {
  vi.useFakeTimers();
  const paste = Promise.withResolvers<boolean>();
  const { send, up, result, events } = await screen(() => paste.promise);
  send('keydown', { code: 'ControlRight', ctrlKey: true });
  send('keydown', { code: 'KeyV', ctrlKey: true });
  await vi.advanceTimersByTimeAsync(ms);
  if (ms > 500) expect(result).not.toHaveBeenCalled();
  send('keyup', { code: 'ControlRight' });
  send('mousedown', { button: 0 }); up();
  send('keydown', { code: 'KeyA' });
  if (ms < 500) {
    await vi.advanceTimersByTimeAsync(499 - ms);
    expect(result).not.toHaveBeenCalled();
  }
  await vi.advanceTimersByTimeAsync(1);
  expect(result).toHaveBeenCalledExactlyOnceWith(false);
  await vi.advanceTimersByTimeAsync(2 * APART);
  expect(events).toEqual([`+${KEYS.ControlRight}`, `-${KEYS.ControlRight}`, 'move', 'down0', 'move', 'up0', 'move', `+${KEYS.KeyA}`]);
  paste.resolve(true);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(result).toHaveBeenCalledExactlyOnceWith(false);
  expect(events).toHaveLength(8);
});

test.each([
  ['ControlLeft', 'KeyV'], ['ControlRight', 'KeyV'], ['ShiftLeft', 'Insert'], ['ShiftRight', 'Insert'],
] as const)('Keep held %s for %s, copy and click after paste cancellation', async (modifier, key) => {
  vi.useFakeTimers();
  const first = Promise.withResolvers<boolean>();
  const paste = vi.fn(async () => true).mockReturnValueOnce(first.promise);
  const { send, up, events, held, result } = await screen(paste);
  const flags = modifier.startsWith('Shift') ? { shiftKey: true } : { ctrlKey: true };
  const tap = (code: string) => { send('keydown', { code, ...flags }); send('keyup', { code }); };
  send('keydown', { code: modifier, ...flags });
  tap(key);
  await vi.advanceTimersByTimeAsync(600);
  send('mousedown', { button: 0 }); up();
  await vi.advanceTimersByTimeAsync(1);
  expect(result).toHaveBeenCalledExactlyOnceWith(false);
  await vi.advanceTimersByTimeAsync(APART);
  const k = KEYS[modifier];
  expect(events).toEqual([`+${k}`, `-${k}`, 'move', 'down0', `+${k}`, 'move', 'up0', 'move']);
  expect(held).toEqual(new Set([k]));
  first.resolve(true);
  tap(key); tap('KeyC');
  send('mousedown', { button: 0 }); up();
  send('keyup', { code: modifier });
  await vi.advanceTimersByTimeAsync(500);
  expect(result.mock.calls).toEqual([[false], [true]]);
  expect(events.slice(8)).toEqual([`+${KEYS[key]}`, `-${KEYS[key]}`, `+${KEYS.KeyC}`, `-${KEYS.KeyC}`, 'move', 'down0', 'move', 'up0', 'move', `-${k}`]);
  expect(held.size).toBe(0);
});

test('Time out IME before wheel input without repeating text', async () => {
  vi.useFakeTimers();
  const typing = Promise.withResolvers<boolean>();
  const { send, events, typed, result } = await screen(undefined, undefined, () => typing.promise);
  send('compositionend', { data: ime.confirm });
  send('wheel', { deltaMode: 0, deltaY: -100 });
  send('keydown', { code: 'Enter' });
  await vi.advanceTimersByTimeAsync(499);
  expect(events).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  await vi.advanceTimersByTimeAsync(2 * APART);
  expect(events).toEqual(['down3', 'up3', `+${KEYS.Enter}`]);
  typing.resolve(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(typed).toEqual([ime.confirm]);
  expect(result).not.toHaveBeenCalled();
});

test('Discard queued clicks and warnings on handback', async () => {
  vi.useFakeTimers();
  const paste = Promise.withResolvers<boolean>();
  const { send, up, events, view, result } = await screen(() => paste.promise);
  send('keydown', { code: 'KeyV', ctrlKey: true });
  await vi.advanceTimersByTimeAsync(100);
  send('mousedown', { button: 0 }); up();
  view.control(false);
  paste.resolve(false);
  await vi.advanceTimersByTimeAsync(12_000);
  expect(events).toEqual([]);
  expect(result).not.toHaveBeenCalled();
});

test('Release queued Ctrl and report missed paste after IME timeout', async () => {
  vi.useFakeTimers();
  const typing = Promise.withResolvers<boolean>(), paste = vi.fn(async () => true);
  const { send, up, events, result } = await screen(paste, undefined, () => typing.promise);
  send('compositionend', { data: ime.confirm });
  send('keydown', { code: 'ControlLeft', ctrlKey: true });
  send('keydown', { code: 'KeyV', ctrlKey: true });
  send('mousedown', { button: 0 }); up();
  await vi.advanceTimersByTimeAsync(550);
  send('keydown', { code: 'KeyV', ctrlKey: true, repeat: true });
  typing.resolve(true);
  await vi.advanceTimersByTimeAsync(50);
  expect(events).toEqual([`+${KEYS.ControlLeft}`, `-${KEYS.ControlLeft}`, 'move', 'down0', `+${KEYS.ControlLeft}`, 'move', 'up0', 'move']);
  expect(paste).not.toHaveBeenCalled();
  expect(result).toHaveBeenCalledExactlyOnceWith(false);
});

test('Reject more than a million characters without retry', async () => {
  vi.useFakeTimers();
  const write = vi.fn(async () => ({ ok: true as const, set: true as const }));
  let text = 'x'.repeat(1_000_001);
  const gate = new ClipboardGate({
    state: () => ({ computers: [{ id: 'pc', state: 'on', control: 'you' }] } as State),
    focused: () => true, read: () => text, write() {}, type: async () => {}, send: write,
  });
  const { send, keys, result } = await screen(() => gate.paste('pc'));
  send('keydown', { code: 'KeyV', ctrlKey: true });
  await vi.advanceTimersByTimeAsync(0);
  expect(result).toHaveBeenCalledExactlyOnceWith('paste-too-long');
  expect(keys).toEqual([]);
  expect(write).not.toHaveBeenCalled();
  text = text.slice(1);
  send('keydown', { code: 'KeyV', ctrlKey: true });
  await vi.advanceTimersByTimeAsync(0);
  expect(keys).toEqual([KEYS.KeyV]);
  expect(result).toHaveBeenLastCalledWith(true);
});

type Screen = Awaited<ReturnType<typeof screen>>;
const ctrlV = ({ send }: Screen) => {
  send('keydown', { code: 'ControlLeft', ctrlKey: true }); send('keydown', { code: 'KeyV', ctrlKey: true });
  send('keyup', { code: 'KeyV' }); send('keyup', { code: 'ControlLeft' });
};
const click = ({ send, up }: Screen, x = 99, y = 49) => { send('mousedown', { button: 0, offsetX: x, offsetY: y }); up(); };
const APART = 40;
const NEXT = {
  enter: { does: (s: Screen) => { s.send('keydown', { code: 'Enter' }); s.send('keyup', { code: 'Enter' }); }, apart: 0, gives: ['down Enter', 'up Enter'] },
  composition: { does: (s: Screen) => { s.send('compositionend', { data: ime.end }); }, apart: APART, gives: [`text ${ime.end}`] },
  click: { does: (s: Screen) => { click(s); }, apart: APART, gives: ['to 100,50', 'press 0', 'to 100,50', 'release 0', 'to 100,50'] },
};
const PASTED = ['down ControlLeft', 'down KeyV', 'up KeyV'], LET_GO = ['up ControlLeft'];

test.each(Object.entries(NEXT))('Delay %s after pasting new text', async (_, { does, apart, gives }) => {
  const s = await screen(async () => 'new');
  ctrlV(s); does(s);
  await vi.advanceTimersByTimeAsync(TAKEN - 1);
  expect(s.order).toEqual(PASTED);
  await vi.advanceTimersByTimeAsync(1);
  if (apart) {
    expect(s.order).toEqual([...PASTED, ...LET_GO]);
    await vi.advanceTimersByTimeAsync(apart - 1);
    expect(s.order).toEqual([...PASTED, ...LET_GO]);
    await vi.advanceTimersByTimeAsync(1);
  }
  expect(s.order).toEqual([...PASTED, ...LET_GO, ...gives]);
  expect([...s.held, ...s.pressed]).toEqual([]);
});

test('Repeat paste without delay for unchanged text', async () => {
  const s = await screen(async () => true);
  s.send('keydown', { code: 'ControlLeft', ctrlKey: true });
  for (let i = 0; i < 5; i++) s.send('keydown', { code: 'KeyV', ctrlKey: true });
  NEXT.enter.does(s);
  await vi.advanceTimersByTimeAsync(0);
  expect(s.order).toEqual(['down ControlLeft', ...Array<string>(5).fill('down KeyV'), 'down Enter', 'up Enter']);
});

test.each([['before V', false], ['after V', true]] as const)('Release held inputs on interruption during %s', async (_, sent) => {
  for (const leave of [(s: Screen) => { s.view.control(false); }, (s: Screen) => { s.send('blur', {}); }, (s: Screen) => { s.view.detach(); }]) {
    const paste = Promise.withResolvers<'new'>();
    const s = await screen(() => paste.promise);
    s.send('keydown', { code: 'ControlLeft', ctrlKey: true }); s.send('keydown', { code: 'KeyV', ctrlKey: true });
    for (const next of Object.values(NEXT)) next.does(s);
    s.send('mousedown', { button: 2, offsetX: 1, offsetY: 1 });
    if (sent) { paste.resolve('new'); await vi.advanceTimersByTimeAsync(TAKEN / 2); }
    leave(s);
    paste.resolve('new');
    s.up(2);
    await vi.advanceTimersByTimeAsync(TAKEN * 4);
    expect(s.order).toEqual(sent ? [...PASTED, 'up ControlLeft'] : ['down ControlLeft', 'up ControlLeft']);
    expect([...s.held, ...s.pressed]).toEqual([]);
    vi.useRealTimers();
  }
});

test('Send unqueued clicks immediately', async () => {
  const s = await screen();
  s.send('mousedown', { button: 0, offsetX: 99, offsetY: 49 });
  expect(s.order).toEqual(['to 100,50', 'press 0']);
  s.up();
  expect(s.order).toEqual(['to 100,50', 'press 0', 'release 0']);
});

test('Preserve mouse release queued during paste', async () => {
  const s = await screen(async () => 'new');
  s.send('mousedown', { button: 0, offsetX: 99, offsetY: 49 });
  ctrlV(s); s.up();
  await vi.advanceTimersByTimeAsync(TAKEN - 1);
  expect([...s.pressed]).toEqual([0]);
  await vi.advanceTimersByTimeAsync(1 + APART);
  expect([...s.pressed]).toEqual([]);
});

test('Replay queued drags and restore the current pointer', async () => {
  const s = await screen(async () => 'new');
  ctrlV(s);
  await vi.advanceTimersByTimeAsync(0);
  s.send('mousedown', { button: 0, offsetX: 9, offsetY: 9 });
  s.send('pointermove', { offsetX: 199, offsetY: 9 });
  s.up();
  s.send('pointermove', { offsetX: 299, offsetY: 299 });
  expect(s.order).toEqual([...PASTED, 'to 200,10', 'to 300,300']);
  await vi.advanceTimersByTimeAsync(TAKEN + APART);
  expect(s.order.slice(5)).toEqual([...LET_GO, 'to 10,10', 'press 0', 'to 200,10', 'release 0', 'to 300,300']);
});

const wheel = ({ send }: Screen, times = 1) => { for (let i = 0; i < times; i++) send('wheel', { deltaMode: 0, deltaY: 100 }); };
const TURN = ['press 4', 'release 4'];

test('Delay the first wheel event by 40 ms after releasing Ctrl', async () => {
  const s = await screen(async () => 'new');
  ctrlV(s); wheel(s, 3);
  await vi.advanceTimersByTimeAsync(TAKEN + APART - 1);
  expect(s.order).toEqual([...PASTED, ...LET_GO]);
  await vi.advanceTimersByTimeAsync(1);
  expect(s.order).toEqual([...PASTED, ...LET_GO, ...TURN, ...TURN, ...TURN]);
});

test('Delay letters by 40 ms after a queued click', async () => {
  const s = await screen(async () => 'new');
  ctrlV(s); click(s); s.send('keydown', { code: 'KeyA' }); s.send('keyup', { code: 'KeyA' });
  await vi.advanceTimersByTimeAsync(TAKEN + APART * 2 - 1);
  expect(s.order).toEqual([...PASTED, ...LET_GO, ...NEXT.click.gives]);
  await vi.advanceTimersByTimeAsync(1);
  expect(s.order).toEqual([...PASTED, ...LET_GO, ...NEXT.click.gives, 'down KeyA', 'up KeyA']);
});

test('Ignore repeated Ctrl events when switching devices', async () => {
  const s = await screen(async () => 'new');
  s.send('keydown', { code: 'ControlLeft', ctrlKey: true }); s.send('keydown', { code: 'KeyV', ctrlKey: true }); s.send('keyup', { code: 'KeyV', ctrlKey: true });
  for (let i = 0; i < 20; i++) { s.send('keydown', { code: 'ControlLeft', ctrlKey: true, repeat: true }); wheel(s); }
  await vi.advanceTimersByTimeAsync(TAKEN + APART - 1);
  expect(s.buttons).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(s.buttons).toHaveLength(20);
});

test('Send input immediately when the queue is empty', async () => {
  const s = await screen(async () => 'new');
  const all = () => {
    s.order.length = 0;
    NEXT.enter.does(s); wheel(s, 2); click(s); NEXT.enter.does(s);
    expect(s.order).toEqual([...NEXT.enter.gives, ...TURN, ...TURN, 'to 100,50', 'press 0', 'release 0', ...NEXT.enter.gives]);
  };
  all();
  ctrlV(s); wheel(s);
  await vi.advanceTimersByTimeAsync(TAKEN + APART);
  all();
  s.send('compositionend', { data: ime.end });
  await vi.advanceTimersByTimeAsync(0);
  expect(s.typed).toEqual([ime.end]);
});

test('Release all input on interruption between devices', async () => {
  for (const leave of [(s: Screen) => { s.view.control(false); }, (s: Screen) => { s.send('blur', {}); }, (s: Screen) => { s.view.detach(); }]) {
    const s = await screen(async () => 'new');
    s.send('mousedown', { button: 2, offsetX: 99, offsetY: 49 });
    s.send('keydown', { code: 'ShiftLeft', shiftKey: true });
    ctrlV(s); wheel(s); s.send('keydown', { code: 'KeyA' });
    await vi.advanceTimersByTimeAsync(TAKEN + APART / 2);
    const sent = ['to 100,50', 'press 2', 'down ShiftLeft', ...PASTED, ...LET_GO];
    expect(s.order).toEqual(sent);
    leave(s);
    await vi.advanceTimersByTimeAsync(TAKEN * 4);
    expect(s.order).toEqual([...sent, 'up ShiftLeft', 'release 2']);
    expect([...s.held, ...s.pressed]).toEqual([]);
    vi.useRealTimers();
  }
});
test('Release the mouse immediately on blur', async () => {
  const s = await screen();
  s.send('mousedown', { button: 0, offsetX: 99, offsetY: 49 });
  expect([...s.pressed]).toEqual([0]);
  s.send('blur', {});
  expect([...s.pressed]).toEqual([]);
});
test('Allow for measured clipboard propagation delays', () => { expect(TAKEN).toBeGreaterThanOrEqual(200); });

import { ime } from './zh/input.ts';
import { expect, test, vi } from 'vitest';
import type { Computer, State } from '../../src/contract/index.ts';
import { ClipboardGate, SETTLE } from '../../src/shell/clipboard.ts';

function gate(control: Computer['control'], focused = true, state: Computer['state'] = 'on') {
  const sent: string[] = [];
  const box = { windows: 'private text' };
  const pcs = [{ id: 'pc-1', state, control }, { id: 'pc-2', state: 'on', control: 'ai' }] as Computer[];
  const read = vi.fn(() => box.windows);
  const g = new ClipboardGate({ type: (c, t) => { sent.push(`${c} type ${t}`); return Promise.resolve(); }, state: () => ({ computers: pcs }) as State, focused: () => focused, read, write: (t) => { box.windows = t; }, send: async (c, t) => { sent.push(`${c} ${t}`); return { ok: true }; } });
  return { g, sent, box, read };
}
test('Sync both ways during foreground takeover', async () => {
  const { g, sent, box } = gate('you');
  expect(await g.paste('pc-1')).toBe('new');
  expect(sent).toEqual(['pc-1 private text']);
  expect(g.fromComputer({ computer: 'pc-1', text: 'guest text' })).toBe(true);
  expect(box.windows).toBe('guest text');
});
test('Apply clipboard rules to IME input', async () => {
  const { g, sent } = gate('you');
  expect(await g.type('pc-1', ime.greeting)).toBe(true);
  expect(sent).toEqual([`pc-1 type ${ime.greeting}`]);
  expect(await g.type('pc-2', ime.greeting)).toBe(false);
  expect(await gate('ai').g.type('pc-1', ime.greeting)).toBe(false);
  expect(await gate('you', false).g.type('pc-1', ime.greeting)).toBe(false);
});
test('Block clipboard access outside the active foreground computer', async () => {
  for (const [x, id] of [[gate('ai'), 'pc-1'], [gate('paused'), 'pc-1'], [gate('you', false), 'pc-1'], [gate('you', true, 'off'), 'pc-1'], [gate('you'), 'pc-2'], [gate('you'), 'pc-9']] as const) {
    expect(await x.g.paste(id)).toBe(false);
    expect(x.g.fromComputer({ computer: id, text: 'overwrite' })).toBe(false);
    expect(x.sent).toEqual([]);
    expect(x.read).not.toHaveBeenCalled();
    expect(x.box.windows).toBe('private text');
  }
});
test('Reject empty and oversized text', () => { const { g } = gate('you'); expect(g.fromComputer({ computer: 'pc-1', text: '' })).toBe(false); expect(g.fromComputer({ computer: 'pc-1', text: 'x'.repeat(1_000_001) })).toBe(false); });

test('Preserve guest formatting and ignore line ending changes', async () => {
  const { g, box, sent } = gate('you');
  g.fromComputer({ computer: 'pc-1', text: '12\n34' });
  box.windows = '12\r\n34';
  expect(await g.paste('pc-1')).toBe(true);
  expect(sent).toHaveLength(0);
  box.windows = 'new\r\ncontent';
  expect(await g.paste('pc-1')).toBe('new');
  box.windows = 'new\ncontent';
  expect(await g.paste('pc-1')).toBe(true);
  expect(sent).toEqual(['pc-1 new\r\ncontent']);
});

test('Preserve copied guest images until focus changes', async () => {
  const { g, box, sent, read } = gate('you');
  g.copied('pc-1');
  expect(await g.paste('pc-1')).toBe(true);
  expect(read).not.toHaveBeenCalled();
  expect(sent).toHaveLength(0);
  g.blur();
  box.windows = 'new text';
  expect(await g.paste('pc-1')).toBe('new');
  expect(sent).toEqual(['pc-1 new text']);
});

test('Drop reads on blur and retry failed writes', async () => {
  let focused = true;
  const send = vi.fn(async () => ({ ok: true } as const));
  const g = new ClipboardGate({
    state: () => ({ computers: [{ id: 'pc', state: 'on', control: 'you' }] } as State), focused: () => focused,
    read: async () => 'new content', write() {}, type: async () => {}, send,
  });
  const first = g.paste('pc');
  focused = false;
  expect(await first).toBe(false);
  expect(send).not.toHaveBeenCalled();
  focused = true;
  send.mockRejectedValueOnce(new Error('delivery failed'));
  await expect(g.paste('pc')).rejects.toThrow('delivery failed');
  expect(await g.paste('pc')).toBe('new');
  expect(send).toHaveBeenCalledTimes(2);
});

test('Wait for guest clipboard changes before pasting new text', async () => {
  vi.useFakeTimers();
  try {
    const { g, sent } = gate('you');
    let pressed = 0;
    const first = g.paste('pc-1').then((yes) => { if (yes === 'new') pressed++; });
    await vi.advanceTimersByTimeAsync(SETTLE - 1);
    expect(sent).toHaveLength(1);
    expect(pressed).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    await first;
    expect(pressed).toBe(1);
    expect(await g.paste('pc-1')).toBe(true);
    g.copied('pc-1');
    expect(await g.paste('pc-1')).toBe(true);
    expect(sent).toHaveLength(1);
  } finally { vi.useRealTimers(); }
});
test.each(['handback', 'second takeover', 'focus change'])('Skip paste on %s while waiting', async (what) => {
  vi.useFakeTimers();
  try {
    let focused = true;
    const pc = { id: 'pc', state: 'on', control: 'you' } as Computer;
    const g = new ClipboardGate({ state: () => ({ computers: [pc] }) as State, focused: () => focused, read: () => 'new content', write() {}, type: async () => {}, send: async () => ({ ok: true }) });
    const pasted = g.paste('pc');
    await vi.advanceTimersByTimeAsync(SETTLE / 2);
    if (what === 'focus change') focused = false;
    else { pc.control = 'ai'; g.sync(); if (what === 'second takeover') { pc.control = 'you'; g.copied('pc'); } }
    await vi.advanceTimersByTimeAsync(SETTLE);
    expect(await pasted).toBe(false);
  } finally { vi.useRealTimers(); }
});

test('Paste on acknowledgment and avoid duplicate writes', async () => {
  vi.useFakeTimers();
  try {
    const send = vi.fn(async () => ({ ok: true as const, set: true as const }));
    const g = new ClipboardGate({
      state: () => ({ computers: [{ id: 'pc', state: 'on', control: 'you' }] } as State),
      focused: () => true, read: () => 'new text', write() {}, type: async () => {}, send,
    });
    let finished = false;
    const result = g.paste('pc').then(ok => { finished = ok === 'new'; });
    await vi.advanceTimersByTimeAsync(0);
    expect(finished).toBe(true);
    await result;
    expect(await g.paste('pc')).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

test('Wait for legacy spreadsheet clipboard ownership after switching back', async () => {
  vi.useFakeTimers();
  try {
    const { g } = gate('you');
    const first = g.paste('pc-1');
    await vi.advanceTimersByTimeAsync(20);
    g.blur();
    let pressed = false;
    const again = g.paste('pc-1').then(ok => { pressed = ok === 'new'; });
    await vi.advanceTimersByTimeAsync(SETTLE - 21);
    expect(pressed).toBe(false);
    await vi.advanceTimersByTimeAsync(21);
    await Promise.all([first, again]);
    expect(pressed).toBe(true);
  } finally { vi.useRealTimers(); }
});

import { beforeEach, expect, test, vi } from 'vitest';
import type { Fail, State } from '../../src/contract/index.ts';
import { explain } from '../../src/text/index.ts';
import { en } from '../../src/text/en.ts';

let why: Fail = 'no-memory';
beforeEach(() => { vi.resetModules(); vi.stubGlobal('window', { deskmuster: { call: () => Promise.resolve({ ok: false, why }) } }); vi.stubGlobal('matchMedia', () => ({ matches: true })); vi.stubGlobal('localStorage', { getItem: () => null }); });
async function told(name: 'start' | 'createComputers', states: string[]): Promise<string> {
  const { backend, call, view } = await import('../../src/ui/model.ts');
  backend.set({ state: { talk: [], computers: states.map((state, k) => ({ id: `pc-${k}`, state })) } as unknown as State });
  await (name === 'start' ? call('start', { computer: 'pc-0' }) : call('createComputers', { name: 'Office', flag: 'teal', count: 1, spec: { cores: 2, memory: 3, disk: 40, apps: [] }, image: null }));
  return explain(en, view.get().fail!);
}
test.each([
  ['start with another running computer', 'start', ['off', 'on'], 'Not enough memory to start this computer. Shut down another computer or close some Windows apps, then try again.'],
  ['start the only computer', 'start', ['off'], 'Not enough memory to start this computer. Close some Windows apps and try again.'],
  ['start with all others off', 'start', ['failed', 'off'], 'Not enough memory to start this computer. Close some Windows apps and try again.'],
  ['create with another running computer', 'createComputers', ['on'], 'Not enough memory. Shut down a computer, close some Windows apps or choose lower specs, then try again.'],
  ['create with all others off', 'createComputers', ['off'], 'Not enough memory. Close some Windows apps or choose lower specs, then try again.'],
] as const)('%s', async (_, name, states, words) => { why = 'no-memory'; expect(await told(name, [...states])).toBe(words); });
test('Distinguish unknown memory from insufficient memory', async () => { why = 'no-measure'; expect(await told('start', ['off'])).toBe('Couldn’t check how much memory is free, so nothing was started. Try again in a bit.'); });
test('Avoid suggesting shutdown when every computer is off', () => {
  expect([en.create.noMemory(2, true), en.create.noMemory(2, false)].map((x) => x.toLowerCase().includes('shut down a computer'))).toEqual([true, false]);
  expect([en.computers.noRoomHow(2, true), en.computers.noRoomHow(2, false)].map((x) => x.toLowerCase().includes('shut down a computer'))).toEqual([true, false]);
});

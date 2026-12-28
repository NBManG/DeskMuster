import { beforeEach, expect, test, vi } from 'vitest';
import type { Fail, State } from '../../../src/contract/index.ts';
import { explain } from '../../../src/text/index.ts';
import { zh } from '../../../src/text/zh.ts';

let why: Fail = 'no-memory';
beforeEach(() => { vi.resetModules(); vi.stubGlobal('window', { deskmuster: { call: () => Promise.resolve({ ok: false, why }) } }); vi.stubGlobal('matchMedia', () => ({ matches: true })); vi.stubGlobal('localStorage', { getItem: () => null }); });
async function told(name: 'start' | 'createComputers', states: string[]): Promise<string> {
  const { backend, call, view } = await import('../../../src/ui/model.ts');
  backend.set({ state: { talk: [], computers: states.map((state, k) => ({ id: `pc-${k}`, state })) } as unknown as State });
  await (name === 'start' ? call('start', { computer: 'pc-0' }) : call('createComputers', { name: '办公', flag: 'teal', count: 1, spec: { cores: 2, memory: 3, disk: 40, apps: [] }, image: null }));
  return explain(zh, view.get().fail!);
}
test.each([
  ['start with another running computer', 'start', ['off', 'on'], '内存不够，这台现在开不了。先关掉一台开着的，或者关掉 Windows 上的一些程序，再试一次。'],
  ['start the only computer', 'start', ['off'], '内存不够，这台现在开不了。关掉 Windows 上的一些程序，再试一次。'],
  ['start with all others off', 'start', ['failed', 'off'], '内存不够，这台现在开不了。关掉 Windows 上的一些程序，再试一次。'],
  ['create with another running computer', 'createComputers', ['on'], '内存不够，现在开不了。先关掉一台开着的，或者关掉 Windows 上的一些程序，或者选小一点的配置，再试一次。'],
  ['create with all others off', 'createComputers', ['off'], '内存不够，现在开不了。关掉 Windows 上的一些程序，或者选小一点的配置，再试一次。'],
] as const)('%s', async (_, name, states, words) => { why = 'no-memory'; expect(await told(name, [...states])).toBe(words); });
test('Distinguish unknown memory from insufficient memory', async () => { why = 'no-measure'; expect(await told('start', ['off'])).toBe('现在问不到还剩多少内存，所以先没有开。过一会儿再试一次。'); });
test('Avoid suggesting shutdown when every computer is off', () => {
  expect([zh.create.noMemory(2, true), zh.create.noMemory(2, false)].map((x) => x.includes('先关掉一台'))).toEqual([true, false]);
  expect([zh.computers.noRoomHow(2, true), zh.computers.noRoomHow(2, false)].map((x) => x.includes('先关掉一台'))).toEqual([true, false]);
});

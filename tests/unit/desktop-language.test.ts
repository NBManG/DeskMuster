import { execFileSync } from 'node:child_process';
import { expect, test, vi } from 'vitest';
import { fakeParts } from '../../src/backend/fake/index.ts';
import { Rig } from '../fake/start.ts';

test('Choose the desktop language when creating a computer, independently of later UI changes', async () => {
  const rig = await Rig.make();
  try {
    await rig.crash();
    const { machines } = fakeParts(rig.w.url);
    const create = vi.spyOn(machines, 'create');
    rig.more.machines = machines;
    rig.open();
    await rig.until(() => rig.b.state.memory.total > 0);
    for (const language of ['en', 'zh'] as const) {
      await rig.b.call('setSettings', { language });
      const result = await rig.b.call('createComputers', {
        name: 'Office', flag: 'teal', count: 1, spec: { cores: 2, memory: 3, disk: 40, apps: [] }, image: null,
      });
      expect(result.ok).toBe(true);
      await rig.until(() => rig.b.state.computers.every(c => c.state === 'on'));
    }
    expect(create.mock.calls.map(([want]) => want.language)).toEqual(['en', 'zh']);
  } finally { await rig.end(); }
});

test('Initialize the English desktop once and preserve user changes on reboot', () => {
  execFileSync('python3', ['-IB', 'image/tests/english_desktop.py']);
});

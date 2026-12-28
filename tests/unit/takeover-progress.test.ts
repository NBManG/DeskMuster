import { afterEach, expect, test } from 'vitest';
import { Rig } from '../fake/start.ts';

let rig: Rig;
afterEach(async () => { await rig.end(); });
const pc = () => rig.b.state.computers[0];
const pauses = () => rig.w.log.filter((l) => l.startsWith('pause')).length;
async function busy(): Promise<void> {
  rig = await Rig.make(1, { supervise: false });
  await rig.add('Long draft', 'Long draft');
  await rig.until(() => (rig.task('Long draft')?.steps.length ?? 0) > 3);
}

test('Coalesce takeover clicks and explain long waits', async () => {
  await busy();
  rig.w.settle = 700;
  const all = [1, 2, 3].map(() => rig.b.call('takeOver', { computer: 'pc-1' }));
  expect(pc()?.turning).toEqual({ to: 'you', waits: null });
  expect(pc()?.control).toBe('ai');
  await rig.until(() => pc()?.turning?.waits === 'acting');
  expect(pc()?.control).toBe('ai');
  expect(await Promise.all(all)).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
  expect(pc()).toMatchObject({ control: 'you', turning: null });
  expect(pauses()).toBe(1);
  const back = rig.b.call('handBack', { computer: 'pc-1' });
  expect(pc()?.turning?.to).toBe('ai');
  await back;
  expect(pc()).toMatchObject({ control: 'ai', turning: null });
});

test('Clear pending state after takeover fails', async () => {
  await busy();
  rig.w.settle = 300;
  const asked = rig.b.call('takeOver', { computer: 'pc-1' });
  rig.w.breakMachine('pc-1', 'failed');
  expect((await asked).ok).toBe(false);
  expect(pc()?.turning ?? null).toBeNull();
  expect(pc()?.control).toBe('ai');
});

test('Allow takeover before file transfer and dispatch after handback', async () => {
  rig = await Rig.make(1, { supervise: false });
  const { hands } = rig, everywhere = hands.everywhere.bind(hands);
  let open = () => {}, reached = false;
  const shut = new Promise<void>((ok) => { open = ok; });
  hands.everywhere = async (a) => { reached = true; await shut; return everywhere(a); };
  await rig.add('Draft A, save as “Alpha.docx”', 'Draft A');
  await rig.until(() => reached);
  expect(await rig.b.call('takeOver', { computer: 'pc-1' })).toEqual({ ok: true });
  expect(pc()?.control).toBe('you');
  open();
  await new Promise((ok) => setTimeout(ok, 150));
  expect(rig.w.log.some((l) => l.startsWith('start'))).toBe(false);
  await rig.b.call('handBack', { computer: 'pc-1' });
  await rig.until(rig.is('Draft A', 'done'));
  expect(rig.w.log.filter((l) => l.startsWith('start')).length).toBe(1);
});

test('Clear stale takeover progress on restart', async () => {
  await busy();
  rig.w.settle = 2000;
  void rig.b.call('takeOver', { computer: 'pc-1' }).catch(() => {});
  expect(pc()?.turning?.to).toBe('you');
  await rig.crash();
  rig.open();
  expect(pc()?.turning).toBeUndefined();
});

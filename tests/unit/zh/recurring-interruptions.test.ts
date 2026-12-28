import { afterEach, expect, test, vi } from 'vitest';
import { Boss, untilTold } from '../../../src/backend/boss/boss.ts';
import { Rig } from '../../fake/start.ts';
let rig: Rig;
afterEach(async () => { vi.restoreAllMocks(); await rig?.end(); });
const delay = (ms = 400) => new Promise(ok => setTimeout(ok, ms));
const text = () => rig.w.page?.text;
const job = () => { const t = rig.task('刷'); if (!t) throw new Error('Task not found'); return t; };
async function make(pace = 20, speed = 60, count = 1) { rig = await Rig.make(count, { pace }, 'zh'); rig.w.speed = speed; }
async function start(t = '一直：刷得久') { await rig.tell(t); await rig.until(() => !!text() && rig.is('刷', 'working')()); }

test.each(['停', '不刷了'])('Stop selected work on %s without waiting for the captain', async (words) => {
  await make(20, 45);
  await start();
  const plan = vi.spyOn(Boss.prototype, 'plan').mockRejectedValue(new Error('no response'));
  await rig.tell(words, { task: job().id });
  await rig.until(() => rig.w.log.some((l) => l.startsWith('stop ')), 400);
  await rig.until(rig.is('刷', 'done'));
  expect(plan).not.toHaveBeenCalled();
});

test('Delegate ambiguous stop requests to the captain', async () => {
  await make(20, 45, 2);
  await start();
  await rig.tell('做没完没了的');
  await rig.until(() => !!rig.task('没完没了的'));
  const plan = vi.spyOn(Boss.prototype, 'plan');
  await rig.tell('停');
  await rig.until(() => plan.mock.calls.length > 0);
});

test.each([['够了，先别弄了，帮我看看几点', true], ['别停，再快一点', false]])('Handle possible stop requests missed by the captain for %s', async (words, stops) => {
  await make(20, 45);
  await start();
  vi.spyOn(Boss.prototype, 'plan').mockRejectedValue(new Error('no response'));
  await rig.tell(words, { task: job().id });
  if (stops) {
    await rig.until(rig.is('刷', 'done'));
    expect(rig.b.state.talk.map((m) => m.text).join()).toContain('听着是要停，先让“刷得久”停下');
  } else { await delay(250); expect(job().state).toBe('working'); }
});

test('Recognize instructions to wait for the user to stop a task', () => {
  for (const x of ['用户说停', '用户说停为止', '一直做到用户说停为止', '做到你说停']) expect(untilTold(x), x).toBe(true);
  for (const x of ['刷满 20 次', '用户说停，或者刷满 20 次', '页面有变化']) expect(untilTold(x), x).toBe(false);
});

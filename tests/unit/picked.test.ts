import { expect, test } from 'vitest';
import type { Reply } from '../../src/contract/index.ts';
import { Picked } from '../../src/shell/picked.ts';

const no: Reply = { ok: false, why: 'no-link' };
function slow() {
  const asked: { path: string; answer: (r: Reply) => void }[] = [];
  return { asked, picked: new Picked((_id, path) => new Promise((answer) => { asked.push({ path, answer }); })) };
}
const now = async (doing: Promise<unknown>) => Promise.race([doing, new Promise((ok) => setTimeout(ok, 20, 'pending'))]);

test('Assign IDs immediately and wait for registration', async () => {
  const { asked, picked } = slow(), ids = ['/a.docx', '/b.xlsx'].map((p) => picked.add(p));
  expect(new Set(ids).size).toBe(2);
  expect(asked.map((a) => a.path)).toEqual(['/a.docx', '/b.xlsx']);
  const ready = picked.ready(ids);
  asked[0]!.answer({ ok: true });
  expect(await now(ready)).toBe('pending');
  asked[1]!.answer({ ok: true });
  expect(await ready).toBe(true);
});
test('Retry registration on each send and block on failure', async () => {
  const { asked, picked } = slow(), id = picked.add('/a.docx');
  asked[0]!.answer(no);
  const first = picked.ready([id]);
  await now(first);
  asked[1]!.answer(no);
  expect(await first).toBe(false);
  const second = picked.ready([id]);
  await now(second);
  asked[2]!.answer({ ok: true });
  expect(await second).toBe(true);
  expect(await picked.ready([id])).toBe(true);
  expect(asked).toHaveLength(3);
});

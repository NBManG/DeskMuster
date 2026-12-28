// Check the first spreadsheet paste after each reboot. DM_AI selects rounds that start with IME input.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Reply } from '../../src/contract/index.ts';
import { request, type Typed } from './typing.ts';
import { BAR, CALC, chord, copied, copy, data, end, exe, heard, hold, home, hostCopy, inside, keys, one, open, out, pc, press, rest, right, run, say, shot, state, until, words } from './window.ts';
import { sample } from './words-zh.ts';

const LOOP = Number(process.env.DM_LOOP ?? 5), AI = (process.env.DM_AI ?? '2,4').split(',').map(Number), MANY = Number(process.env.DM_WORDS ?? 24);
let bad = 0, typed = 0;
const result = (ok: boolean, name: string, got: string, want: string) => { if (!ok) bad++; say(`${ok ? 'PASS' : 'FAIL'} ${name}: ${ok ? `“${got}”` : `expected “${want}”, got “${got}”`}`); };

const resources = join(dirname(exe), 'resources'), rows = join(out, 'typed.jsonl');
spawn(exe, [join(import.meta.dirname, 'boot-backend.mjs')], { detached: true, windowsHide: true, stdio: 'ignore', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DESKMUSTER_DATA: data, DESKMUSTER_BACKEND: 'real',
  DESKMUSTER_QEMU: join(resources, 'qemu'), DESKMUSTER_NET: join(resources, 'net'), DM_BACKEND: join(resources, 'app.asar', 'dist', 'backend', 'main.mjs'), DM_TYPED: rows } }).unref();
for (let k = 0; k < 300 && !existsSync(join(data, 'backend.json')); k++) await rest(100);
if (!existsSync(join(data, 'backend.json'))) { say('Backend failed to start'); process.exit(1); }

await open({});
await one(1_200_000);

const call = (name: string) => pc(1).then((c) => run<Reply>(`return await deskmuster.call('${name}',{computer:'${c?.id}'})`));
const to = async (n: number) => { await home(); for (let k = 0; k < n; k++) await right(); };
const cell = async (n: number) => { await to(0); await copied(15_000); await to(n); return (await copied(15_000)).trim() || ' (No messages)'; };

async function again(): Promise<void> {
  await call('shutDown');
  await until('Closed', async () => (await pc(1))?.state === 'off');
  const from = Date.now();
  let asked = 0;
  for (;;) {
    const reply = await call('start'); asked++;
    await rest(300);
    if ((await pc(1))?.state !== 'off') break;
    if (Date.now() - from > 120_000) throw new Error(`Startup timed out after two minutes: ${JSON.stringify(reply)}`);
    await rest(2000);
  }
  if (asked > 1) say(`Start requests rejected ${asked - 1} times, waited ${((Date.now() - from) / 1000).toFixed(1)} s`);
  const went = Date.now();
  await until('Started', async () => (await pc(1))?.state === 'on', 1_200_000);
  if (Date.now() - went > 60_000) say(`Startup took ${((Date.now() - went) / 1000).toFixed(0)} s, including test memory checks`);
  await rest(2500);
}
async function byAI(k: number): Promise<void> {
  const want = sample(MANY), name = `Typing${k}`;
  await run(`return await deskmuster.call('tell',${JSON.stringify({ text: request(want, name), to: null, task: null, files: [] })})`);
  const task = async () => (await state()).tasks.find((t) => t.files.some((f) => f.name === `${name}.docx`) || t.title.includes(name));
  await until('AI finished', async () => { const t = await task(); if (t?.state === 'asking') throw new Error(`AI asked a question: ${JSON.stringify(t.question)}`); return t?.state === 'done'; }, 240_000);
  await shot(`ai${k}`);
  const row = (existsSync(rows) ? readFileSync(rows, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Typed) : []).find((r) => r.want === want);
  typed++;
  result(row?.got === want, `${k} AI type ${new Set(want).size} unique characters`, row?.got ?? ' (did not type)', want);
}

for (let k = 1; k <= LOOP; k++) {
  if (k > 1) await again();
  if (AI.includes(k)) await byAI(k);
  await hold(1); await inside(CALC, BAR); await rest(7000);
  await inside(.5, .5); await rest(300); await to(0); await keys('1\n'); await to(3); await words('Original text'); await keys('\n'); await to(3); await copy();
  const pasted = `Round ${100 + k} sentence`;
  await hostCopy(pasted);
  await inside(.5, .5); await rest(400); await to(5);
  await chord('KeyV', 'v', 86); await rest(600);
  await shot(`paste${k}`);
  const got = await cell(5);
  result(got === pasted, `${k} first paste${AI.includes(k) ? ', AI after typing' : ''}`, got, pasted);
  const mine = sample(20);
  await to(7); for (let n = 0; n < mine.length; n += 5) await words(mine.slice(n, n + 5));
  await keys('\n'); await shot(`ime${k}`);
  const back = await cell(7);
  result(back === mine, `${k} IME input 20 characters`, back, mine);
  await press('Hand back to AI'); await until('Hand back', async () => (await pc(1))?.control === 'ai');
}
say(`${LOOP} reboots, including ${typed} with initial typing by AI, FAIL ${bad} mismatches, guest sent ${heard.length} updates`);
end('Finished', bad ? 1 : 0);

import { afterEach, expect, test } from 'vitest';
import { absent, refuses, toldOf } from '../../src/backend/real/refusal.ts';
import { Rig } from '../fake/start.ts';

let rig: Rig | undefined;
afterEach(async () => { await rig?.end(); rig = undefined; });
const NOTE = 'The step you declined was skipped', TOLD = 'You declined the payment, so I did not pay the $47 balance';
const r = () => rig as Rig;
const task = () => { const t = r().task('Pay water bill'); if (!t) throw new Error('Task not found'); return t; };
const steps = () => task().steps.map((s) => [s.text, s.state, s.note]);
const last = () => r().b.state.talk.filter((m) => m.from === 'boss').at(-1)?.text;
const answer = (text: string) => r().tell(text, { task: task().id });
const asked = () => r().until(r().is('Pay water bill', 'asking'));
const done = () => r().until(r().is('Pay water bill', 'done'));
async function begin(text = 'Pay water bill') { rig = await Rig.make(1, { supervise: false }); await rig.tell(text); await asked(); }

test('Mark declined payments immediately in chat and steps', async () => {
  await begin();
  r().w.speed = 0;
  expect(await answer('Don’t allow')).toMatchObject({ ok: true });
  expect(steps()).toEqual([['Start local service', 'done', null], ['Check the water bill', 'done', null], ['Confirm payment', 'todo', NOTE]]);
  expect(task()).toMatchObject({ state: 'working', line: NOTE });
  r().w.speed = 15;
  await done();
  expect(steps()).toEqual([['Start local service', 'done', null], ['Check the water bill', 'done', null], ['Confirm payment', 'todo', NOTE]]);
  expect(last()).toBe(`“${task().title}” ended. ${TOLD}.`);
  expect(task().result?.summary).toBe(TOLD + '.');
});

test('Clear refusals after approval of the same action', async () => {
  await begin('Pay water bill, Ask again');
  await answer('Don’t allow');
  await r().until(() => task().state === 'asking' && task().steps.at(-1)?.state === 'asking');
  expect(steps()[2]).toEqual(['Confirm payment', 'todo', NOTE]);
  await answer('Allow');
  await done();
  expect(task().steps.map((s) => [s.state, s.note])).toEqual(Array.from({ length: 5 }, () => ['done', null]));
  expect(last()).toBe(`“${task().title}” is done.`);
});

test.each(['note added', 'manual handback'])('Recognize a changed decision after %s', async (how) => {
  await begin('Pay water bill, Ask again');
  r().w.speed = 60;
  await answer('Don’t allow');
  expect(steps()[2]?.[2]).toBe(NOTE);
  if (how === 'note added') await r().tell(`Update ${task().title}: Pay after all`);
  else { const computer = task().computer ?? ''; expect(await r().b.call('takeOver', { computer })).toMatchObject({ ok: true }); expect(await r().b.call('handBack', { computer })).toMatchObject({ ok: true }); }
  await r().until(() => task().steps[2]?.note !== NOTE);
  expect(task().steps.some((s) => s.note === NOTE)).toBe(false);
  await asked();
  await answer('Allow');
  await done();
  expect(last()).toContain('done');
  expect(task().steps.every((s) => s.state === 'done')).toBe(true);
});

test('Report a completed sheet separately from declined payment', async () => {
  await begin('Pay water bill, Make a spreadsheet');
  await answer('Don’t allow');
  await done();
  expect(last()).toBe(`“${task().title}” ended. ${TOLD}. Files saved by the AI include Water.xlsx.`);
  expect(task().steps.map((s) => s.state)).toEqual(['done', 'done', 'todo', 'done']);
});

test('Report other skipped work in chat', async () => {
  await begin('Pay water bill, Missing list');
  await answer('Don’t allow');
  await done();
  expect(steps().slice(2, 4)).toEqual([['Confirm payment', 'todo', NOTE], ['Create an expense list', 'todo', null]]);
  expect(last()).toBe(`“${task().title}” ended. You declined the payment, so I left your files alone. I didn’t complete “Create an expense list” and “Send to management”.`);
});

test('Preserve declined payments through review', async () => {
  rig = await Rig.make(1, { supervise: true });
  await rig.tell('Handle: Pay water bill, Missing list');
  await asked();
  await answer('Don’t allow');
  await done();
  expect(steps().slice(2, 4)).toEqual([['Confirm payment', 'todo', NOTE], ['Create an expense list', 'todo', null]]);
  expect(last()).toContain('I’ve checked it');
  expect(last()).toContain('You declined the payment, so I left your files alone. I didn’t complete “Create an expense list” and “Send to management”.');
});

test('Leave future steps blank after refusal', async () => {
  await begin('Pay water bill, Capture receipt');
  await answer('Don’t allow');
  await done();
  expect(steps().slice(2)).toEqual([['Confirm payment', 'todo', NOTE], ['Save screenshot', 'todo', null], ['Send to management', 'todo', null]]);
});

test('Keep unstarted steps unchecked after late replies', async () => {
  await begin('Pay water bill, Capture receipt');
  const send = r().hands.answer.bind(r().hands);
  r().hands.answer = async (...a) => { await send(...a); await new Promise((ok) => setTimeout(ok, 300)); };
  await answer('Don’t allow');
  await done();
  expect(steps().slice(2)).toEqual([['Confirm payment', 'todo', NOTE], ['Save screenshot', 'todo', null], ['Send to management', 'todo', null]]);
  expect(last()).toBe(`“${task().title}” ended. ${TOLD}. I didn’t complete “Save screenshot” and “Send to management”.`);
});

test.each([['Ask again', 'Allow'], ['Ask to delete', 'Keep the old bill']])('Clear waiting state after late %s reply %s', async (kind, text) => {
  await begin(`Pay water bill, ${kind}`);
  if (kind === 'Ask again') { await answer('Don’t allow'); await r().until(() => task().state === 'asking' && task().steps.at(-1)?.state === 'asking'); }
  const send = r().hands.answer.bind(r().hands);
  r().hands.answer = async (...a) => { await send(...a); await new Promise((ok) => setTimeout(ok, 300)); };
  await answer(text);
  await done();
  expect(task().steps.map((s) => s.text)).not.toContain('Needs your input');
  expect(task().steps.every((s) => s.state === 'done' && s.note === null)).toBe(true);
});

test('Identify the declined task in grouped results', async () => {
  rig = await Rig.make(1, { supervise: false });
  await rig.tell('Separate tasks: Check the weather; Pay water bill; Check announcements');
  await rig.until(rig.is('Pay water bill', 'asking'));
  await answer('Don’t allow');
  await rig.until(() => r().b.state.tasks.every((t) => t.state === 'done'), 6000);
  expect(last()).toBe(`All 3 tasks ended. “${task().title}” skipped the steps you declined.`);
});

test('Distinguish revised instructions from refusals', async () => {
  await begin('Pay water bill, Omit payment');
  await answer('Hold off on payment and change it to three boxes');
  await done();
  expect(last()).toContain('done');
  expect(task().steps.every((s) => s.state === 'done')).toBe(true);
});

test.each(['computer still running', 'computer shut down'])('Remember refusals after restart with %s', async (how) => {
  await begin();
  r().w.speed = 0;
  await answer('Don’t allow');
  await r().crash();
  if (how === 'computer shut down') r().w.breakMachine('pc-1', 'off');
  r().open();
  r().w.speed = 15;
  await r().until(() => task().steps.some((s) => s.text === 'Confirm payment' && s.note === NOTE));
  if (how === 'computer shut down') {
    await asked();
    expect(steps()[2]?.[1]).toBe('asking');
    await answer('Don’t allow');
  }
  await done();
  expect(last()).toBe(`“${task().title}” ended. ${TOLD}.`);
  expect(steps()[2]).toEqual(['Confirm payment', 'todo', NOTE]);
});

test('Mark declined English approvals on cards and steps', async () => {
  rig = await Rig.make(1, { supervise: false });
  await rig.b.call('setSettings', { language: 'en' });
  await rig.tell('Pay water bill, Omit payment');
  await asked();
  expect(task().question?.options).toEqual(['Allow', 'Don’t allow']);
  await answer('Don’t allow');
  await done();
  expect(last()).toContain('ended. The step you declined was skipped.');
  expect(task().result?.omitted).toBe('The step you declined was skipped.');
  expect(steps().at(-1)).toEqual(['Confirm payment', 'todo', 'The step you declined was skipped']);
});

test('Distinguish English refusals, choices and filenames', () => {
  expect(refuses('No, thanks!', 'Can I pay $47 to Jo?')).toBe(true);
  expect(refuses('Don’t allow', 'Click OK?')).toBe(true);
  expect(refuses('Cancel', 'May I press “Cancel”?')).toBe(true);
  expect(refuses('No', 'Should I click OK or Cancel?')).toBe(false);
  expect(refuses('No, send it to Bob.', 'Send it?')).toBe(false);
  const said = 'I filled in the address. You said no, so I didn’t pay. I couldn’t create receipt.pdf.';
  expect(toldOf(said)).toBe('You said no, so I didn’t pay.');
  expect(absent('Save as receipt.pdf and export to “table.csv”.', [], [], said)).toEqual(['table.csv']);
  expect(absent('Save it as “April fees.pdf”', [], [], '')).toEqual(['April fees.pdf']);
  expect(absent('Create table.csv', [], ['table.csv'], '')).toEqual([]);
});

test('List missing files separately on English cards', async () => {
  rig = await Rig.make(1, { supervise: false });
  await rig.b.call('setSettings', { language: 'en' });
  await rig.tell('Pay water bill, Omit payment.Save as receipt.pdf');
  await asked();
  await answer('Don’t allow');
  await done();
  expect(task().result?.also).toBe('I couldn’t find receipt.pdf.');
  expect(task().result?.omitted).toBe('The step you declined was skipped.');
  expect(last()).not.toContain('is done');
});

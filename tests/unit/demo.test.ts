import { mkdtempSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Calls, CallName, Scene, State, Task } from '../../src/contract/index.ts';
import { DemoBackend } from '../../src/backend/demo/demo.ts';
import { request } from '../../src/backend/demo/recipes-en.ts';
import { words } from '../../src/backend/real/words.ts';

const folder = () => mkdtempSync(join(tmpdir(), 'dm-unit-'));
const all: DemoBackend[] = [];
const make = (scene?: Scene, data = folder()) => { const b = new DemoBackend({ data, media: 'media/demo', scene, speed: 0 }); all.push(b); return b; };
beforeEach(() => { vi.stubEnv('DESKMUSTER_LANGUAGE', 'en'); });
afterEach(() => { vi.unstubAllEnvs(); for (const b of all.splice(0)) b.close('signal'); });

const find = (s: State, title: string): Task => { const t = s.tasks.find((x) => x.title === title); if (!t) throw new Error(`Missing ${title}`); return t; };
const later = (b: DemoBackend, secs: number) => b.call('demo', { advance: secs });
const does = <K extends CallName>(b: DemoBackend, name: K, args: Calls[K]) => expect(b.call(name, args)).toEqual({ ok: true });

test('Run three tasks in parallel after preparing the list', () => {
  const b = make('idle');
  does(b, 'tell', { text: request, to: null, task: null, files: [] });
  later(b, 1);
  expect(b.state.tasks.map((t) => [t.title, t.state])).toEqual([['Plan the visit', 'queued'], ['List supplies', 'queued'], ['Compare restaurants', 'queued'], ['Clean up the list', 'working']]);
  later(b, 25);
  expect(find(b.state, 'Clean up the list').state).toBe('done');
  expect(b.state.computers.every((c) => c.task)).toBe(true);
});

test('Complete the demo with every step populated', () => {
  const b = make('run');
  for (let k = 0; k < 400 && b.state.tasks.some((t) => t.state !== 'done'); k++) {
    later(b, 1);
    for (const t of b.state.tasks) if (t.state === 'asking') does(b, 'answer', { task: t.id, text: 'Leave it out' });
    for (const c of b.state.computers) expect(c.screen?.kind === 'still' && existsSync(join('media/demo', c.screen.picture))).toBe(true);
  }
  expect(b.state.tasks.every((t) => t.state === 'done')).toBe(true);
  expect(b.state.headline?.text).toBe('All 8 tasks are done.');
  for (const t of b.state.tasks) expect(existsSync(join('media/demo', t.result?.preview ?? 'missing'))).toBe(true);
});

test.each(['en', 'zh'] as const)('Use the release completion messages in the %s demo', language => {
  vi.stubEnv('DESKMUSTER_LANGUAGE', language);
  const voice = words(language);
  const b = make('six');
  expect(b.state.tasks.find(t => t.id === 'plan')?.line).toBe(voice.lines.saving);
  does(b, 'demo', { scene: 'done' });
  expect(b.state.headline?.text).toBe(voice.finishedAll(8));
  expect(b.state.tasks.every(t => t.result?.plain)).toBe(true);
  expect(b.state.tasks.every(t => t.rules.length === 0)).toBe(true);
});

test('Show the full supply plan without a captain review', () => {
  const b = make('idle');
  does(b, 'tell', { text: request, to: null, task: null, files: [] });
  later(b, 20);
  const buy = () => find(b.state, 'List supplies');
  expect(buy().steps).toHaveLength(5);
  expect(b.state.talk.at(-1)?.text).toBe('“Clean up the list” is done. Files saved by the AI include Guests.xlsx.');
  later(b, 25);
  expect(buy().steps).toHaveLength(5);
  expect(buy().steps[2]).toMatchObject({ state: 'done', text: 'Add two spares per item' });
  expect(b.state.tasks.find(t => t.state === 'done')?.result?.plain).toBe(true);
});

test('Respect computer assignments', () => {
  const b = make('run');
  does(b, 'assign', { task: 'welcome', computer: 'pc-3' });
  does(b, 'cancel', { task: 'plan' });
  later(b, 2);
  expect(find(b.state, 'Draft a speech').state).toBe('queued');
  expect(find(b.state, 'Book parking').computer).toBe('pc-1');
});

test('Release dependencies after cancellation', () => {
  const b = make('run');
  does(b, 'cancel', { task: 'plan' });
  expect(find(b.state, 'Plan seating').waitsFor).toBeNull();
});

test('Pause on takeover and resume on handback', () => {
  const b = make('run');
  does(b, 'takeOver', { computer: 'pc-1' });
  later(b, 60);
  expect(find(b.state, 'Plan the visit').steps[2]?.state).toBe('doing');
  does(b, 'handBack', { computer: 'pc-1' });
  later(b, 15);
  expect(find(b.state, 'Plan the visit').steps[2]?.state).toBe('done');
});

test('Enforce memory and computer limits', () => {
  const b = make('run');
  const spec = { cores: 2, memory: 4, disk: 40, apps: [] };
  const want = (count: number, memory = 4) => b.call('createComputers', { name: 'Office 4', flag: 'moss', count, spec: { ...spec, memory }, image: null });
  expect(want(3)).toEqual({ ok: false, why: 'no-memory' });
  expect(want(14, 2)).toEqual({ ok: false, why: 'too-many' });
  expect(want(2)).toEqual({ ok: true });
  expect(b.state.computers.map((c) => c.name).slice(3)).toEqual(['Office 4', 'Office 5']);
  expect(new Set(b.state.computers.map((c) => c.flag)).size).toBe(5);
});

test('Keep raw credentials out of state and storage', () => {
  const data = folder();
  const b = make('first', data);
  does(b, 'setKey', { provider: 'openrouter', key: 'sk-or-v1-test-SECRET-aaaaaaaaaaaa-demo' });
  expect(b.state.providers[0]).toMatchObject({ key: 'sk-or-v1-…demo', state: 'ok' });
  b.close('signal');
  for (const f of readdirSync(data)) expect(readFileSync(join(data, f), 'utf8')).not.toContain('SECRET');
});

test('Resume after crashes without losing progress', () => {
  const data = folder();
  const previous = make('run', data);
  find(previous.state, 'Plan the visit').rules = ['List the hosts'];
  previous.close('signal');
  const b = make(undefined, data);
  expect(find(b.state, 'Plan the visit')).toMatchObject({ state: 'working', redo: null, rules: [] });
  expect(find(b.state, 'Plan the visit').steps[2]?.state).toBe('doing');
  expect(b.state.computers.every((c) => c.state === 'on')).toBe(true);
});

test('Explain restarts on quit and preserve queued and completed tasks', () => {
  const data = folder();
  make('run', data).close('quit');
  const b = make(undefined, data);
  expect(find(b.state, 'Plan the visit')).toMatchObject({ state: 'queued', redo: 'restarted' });
  expect(find(b.state, 'Clean up the list').state).toBe('done');
  expect(find(b.state, 'Draft a speech').state).toBe('queued');
  later(b, 6);
  const plan = find(b.state, 'Plan the visit');
  expect(plan.state).toBe('working');
  expect(plan.steps[0]?.state).toBe('doing');
});

test('Ask before repeating external submissions', () => {
  const data = folder();
  const a = make('four', data);
  later(a, 13);
  expect(find(a.state, 'Book parking').steps[3]?.state).toBe('doing');
  a.close('quit');
  const b = make(undefined, data);
  expect(find(b.state, 'Book parking')).toMatchObject({ state: 'asking', question: { kind: 'again' } });
  later(b, 30);
  expect(find(b.state, 'Book parking').state).toBe('asking');
  does(b, 'retry', { task: 'park' });
  later(b, 2);
  expect(find(b.state, 'Book parking').state).toBe('working');
});

test('Pause on invalid credentials or network loss and resume on recovery', () => {
  const b = make('bad-key');
  later(b, 40);
  expect(find(b.state, 'Plan the visit').steps[2]?.state).toBe('doing');
  does(b, 'setKey', { provider: 'openrouter', key: 'sk-or-v1-test-SECRET-aaaaaaaaaaaa-demo' });
  expect(b.state.trouble).toBeNull();
  later(b, 15);
  expect(find(b.state, 'Plan the visit').steps[2]?.state).toBe('done');
});

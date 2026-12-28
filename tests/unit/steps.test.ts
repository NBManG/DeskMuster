import { expect, test } from 'vitest';
import type { Step } from '../../src/contract/index.ts';
import { onward } from '../../src/backend/real/steps.ts';

const list = (text: string): Step[] => text.split(' ').filter(Boolean).map((x) => ({ text: x.slice(1), state: x[0] === '+' ? 'done' : x[0] === '>' ? 'doing' : 'todo', note: null }));
const write = (steps: Step[]): string => steps.map((s) => (s.state === 'done' ? '+' : s.state === 'doing' ? '>' : '-') + s.text).join(' ');
const shown = (...plans: string[]): string[] => {
  let held: Step[] = [], now: Step[] = [];
  return plans.map((p) => { ({ held, now } = onward(held, now, list(p))); return write([...held, ...now]); });
};

test('Keep progress on unchanged plans', () => {
  expect(shown('>A -B', '+A >B', '+A +B')).toEqual(['>A -B', '+A >B', '+A +B']);
});
test('Append new plans after completed steps', () => {
  expect(shown('+A +B >C -D', '>E -F', '+E >F')).toEqual(['+A +B >C -D', '+A +B >E -F', '+A +B +E >F']);
});
test('Avoid repeating completed steps in revised plans', () => {
  expect(shown('+A >B', '-A >B', '+A +B >C')).toEqual(['+A >B', '+A >B', '+A +B >C']);
});
test('Handle consecutive revisions', () => {
  expect(shown('+A >B', '+C >D', '>E')).toEqual(['+A >B', '+A +C >D', '+A +C >E']);
});
test('Preserve completion marks when repeating a step', () => {
  expect(shown('+A +B >C', '>A -C')).toEqual(['+A +B >C', '+A +B >A -C']);
});
test('Track steps with identical names separately', () => {
  expect(shown('+Check +Write >Check', '+Check +Write +Check')).toEqual(['+Check +Write >Check', '+Check +Write +Check']);
});

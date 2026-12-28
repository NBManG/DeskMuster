import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { DemoBackend } from '../../src/backend/demo/demo.ts';
import { choices, request } from '../../src/backend/demo/recipes-en.ts';
import { FLAGS } from '../../src/backend/demo/recipes-zh.ts';

const media = 'media/demo';
function englishDemo() {
  const data = mkdtempSync(join(tmpdir(), 'dm-media-'));
  const demo = new DemoBackend({ data, media, scene: 'idle', speed: 0 });
  demo.call('setSettings', { language: 'en' });
  return {
    demo,
    close() {
      demo.close('signal');
      rmSync(data, { recursive: true, force: true });
    },
  };
}

test('every desktop has English screens and every sample has a preview', () => {
  for (const flag of [...FLAGS, 'own']) {
    for (const shot of ['idle', 'guests', 'calc', 'suppliers', 'seat', 'writer', 'writer-half', 'welcome', 'web', 'park', 'parked']) {
      const path = join(media, 'en/screens', flag, shot + '.webp');
      expect(existsSync(path), path).toBe(true);
    }
  }
  for (const name of ['names', 'plan', 'buy', 'food', 'park', 'welcome', 'seats', 'split']) {
    expect(existsSync(join(media, 'en/pages', name + '.webp')), name).toBe(true);
  }
});

test('switching languages updates existing screens, previews and the next sample request', () => {
  const { demo, close } = englishDemo();
  try {
    demo.call('demo', { scene: 'run' });
    const { computers, tasks, talk } = demo.state;
    const messages = structuredClone(talk);
    const screens = () => computers.map(c => c.screen?.kind === 'still' && c.screen.picture);
    const preview = () => tasks.find(t => t.id === 'names')?.result?.preview;
    expect(screens().every(path => path && path.startsWith('en/screens/'))).toBe(true);
    expect(preview()).toBe('en/pages/names.webp');
    demo.call('setSettings', { language: 'zh' });
    expect(screens().every(path => path && path.startsWith('screens/'))).toBe(true);
    expect(preview()).toBe('pages/names.webp');
    expect(demo.state.demo?.sample.text).not.toBe(request);
    demo.call('setSettings', { language: 'en' });
    expect(demo.state.demo?.sample.file.name).toBe('Guests.xlsx');
    expect(preview()).toBe('en/pages/names.webp');
    expect(demo.state.talk).toEqual(messages);
  } finally { close(); }
});

test.each(choices)('the restaurant comparison respects the answer "%s"', answer => {
  const { demo, close } = englishDemo();
  try {
    const sample = demo.state.demo!.sample;
    demo.call('tell', { text: sample.text, files: [sample.file], task: null, to: null });
    demo.call('demo', { advance: 5 });
    expect(demo.state.computers.some(c => c.screen?.kind === 'still' && c.screen.picture.endsWith('/guests.webp'))).toBe(true);
    demo.call('demo', { advance: 43 });
    const food = demo.state.tasks.find(t => t.state === 'asking')!;
    expect(food.question?.text).toContain('$500');
    demo.call('answer', { task: food.id, text: answer });
    demo.call('demo', { advance: 60 });
    expect(food.result?.answer).toContain('Book Riverside');
    expect(food.result?.answer).toContain('$500');
    expect(food.result?.answer?.includes('| Harvest Kitchen |')).toBe(answer === 'Keep it');
    expect(food.result?.screen).toMatch(/^en\/screens\/\w+\/web\.webp$/);
    expect(demo.state.tasks.map(t => t.result?.summary)).toContain('7 items, $2,552 in total');
  } finally { close(); }
});

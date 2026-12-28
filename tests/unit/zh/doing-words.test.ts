import { expect, test } from 'vitest';
import { textIn } from '../../../src/text/index.ts';

const { task } = textIn('zh');
test.each([
  ['点击', '正在点击'], ['点击、打字', '正在点击、打字'], ['按键', '正在按键'], ['快捷键', '正在按快捷键'], ['点击、快捷键', '正在点击、按快捷键'],
  ['点“New Game”', '正在点“New Game”'], ['打开网页 https://2048game.com/play/abc', '正在打开网页 2048game.com'], ['打开网页 2048game.com', '正在打开网页 2048game.com'],
  ['看屏幕', '正在看屏幕'], ['等一下', '正在等'], ['操作', '正在操作电脑'], ['some_new_tool', '正在操作电脑'], ['', '正在操作电脑'],
])('Render %s as %s', (what, said) => { expect(task.now(what)).toBe(said); });
test('Truncate long actions and use past tense when paused', () => {
  expect(task.now(`点“${'很'.repeat(60)}”`)).toHaveLength(34);
  expect(task.was('点击')).toBe('刚才在点击');
});

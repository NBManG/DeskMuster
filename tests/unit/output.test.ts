import { expect, test } from 'vitest';
import { fill } from '../../src/backend/boss/boss.ts';
import { excerpt, noFolder, replyLanguage, stepTitle, taskTitle } from '../../src/backend/output.ts';
import { sends } from '../boss/send.ts';

test('Keep the workshop title and the full request when dispatching a task', () => {
  const text = 'Make a spreadsheet of supplies for a workshop with 12 people. Include quantities and a column for unit prices.';
  const plan = fill({ ...sends[1]!.ask, text }, { tasks: [{ title: 'Workshop supplies' }] });
  expect(plan.tasks[0]).toMatchObject({ title: 'Workshop supplies', short: 'Workshop supplies', text });
});

test('Keep whole English words in task titles, step names and summaries', () => {
  expect(taskTitle('Prepare a supply list for the upcoming workshop')).toBe('Prepare a supply list for the upcoming');
  expect(taskTitle('X'.repeat(50))).toHaveLength(40);
  expect(stepTitle('Confirm the saved spreadsheet: Read the saved file back.')).toBe('Confirm the saved spreadsheet');
  expect(stepTitle('Meet at 09:30')).toBe('Meet at 09:30');
  expect(excerpt('The spreadsheet is ready for review', 22, '…')).toBe('The spreadsheet is…');
});

test('Keep spaces around the work folder and preserve complete filenames', () => {
  expect(noFolder('I saved it in /home/user/work and checked it.', 'the work folder')).toBe('I saved it in the work folder and checked it.');
  expect(noFolder('Open /home/user/work/Workshop supplies.xlsx', 'the work folder')).toBe('Open Workshop supplies.xlsx');
});

test.each([
  ['Saved in the work folder /home/user/work today.', 'Saved in the work folder today.'],
  ['The work folder: “/home/user/work” is empty.', 'The work folder is empty.'],
  ['Saved in /home/user/work (the work folder).', 'Saved in the work folder.'],
  ['Look in “/home/user/work/”: work folder.', 'Look in the work folder.'],
  ['In the work folder (`/home/user/work`), I found two files.', 'In the work folder, I found two files.'],
  ['In the work folder: /home/user/work/Workshop supplies.xlsx', 'In the work folder: Workshop supplies.xlsx'],
  ['My work folder (/home/user/work) is empty.', 'My work folder is empty.'],
  ['The work folder /home/user/work (work folder) is empty.', 'The work folder is empty.'],
  ['I checked the work folder and opened /home/user/work again.', 'I checked the work folder and opened the work folder again.'],
  ['Compare /home/user/work-old with /home/user/work.', 'Compare /home/user/work-old with the work folder.'],
])('Show the work folder once in %s', (text, expected) => {
  expect(noFolder(text, 'the work folder')).toBe(expected);
});

test('Keep the fallback language for short replies, names and data', () => {
  for (const text of ['ok', 'yes', 'word', 'Yes please.', 'iPhone 17 Pro Max Natural Titanium', 'red green blue', '12', '12:30', 'report.xlsx', 'https://example.org/a', '…']) {
    expect(replyLanguage(text, 'zh')).toBe('zh');
    expect(replyLanguage(text, 'en')).toBe('en');
  }
});

test.each(['How much does this cost?', 'Save the file', 'Please check again', 'I need help.'])('Recognize an English request: %s', text => {
  expect(replyLanguage(text, 'zh')).toBe('en');
});

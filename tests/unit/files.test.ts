import { mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { opens, safeName, saveCopy } from '../../src/backend/real/files.ts';

const dir = () => mkdtempSync(join(tmpdir(), 'dm-files-'));

test('Accept filenames', () => { for (const n of ['Roster.xlsx', 'Itinerary (English).docx', 'a b.pdf', 'console.txt', 'Contract v1.2.docx']) expect(safeName(n), n).toBe(true); });
test('Reject unsafe filenames', () => {
  for (const n of ['', '.', '..', '../a.docx', 'a/b.docx', 'a\\b.docx', 'C:\\a.txt', 'a:b.txt', 'a.docx:evil.exe', 'CON', 'con.txt', 'NUL.docx', 'COM1', 'lpt9.xlsx', 'com¹.txt', 'a.txt.', 'a.txt ', '.ssh', 'a\n.txt', 'a\u202Excod.exe', 'x'.repeat(201)]) expect(safeName(n), n).toBe(false);
});
test('Number duplicate files without overwriting', () => {
  const d = dir(), to = dir();
  writeFileSync(join(d, 'x'), 'new');
  writeFileSync(join(to, 'Roster.xlsx'), 'user copy');
  expect(saveCopy(join(d, 'x'), to, 'Roster.xlsx')).toBe('Roster (2).xlsx');
  expect(saveCopy(join(d, 'x'), to, 'Roster.xlsx')).toBe('Roster (3).xlsx');
  expect(readFileSync(join(to, 'Roster.xlsx'), 'utf8')).toBe('user copy');
});
test('Reject source and destination links', () => {
  const d = dir(), to = dir();
  writeFileSync(join(d, 'secret'), 'untouched');
  symlinkSync(join(d, 'secret'), join(d, 'link'));
  expect(() => saveCopy(join(d, 'link'), to, 'a.docx')).toThrow('not a plain file');
  mkdirSync(join(d, 'sub'));
  expect(() => saveCopy(join(d, 'sub'), to, 'a.docx')).toThrow('not a plain file');
  writeFileSync(join(d, 'x'), 'new');
  symlinkSync(join(d, 'secret'), join(to, 'a.docx'));
  expect(saveCopy(join(d, 'x'), to, 'a.docx')).toBe('a (2).docx');
  expect(readFileSync(join(d, 'secret'), 'utf8')).toBe('untouched');
  expect(() => saveCopy(join(d, 'x'), to, '../a.docx')).toThrow('unsafe name');
  expect(readdirSync(to).sort()).toEqual(['a (2).docx', 'a.docx']);
});
test('Avoid opening executables directly', () => { expect(opens('a.docx')).toBe(true); for (const n of ['a.exe', 'a.docx.lnk', 'a.html', 'a.js', 'a.docm', 'a']) expect(opens(n)).toBe(false); });

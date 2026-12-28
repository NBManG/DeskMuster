import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { allowed } from '../../scripts/sweep.mjs';

const LOCAL = 'C:\\Users\\some one\\AppData\\Local';
describe('Windows test process cleanup', () => {
  test('Reject installed paths, descendants and ancestors', () => {
    for (const folder of ['Programs\\DeskMuster', 'Programs\\DeskMuster\\', 'programs\\deskmuster\\resources\\qemu', 'Programs/DeskMuster', 'Programs\\Other\\..\\DeskMuster', 'Programs', '']) expect(() => allowed(`${LOCAL}\\${folder}`, LOCAL), folder).toThrow('Refusing cleanup');
    for (const folder of ['C:\\', 'C:\\Users']) expect(() => allowed(folder, LOCAL), folder).toThrow('Refusing cleanup');
  });
  test('Reject ambiguous directories and unknown install locations', () => {
    for (const folder of ['', 'app', '\\app', 'C:app', '..']) expect(() => allowed(folder, LOCAL), folder).toThrow('absolute directory path');
    expect(() => allowed('C:\\try', '')).toThrow('Refusing cleanup'); expect(() => allowed('C:\\try', 'Local')).toThrow('Refusing cleanup');
  });
  test('Accept test directories and similar prefixes', () => {
    expect(allowed(`${LOCAL}\\DeskMuster-Test\\ui`, LOCAL)).toBe(`${LOCAL}\\DeskMuster-Test\\ui`);
    expect(allowed(`${LOCAL}\\Programs\\DeskMusterTry\\`, LOCAL)).toBe(`${LOCAL}\\Programs\\DeskMusterTry`);
    expect(allowed(`${LOCAL}\\Temp\\dm-apart-1\\app`, LOCAL)).toBe(`${LOCAL}\\Temp\\dm-apart-1\\app`);
  });
  test('Prevent process tree termination by parent ID', () => {
    const wrong = (text: string) => {
      const code = text.split(/\r?\n/).filter((l) => !/^\s*(\/\/|\/?\*|#|;|rem )/i.test(l)).join('\n'), said: string[] = [];
      if (/taskkill[\s\S]{0,200}?['"\s]\/T\b/i.test(code)) said.push('taskkill /T');
      if (/ParentProcessId/i.test(code) && /Stop-Process|taskkill|\.kill\(|\.Terminate\(|SIGKILL/i.test(code)) said.push('parent PID');
      return said;
    };
    expect(wrong("execFileSync('taskkill', ['/PID', String(ui.pid), '/T', '/F'])")).toEqual(['taskkill /T']); expect(wrong('taskkill /F /T /PID 1')).toEqual(['taskkill /T']);
    expect(wrong('$a | Where-Object { $_.ParentProcessId -eq 1 } | ForEach-Object { Stop-Process -Id $_.ProcessId }')).toEqual(['parent PID']);
    expect(wrong("Get-CimInstance Win32_Process -Filter 'ParentProcessId=1'")).toEqual([]);
    const files = ['src', 'scripts', 'tests', 'guest', 'image', 'build'].flatMap((top) => readdirSync(top, { recursive: true, withFileTypes: true })).filter((f) => f.isFile() && /\.(ts|tsx|mts|mjs|cjs|js|ps1|psm1|sh|cmd|bat|py|nsh)$/.test(f.name)).map((f) => join(f.parentPath, f.name)).filter((f) => !f.endsWith('sweep.test.ts'));
    expect(files.length).toBeGreaterThan(100);
    expect(files.flatMap((f) => wrong(readFileSync(f, 'utf8')).map((w) => `${f}：${w}`))).toEqual([]);
  });
});

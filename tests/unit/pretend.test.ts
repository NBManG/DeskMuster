import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { afterEach, expect, test } from 'vitest';
import { WindowsSecrets } from '../../src/backend/secrets/windows.ts';
import { BORROW, pretend } from '../windows/pretend.ts';
import { request, type Typed } from '../windows/typing.ts';
import { sample } from '../windows/words.ts';

const { fetch } = globalThis, { spawn } = child;
afterEach(() => { globalThis.fetch = fetch; child.spawn = spawn; syncBuiltinESMExports(); });

test('Expose only borrowed test credentials and deny changes', async () => {
  let real = 0;
  child.spawn = (() => { real++; throw new Error('Unexpected PowerShell invocation'); }) as unknown as typeof spawn;
  pretend(() => {});
  expect(await WindowsSecrets.borrow(BORROW)).toMatch(/-test-good-demo$/);
  expect(await WindowsSecrets.borrow('DeskMuster-OpenRouter')).toBeNull();
  expect(await new WindowsSecrets().get('openrouter')).toBeNull();
  await expect(new WindowsSecrets().set('openrouter', 'x')).rejects.toThrow('write failed');
  await expect(new WindowsSecrets().remove('openrouter')).rejects.toThrow('remove failed');
  expect(real).toBe(0);
});
test('Restrict connections to localhost and the model endpoint', async () => {
  const went: string[] = [];
  globalThis.fetch = ((url: string) => { went.push(url); return Promise.resolve(new Response('ok')); }) as typeof fetch;
  pretend(() => {});
  await globalThis.fetch('http://127.0.0.1:9/x');
  await expect(globalThis.fetch('https://example.com/')).rejects.toThrow('Blocked connection');
  expect(await (await globalThis.fetch('https://openrouter.ai/api/v1/key')).json()).toEqual({ data: { limit_remaining: 100 } });
  expect(went).toEqual(['http://127.0.0.1:9/x']);
});
test('Compare recorded and expected text exactly', async () => {
  const rows: Typed[] = [], want = sample(24);
  pretend((row) => { rows.push(row); });
  const ask = (last: string) => globalThis.fetch('https://openrouter.ai/api/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'm', tools: [{ function: { name: 'terminal' } }], messages: [
    { role: 'user', content: `Task context:\n${request(want, 'Typing')}\n\nStep n1s2:\nCheck text: CHECK` }, { role: 'tool', content: JSON.stringify({ result: { output: `TYPED<<${last}>>` } }) }] }) });
  await ask(want); await ask(want.slice(1));
  expect(new Set(want).size).toBe(24);
  expect(rows).toEqual([{ want, got: want }, { want, got: want.slice(1) }]);
});

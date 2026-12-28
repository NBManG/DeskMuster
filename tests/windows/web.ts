import * as zh from './words-zh.ts';
// Paste and type in a browser, editor, terminal and spreadsheet. Use a disposable guest.
import { BAR, CALC, EDITOR, all, copied, copy, end, hold, home, hostCopy, inside, key, look, one, open, pc, press, rest, say, screen, send, shot, until, words } from './window.ts';

await open({});
await one();
const quick = async () => {
  const at = { code: 'ControlLeft', key: 'Control', windowsVirtualKeyCode: 17 };
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...at, modifiers: 2 }); await rest(40);
  await key('KeyV', 'v', 86, 2); await send('Input.dispatchKeyEvent', { type: 'keyUp', ...at, modifiers: 0 });
};
const bar = async () => { const r = await screen(); return (await send('Page.captureScreenshot', { format: 'png', clip: { x: r.x + r.w * .12, y: r.y + r.h * .05, width: r.w * .4, height: r.h * .05, scale: 1 } })).data as string; };
const toBar = async () => { await inside(.25, .075); await rest(400); await all(); };
let bad = 0; const parts = process.env.DM_PARTS ?? 'time,order,enter,type,apps';
const result = (ok: boolean, name: string, more: string) => { if (!ok) bad++; say(`${ok ? 'PASS' : 'FAIL'} ${name}: ${more}`); };

await hold(1); await inside(.1415, BAR); await rest(9000);
if (parts.includes('time')) for (let k = 1; k <= 5; k++) {
  await toBar(); await words(`Old text ${k}`); await all(); await copy(); await hostCopy(`Web page ${100 + k} sentence`); await toBar();
  const before = await bar(), t = Date.now(); await quick(); let took = 0;
  while (Date.now() - t < 6000) { if (await bar() !== before) { took = Date.now() - t; break; } await rest(20); }
  result(took > 0, `Paste latency ${k}`, took ? `${took} ms (including wait 300)` : 'Paste timed out after six seconds'); await rest(500);
}
if (parts.includes('order')) for (let k = 1; k <= 10; k++) {
  const want = `Web page ${200 + k} sentence`, gap = k % 2 ? 0 : 150;
  await toBar(); await words(`Old text ${k}`); await all(); await copy(); await hostCopy(want); await toBar();
  await quick(); await rest(gap); await send('Input.insertText', { text: zh.endMarker }); await rest(1800); await all();
  const seen = (await copied()).trim(); result(seen === want + zh.endMarker, `type immediately ${k}, delay ${gap}`, `“${seen}”`);
}
if (parts.includes('enter')) for (let k = 1; k <= 10; k++) {
  const want = `Round ${300 + k} page`, gap = k % 2 ? 30 : 200;
  await toBar(); await words('about:blank'); await hostCopy(`data:text/plain;charset=utf-8,${want}`); await toBar();
  await quick(); await rest(gap); await key('Enter', 'Enter', 13); await rest(2200);
  await inside(.3, .5); await rest(200); await all(); const seen = (await copied()).trim(); if (seen !== want) await shot(`enter${k}`);
  result(seen === want, `Enter immediately ${k}, delay ${gap}`, `“${seen}”`);
}
if (parts.includes('type')) {
  await toBar(); await hostCopy('data:text/html;charset=utf-8,<textarea autofocus rows=20 cols=60></textarea>'); await toBar(); await quick(); await rest(1500); await key('Enter', 'Enter', 13); await rest(2500);
  for (let k = 1; k <= 3; k++) {
    if (k === 3) { await inside(.1, .25); await key('NumLock', 'NumLock', 144); await rest(300); }
    const from = (k - 1) * 200 % Math.max(1, zh.COMMON.length - 200), want = [...zh.COMMON].slice(from, from + 200).join('');
    await inside(.1, .25); await rest(300); await all(); await key('Delete', 'Delete', 46); await rest(300);
    for (let n = 0; n < want.length; n += 5) { await send('Input.insertText', { text: want.slice(n, n + 5) }); await rest(120); }
    await rest(3000); await shot(`type${k}`); await all(); const seen = (await copied()).trim(), off = [...want].findIndex((c, n) => c !== seen[n]);
    result(seen === want, `IME input 200 characters ${k}${k === 3 ? ', NumLock toggled' : ''}`, seen === want ? 'matches' : `Round ${off + 1} first mismatch at, received ${seen.length} characters: ${seen.slice(Math.max(0, off - 3), off + 12)}`);
    if (k === 3) await key('NumLock', 'NumLock', 144);
  }
}

if (parts.includes('apps')) {
  const PLAIN: Record<string, string> = { ' ': 'Space', '-': 'Minus', '=': 'Equal', '[': 'BracketLeft', ']': 'BracketRight', '\\': 'Backslash', ';': 'Semicolon', "'": 'Quote', '`': 'Backquote', ',': 'Comma', '.': 'Period', '/': 'Slash' };
  const SHIFTED: Record<string, string> = { '!': 'Digit1', '@': 'Digit2', '#': 'Digit3', '$': 'Digit4', '%': 'Digit5', '^': 'Digit6', '&': 'Digit7', '*': 'Digit8', '(': 'Digit9', ')': 'Digit0', _: 'Minus', '+': 'Equal', '{': 'BracketLeft', '}': 'BracketRight', '|': 'Backslash', ':': 'Semicolon', '"': 'Quote', '~': 'Backquote', '<': 'Comma', '>': 'Period', '?': 'Slash' };
  const byHand = async (text: string) => {
    for (const c of text) {
      const shift = c in SHIFTED || /[A-Z]/.test(c), code = SHIFTED[c] ?? PLAIN[c] ?? (/\d/.test(c) ? `Digit${c}` : c === '\n' ? 'Enter' : c === '\t' ? 'Tab' : `Key${c.toUpperCase()}`);
      const down = { code: 'ShiftLeft', key: 'Shift', windowsVirtualKeyCode: 16 };
      if (shift) await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...down, modifiers: 8 });
      await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', code, key: c, modifiers: shift ? 8 : 0 }); await send('Input.dispatchKeyEvent', { type: 'keyUp', code, key: c, modifiers: shift ? 8 : 0 });
      if (shift) await send('Input.dispatchKeyEvent', { type: 'keyUp', ...down, modifiers: 0 });
    }
  };
  const ime = async (text: string) => { await send('Input.insertText', { text }); await rest(120); };
  const ASCII = "The quick brown Fox, 0123456789; `-=[]\\;',./ ~!@#$%^&*()_+{}|:\"<>?", CHINESE = zh.punctuation;
  await inside(EDITOR, BAR); await rest(4000);
  for (let k = 1; k <= 2; k++) {
    await all(); await key('Delete', 'Delete', 46); await rest(300);
    await byHand(`${k} ${ASCII}`); await byHand('\n'); await ime(CHINESE); await ime('🙂👍'); await byHand('\nend '); await ime(zh.endWord); await rest(1200); await shot(`editor${k}`); await all();
    const want = `${k} ${ASCII}\n${CHINESE}🙂👍\nend ${zh.endWord}`, seen = await copied(), off = [...want].findIndex((c, n) => c !== [...seen][n]);
    result(seen === want, `Editor ${k}`, seen === want ? 'matches' : `Round ${off + 1} first mismatch at: “${[...seen].slice(Math.max(0, off - 3), off + 16).join('')}”, expected “${[...want].slice(Math.max(0, off - 3), off + 16).join('')}”`);
  }
  await inside(.0984, BAR); await rest(12000);
  await ime(zh.subject); await byHand('\n'); await ime(zh.time); await byHand('11'); await ime(zh.month); await byHand('21'); await ime(zh.morning); await byHand('9'); await ime(zh.location); await byHand('\n'); await ime(zh.reminder); await rest(1200); await shot('writer'); await all();
  const letter = zh.letter, page = (await copied()).trimEnd();
  result(page === letter, 'Document', page === letter ? 'matches' : JSON.stringify(page));
  const LONG = zh.LONG;
  for (const [k, line] of LONG.entries()) {
    await all(); await key('Delete', 'Delete', 46); await rest(400); await send('Input.insertText', { text: line }); await rest(2500); await all();
    const seen = (await copied()).trimEnd(), off = [...line].findIndex((c, n) => c !== [...seen][n]);
    result(seen === line, `Long IME input ${k + 1}`, seen === line ? `${[...line].length} characters, ${new Set(line).size} unique characters, matches` : `Round ${off + 1} first mismatch at: ${JSON.stringify(seen)}`);
  }
  await inside(.1616, BAR); await rest(3000); await byHand('echo '); await ime(zh.terminal); await byHand('\n'); await rest(500);
  await hostCopy(zh.pasteCommand); await inside(.7, BAR); await rest(300);
  { const at = { code: 'ControlLeft', key: 'Control', windowsVirtualKeyCode: 17 }, sh = { code: 'ShiftLeft', key: 'Shift', windowsVirtualKeyCode: 16 };
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...at, modifiers: 2 }); await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...sh, modifiers: 10 }); await rest(30);
    await key('KeyV', 'V', 86, 10); await send('Input.dispatchKeyEvent', { type: 'keyUp', ...sh, modifiers: 2 }); await send('Input.dispatchKeyEvent', { type: 'keyUp', ...at, modifiers: 0 }); await key('Enter', 'Enter', 13); }
  await rest(1500); await look('terminal', 'Both terminal commands produced the expected Chinese text and the second printed 42');
  await inside(CALC, BAR); await rest(9000); await home(); await rest(300);
  const ROWS = zh.ROWS;
  for (const row of ROWS) { for (const [n, c] of row.entries()) { if (/^[\x20-\x7e]+$/.test(c)) await byHand(c); else await ime(c); await byHand(n < row.length - 1 ? '\t' : '\n'); await rest(80); } }
  await rest(800); await home(); await shot('sheet'); await all(); const grid = (await copied()).trimEnd(), hope = ROWS.map((r) => r.join('\t')).join('\n');
  result(grid === hope, 'Spreadsheet', grid === hope ? '3 by 3 cells match' : JSON.stringify(grid));
}
say(`Total mismatches ${bad} mismatches`);
await press('Hand back to AI'); await until('Hand back', async () => (await pc(1))?.control === 'ai');
end('Finished', bad ? 1 : 0);

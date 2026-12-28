// Check renderer isolation with the native display component loaded in the packaged app.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { find, sweep } from '../../scripts/sweep.mjs';

export const probe = (secret: string): string => `(async () => {
  const tries = (f) => Promise.resolve().then(f).then(() => 'open', () => 'closed');
  const box = document.createElement('div');
  const screen = window.deskmuster.showScreen(box, 'x', 1, () => {});
  const got = {
    node: ['require', 'process', 'module', 'Buffer', 'global'].filter((name) => name in globalThis),
    behind: window.deskmuster.showScreen.constructor('return typeof process + typeof require')(),
    bridge: Object.entries(window.deskmuster).filter(([, what]) => !['function', 'string'].includes(typeof what)).map(([name]) => name),
    screen: Object.entries(screen).map(([name, what]) => name + ' ' + typeof what),
    canvas: document.querySelectorAll('canvas').length + box.querySelectorAll('canvas').length,
    shadow: [box, ...document.querySelectorAll('*')].filter((e) => e.shadowRoot).length,
    net: await tries(() => fetch('https://example.com')),
    local: await tries(() => fetch('http://127.0.0.1:9')),
    file: await tries(() => fetch(${JSON.stringify(`file:///${secret.replaceAll('\\', '/').replace(/^\//, '')}`)})),
    outside: await new Promise((ok) => { const i = new Image(); i.onload = () => ok('read'); i.onerror = () => ok('closed'); i.src = 'app://media/..%2f..%2fbuild/icon.png'; }),
    window: window.open('https://example.com') === null ? 'closed' : 'open',
    secret: await window.deskmuster.call('grant', { id: 'x', path: ${JSON.stringify(secret)} }),
  };
  screen.detach();
  location.href = 'https://example.com/';
  await new Promise((ok) => setTimeout(ok, 500));
  return { ...got, at: location.origin };
})()`;
export const APART = {
  node: [], behind: 'undefinedundefined', bridge: [], screen: ['change function', 'control function', 'detach function'], canvas: 0, shadow: 0,
  net: 'closed', local: 'closed', file: 'closed', outside: 'closed', window: 'closed', secret: { ok: false, why: 'unknown' }, at: 'app://ui',
};
export function judge(got: Record<string, unknown>, say: (line: string) => void): number {
  let bad = 0;
  for (const [name, want] of Object.entries(APART)) {
    const yes = JSON.stringify(got[name]) === JSON.stringify(want);
    if (!yes) bad++;
    say(`${yes ? 'PASS  ' : 'FAIL'} ${name}: ${JSON.stringify(got[name])}${yes ? '' : `, expected ${JSON.stringify(want)}`}`);
  }
  return bad;
}
export function loaded(exe: string, since: number): string {
  const pids = find(dirname(exe), since, { type: 'renderer' }).map((p) => p.pid);
  if (!pids.length) return '';
  const code = `(Get-Process -Id ${pids.join(',')}).Modules | Where-Object { $_.ModuleName -like '*screen*.node*' -or $_.FileName -like '*\\native\\*' } | ForEach-Object { $_.FileName }`;
  const found = execFileSync('powershell.exe', ['-NoProfile', '-Command', code], { encoding: 'utf8', windowsHide: true }).trim().split(/\r?\n/)[0] ?? '';
  return found && existsSync(exe) ? found : '';
}

if (/apart\.mjs$/.test(process.argv[1] ?? '')) {
  const [exe, data] = process.argv.slice(2) as [string, string];
  if (existsSync(data) && readdirSync(data).length) throw new Error('Data directory must be empty');
  const { ELECTRON_RUN_AS_NODE: _, DESKMUSTER_KEY_FROM: __, ...env } = process.env;
  const since = Date.now(), ui = spawn(exe, ['--remote-debugging-port=9751'], { env: { ...env, DESKMUSTER_DATA: data }, stdio: 'ignore' });
  const rest = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
  let bad = 1;
  try {
    let page: { webSocketDebuggerUrl: string } | undefined;
    for (let k = 0; k < 300 && !page; k++) { await rest(100); page = await fetch('http://127.0.0.1:9751/json').then(async (r) => (await r.json() as { url: string; webSocketDebuggerUrl: string }[]).find((p) => p.url.startsWith('app://ui/')), () => undefined); }
    if (!page) throw new Error('Window failed to open');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
    let n = 0;
    const got = new Map<number, (r: { result?: { value?: unknown }; exceptionDetails?: { exception?: { description?: string } } }) => void>();
    ws.onmessage = ({ data: d }) => { const m = JSON.parse(d as string) as { id: number; result: object }; got.get(m.id)?.(m.result); };
    const run = (expression: string) => new Promise<unknown>((ok, no) => {
      setTimeout(() => no(new Error('Renderer did not reply')), 20_000).unref();
      got.set(++n, (r) => { if (r.exceptionDetails) no(new Error(r.exceptionDetails.exception?.description ?? 'failed')); else ok(r.result?.value); });
      ws.send(JSON.stringify({ id: n, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    });
    for (let k = 0; k < 100 && !(existsSync(join(data, 'backend.json')) && await run("!!document.querySelector('.win')")); k++) await rest(100);
    const native = loaded(exe, since);
    console.log(`${native ? 'PASS  ' : 'FAIL'} Display component in renderer process: ${native || 'missing'}`);
    bad = (native ? 0 : 1) + judge(await run(probe('C:\\Windows\\win.ini')) as Record<string, unknown>, (l) => console.log(l));
    void run('deskmuster.quit()').catch(() => {});
    for (let k = 0; k < 100 && (existsSync(join(data, 'backend.json')) || ui.exitCode === null); k++) await rest(200);
    if (ui.exitCode === null) { console.log('FAIL Did not exit'); bad++; }
  } catch (e) { console.log(`FAIL Run: ${(e as Error).message}`); } finally {
    try { sweep(dirname(exe), since); } catch (e) { console.log(`Cleanup failed ${(e as Error).message}`); }
  }
  process.exit(bad ? 1 : 0);
}

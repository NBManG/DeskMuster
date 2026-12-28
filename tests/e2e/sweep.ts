import { readdirSync, readFileSync } from 'node:fs';

const NAME = 'DESKMUSTER_TEST_RUN', OURS = /\/dist\/(backend|keeper)\/main\.mjs|\/tests\/fake\/world\.ts/;
const read = (pid: number, what: string) => { try { return readFileSync(`/proc/${pid}/${what}`, 'utf8').split('\0'); } catch { return []; } };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const tell = (pid: number, signal: NodeJS.Signals) => { try { process.kill(pid, signal); } catch { /* The process may have exited. */ } };

export const run = (): string => process.env[NAME] ??= String(process.pid);
function left(which: (run: number) => boolean): number[] {
  if (process.platform !== 'linux') return [];
  return readdirSync('/proc').map(Number).filter((pid) => {
    if (!pid || pid === process.pid || !OURS.test(read(pid, 'cmdline').join(' '))) return false;
    const mark = read(pid, 'environ').find((x) => x.startsWith(`${NAME}=`));
    return mark !== undefined && which(Number(mark.slice(NAME.length + 1)));
  });
}
const close = (pids: number[]) => { for (const p of pids) { tell(p, 'SIGTERM'); tell(p, 'SIGCONT'); } return pids.length; };
export const sweepOld = (): number => close(left((r) => !alive(r)));
const mine = () => left((r) => r === Number(run()));
export const closeMine = (): void => { close(mine()); };
export async function sweep(): Promise<number> {
  const count = close(mine());
  for (let k = 0; k < 20 && mine().length; k++) await new Promise((ok) => setTimeout(ok, 100));
  for (const p of mine()) tell(p, 'SIGKILL');
  return count;
}

export default function setup(): () => Promise<void> {
  run(); const old = sweepOld();
  if (old) console.log(`Stopped ${old} leftover backends`);
  return async () => { const n = await sweep(); if (n) console.log(`Stopped ${n} backends after this run`); };
}

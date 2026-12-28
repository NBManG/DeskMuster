/**
 * Development only. Limit concurrent virtual machines on a shared test host.
 *   DESKMUSTER_PLACES     Claim a slot by creating slots/1 or slots/2 in this directory.
 *   DESKMUSTER_MEASURING  Pause starts while this benchmark marker exists.
 * Give the trial window priority while the process in trial.pid is alive.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { freemem } from 'node:os';
import { join } from 'node:path';
import { alive } from '../wire/launch.ts';

export interface Place { hold(pid: number): void; free(): void }
export interface Places { claim(name: string, stop: AbortSignal, minGB?: number): Promise<Place> }

const GB = 2 ** 30;
export function places(dir: string, measuring: string | null, pace = 500, spare = () => freemem() / GB): Places {
  const slots = join(dir, 'slots');
  const trial = () => { try { return alive(Number(readFileSync(join(dir, 'trial.pid'), 'utf8').trim() || NaN)); } catch { return false; } };
  const take = (name: string): Place | null => {
    mkdirSync(slots, { recursive: true });
    for (const n of ['1', '2']) {
      const slot = join(slots, n);
      for (let again = 0; again < 2; again++) {
        try {
          mkdirSync(slot);
          const hold = (pid: number) => writeFileSync(join(slot, 'owner.txt'), `${name}\n${pid}\n`);
          hold(process.pid);
          return { hold, free: () => rmSync(slot, { recursive: true, force: true, maxRetries: 5 }) };
        } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
        let pid = 0, fresh: boolean;
        try {
          fresh = Date.now() - statSync(slot).mtimeMs < 60_000;
          for (const f of readdirSync(slot)) pid = Number(readFileSync(join(slot, f), 'utf8').match(/\d+/g)?.at(-1) ?? pid);
        } catch { break; }
        if (pid ? alive(pid) : fresh) break; // The slot is occupied or still being claimed.
        rmSync(slot, { recursive: true, force: true });
      }
    }
    return null;
  };
  const others = () => { try { return readdirSync(slots).length; } catch { return 0; } };
  return {
    async claim(name, stop, minGB = 0) {
      for (;;) {
        stop.throwIfAborted();
        // Reserve 4.5 GB for the first machine and 3.5 GB for the second.
        if (!trial() && !(measuring && existsSync(measuring)) && spare() >= Math.max(minGB, others() ? 3.5 : 4.5)) {
          const got = take(name);
          if (got) return got;
        }
        await new Promise((ok) => setTimeout(ok, pace));
      }
    },
  };
}

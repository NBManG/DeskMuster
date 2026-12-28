import { closeSync, copyFileSync, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, truncateSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Used } from './index.ts';
import { Spending, type Facts } from './spending.ts';

type Row = { reserve: string; usd: number | null; task: string; round?: string; at?: string } | { settle: string; usd: number | null; estimated?: boolean; refused?: boolean } & Facts;
type Sum = Omit<Used, 'over'>;

export class Ledger {
  private files: { path: string; fd: number }[] = [];
  private locks: string[] = [];
  private open = new Map<string, { usd: number | null; holder: string; round: string; at: string | undefined }>();
  private sums = new Map<string, Sum>();
  private rounds = new Map<string, number>();
  private all = 0;
  readonly spending = new Spending();
  private left = new Set<string>();
  /** A failed rollback leaves the ledger unsafe for further writes. */
  private spoiled = false;

  constructor(path: string, copy?: string, log: (what: string) => void = () => {}) {
    const paths = copy ? [path, copy] : [path];
    for (const file of paths) mkdirSync(dirname(file), { recursive: true });
    try {
      if (copy) for (const file of paths) this.lock(`${file}.lock`);
      const texts = paths.map(read);
      if (copy && texts.every((t) => t === null)) throw new Error('ledger is missing: refusing to count from zero');
      const whole = texts.map((t) => (t ?? '').split('\n').slice(0, -1).filter(Boolean)); // Ignore an incomplete final record after a crash.
      const best = whole.reduce((a, b) => (b.length > a.length ? b : a));
      if (whole.some((lines) => lines.some((line, i) => line !== best[i]))) throw new Error('ledger and its copy disagree');
      const rows = best.map(parse), bad = rows.filter((x) => x === null).length;
      if (bad && copy) throw new Error('ledger is damaged');
      for (const row of rows) if (row) this.apply(row);
      let text = best.map((line) => `${line}\n`).join('');
      if (bad) {
        const kept = `${path}.broken-${Date.now()}`;
        try { copyFileSync(path, kept); text = best.filter((_, i) => rows[i]).map((line) => `${line}\n`).join(''); log(`skipped ${bad} damaged lines, original kept as ${kept}`); } catch (e) { log(`skipped ${bad} damaged lines, could not keep a copy: ${(e as Error).message}`); }
      }
      paths.forEach((file, i) => {
        if (texts[i] !== text) replace(file, text);
        this.files.push({ path: file, fd: openSync(file, 'a', 0o600) });
      });
      this.left = new Set(this.open.keys());
    } catch (error) { this.close(); throw error; }
  }

  private lock(path: string) {
    for (let again = false; ; again = true) {
      try { writeFileSync(path, String(process.pid), { flag: 'wx' }); this.locks.push(path); return; } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
      if (again || alive(Number(readFileSync(path, 'utf8')))) throw new Error('ledger is in use by another relay');
      unlinkSync(path);
    }
  }
  private sum(holder: string): Sum {
    let sum = this.sums.get(holder);
    if (!sum) this.sums.set(holder, sum = { calls: 0, usd: 0, unpriced: 0 });
    return sum;
  }
  private apply(row: Row) {
    if ('reserve' in row) {
      this.open.set(row.reserve, { usd: row.usd, holder: row.task, round: row.round ?? '', at: row.at });
      this.sum(row.task).calls++;
      return;
    }
    const was = this.open.get(row.settle);
    if (!was) return;
    this.open.delete(row.settle);
    this.spending.add(was.holder, was.at, row.usd, row);
    if (row.usd === null) this.sum(was.holder).unpriced++;
    else {
      const sum = this.sum(was.holder);
      sum.usd += row.usd;
      if (row.estimated === true) sum.estimated = { calls: (sum.estimated?.calls ?? 0) + 1, usd: (sum.estimated?.usd ?? 0) + row.usd };
      if (row.refused === true) sum.refused = (sum.refused ?? 0) + 1;
      this.rounds.set(was.round, (this.rounds.get(was.round) ?? 0) + row.usd);
      this.all += row.usd;
    }
  }
  private write(row: Row) {
    if (this.spoiled) throw new Error('ledger cannot be written');
    const before = this.files.map(({ fd }) => fstatSync(fd).size);
    try { for (const { fd } of this.files) { whole(fd, `${JSON.stringify(row)}\n`); fsyncSync(fd); } } catch (error) {
      // Windows cannot truncate through an append-only handle. Use the path.
      try { this.files.forEach(({ path }, i) => truncateSync(path, before[i])); } catch { this.spoiled = true; }
      throw error;
    }
    this.apply(row);
  }

  reserve(id: string, usd: number | null, holder: string, round = '') { this.write({ reserve: id, usd, task: holder, round, at: new Date().toISOString() }); }
  settle(id: string, usd: number | null, facts: object) {
    try { this.write({ settle: id, usd, ...facts }); } catch (error) { this.left.add(id); throw error; }
  }

  of(holder: string): Sum {
    const sum = { ...(this.sums.get(holder) ?? { calls: 0, usd: 0, unpriced: 0 }) };
    for (const row of this.open.values()) if (row.holder === holder) { if (row.usd === null) sum.unpriced++; else sum.usd += row.usd; }
    return sum;
  }
  spent(holder: string): number {
    let { usd } = this.sums.get(holder) ?? { usd: 0 };
    for (const [id, row] of this.open) if (row.holder === holder && this.left.has(id)) usd += row.usd ?? 0;
    return usd;
  }
  used(round?: string): number {
    let usd = round === undefined ? this.all : this.rounds.get(round) ?? 0;
    for (const row of this.open.values()) if (round === undefined || row.round === round) usd += row.usd ?? 0;
    return usd;
  }
  close() {
    for (const { fd } of this.files.splice(0)) closeSync(fd);
    for (const path of this.locks.splice(0)) unlinkSync(path);
  }
}

function read(file: string): string | null {
  try { return readFileSync(file, 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return null; }
}
function parse(line: string): Row | null {
  try {
    const row = JSON.parse(line) as Partial<{ reserve: unknown; settle: unknown; usd: unknown; task: unknown }> | null;
    const id = row?.reserve ?? row?.settle;
    return typeof id === 'string' && (row?.usd === null || typeof row?.usd === 'number') && (row.reserve === undefined || typeof row.task === 'string') ? row as Row : null;
  } catch { return null; }
}
function whole(fd: number, text: string) {
  const bytes = Buffer.from(text);
  for (let n = writeSync(fd, text); n < bytes.length;) {
    const more = writeSync(fd, bytes.subarray(n));
    if (!more) throw new Error('nothing was written');
    n += more;
  }
}
function replace(file: string, text: string) {
  const fd = openSync(`${file}.new`, 'w', 0o600);
  try { whole(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(`${file}.new`, file);
}
function alive(pid: number): boolean {
  if (!pid || pid === process.pid) return true;
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

// Run manually on Windows with disposable credential names.
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { markFromWeb, saveCopy } from '../../src/backend/real/files.ts';
import { WindowsSecrets } from '../../src/backend/secrets/windows.ts';
import { Rig } from '../fake/start.ts';

const check = (what: string, yes: boolean) => { console.log(`${yes ? 'PASS' : 'FAIL'}  ${what}`); if (!yes) process.exitCode = 1; };
const secrets = new WindowsSecrets('DeskMuster-Test/');
const name = `check-${process.pid}`, value = `sk-test-${'x9'.repeat(40)}`;
try {
  check('Missing value reads as empty', await secrets.get(name) === null);
  await secrets.set(name, value);
  check('Read after write, exact match', await secrets.get(name) === value);
  await secrets.set(name, 'sk-second');
  check('Replacement saved', await secrets.get(name) === 'sk-second');
  check('Borrow by original name', await WindowsSecrets.borrow(`DeskMuster-Test/${name}`) === 'sk-second');
} finally { await secrets.remove(name); }
check('Deleted', await secrets.get(name) === null);
await secrets.remove(name);
check('Repeated deletion succeeds', true);

if (process.platform === 'win32') {
  const dir = mkdtempSync(join(tmpdir(), 'dm-check-'));
  try {
    writeFileSync(join(dir, 'x'), 'content');
    const saved = saveCopy(join(dir, 'x'), dir, 'Itinerary.docx');
    markFromWeb(join(dir, saved));
    check('Exported file has “internet zone” mark', /ZoneId=3/.test(readFileSync(`${join(dir, saved)}:Zone.Identifier`, 'utf8')));
    check('Number duplicate filenames', saveCopy(join(dir, 'x'), dir, 'Itinerary.docx') === 'Itinerary (2).docx');
    check('Ignore case when checking duplicates', saveCopy(join(dir, 'x'), dir, 'Itinerary.DOCX') === 'Itinerary (3).DOCX');
    let blocked = false;
    try { saveCopy(join(dir, 'x'), dir, 'NUL.docx'); } catch { blocked = true; }
    check('Reserved name rejected', blocked && readdirSync(dir).length === 4);
  } finally { rmSync(dir, { recursive: true, force: true }); }

  const rig = await Rig.make(1);
  try {
    rig.w.speed = 60;
    await rig.add('Prepare Long draft A', 'Long draft A');
    await rig.until(() => (rig.task('Long draft A')?.steps.filter((s) => s.state === 'done').length ?? 0) >= 2);
    await rig.crash();
    rig.open();
    await rig.until(rig.is('Long draft A', 'done'));
    check('Backend: resumed after crash, started only once', rig.w.log.filter((l) => l.startsWith('start')).length === 1);
    const id = rig.task('Long draft A')?.files[0]?.id ?? '';
    check('Backend: Result saved', (await rig.b.save([id], rig.dir)).ok);
  } finally { await rig.end(); }
}

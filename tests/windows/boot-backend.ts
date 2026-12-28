// Load the installed backend with fake model responses and record the text the guest actually entered.
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { BORROW, pretend } from './pretend.ts';

const { DM_BACKEND: main = '', DM_TYPED: rows = '' } = process.env;
process.env.DESKMUSTER_KEY_FROM = BORROW;
pretend((row) => { appendFileSync(rows, `${JSON.stringify(row)}\n`); });
await import(pathToFileURL(main).href);

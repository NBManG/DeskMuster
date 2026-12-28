/** Only render headings, paragraphs, lists and simple tables. Treat everything else as text. */
import type { ReactNode } from 'react';

export type Block = { kind: 'title'; text: string } | { kind: 'text'; text: string } | { kind: 'list'; numbered: boolean; items: string[] } | { kind: 'table'; rows: string[][] };

const plain = (x: string): string => x.replace(/\*\*(.+?)\*\*|__(.+?)__|`([^`]+)`/g, (_, a?: string, b?: string, c?: string) => a ?? b ?? c ?? '').trim();
const cells = (line: string): string[] => line.trim().replace(/^\||\|$/g, '').split('|').map(plain);
const row = (line: string | undefined): line is string => !!line && /^\s*\|.*\|\s*$/.test(line);

export function blocks(answer: string): Block[] {
  const lines = answer.split(/\r?\n/), out: Block[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    if (!line.trim()) continue;
    if (row(line) && /^[\s|:-]+$/.test(lines[i + 1] ?? '') && (lines[i + 1] ?? '').includes('-')) {
      const rows = [cells(line)];
      for (i += 2; row(lines[i]); i++) rows.push(cells(lines[i] as string));
      i -= 1;
      out.push({ kind: 'table', rows });
      continue;
    }
    // Numbered lists may use the Chinese enumeration comma after a digit.
    const title = /^#{1,6}\s+(.+)$/.exec(line), item = /^\s*(?:[-*•]|(\d+)[.、)])\s+(.+)$/.exec(line), last = out.at(-1);
    if (title) out.push({ kind: 'title', text: plain(title[1] as string) });
    else if (item) {
      const numbered = item[1] !== undefined, text = plain(item[2] as string);
      if (last?.kind === 'list' && last.numbered === numbered && lines[i - 1]?.trim()) last.items.push(text); else out.push({ kind: 'list', numbered, items: [text] });
    } else if (last?.kind === 'text' && lines[i - 1]?.trim() && !row(lines[i - 1])) last.text += `\n${plain(line)}`;
    else out.push({ kind: 'text', text: plain(line) });
  }
  return out;
}

export function Answer({ text }: { text: string }) {
  return <>{blocks(text).map((b, i): ReactNode => {
    if (b.kind === 'title' || b.kind === 'text') return b.kind === 'title' ? <h3 key={i}>{b.text}</h3> : <p key={i}>{b.text}</p>;
    if (b.kind === 'list') { const items = b.items.map((x, k) => <li key={k}>{x}</li>); return b.numbered ? <ol key={i}>{items}</ol> : <ul key={i}>{items}</ul>; }
    const [head = [], ...rest] = b.rows;
    return <table key={i}><thead><tr>{head.map((x, k) => <th key={k}>{x}</th>)}</tr></thead><tbody>{rest.map((r, k) => <tr key={k}>{head.map((_, n) => <td key={n}>{r[n] ?? ''}</td>)}</tr>)}</tbody></table>;
  })}</>;
}

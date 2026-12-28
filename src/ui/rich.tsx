import { Fragment, memo, type ReactNode } from 'react';
import { Marked, type Token, type MarkedToken } from 'marked';
import { webAddress } from '../contract/web.ts';
import { bridge, report } from './model.ts';

// Require two tildes so ranges stay intact. Keep asterisks inside words and numbers literal.
const literal = (src: string) => src.replace(/(?<=\d)\*+(?=\d)|(?<=[A-Za-z\d])\*(?=[A-Za-z\d])/g, (x) => 'a'.repeat(x.length));
const marked = new Marked({
  hooks: { emStrongMask: literal },
  tokenizer: {
    del(src) { return src.startsWith('~~') ? false : undefined; },
    emStrong(src, _all, before) { return src[0] === '*' && /^(?:\d\*+\d|[A-Za-z\d]\*[A-Za-z\d])/.test(`${before ?? ''}${src}`) ? undefined : false; },
  },
});
/** Preserve gaps and duplicates in the original numbering. */
const numbered = (raw: string) => Number(/^\s*(\d+)[.)]/.exec(raw)?.[1] ?? 1);

/** Only use the tokens. Show images, HTML and unknown markup as text. The shell confirms links on click. */
function nodes(tokens: Token[], depth = 0): ReactNode {
  const children = (ts: Token[]) => nodes(ts, depth + 1);
  const render = (t: MarkedToken): ReactNode => {
    if (depth > 24) return t.raw;
    switch (t.type) {
      case 'paragraph': return <p>{children(t.tokens)}</p>;
      case 'heading': return <h3>{children(t.tokens)}</h3>;
      case 'list': {
        const items = t.items.map((item, i) => <li key={i} {...(t.ordered ? { value: numbered(item.raw) } : {})}>{children(item.tokens)}</li>);
        return t.ordered ? <ol>{items}</ol> : <ul>{items}</ul>;
      }
      case 'table': return <div className="tablewrap"><table>
        <thead><tr>{t.header.map((cell, j) => <th key={j}>{children(cell.tokens)}</th>)}</tr></thead>
        <tbody>{t.rows.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{children(cell.tokens)}</td>)}</tr>)}</tbody>
      </table></div>;
      case 'blockquote': return <blockquote>{children(t.tokens)}</blockquote>;
      case 'code': return <pre><code>{t.text}</code></pre>;
      case 'codespan': return <code>{t.text}</code>;
      case 'strong': return <strong>{children(t.tokens)}</strong>;
      case 'em': return <em>{children(t.tokens)}</em>;
      case 'del': return <del>{children(t.tokens)}</del>;
      case 'br': return <br />;
      case 'space': return null;
      case 'link': {
        const url = webAddress(t.href);
        return url ? <button type="button" className="weblink" role="link" title={url} onClick={() => void report(bridge.openWeb(url))}>{children(t.tokens)}</button> : t.raw;
      }
      case 'text': return t.tokens ? children(t.tokens) : t.text;
      default: return t.raw;
    }
  };
  return tokens.map((t, i) => <Fragment key={i}>{render(t as MarkedToken)}</Fragment>);
}
export const Rich = memo(function Rich({ text }: { text: string }) {
  let body: ReactNode;
  try { body = nodes(marked.lexer(text)); } catch { body = <p>{text}</p>; }
  return <div className="rich">{body}</div>;
});

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
vi.mock('../../src/ui/model.ts', () => ({ bridge: { openWeb() {} }, report() {} }));
const { Rich } = await import('../../src/ui/rich.tsx');
const html = (text: string) => renderToStaticMarkup(createElement(Rich, { text }));
const inside = (text: string) => html(text).replace(/^<div class="rich"><p>|<\/p><\/div>$/g, '');

test.each([
  '50~80 per guest, 100~150 per room', 'Open 9:00~21:00, weekends 10:00~22:00.', 'Size 3*4*5 cm', '2*3 boxes of 4*5 items', '2**10 and 3**4', 'Password A*b*9~x~', 'File a_b_c.xlsx',
])('Preserve %s verbatim', (text) => { expect(inside(text)).toBe(text); });

test('Render intentional formatting', () => {
  expect(inside('~~Was 30~~ Now 20')).toBe('<del>Was 30</del> Now 20');
  expect(inside('Total **50** USD, *Note* the size **3*4 cm**')).toBe('Total <strong>50</strong> USD, <em>Note</em> the size <strong>3*4 cm</strong>');
  expect(html('- One\n- Two')).toContain('<ul><li>One</li><li>Two</li></ul>');
});
test.each([['2. Edit step two\n4. Edit step four', [2, 4]], ['10. One\n10. Two', [10, 10]], ['1) One\n3) Two', [1, 3]], ['1. One\n\n2. Two\n\n5. Three', [1, 2, 5]], ['0. One\n1. Two', [0, 1]]] as const)('Keep original numbering in case %#', (text, numbers) => {
  expect([...html(text).matchAll(/<li value="(\d+)"/g)].map((m) => Number(m[1]))).toEqual(numbers);
});

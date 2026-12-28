import { expect, test } from './app.ts';

test('Settings controls show pointer and keyboard focus', async ({ start }) => {
  const { page } = await start({ scene: 'run' });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const field = page.locator('.prefs .to').first();
  const color = () => field.evaluate(el => getComputedStyle(el).backgroundColor);
  await page.mouse.move(2, 2);
  const normal = await color();
  const sample = (state: string) => field.evaluate((el, state) => {
    if (!el.matches(state)) throw new Error('Pointer left the menu');
    return getComputedStyle(el).backgroundColor;
  }, state);
  let hover = '', down = '';
  await expect(async () => {
    await page.mouse.move(2, 2);
    await field.hover();
    await page.waitForTimeout(200);
    hover = await sample(':hover');
    await page.mouse.down();
    try {
      await page.waitForTimeout(200);
      down = await sample(':hover:active');
    } finally {
      await page.mouse.move(2, 2);
      await page.mouse.up();
    }
  }).toPass({ timeout: 5000 });
  expect(hover).not.toBe(normal);
  expect(down).not.toBe(hover);
  expect(down).not.toBe(normal);
  await expect.poll(color).toBe(normal);
  await field.focus();
  await page.keyboard.press('Tab');
  const next = page.locator('.prefs .to').nth(1);
  await expect(next).toBeFocused();
  await expect(next).toHaveCSS('outline-style', 'solid');
});

test('Reduced motion keeps neighboring tiles in place', async ({ start }) => {
  const { page } = await start({ scene: 'run' });
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  await page.mouse.move(1, 1);
  const screen = page.locator('.pc .scr').first();
  const box = () => page.locator('.pc,.pc .scr,.pc .pix').evaluateAll(els =>
    els.map(el => { const { x, y, width, height } = el.getBoundingClientRect(); return [x, y, width, height]; }));
  await expect(page.locator('.pc img.pix')).toHaveCount(3);
  const before = await box();
  const title = () => page.locator('.pc .cap').first().evaluate(el => getComputedStyle(el, '::before').backgroundColor);
  const idle = await title();
  await screen.locator('.see').hover();
  await expect.poll(title).not.toBe(idle);
  await expect(screen).toHaveCSS('transform', 'none');
  await expect(screen).toHaveCSS('filter', 'none');
  expect(await box()).toEqual(before);
  expect(await screen.evaluate(el => parseFloat(getComputedStyle(el).transitionDuration))).toBeLessThan(.001);
});

test('Step markers distinguish completed, active and pending work', async ({ start }) => {
  const { page } = await start({ scene: 'run' });
  await page.locator('.hit', { hasText: /^Plan the visit/ }).click();
  const row = page.locator('.task.open');
  await expect(row.locator('.s2 use')).toHaveCount(2);
  await expect(row.locator('.s2 use').first()).toHaveAttribute('href', '#i-check');
  await expect(row.locator('.s0 .rest')).toHaveCount(2);
  await expect(row.locator('.s0 .rest').first()).toHaveCSS('border-top-style', 'solid');
  await expect(row.locator('.s1 .what')).toHaveCSS('font-weight', '600');
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
    const ratio = await row.evaluate(async el => {
      await Promise.all(el.getAnimations().map(a => a.finished));
      const luminance = (rgb: string) => {
        const [r = 0, g = 0, b = 0] = (rgb.match(/\d+/g) ?? []).map(n => Number(n) / 255)
          .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
        return .2126 * r + .7152 * g + .0722 * b;
      };
      const text = luminance(getComputedStyle(el.querySelector('.s2 .what')!).color);
      const background = luminance(getComputedStyle(el).backgroundColor);
      return (Math.max(text, background) + .05) / (Math.min(text, background) + .05);
    });
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  }
});

import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page, request }) => {
  await request.post('/__fixture', { data: { reset: true, authed: true, installed: true, upgrade: null, failNext: null } });
  await request.put('/api/skins/active', { data: { id: 'modern', version: '1.0.0' } });
  await page.addInitScript(() => localStorage.setItem('appearance.font-sizes', JSON.stringify({ desktop: 'extra-large', mobile: 'extra-large' })));
});

test('特大字号覆盖实际绘图坐标与提示框', async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  await page.addInitScript(() => {
    const fonts: Array<{ text: string; font: string }> = [];
    (window as unknown as { drawnFonts: typeof fonts }).drawnFonts = fonts;
    const draw = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function(...args: Parameters<typeof draw>) {
      if (/^\d+月$/.test(String(args[0]))) fonts.push({ text: String(args[0]), font: this.font });
      return draw.apply(this, args);
    };
  });
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto('/');
    const canvas = page.locator('.trend-wrap canvas');
    await canvas.scrollIntoViewIfNeeded(); await expect(canvas).toBeVisible();
    const expected = await page.locator('html').evaluate(element => parseFloat(getComputedStyle(element).getPropertyValue('--ant-font-size-sm')));
    await expect.poll(() => page.evaluate(() => (window as unknown as { drawnFonts: unknown[] }).drawnFonts.length)).toBeGreaterThan(0);
    const sizes = await page.evaluate(() => (window as unknown as { drawnFonts: Array<{ font: string }> }).drawnFonts.map(item => Number(item.font.match(/([\d.]+)px/)?.[1])));
    expect(sizes).toContain(expected);
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + box.width * .7, box.y + box.height * .4);
    const tooltip = page.locator('.g2-tooltip:visible').first();
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toContainText('金额');
    await expect(tooltip).toHaveCSS('font-size', expected + 'px');
    await page.screenshot({ path: testInfo.outputPath(`chart-extra-large-${width}.png`), animations: 'disabled' });
  }
});

test('特大字号下登录、安装向导与设置表单均可阅读和操作', async ({ page, request }, testInfo) => {
  test.setTimeout(90_000);
  for (const width of [360, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await request.post('/__fixture', { data: { authed: false, installed: true } });
    await page.goto('/login');
    await expect(page.getByLabel('密码', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`login-extra-large-${width}.png`), fullPage: true });
    await request.post('/__fixture', { data: { installed: false } });
    await page.goto('/');
    await page.getByRole('button', { name: '下一步', exact: true }).click();
    await expect(page.getByLabel('登录密码', { exact: false })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`setup-extra-large-${width}.png`), fullPage: true });
  }
});

test('特大字号长金额完整留在汇总区域', async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  await page.route('**/api/agenda?*', async route => {
    const response = await route.fetch(); const data = await response.json();
    data.summary.totalsByCurrency = [{ currency: 'CNY', amount: 12345678.9 }, { currency: 'USD', amount: 12345678.9 }];
    await route.fulfill({ json: data });
  });
  for (const width of [360, 390, 1024, 1440]) {
    await page.setViewportSize({ width, height: 1000 }); await page.goto('/bills');
    await expect(page.locator('.agenda-summary-number').first()).toHaveText('12,345,678.90');
    const overflow = await page.locator('.agenda-summary-value').evaluateAll(elements => elements.map(element => ({ width: element.clientWidth, content: element.scrollWidth, right: element.getBoundingClientRect().right, parent: element.closest('.agenda-totals')!.getBoundingClientRect().right })));
    for (const value of overflow) { expect(value.content).toBeLessThanOrEqual(value.width + 1); expect(value.right).toBeLessThanOrEqual(value.parent); }
    await page.screenshot({ path: testInfo.outputPath(`long-amount-${width}.png`), fullPage: true, animations: 'disabled' });
  }
});

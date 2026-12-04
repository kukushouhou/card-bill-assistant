import { test, expect, type Page, type Locator } from '@playwright/test';
import { createDefaultDashboardBundleClient } from '../src/lib/dashboardConfig';

async function denseDashboard(page: Page, layout: 'single' | 'masonry2' = 'single', showPct = true) {
  const bundle = createDefaultDashboardBundleClient();
  bundle.desktop.layoutMode = layout;
  bundle.mobile.layoutMode = 'single';
  for (const device of [bundle.desktop, bundle.mobile]) for (const module of device.modules) if (module.id === 'breakdown') module.showPct = showPct;
  bundle.seenTips = ['pc_custom', 'mob_custom', 'bills', 'txs', 'mob_more', 'cards'];
  await page.route('**/api/settings/dashboard-config', route => route.fulfill({ json: bundle }));
  await page.route('**/api/dashboard/summary', async route => {
    const response = await route.fetch(); const data = await response.json();
    data.currentPeriod.unpaidCount = 128;
    data.currentPeriod.unpaidTotal = 387654.32;
    data.currentPeriod.unknownAmountCount = 17;
    data.currentPeriod.totalsByCurrency = [{ currency: 'CNY', unpaidCount: 128, unpaidTotal: 387654.32, annualFeeTotal: 100 }, { currency: 'USD', unpaidCount: 1, unpaidTotal: 45.67, annualFeeTotal: 0 }];
    await route.fulfill({ json: data });
  });
  await page.route('**/api/dashboard/work', async route => {
    const response = await route.fetch(); const data = await response.json();
    data.overdueCount = 117; await route.fulfill({ json: data });
  });
  await page.route('**/api/dashboard/insights', async route => {
    const response = await route.fetch(); const data = await response.json();
    // 独立合成样本只复现文本长度，不保存用户截图中的真实账目。
    const amounts = [57231.25, 54623.9, 48762.6, 32451.8, 21534.16];
    const rows = Array.from({ length: 17 }, (_, index) => ({ name: `示例银行${index + 1}`, amount: amounts[index] ?? 9840.11, count: index + 7 }));
    for (const scope of Object.values(data.breakdowns) as Array<{ bank: unknown[]; card: unknown[] }>) { scope.bank = rows; scope.card = rows; }
    const date = new Date(data.date);
    const future = (days: number) => new Date(date.getTime() + days * 86400000).toISOString().slice(0, 10);
    data.preAnnualFees = [{ cardId: 5, bankName: '中信银行', tail: '8855', feeDate: future(2), feeStatement: future(9), feePeriod: future(9).slice(0, 7), daysUntilFee: 2, handled: false }];
    await route.fulfill({ json: data });
  });
}

async function readableBox(locator: Locator) {
  const failures = await locator.evaluateAll(elements => elements.flatMap(element => {
    const style = getComputedStyle(element);
    const bounds = element.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return [];
    const range = document.createRange(); range.selectNodeContents(element);
    const text = range.getBoundingClientRect();
    return text.height > bounds.height + 1 || text.left < bounds.left - 1 || text.right > bounds.right + 1 || text.top < bounds.top - 1 || text.bottom > bounds.bottom + 1
      ? [{ text: element.textContent, bounds: bounds.toJSON(), textBounds: text.toJSON(), height: style.height }] : [];
  }));
  expect(failures, '文字必须完整留在自己的容器内').toEqual([]);
}

const cases: Array<{ preset: string; width: number; skin: string; mode: string; layout: 'single' | 'masonry2'; maxBase?: boolean }> = ['standard', 'large', 'extra-large'].flatMap(preset => [360, 390, 768, 1024, 1440].map(width => ({ preset, width, skin: 'modern', mode: 'light', layout: 'single' })));
for (const skin of ['modern', 'warm-ledger']) for (const mode of ['light', 'dark']) for (const width of [390, 1440]) {
  if (skin === 'modern' && mode === 'light') continue;
  cases.push({ preset: 'extra-large', width, skin, mode, layout: 'single' });
}
cases.push({ preset: 'extra-large', width: 1024, skin: 'modern', mode: 'light', layout: 'masonry2' });
cases.push({ preset: 'extra-large', width: 390, skin: 'modern', mode: 'light', layout: 'single', maxBase: true });

test.beforeEach(async ({ request }) => {
  await request.post('/__fixture', { data: { reset: true, authed: true, installed: true, upgrade: null, failNext: null, dashboardFeeExample: 'single' } });
});

for (const { preset, width, skin, mode, layout, maxBase } of cases) test(`dense-${skin}-${preset}-${width}-${mode}-${layout}${maxBase ? '-max-base' : ''}`, async ({ page, request }, testInfo) => {
  test.setTimeout(60_000);
  await request.put('/api/skins/active', { data: { id: skin, version: '1.0.0' } });
  await page.setViewportSize({ width, height: 1000 });
  await page.addInitScript(({ preset, mode }) => {
    localStorage.setItem('appearance.font-sizes', JSON.stringify({ desktop: preset, mobile: preset }));
    localStorage.setItem('appearance.mode', mode);
  }, { preset, mode });
  if (maxBase) await page.route('**/api/skins/active', async route => {
    const response = await route.fetch(); const skin = await response.json();
    skin.hash += '-max-base';
    for (const variant of Object.values(skin.manifest.variants) as Array<{ tokens: { fontSize: number } }>) variant.tokens.fontSize = 20;
    await route.fulfill({ json: skin });
  });
  await denseDashboard(page, layout);
  await page.goto('/');
  const ratio = preset === 'extra-large' ? 1.4 : preset === 'large' ? 1.2 : 1;
  const expectedBase = Math.round((maxBase ? 20 : width < 1024 ? 15 : 14) * ratio * 100) / 100;
  await expect(page.locator('.ant-app').first()).toHaveCSS('font-size', expectedBase + 'px');
  const composition = page.getByRole('region', { name: '账单构成', exact: true });
  await expect(composition.locator('.dm-donut-row')).toHaveCount(6);
  await page.evaluate(() => document.fonts.ready);
  const chart = composition.locator('.dashboard-donut-chart');
  await expect(chart.locator('canvas')).toBeVisible();
  await expect.poll(async () => chart.evaluate(element => {
    const canvas = element.querySelector('canvas')!;
    const box = canvas.getBoundingClientRect();
    const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
    const points: Array<[number, number]> = [];
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
      const index = (y * canvas.width + x) * 4;
      if (pixels[index + 3] < 160 || Math.max(pixels[index], pixels[index + 1], pixels[index + 2]) - Math.min(pixels[index], pixels[index + 1], pixels[index + 2]) <= 24) continue;
      points.push([x + .5, y + .5]); left = Math.min(left, x); right = Math.max(right, x + 1); top = Math.min(top, y); bottom = Math.max(bottom, y + 1);
    }
    if (!points.length) return Infinity;
    const centerX = (left + right) / 2, centerY = (top + bottom) / 2;
    const scale = canvas.width / box.width;
    const radius = points.reduce((min, [x, y]) => Math.min(min, Math.hypot(x - centerX, y - centerY)), Infinity) / scale;
    const cx = box.x + centerX / scale, cy = box.y + centerY / scale;
    return Math.max(...[...element.querySelectorAll('.dashboard-donut-summary > *')].flatMap(label => {
      const range = document.createRange(); range.selectNodeContents(label); const r = range.getBoundingClientRect();
      return [[r.left, r.top], [r.right, r.top], [r.left, r.bottom], [r.right, r.bottom]].map(([x, y]) => Math.hypot(x - cx, y - cy) - radius);
    }));
  }), { message: '环形图中心文字必须留在内孔里，不能压住色环' }).toBeLessThanOrEqual(0.5);
  const percentages = await composition.locator('.dm-pct-col').evaluateAll(elements => elements.map(element => {
    const range = document.createRange(); range.selectNodeContents(element);
    return { lines: new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size, right: element.getBoundingClientRect().right };
  }));
  expect(percentages.every(value => value.lines === 1), '百分比与百分号不可拆行').toBe(true);
  expect(Math.max(...percentages.map(value => value.right)) - Math.min(...percentages.map(value => value.right))).toBeLessThan(1);
  await readableBox(composition.locator('.dm-donut-name-copy, .dm-pct-col, .dm-donut-vals > strong'));
  await readableBox(page.locator('.dm-hero-pill, .dm-tag, .dm-tag-muted'));
  await readableBox(page.locator('.dm-hero-tile-label, .dm-hero-tile-val, .dm-hero-tile-sub'));
  await expect(page.locator('.dm-hero-main-amt')).toHaveText('¥387,654.32');
  const decimalLines = await page.locator('.dashboard-currency-value').evaluateAll(elements => elements.flatMap(element => [...element.childNodes].filter(node => node.nodeType === Node.TEXT_NODE && /\d\.\d{2}/.test(node.textContent ?? '')).map(node => {
    const range = document.createRange(); range.selectNodeContents(node);
    return new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size;
  })));
  expect(decimalLines.every(lines => lines === 1), '金额的小数部分不得被单独拆行').toBe(true);
  if (width < 1024) {
    const buttons = page.locator('.dm-notice-mobile-actions .adm-button');
    await expect(buttons).toHaveCount(4);
    const minimum = await page.locator('html').evaluate(element => parseFloat(getComputedStyle(element).getPropertyValue('--ant-control-height')));
    for (const button of await buttons.all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(minimum - 1);
    await readableBox(buttons);
    await page.screenshot({ path: testInfo.outputPath('notice-and-overview.png'), animations: 'disabled' });
  }
  await composition.scrollIntoViewIfNeeded();
  await composition.screenshot({ path: testInfo.outputPath('composition.png'), animations: 'disabled' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
});

test('dense-without-percent', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1024, height: 1000 });
  await page.addInitScript(() => localStorage.setItem('appearance.font-sizes', JSON.stringify({ desktop: 'extra-large', mobile: 'extra-large' })));
  await denseDashboard(page, 'masonry2', false);
  await page.goto('/');
  const composition = page.getByRole('region', { name: '账单构成', exact: true });
  await expect(composition.locator('.dm-donut-row')).toHaveCount(6);
  await expect(composition.locator('.dm-pct-col')).toHaveCount(0);
  await readableBox(composition.locator('.dm-donut-name-copy, .dm-donut-vals > strong'));
  await composition.screenshot({ path: testInfo.outputPath('composition-no-percent.png'), animations: 'disabled' });
});

for (const width of [1024, 1440]) test(`font-settings-entry-${width}`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: 900 });
  await page.addInitScript(() => localStorage.setItem('appearance.font-sizes', JSON.stringify({ desktop: 'extra-large', mobile: 'extra-large' })));
  await page.goto('/settings');
  const card = page.locator('.font-size-card');
  await expect(card.locator('.ant-card-head-title')).toHaveText('字体大小');
  const fontBounds = (await card.boundingBox())!;
  const skinBounds = (await page.locator('.skin-manager').boundingBox())!;
  expect(fontBounds.y).toBeGreaterThanOrEqual(skinBounds.y + skinBounds.height);
  await card.scrollIntoViewIfNeeded();
  const visibleBounds = (await card.locator('.font-size-settings').boundingBox())!;
  expect(visibleBounds.y).toBeGreaterThanOrEqual(0);
  expect(visibleBounds.y + visibleBounds.height).toBeLessThanOrEqual(900);
  const a = (await card.locator('[data-device="desktop"]').boundingBox())!;
  const b = (await card.locator('[data-device="mobile"]').boundingBox())!;
  expect(Math.abs(a.y - b.y)).toBeLessThan(1);
  expect(b.x).toBeGreaterThanOrEqual(a.x + a.width);
  await readableBox(card.locator('.ant-segmented-item-label'));
  await page.screenshot({ path: testInfo.outputPath('settings.png'), animations: 'disabled' });
});

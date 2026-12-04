import { test, expect, type Page } from '@playwright/test';

const storageKey = 'appearance.font-sizes';
const bodySize = (page: Page) => page.locator('.ant-app').first().evaluate(element => parseFloat(getComputedStyle(element).fontSize));
async function noPageOverflow(page: Page) {
  const overflow = await page.evaluate(() => {
    const content = document.querySelector('.app-shell-content');
    return { document: document.documentElement.scrollWidth - innerWidth, content: content ? content.scrollWidth - content.clientWidth : 0 };
  });
  expect(overflow.document).toBeLessThanOrEqual(1);
  expect(overflow.content).toBeLessThanOrEqual(1);
  const overlaps = await page.locator('.mobile-bottom-nav .adm-tab-bar-item').evaluateAll(items => items.flatMap(item => {
    const icon = item.querySelector('.adm-tab-bar-item-icon');
    const label = item.querySelector('.mobile-tab-action');
    if (!icon || !label) return [];
    const range = document.createRange(); range.selectNodeContents(label);
    return range.getBoundingClientRect().top + 1 < icon.getBoundingClientRect().bottom ? [label.textContent] : [];
  }));
  expect(overlaps, '底栏文字不能与图标重叠').toEqual([]);
}

test.beforeEach(async ({ request }) => {
  await request.post('/__fixture', { data: { reset: true, authed: true, installed: true, upgrade: null, failNext: null } });
  await request.put('/api/skins/active', { data: { id: 'modern', version: '1.0.0' } });
});

test.use({ actionTimeout: 10_000 });

test('通过实际设置分别调整两端，刷新、跨断点、快捷入口和换肤保留选择', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await page.goto('/settings');
  const desktop = page.locator('.font-size-setting[data-device="desktop"]');
  const mobile = page.locator('.font-size-setting[data-device="mobile"]');
  await desktop.getByText('大', { exact: true }).click();
  await expect.poll(() => bodySize(page)).toBe(16.8);
  await mobile.getByText('特大', { exact: true }).click();
  await expect.poll(() => bodySize(page)).toBe(16.8);
  await expect(mobile.locator('.font-size-preview')).toHaveCSS('font-size', '21px');
  await page.reload();
  await expect.poll(() => bodySize(page)).toBe(16.8);
  await page.setViewportSize({ width: 1023, height: 900 });
  await expect.poll(() => bodySize(page)).toBe(21);
  await page.setViewportSize({ width: 1024, height: 900 });
  await expect.poll(() => bodySize(page)).toBe(16.8);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => bodySize(page)).toBe(21);
  await page.locator('[data-tour-id="tour-more"]').click();
  await page.getByRole('region', { name: '更多功能' }).getByText('大', { exact: true }).click();
  await expect.poll(() => bodySize(page)).toBe(18);
  await noPageOverflow(page);
  await page.screenshot({ path: testInfo.outputPath('mobile-more-large.png'), fullPage: true });
  await page.getByRole('region', { name: '更多功能' }).getByRole('button', { name: '系统设置', exact: true }).click();
  await page.locator('.skin-library-item').filter({ hasText: '温润账本' }).getByRole('button', { name: '应用', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-skin', 'warm-ledger@1.0.0');
  await page.locator('.skin-manager-toolbar').getByText('深色', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-mode', 'dark');
  await expect.poll(() => bodySize(page)).toBe(18);
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), storageKey)).toEqual({ desktop: 'large', mobile: 'large' });
  await page.getByRole('button', { name: '预览克制现代', exact: true }).click();
  const frame = page.frameLocator('iframe[title="皮肤效果预览"]');
  await expect(frame.locator('.ant-app')).toHaveCSS('font-size', '16.8px');
  await page.locator('.skin-preview-controls').getByText('手机', { exact: true }).click();
  await expect(frame.locator('.ant-app')).toHaveCSS('font-size', '18px');
  await expect.poll(() => bodySize(page)).toBe(18);
});

for (const preset of ['standard', 'large', 'extra-large']) for (const skin of ['modern', 'warm-ledger']) for (const mode of ['light', 'dark']) {
  test(`全站字级与布局 ${preset} ${skin} ${mode}`, async ({ page, request }, testInfo) => {
    test.setTimeout(180_000);
    await request.put('/api/skins/active', { data: { id: skin, version: '1.0.0' } });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(({ preset, mode, storageKey }) => {
      localStorage.setItem(storageKey, JSON.stringify({ desktop: preset, mobile: preset }));
      localStorage.setItem('appearance.mode', mode);
    }, { preset, mode, storageKey });
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 1000 });
      for (const route of ['/settings', '/bills', '/cards', '/transactions', '/email', '/parsers', '/']) {
        await page.goto(route);
        await expect(page.locator('.page').first()).toBeVisible();
        await expect(page.locator('html')).toHaveAttribute('data-skin', skin + '@1.0.0');
        await expect(page.locator('html')).toHaveAttribute('data-mode', mode);
        const expected = (width < 1024 ? 15 : 14) * (preset === 'large' ? 1.2 : preset === 'extra-large' ? 1.4 : 1);
        await expect.poll(() => bodySize(page)).toBeCloseTo(expected, 1);
        await noPageOverflow(page);
        if (route === '/cards') {
          const sizes = await page.locator('.bank-card').first().evaluate(card => {
            const style = getComputedStyle(card);
            return { body: style.getPropertyValue('--ant-font-size').trim(), small: style.getPropertyValue('--ant-font-size-sm').trim(), label: getComputedStyle(card.querySelector('.bank-card-label')!).fontSize, bank: getComputedStyle(card.querySelector('.bank-card-bank')!).fontSize };
          });
          expect(sizes.bank).toBe(sizes.body);
          expect(sizes.label).toBe(sizes.small);
          const clipped = await page.locator('.bank-card-no').evaluateAll(elements => elements.filter(element => {
            const card = element.closest('.bank-card')!.getBoundingClientRect();
            // 眼睛的 44px 触控区允许伸入卡片内边距；检查真实卡面边界和文字自身，不能将触控留白误判为裁切。
            return [...element.children].some(child => {
              const bounds = child.getBoundingClientRect();
              return bounds.right > card.right - 5 || bounds.left < card.left + 5 || (child.tagName !== 'BUTTON' && child.scrollWidth > child.clientWidth + 1);
            });
          }).map(element => element.textContent));
          expect(clipped, '卡号与眼睛必须完整留在卡面内').toEqual([]);
        }
        if (preset === 'extra-large' && ['/settings', '/cards', '/bills'].includes(route)) await page.screenshot({ path: testInfo.outputPath(`${width}-${route.slice(1)}.png`), fullPage: true, animations: 'disabled' });
      }
    }
    expect(errors).toEqual([]);
  });
}

test('特大字在窄手机与平板边界可读，卡号展开及还款流程可操作', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  await page.addInitScript(key => localStorage.setItem(key, JSON.stringify({ desktop: 'extra-large', mobile: 'extra-large' })), storageKey);
  for (const width of [360, 768, 1023, 1024]) {
    await page.setViewportSize({ width, height: 1000 });
    for (const route of ['/settings', '/bills', '/cards', '/transactions', '/email', '/parsers', '/']) {
      await page.goto(route); await expect(page.locator('.page').first()).toBeVisible();
      await noPageOverflow(page);
    }
  }
  for (const width of [360, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto('/cards');
    await page.locator('.bank-card-eye').first().click();
    await page.getByPlaceholder('6 位数字 PIN').fill('123456');
    await page.getByRole('button', { name: '验证', exact: true }).click();
    const number = page.getByText('4111 1111 1111 0988', { exact: true });
    await expect(number).toBeVisible();
    expect(await number.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`card-revealed-${width}.png`), fullPage: true, animations: 'disabled' });
    await page.goto('/bills');
    await page.getByRole('button', { name: '还款', exact: true }).first().click();
    const payment = width < 1024 ? page.locator('.mobile-payment-flow') : page.getByRole('dialog', { name: /^标记还款/ });
    await expect(payment).toBeVisible();
    await noPageOverflow(page);
    await page.screenshot({ path: testInfo.outputPath(`payment-${width}.png`), fullPage: true, animations: 'disabled' });
    // 先结束当前端的还款流程再切换断点，避免同页 history 返回与下一次整页导航竞争。
    if (width < 1024) await page.goBack();
    else await payment.getByRole('button', { name: '取消', exact: true }).click();
    await expect(payment).toHaveCount(0);
  }
});

test('本地存储不可用时仍可即时调整字号', async ({ page }) => {
  await page.addInitScript(key => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function(name, value) { if (name === key) throw new DOMException('存储不可用', 'SecurityError'); return original.call(this, name, value); };
  }, storageKey);
  await page.goto('/settings');
  await page.locator('.font-size-setting[data-device="desktop"]').getByText('特大', { exact: true }).click();
  await expect.poll(() => bodySize(page)).toBe(19.6);
});

import { test, expect, type Page } from '@playwright/test';
import type { AnnualFeeNotice, PagedTransactions } from '../src/api/types';
import { displayPeriod } from '../src/lib/displayDate';
import type { SkinDescriptor } from '../src/skins/types';

test.use({ reducedMotion: 'reduce' });
test.beforeEach(async ({ request }) => {
  await request.post('/__fixture', { data: { reset: true, annualFees: true, authed: true, installed: true, upgrade: null, failNext: null } });
  await request.put('/api/skins/active', { data: { id: 'modern', version: '1.0.0' } });
});

const billRow = (page: Page, id: number) => page.locator('[data-row-key="bill:' + id + '"]');
const summary = (page: Page) => page.getByRole('region', { name: '本账单还款概况' });

for (const skin of ['modern', 'warm-ledger']) for (const mode of ['light', 'dark']) {
  test(`实际年费跟随皮肤主色 / ${skin} / ${mode}`, async ({ page, request }, testInfo) => {
    await request.post('/__fixture', { data: { reset: true, dashboardFeeExample: 'single' } });
    await request.put('/api/skins/active', { data: { id: skin, version: '1.0.0' } });
    const builtins: SkinDescriptor[] = await (await request.get('/api/skins/builtins')).json();
    const manifest = builtins.find(item => item.manifest.id === skin)!.manifest;
    await page.addInitScript(value => localStorage.setItem('appearance.mode', value), mode);
    await page.goto('/');
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
      await expect(page.locator('html')).toHaveAttribute('data-skin', skin + '@1.0.0');
      await expect(page.locator('html')).toHaveAttribute('data-mode', mode);
      await expect(page.locator(width === 390 ? '.mobile-dashboard' : '.page-desktop')).toBeVisible();
      const variant = `${width === 390 ? 'mobile' : 'desktop'}-${mode}` as keyof typeof manifest.variants;
      await expect.poll(() => page.locator('html').evaluate(el => getComputedStyle(el).getPropertyValue('--primary').trim()))
        .toBe(manifest.variants[variant].tokens.primary);
      const banner = page.getByRole('status', { name: '已产生年费' });
      await expect(banner).toContainText('尾号 0988');
      const primary = await banner.evaluate(el => {
        const sample = document.createElement('span');
        sample.style.color = 'var(--primary)';
        el.append(sample);
        const color = getComputedStyle(sample).color;
        sample.remove();
        return color;
      });
      await expect(banner).toHaveCSS('border-left-color', primary);
      await expect(banner.locator('.annual-fee-notice-icon')).toHaveCSS('color', primary);
      await expect(banner.locator('.annual-fee-notice-amount')).toHaveCSS('color', primary);
      // 手机端使用无填充的操作栏按钮，主色在文字上。桌面端仍使用实色主按钮。
      const confirm = banner.getByRole('button', { name: '确认这笔年费' });
      await expect(confirm).toHaveCSS(width === 390 ? 'color' : 'background-color', primary);
      if (width === 390) await expect(confirm).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await expect(page.locator('.home-ledger .annual-fee-tag').first()).toHaveCSS('color', primary);
      await page.screenshot({ path: testInfo.outputPath('annual-fee-' + width + '.png'), animations: 'disabled' });
    }
  });
}

for (const mode of ['light', 'dark']) for (const width of [1440, 1024, 390]) {
  test(`年费标签与交易高亮 ${mode} ${width}`, async ({ page }, testInfo) => {
    await page.addInitScript(value => localStorage.setItem('appearance.mode', value), mode);
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/bills');
    await expect(billRow(page, 104).getByText('含年费 ¥200.00', { exact: true })).toBeVisible();
    await expect(billRow(page, 103).getByText('含年费 USD $12.60', { exact: true })).toBeVisible();
    await expect(billRow(page, 102).getByText('含年费 ¥20.00', { exact: true })).toBeVisible();
    await expect(billRow(page, 101).getByText(/含年费/)).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('bills.png'), fullPage: true, animations: 'disabled' });

    // 从真实列表入口进入桌面弹窗或手机明细页，不能只测孤立标签组件。
    await billRow(page, 104).getByRole('button', { name: '明细', exact: true }).click();
    await expect(summary(page).getByText('含年费 ¥200.00', { exact: true })).toBeVisible();
    const rows = page.locator(width < 1024 ? '.transaction-mobile-card' : '.transaction-table .ant-table-row');
    await expect(rows).toHaveCount(7);
    await expect(rows.filter({ hasText: '信用卡年费' })).toHaveClass(/annual-fee-row/);
    await expect(rows.locator('.ant-tag').filter({ hasText: /^年费$/ })).toHaveCount(1);
    await expect(page.locator('.transaction-content .annual-fee-row')).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('details.png'), fullPage: true, animations: 'disabled' });

    // 明细页发起的还款同样带出年费：电脑弹窗与手机流程都要显示
    await page.locator('.transaction-content').getByRole('button', { name: '还款', exact: true }).click();
    if (width < 1024) {
      await expect(page.locator('.mobile-payment-summary').getByText('含年费', { exact: true })).toBeVisible();
      await expect(page.locator('.mobile-payment-summary').getByText('¥200.00', { exact: true })).toBeVisible();
      await page.locator('.mobile-nav-back-button').click();
    } else {
      const paymentDialog = page.getByRole('dialog', { name: /^标记还款/ });
      await expect(paymentDialog.getByText('含年费', { exact: true })).toBeVisible();
      await expect(paymentDialog.getByText('¥200.00', { exact: true })).toBeVisible();
      await paymentDialog.getByRole('button', { name: '取消', exact: true }).click();
    }

    // 实际年费随完整未还清单展示；示例未配置年费日，不应出现预计年费。
    await page.goto('/');
    const unpaid = page.locator('[id="home-bill:104"]');
    await expect(unpaid.getByText('含年费 ¥200.00', { exact: true })).toBeVisible();
    await expect(page.getByRole('region', { name: '下次出账与免息期' }).getByText('含年费 ¥200.00', { exact: true })).toHaveCount(0);
    await expect(page.getByText('下一笔年费出账', { exact: true })).toHaveCount(0);
    await unpaid.getByRole('button', { name: '标记已还', exact: true }).click();
    if (width < 1024) {
      const flowSummary = page.locator('.mobile-payment-summary');
      await expect(flowSummary.getByText('含年费', { exact: true })).toBeVisible();
      await expect(flowSummary.getByText('¥200.00', { exact: true })).toBeVisible();
    } else {
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByText('含年费', { exact: true })).toBeVisible();
      await expect(dialog.getByText('¥200.00', { exact: true })).toBeVisible();
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
    }
  });
}

for (const width of [1440, 390]) {
  test(`全额减免和兴业同日冲正不要求确认，真实扣款仍可逐笔查看和确认 ${width}`, async ({ page, request }, testInfo) => {
    await request.post('/__fixture', { data: { reset: true, dashboardFeeExample: 'waived' } });
    await page.setViewportSize({ width, height: 900 });
    const failures: string[] = [];
    page.on('pageerror', error => failures.push(error.message));
    page.on('console', message => { if (message.type() === 'error') failures.push(message.text()); });
    page.on('response', response => {
      if (response.url().includes('/api/') && response.status() >= 400) failures.push(response.url());
    });
    const readSummary = () => page.waitForResponse(r => r.url().endsWith('/api/dashboard/summary'));
    const initial = readSummary();
    await page.goto('/');
    expect((await (await initial).json()).annualFeeNotice).toMatchObject({ billId: 104, amount: 100 });
    const banner = page.getByRole('status', { name: '已产生年费' });
    await expect(banner).toContainText('兴业银行');
    await page.screenshot({ path: testInfo.outputPath('notice.png'), animations: 'disabled' });
    await banner.getByRole('button', { name: '查看明细' }).click();
    const rows = page.locator(width === 390 ? '.transaction-mobile-card' : '.transaction-table .ant-table-row');
    await expect(rows).toHaveCount(6);
    await expect(rows.filter({ hasText: '符合条件减免年费' })).toBeVisible();
    await expect(rows.filter({ hasText: '帐户/卡服务费用冲正' })).toBeVisible();
    if (width === 390) await rows.filter({ hasText: '帐户/卡服务费用冲正' }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('details.png'), animations: 'disabled' });
    if (width === 390) await page.locator('.mobile-nav-back-button').click();
    else await page.getByRole('dialog', { name: '账单明细', exact: true }).locator('.ant-modal-close').click();
    const confirm = page.waitForResponse(r => r.url().endsWith('/annual-fee-notice/acknowledge'));
    await banner.getByRole('button', { name: '确认这笔年费' }).click();
    expect(await (await confirm).json()).toMatchObject({ updated: true });
    await expect(banner).toHaveCount(0);
    const refreshed = readSummary();
    await page.reload();
    expect((await (await refreshed).json()).annualFeeNotice).toBeNull();
    await expect(page.locator(width === 390 ? '.mobile-dashboard' : '.page-desktop')).toBeVisible();
    await expect(banner).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('after.png'), animations: 'disabled' });
    expect(failures).toEqual([]);
  });

  test(`确认首页提醒和还款后仍保留账单年费 ${width}`, async ({ page, request }) => {
    await page.setViewportSize({ width, height: 900 });
    const data: PagedTransactions = await (await request.get('/api/transactions?billId=104')).json();
    const bill = data.context!;
    const notice: AnnualFeeNotice = {
      billId: 104, chargeKey: 'a'.repeat(64), bankName: bill.bankName, cardTail: bill.cardLast4,
      period: bill.period, currency: 'CNY', amount: 200,
    };
    // 首页确认沿用独立通知状态；账单与明细继续走实际路由和内存账单。
    let acknowledged = false;
    await page.route('**/api/dashboard/summary', async route => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), annualFeeNotice: acknowledged ? null : notice } });
    });
    await page.route('**/api/dashboard/annual-fee-notice/acknowledge', async route => {
      expect(route.request().postDataJSON()).toEqual({ billId: 104, chargeKey: notice.chargeKey });
      acknowledged = true;
      await route.fulfill({ json: { ok: true } });
    });
    await page.goto('/');
    await page.getByRole('status', { name: '已产生年费' }).getByRole('button', { name: '确认这笔年费', exact: true }).click();
    await expect(page.getByRole('status', { name: '已产生年费' })).toHaveCount(0);
    expect(acknowledged).toBe(true);
    await page.goto('/bills');
    await expect(billRow(page, 104).getByText('含年费 ¥200.00', { exact: true })).toBeVisible();

    await request.put('/api/bills/104/paid', { data: { action: 'partial', paidAmount: 300 } });
    await page.reload();
    await expect(billRow(page, 104).getByText('含年费 ¥200.00', { exact: true })).toBeVisible();
    await billRow(page, 104).getByRole('button', { name: '明细', exact: true }).click();
    await expect(summary(page).getByText('含年费 ¥200.00', { exact: true })).toBeVisible();
    await expect(summary(page)).toContainText('¥980.00');

    await request.put('/api/bills/104/paid', { data: { action: 'full' } });
    await page.goto('/bills?view=history');
    await page.locator('.agenda-history-heading').filter({ has: page.getByText(displayPeriod(bill.period), { exact: true }) }).click();
    await expect(billRow(page, 104).getByText('含年费 ¥200.00', { exact: true })).toBeVisible();
    await billRow(page, 104).getByRole('button', { name: '明细', exact: true }).click();
    await expect(summary(page).getByText('已还清', { exact: true })).toBeVisible();
    await expect(summary(page).getByText('含年费 ¥200.00', { exact: true })).toBeVisible();
    await expect(page.locator('.transaction-content .annual-fee-row')).toHaveCount(1);
  });

  test(`年费概况不依赖明细分页或有无交易 ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/transactions?billId=104&page=2&pageSize=1');
    await expect(summary(page).getByText('含年费 ¥200.00', { exact: true })).toBeVisible();
    await expect(page.locator('.transaction-content .annual-fee-row')).toHaveCount(0);
    await page.goto('/transactions?billId=102');
    await expect(page.getByText('该账单暂无明细', { exact: true })).toBeVisible();
    await expect(summary(page).getByText('含年费 ¥20.00', { exact: true })).toBeVisible();
    await page.goto('/transactions?billId=103');
    await expect(summary(page).getByText('含年费 USD $12.60', { exact: true })).toBeVisible();
    await page.goto('/transactions?billId=101');
    await expect(summary(page).getByText(/含年费/)).toHaveCount(0);
    await page.goto('/transactions?billId=200');
    await expect(summary(page).getByText(/含年费/)).toHaveCount(0);
  });
}

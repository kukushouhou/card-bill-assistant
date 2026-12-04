import { test, expect } from '@playwright/test';
import { formatMoney } from '../src/lib/money';

for (const width of [1440, 390]) {
  test(`标准首页控件、图表及保存行为 ${width}`, async ({ page, request }, testInfo) => {
    test.setTimeout(60_000);
    await request.post('/__fixture', { data: { reset: true, authed: true, installed: true, upgrade: null } });
    await request.put('/api/skins/active', { data: { id: 'warm-ledger', version: '1.0.0' } });
    await page.addInitScript((mode) => localStorage.setItem('appearance.mode', mode), width < 1024 ? 'dark' : 'light');
    await page.setViewportSize({ width, height: 1000 });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/');

    const trend = page.getByRole('region', { name: '月度账单趋势' });
    await expect(page.locator('.dashboard-donut-chart canvas')).toBeVisible();
    await expect(page.getByRole('progressbar', { name: '本期完成率' })).toBeVisible();
    await trend.getByText('柱状', { exact: true }).click();
    const chart = trend.locator('.dashboard-column-chart canvas');
    await expect(chart).toBeVisible();
    const insights = await (await request.get('/api/dashboard/insights')).json();
    const series = insights.trends.byCurrency.CNY.slice(-6);
    const first = series[0];
    // 当前月可能尚无账单，选取真实存在柱体的最后一期验证画布点击。
    const selectedBarIndex = series.findLastIndex((item: { total: number }) => item.total > 0);
    const selectedBar = series[selectedBarIndex];
    const periodSelect = trend.getByRole('combobox', { name: '柱状图账期' });
    await periodSelect.click();
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option').first().click();
    await expect(trend.locator('.dm-readout-amt')).toHaveText(formatMoney(first.total, 'CNY'));
    await chart.scrollIntoViewIfNeeded();
    const box = (await chart.boundingBox())!;
    await chart.click({ position: { x: box.width * (selectedBarIndex + 0.5) / series.length, y: box.height * 0.6 } });
    await expect(trend.locator('.dm-readout-amt')).toHaveText(formatMoney(selectedBar.total, 'CNY'));
    await expect(page.locator('.ant-select-dropdown:visible')).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath(`charts-${width}.png`) });

    await page.locator('[data-tour-id="tour-customize"]').click();
    const stats = page.getByRole('region', { name: '核心概览' }).locator('xpath=ancestor::*[contains(@class,"dm-edit-shell")]');
    const progress = stats.getByRole('checkbox', { name: '本期进度条' });
    const wasChecked = await progress.getAttribute('aria-checked') === 'true';
    await progress.focus();
    await page.keyboard.press('Space');
    await expect(progress).toHaveAttribute('aria-checked', String(!wasChecked));

    const systemSwitch = page.getByRole('switch', { name: '显示卡片与同步' });
    await systemSwitch.click();
    await expect(page.getByRole('region', { name: '卡片档案与同步健康' })).toHaveCount(0);
    await page.getByRole('button', { name: '开启卡片与同步' }).click();
    await expect(page.getByRole('region', { name: '卡片档案与同步健康' })).toBeVisible();

    const todo = page.getByRole('region', { name: '待还与待办' }).locator('xpath=ancestor::*[contains(@class,"dm-edit-shell")]');
    await todo.getByText('设置', { exact: true }).click();
    await todo.getByRole('radiogroup', { name: '列表风格' }).getByText('极简紧凑', { exact: true }).click();
    await page.getByRole('region', { name: '首页模板与布局设置' }).getByRole('button', { name: '完成', exact: true }).click();
    await expect.poll(async () => {
      const bundle = await (await request.get('/api/settings/dashboard-config')).json();
      const modules = bundle[width < 1024 ? 'mobile' : 'desktop'].modules;
      return { progress: modules.find((item: { id: string }) => item.id === 'stats').mProgress, rows: modules.find((item: { id: string }) => item.id === 'unpaid').rowStyle };
    }).toEqual({ progress: !wasChecked, rows: 'compact' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    expect(errors).toEqual([]);
  });
}

test('卡片颜色使用标准单选组并支持方向键，手机账单使用标准动作面板', async ({ page, request }, testInfo) => {
  await request.post('/__fixture', { data: { reset: true, authed: true, installed: true, upgrade: null } });
  await page.goto('/cards');
  await page.getByRole('button', { name: '打开 交通银行（0988）卡片设置' }).click();
  await page.getByRole('menuitem', { name: '编辑', exact: false }).click();
  const palette = page.getByRole('radiogroup', { name: '卡片颜色' });
  await palette.locator('label').nth(4).click();
  await expect(palette.getByRole('radio').nth(4)).toBeChecked();
  await palette.getByRole('radio').nth(4).focus();
  await page.keyboard.press('ArrowRight');
  await expect(palette.getByRole('radio').nth(5)).toBeChecked();
  await page.screenshot({ path: testInfo.outputPath('palette-standard-radio.png') });
  await page.getByRole('dialog', { name: '编辑卡片 - 交通银行（0988）' }).getByRole('button', { name: '确定', exact: true }).click();
  await expect(palette).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/bills');
  await expect(page.locator('.adm-nav-bar')).toBeVisible();
  const row = page.locator('[data-row-key="bill:101"]');
  await row.getByRole('button', { name: '更多', exact: true }).click();
  const actions = page.locator('.adm-action-sheet');
  await expect(actions).toBeVisible();
  await expect(actions.getByRole('option', { name: '标记异常', exact: true })).toBeVisible();
  await expect(actions.getByRole('option', { name: '删除账单', exact: true })).toBeVisible();
  await actions.getByText('取消', { exact: true }).click();
  await expect(actions).toBeHidden();
  await row.getByRole('button', { name: '明细', exact: true }).click();
  await expect(page).toHaveURL(/transactions\?billId=101/);
  await page.locator('.adm-nav-bar .mobile-nav-back-button').click();
  await expect(page).toHaveURL(/\/bills$/);
});

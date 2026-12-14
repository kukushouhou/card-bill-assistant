import { test, expect, type Page } from '@playwright/test';

test.use({ reducedMotion: 'reduce' });
test.beforeEach(async ({ request, page }) => {
  if (process.env.UI_FONT_PRESET === 'extra-large') await page.addInitScript(() => {
    localStorage.setItem('appearance.font-sizes', JSON.stringify({ desktop: 'extra-large', mobile: 'extra-large' }));
  });
  await request.post('/__fixture', { data: { reset: true, authed: true, installed: true, upgrade: null, failNext: null } });
  await request.put('/api/skins/active', { data: { id: 'modern', version: '1.0.0' } });
});
type Source = 'home' | 'bills';
const row = (page: Page, source: Source, id: number) => page.locator(source === 'home' ? `[id="home-bill:${id}"]` : `[data-row-key="bill:${id}"]`);
const form = (page: Page, width: number) => width < 1024 ? page.locator('.mobile-payment-flow') : page.getByRole('dialog', { name: /^标记还款/ });
const entryName = (source: Source) => source === 'home' ? '标记已还' : '还款';
function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}
async function chooseFull(page: Page, width: number) {
  if (width < 1024) await form(page, width).locator('.mobile-payment-actions .adm-list-item-content').first().click();
  else await form(page, width).getByText('全部还清', { exact: true }).click();
}
async function confirm(page: Page, width: number, partial = false) {
  await form(page, width).getByRole('button', { name: width >= 1024 ? /确定$/ : partial ? '保存还款' : '确认登记', exact: true }).click();
  await expect(form(page, width)).toBeHidden();
}

test('手机部分还款首次留空，未编辑可直接退出，保存后回显累计金额', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto('/bills');
  const bill = row(page, 'bills', 102);
  const open = bill.getByRole('button', { name: '还款', exact: true });
  const flow = form(page, 390);
  const amount = flow.getByRole('spinbutton', { name: '累计已还金额' });

  await open.click();
  await flow.getByText('记录部分还款').click();
  await expect(amount).toHaveValue('');
  await expect(amount).toHaveAttribute('placeholder', '0.00');
  await flow.getByRole('button', { name: '上一步' }).click();
  await page.locator('.mobile-nav-back-button').click();
  await expect(flow).toBeHidden();

  await open.click();
  await flow.getByText('记录部分还款').click();
  await amount.pressSequentially('0.01');
  await expect(amount).toHaveValue('0.01');
  await confirm(page, 390, true);
  await expect(bill).toContainText('34.59');

  await open.click();
  await flow.getByText('更正累计已还金额').click();
  await expect(amount).toHaveValue('0.01');
});

for (const source of ['home', 'bills'] as const) for (const width of [1440, 390]) {
  test(`四笔可同时标记，乱序返回只更新各自账单 ${source} ${width}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 950 });
    const ids = [101, 102, 103, 104];
    const holds = new Map(ids.map(id => [id, gate()]));
    const writes: number[] = [];
    let trendReads = 0;
    page.on('request', request => { if (new URL(request.url()).pathname === '/api/bills/trend') trendReads++; });
    await page.route('**/api/bills/*/paid', async route => {
      const id = Number(new URL(route.request().url()).pathname.split('/')[3]);
      writes.push(id);
      await holds.get(id)!.promise;
      await route.continue();
    });
    await page.goto(source === 'home' ? '/' : '/bills');
    if (source === 'home') await expect.poll(() => trendReads).toBeGreaterThan(0);
    const previousTrendReads = trendReads;
    try {
      for (const id of ids) {
        await row(page, source, id).getByRole('button', { name: entryName(source), exact: true }).click();
        await chooseFull(page, width);
        await confirm(page, width);
        await expect(row(page, source, id)).toHaveAttribute('aria-busy', 'true');
        await expect(row(page, source, id).getByRole('button', { name: '正在标记', exact: true })).toBeDisabled();
      }
      await expect.poll(() => writes.length).toBe(4);
      await expect(page.locator('.payment-operation-pending')).toHaveCount(4);
      await page.screenshot({ path: testInfo.outputPath('four-pending.png'), fullPage: true });
      for (const id of [103, 101, 104, 102]) {
        holds.get(id)!.release();
        await expect(row(page, source, id)).toHaveCount(0);
      }
      expect(writes).toEqual(ids);
      expect(trendReads).toBe(previousTrendReads);
    } finally { holds.forEach(hold => hold.release()); }
  });

  test(`标记失败保留金额重试，更新失败不重复标记 ${source} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 950 });
    const bodies: unknown[] = [];
    await page.route('**/api/bills/102/paid', async route => {
      bodies.push(route.request().postDataJSON());
      if (bodies.length === 1) await route.fulfill({ status: 500, json: { error: '暂时无法标记' } });
      else await route.continue();
    });
    await page.goto(source === 'home' ? '/' : '/bills');
    await row(page, source, 102).getByRole('button', { name: entryName(source), exact: true }).click();
    await form(page, width).getByText(width < 1024 ? /记录部分还款|更正累计已还金额/ : '部分已还', { exact: width >= 1024 }).click();
    await form(page, width).getByRole('spinbutton').pressSequentially('12.34');
    await confirm(page, width, true);
    await expect(row(page, source, 102).getByText('标记失败，请重试', { exact: true })).toBeVisible();
    await expect(row(page, source, 101).getByRole('button', { name: entryName(source), exact: true })).toBeEnabled();
    let failRead = true;
    await page.route(source === 'home' ? '**/api/dashboard/work' : '**/api/agenda?*', async route => {
      if (failRead) { failRead = false; await route.fulfill({ status: 500, json: { error: '账单暂时无法读取' } }); }
      else await route.continue();
    });
    await row(page, source, 102).getByRole('button', { name: '重试', exact: true }).click();
    await expect(row(page, source, 102).getByText('已标记，账单更新失败', { exact: true })).toBeVisible();
    await row(page, source, 102).getByRole('button', { name: '重试', exact: true }).click();
    await expect(row(page, source, 102)).toContainText('22.26');
    await expect(row(page, source, 102).getByRole('button', { name: entryName(source), exact: true })).toBeEnabled();
    expect(bodies).toEqual([{ action: 'partial', paidAmount: 12.34 }, { action: 'partial', paidAmount: 12.34 }]);
  });
}

for (const width of [1440, 390]) {
  for (const mode of ['full', 'none'] as const) test(`缺账单补录校验和独立加载 ${mode} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 950 });
    const hold = gate(), bodies: Record<string, unknown>[] = [];
    await page.route('**/api/bills/mark', async route => {
      bodies.push(route.request().postDataJSON()); await hold.promise; await route.continue();
    });
    await page.goto('/bills');
    const missing = page.locator('[data-row-key]').filter({ hasText: '卡尾 6677' });
    await missing.getByRole('button', { name: '还款', exact: true }).click();
    await form(page, width).getByText(mode === 'none' ? '本期无需还款' : width < 1024 ? '已全部还清' : '全部已还清', { exact: width >= 1024 }).click();
    const submit = form(page, width).getByRole('button', { name: width >= 1024 ? /确定$/ : mode === 'full' ? '保存还款' : '确认登记', exact: true });
    if (mode === 'full') {
      await submit.click();
      await expect(form(page, width)).toBeVisible();
      expect(bodies).toHaveLength(0);
      await form(page, width).getByRole('spinbutton').fill('123.45');
    }
    await submit.click();
    await expect(form(page, width)).toBeHidden();
    await expect(missing).toHaveAttribute('aria-busy', 'true');
    await expect(row(page, 'bills', 101).getByRole('button', { name: '还款', exact: true })).toBeEnabled();
    await expect.poll(() => bodies.length).toBe(1);
    hold.release();
    await expect(missing).toHaveCount(0);
    expect(bodies[0]).toMatchObject({ cardId: 3, currency: 'CNY', mode });
    if (mode === 'full') expect(bodies[0].amount).toBe(123.45);
    else expect(bodies[0]).not.toHaveProperty('amount');
  });

  test(`上一笔返回不能关闭下一笔表单 ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 950 });
    const hold = gate();
    await page.route('**/api/bills/101/paid', async route => { await hold.promise; await route.continue(); });
    await page.goto('/bills');
    await row(page, 'bills', 101).getByRole('button', { name: '还款', exact: true }).click();
    await chooseFull(page, width); await confirm(page, width);
    await row(page, 'bills', 102).getByRole('button', { name: '还款', exact: true }).click();
    await form(page, width).getByText(width < 1024 ? /记录部分还款|更正累计已还金额/ : '部分已还', { exact: width >= 1024 }).click();
    await form(page, width).getByRole('spinbutton').fill('10');
    hold.release();
    await expect(row(page, 'bills', 101)).toHaveCount(0);
    await expect(form(page, width)).toBeVisible();
    await expect(form(page, width).getByRole('spinbutton')).toHaveValue('10');
    await confirm(page, width, true);
    await expect(row(page, 'bills', 102)).toContainText('24.60');
  });

  test(`切换页面后保持单笔加载直到新页面更新 ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 950 });
    const write = gate(), read = gate();
    await page.route('**/api/bills/102/paid', async route => { await write.promise; await route.continue(); });
    await page.goto('/');
    await row(page, 'home', 102).getByRole('button', { name: '标记已还', exact: true }).click();
    await chooseFull(page, width); await confirm(page, width);
    await page.getByRole('region', { name: '待还与待办' }).getByRole('button', { name: '全部 ›', exact: true }).click();
    await expect(page).toHaveURL(/\/bills$/);
    await expect(row(page, 'bills', 102).getByRole('button', { name: '正在标记', exact: true })).toBeVisible();
    await expect(row(page, 'bills', 101).getByRole('button', { name: '还款', exact: true })).toBeEnabled();
    let refreshStarted = false;
    await page.route('**/api/agenda?*', async route => { refreshStarted = true; await read.promise; await route.continue(); });
    write.release();
    await expect.poll(() => refreshStarted).toBe(true);
    await expect(row(page, 'bills', 102)).toHaveAttribute('aria-busy', 'true');
    read.release();
    await expect(row(page, 'bills', 102)).toHaveCount(0);
  });

  test(`固定与动态账单各自标记且金额保持正确 ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 950 });
    const hold = gate(), bodies: unknown[] = [];
    await page.route('**/api/reminders/occurrences/*/paid', async route => {
      bodies.push(route.request().postDataJSON()); await hold.promise; await route.continue();
    });
    await page.goto('/bills');
    for (const name of ['每月房租', '电费']) {
      const item = page.locator('[data-row-key]').filter({ hasText: name });
      await item.getByRole('button', { name: '还款', exact: true }).click();
      const modal = width < 1024 ? page.locator('.mobile-payment-flow') : page.getByRole('dialog', { name: /^还款/ });
      if (name === '电费') await modal.getByRole('spinbutton').fill('88.88');
      await modal.getByRole('button', { name: '确认还款', exact: true }).click();
      await expect(modal).toBeHidden();
      await expect(item.getByRole('button', { name: '正在标记', exact: true })).toBeVisible();
    }
    await expect.poll(() => bodies.length).toBe(2);
    hold.release();
    await expect(page.locator('[data-row-key]').filter({ hasText: '每月房租' })).toHaveCount(0);
    await expect(page.locator('[data-row-key]').filter({ hasText: '电费' })).toHaveCount(0);
    expect(bodies).toEqual([{ action: 'paid' }, { action: 'paid', amount: 88.88 }]);
  });
}

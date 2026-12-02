import { test, expect } from '@playwright/test';

test.beforeEach(async ({ request }) => {
  await request.post('/__fixture', { data: { reset: true, authed: true, installed: true, upgrade: null, failNext: null } });
  await request.put('/api/skins/active', { data: { id: 'modern', version: '1.0.0' } });
});

test('电脑套卡打开共用明细弹窗，手机进入明细页并返回原套卡', async ({ page }, testInfo) => {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/cards');
    await page.locator('.bank-card').first().click();
    const detail = width === 390 ? page.locator('.mobile-card-detail') : page.getByRole('dialog').filter({ hasText: '交通银行 · 4 张卡' });
    await expect(detail).toBeVisible();
    await expect(detail.getByRole('button', { name: '标记已还', exact: true })).toHaveCount(0);
    if (width === 390) await detail.locator('[data-row-key="bill:102"] .agenda-row-body').click();
    else await detail.locator('[data-row-key="bill:102"]').getByRole('button', { name: /^\d+月$/ }).click();
    if (width === 390) await expect(page).toHaveURL(/billId=102/);
    else await expect(page).toHaveURL(/\/cards$/);
    await expect(page.getByText('该账单暂无明细', { exact: true })).toBeVisible();
    if (width === 390) await page.locator('.mobile-nav-back-button').click();
    else await page.getByRole('dialog', { name: '账单明细', exact: true }).locator('.ant-modal-close').click();
    await expect(detail).toBeVisible();
    await expect(detail.locator('[data-row-key="bill:102"]').getByText('卡尾 2233', { exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('card-detail-' + width + '.png'), fullPage: true });
  }
});

test('提醒编辑保留管理来源与取消草稿，两端可用', async ({ page }) => {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 }); await page.goto('/bills');
    await page.getByRole('button', { name: '自定义账单/提醒', exact: false }).click();
    const manager = width === 390 ? page.locator('section[aria-label="自定义账单/提醒"]') : page.locator('.custom-reminder-manager-modal');
    await expect(manager).toBeVisible();
    await manager.getByRole('button', { name: '编辑', exact: true }).first().click();
    const form = page.locator('.custom-reminder-form');
    await form.getByLabel('名称', { exact: false }).fill('每月房租 · 调整');
    const editor = width === 390 ? page.locator('section[aria-label="编辑提醒"]') : page.locator('.custom-reminder-form-modal');
    await editor.getByRole('button', { name: width === 390 ? '保存' : '确定', exact: true }).click();
    await expect(editor).toHaveCount(0);
    await expect(manager.getByText('每月房租 · 调整', { exact: true })).toBeVisible();
    await manager.getByRole('button', { name: '编辑', exact: true }).first().click();
    await page.locator('.custom-reminder-form').getByLabel('名称', { exact: false }).fill('不会保存的草稿');
    await editor.getByRole('button', { name: '取消', exact: true }).click();
    await expect(editor.getByText('放弃未保存的修改？', { exact: true })).toBeVisible();
    await editor.getByRole('button', { name: '放弃修改', exact: true }).click();
    await expect(manager.getByText('每月房租 · 调整', { exact: true })).toBeVisible();
  }
});

test('还款按钮不跳转，连续确认只写一次，已还进入历史组', async ({ page }) => {
  await page.goto('/bills');
  let calls = 0;
  await page.route('**/api/bills/101/paid', async route => { calls++; await new Promise(resolve => setTimeout(resolve, 250)); await route.continue(); });
  const row = page.locator('[data-row-key="bill:101"]');
  const period = await row.getByRole('button', { name: /^\d+月$/ }).innerText();
  await row.getByRole('button', { name: '还款', exact: true }).click();
  await expect(page).toHaveURL(/\/bills$/);
  const modal = page.getByRole('dialog');
  await modal.getByText('全部还清', { exact: true }).click();
  await modal.getByRole('button', { name: '确定', exact: true }).dblclick();
  await expect(row).toHaveCount(0); expect(calls).toBe(1);
  await page.getByText('历史', { exact: true }).click();
  await page.locator('.agenda-history-heading').filter({ has: page.getByText(period, { exact: true }) }).click();
  await expect(page.getByRole('row').filter({ hasText: '卡尾 0988' }).getByText('已还清', { exact: true })).toBeVisible();
});

test('邮箱测试不保存，日志带账户，进度退出后可从全局重开', async ({ page }) => {
  let saved = 0;
  page.on('request', request => { if (request.method() === 'PUT' && /\/api\/email\/accounts\/1$/.test(request.url())) saved++; });
  await page.goto('/email'); await page.getByRole('button', { name: '编辑', exact: true }).click();
  const editor = page.getByRole('dialog');
  await editor.getByLabel('登录账号', { exact: false }).fill('draft@example.test');
  await editor.getByRole('button', { name: '测试连接', exact: true }).click();
  await expect(page.getByText('连接成功，收件箱共 24 封邮件')).toBeVisible();
  expect(saved).toBe(0); await expect(editor.getByLabel('登录账号', { exact: false })).toHaveValue('draft@example.test');
  await editor.getByRole('button', { name: '取消', exact: true }).click(); await editor.getByRole('button', { name: '放弃修改', exact: true }).click();
  await page.getByRole('button', { name: '同步', exact: false }).filter({ hasNotText: '重新' }).first().click();
  await page.getByRole('button', { name: '查看日志', exact: true }).click();
  const requests: string[] = []; page.on('request', request => requests.push(request.url()));
  await expect(page.getByText('信用卡电子账单', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '返回邮箱账户' }).click();
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await page.getByRole('button', { name: '拉取完整历史邮件', exact: true }).click();
  await expect(page.getByRole('dialog').getByText('任务将在后台继续，可离开此页面后从任务条返回查看。')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: '返回邮箱绑定' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.locator('.desktop-header-actions').getByRole('button', { name: '历史拉取进度' }).click();
  await expect(page.getByRole('dialog').getByText(/33.3%/)).toBeVisible();
});

test('手机端邮箱首次绑定平滑衔接历史引导，重新同步与日志发件人展示正常', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/email');
  await page.getByRole('button', { name: /重新同步$/ }).click();
  await expect(page.locator('.mobile-flow-footer .mobile-flow-action-row')).toBeVisible();
  await page.getByRole('button', { name: '开始重新同步', exact: true }).click();
  await expect(page.getByText('重新同步完成')).toBeVisible();

  await page.getByRole('button', { name: /绑定邮箱$/ }).click();
  await page.getByLabel('邮箱地址', { exact: false }).fill('mobile@example.test');
  await page.getByLabel('IMAP 服务器', { exact: false }).fill('imap.example.test');
  await page.getByLabel('登录账号', { exact: false }).fill('mobile@example.test');
  await page.getByLabel('授权码 / 密码', { exact: false }).fill('secret-code');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByText('是否拉取历史账单邮件？')).toBeVisible();
  await expect(page.locator('.mobile-flow-footer .mobile-flow-action-row')).toBeVisible();
  await page.getByRole('button', { name: '暂不拉取', exact: true }).click();

  await page.getByRole('tab', { name: '同步日志' }).click();
  await expect(page.getByText('bank@example.test')).toBeVisible();
});

test('通知渠道编辑取消保留草稿，放弃后不改变实例', async ({ page, request }) => {
  await request.post('/api/settings/notification-channels', { data: { type: 'bark', name: '我的手机', config: { url: 'https://example.test/saved' } } });
  await page.goto('/settings');
  await page.locator('.notification-channel-list').getByRole('button', { name: '编辑', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '编辑通知渠道', exact: true });
  await editor.getByLabel('推送地址', { exact: true }).fill('https://example.test/draft');
  await editor.getByRole('button', { name: '取消', exact: true }).click();
  await expect(editor.getByText('放弃未保存的修改？', { exact: true })).toBeVisible();
  await editor.getByRole('button', { name: '取消', exact: true }).click();
  await expect(editor.getByLabel('推送地址', { exact: true })).toHaveValue('https://example.test/draft');
  await editor.getByRole('button', { name: '取消', exact: true }).click();
  await editor.getByRole('button', { name: '放弃修改', exact: true }).click();
  const settings = await (await request.get('/api/settings')).json();
  expect(settings.notifications.channels[0]).toMatchObject({ name: '我的手机', config: { url: 'https://example.test/saved' } });
});

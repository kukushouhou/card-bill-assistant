import { test, expect } from '@playwright/test';

test.beforeEach(async ({ request }) => {
  await request.post('/__fixture', { data: { reset: true, authed: true, installed: true, upgrade: null, failNext: null } });
  await request.put('/api/skins/active', { data: { id: 'modern', version: '1.0.0' } });
});

test('桌面卡片排序下拉可选择', async ({ page }) => {
  await page.goto('/cards');
  await page.getByRole('combobox', { name: '卡片排序方式' }).click();
  await expect(page.locator('.ant-select-dropdown:visible')).toBeVisible();
  await page.locator('.ant-select-item-option').filter({ hasText: '出账日排序' }).click();
  await expect(page.locator('.ant-select').filter({ has: page.getByRole('combobox', { name: '卡片排序方式' }) })).toContainText('出账日排序');
  await expect(page.locator('.ant-select-dropdown:visible')).toHaveCount(0);
});

test('桌面卡片齿轮菜单可编辑', async ({ page }) => {
  await page.goto('/cards');
  await page.getByRole('button', { name: '打开 交通银行（0988）卡片设置' }).click();
  await page.getByRole('menuitem', { name: '编辑', exact: false }).click();
  await expect(page.getByRole('dialog', { name: '编辑卡片 - 交通银行（0988）' })).toBeVisible();
});

test('桌面邮箱重新同步可选择范围执行、失败自动回退，且首次绑定引导与编辑内历史补拉门禁生效', async ({ page, request }) => {
  await page.goto('/email');

  // 1. 重新同步：选择近 1 个月原地重同步
  await page.getByRole('button', { name: /重新同步$/ }).click();
  const dialog = page.getByRole('dialog', { name: /重新同步 -/ });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('radio', { name: /最近 3 个月/ })).toHaveAttribute('aria-checked', 'true');
  await dialog.getByRole('radio', { name: /最近 1 个月/ }).click();
  await expect(dialog.getByRole('radio', { name: /最近 1 个月/ })).toHaveAttribute('aria-checked', 'true');
  await dialog.getByRole('button', { name: '开始重新同步', exact: true }).click();
  await expect(page.getByText('重新同步完成')).toBeVisible();
  await expect(dialog).toHaveCount(0);

  // 2. 全量重新同步启动失败时自动回退关闭进度页，不残留假成功 0/0 进度弹窗
  await request.post('/__fixture', { data: { failNext: '/api/email/accounts/1/resync' } });
  await page.getByRole('button', { name: /重新同步$/ }).click();
  const allDialog = page.getByRole('dialog', { name: /重新同步 -/ });
  await allDialog.getByRole('radio', { name: /全部邮件/ }).click();
  await allDialog.getByRole('button', { name: '开始重新同步', exact: true }).click();
  await expect(page.getByText('请求暂时失败，请重试')).toBeVisible();
  await expect(page.getByRole('dialog', { name: /历史拉取/ })).toHaveCount(0);

  // 3. 编辑既有邮箱：未保存草稿或停用状态均禁用「拉取完整历史邮件」
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  const editModal = page.getByRole('dialog', { name: /编辑邮箱 -/ });
  const pullBtn = editModal.getByRole('button', { name: '拉取完整历史邮件', exact: true });
  await expect(pullBtn).toBeEnabled();
  await editModal.getByLabel('登录账号', { exact: false }).fill('changed@example.test');
  await expect(pullBtn).toBeDisabled();
  await editModal.getByRole('button', { name: '取消', exact: true }).click();
  await editModal.getByRole('button', { name: '放弃修改', exact: true }).click();

  await page.getByRole('switch').first().click();
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await expect(page.getByRole('dialog', { name: /编辑邮箱 -/ }).getByRole('button', { name: '拉取完整历史邮件', exact: true })).toBeDisabled();
  await page.getByRole('dialog', { name: /编辑邮箱 -/ }).getByRole('button', { name: '取消', exact: true }).click();
  await page.getByRole('switch').first().click();

  // 4. 首次绑定新邮箱弹出历史补拉引导并可立即启动全量历史拉取
  await page.getByRole('button', { name: /绑定邮箱$/ }).click();
  const bindModal = page.getByRole('dialog', { name: '绑定邮箱账户' });
  await bindModal.getByLabel('邮箱地址', { exact: false }).fill('second@example.test');
  await bindModal.getByLabel('IMAP 服务器', { exact: false }).fill('imap.example.test');
  await bindModal.getByLabel('登录账号', { exact: false }).fill('second@example.test');
  await bindModal.getByLabel('授权码 / 密码', { exact: false }).fill('secret-code');
  await bindModal.getByRole('button', { name: '保存', exact: true }).click();

  const firstBindPrompt = page.getByRole('dialog', { name: '是否拉取历史账单邮件？' });
  await expect(firstBindPrompt).toBeVisible();
  await firstBindPrompt.getByRole('button', { name: '立即拉取全部历史', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '历史拉取 - second@example.test' })).toBeVisible();
});

test('桌面可应用温润账本', async ({ page }) => {
  await page.goto('/settings');
  await page.locator('.skin-library-item').filter({ hasText: '温润账本' }).getByRole('button', { name: '应用', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-skin', 'warm-ledger@1.0.0');
});

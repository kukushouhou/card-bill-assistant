import { test, expect } from '@playwright/test';

test.beforeEach(async ({ request }) => {
  await request.post('/__fixture', { data: { reset: true, authed: false, installed: true, upgrade: null, failNext: null } });
});

test('数据库状态查询失败不进入安装，重试恢复原登录流程', async ({ page }) => {
  let unavailable = true;
  await page.route('**/api/setup/status', route => unavailable
    ? route.fulfill({ status: 503, json: { error: '暂时无法读取数据库状态，请稍后重试' } })
    : route.continue());
  await page.goto('/');
  await expect(page.getByText('连接暂未就绪', { exact: true })).toBeVisible();
  await expect(page.getByText('环境检查', { exact: true })).toHaveCount(0);
  unavailable = false;
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await expect(page.getByLabel('密码', { exact: true })).toBeVisible();
  await expect(page.getByText('环境检查', { exact: true })).toHaveCount(0);
});

test('旧版本返回的数据库不可用状态同样不能触发首次安装', async ({ page }) => {
  await page.route('**/api/setup/status', route => route.fulfill({ json: { installed: false, dbOk: false, installedAt: null } }));
  await page.goto('/');
  await expect(page.getByText('连接暂未就绪', { exact: true })).toBeVisible();
  await expect(page.getByText('环境检查', { exact: true })).toHaveCount(0);
});

test('网络异常不进入安装，网络恢复后可重试', async ({ page }) => {
  let unavailable = true;
  await page.route('**/api/setup/status', route => unavailable ? route.abort('failed') : route.continue());
  await page.goto('/');
  await expect(page.getByText('连接暂未就绪', { exact: true })).toBeVisible();
  await expect(page.getByText('暂时无法连接服务，请稍后重试', { exact: true })).toBeVisible();
  await expect(page.getByText('环境检查', { exact: true })).toHaveCount(0);
  unavailable = false;
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await expect(page.getByLabel('密码', { exact: true })).toBeVisible();
});

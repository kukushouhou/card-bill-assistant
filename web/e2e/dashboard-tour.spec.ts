import { test, expect, type Locator } from '@playwright/test';

// 保留真实滚动条，覆盖首页数据加载后可用宽度缩小的桌面场景。
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

async function expectSpotlightAligned(target: Locator) {
  await expect.poll(() => target.evaluate((element) => {
    const targetRect = element.getBoundingClientRect();
    const placeholder = document.querySelector('.ant-tour-target-placeholder')!.getBoundingClientRect();
    const hole = document.querySelector('.ant-tour-mask mask rect[fill="black"]')!;
    const pop = document.querySelector<HTMLElement>('.ant-tour.dashboard-tour')!;
    const popup = pop.getBoundingClientRect();
    const arrow = pop.querySelector('.ant-tour-arrow')!.getBoundingClientRect();
    return Math.max(
      Math.abs(placeholder.left - targetRect.left + 5),
      Math.abs(placeholder.top - targetRect.top + 5),
      Math.abs(placeholder.width - targetRect.width - 10),
      Math.abs(placeholder.height - targetRect.height - 10),
      Math.abs(Number(hole.getAttribute('x')) - placeholder.left),
      Math.abs(Number(hole.getAttribute('y')) - placeholder.top),
      Math.abs(Number(hole.getAttribute('width')) - placeholder.width),
      Math.abs(Number(hole.getAttribute('height')) - placeholder.height),
      -popup.left, -popup.top, popup.right - innerWidth, popup.bottom - innerHeight,
      /ant-tour-placement-(right|left)/.test(pop.className)
        // 贴边目标的高亮留白会被视口裁剪，标准箭头按可见高亮区域的中心避让。
        ? Math.abs(arrow.top + arrow.height / 2 - (Math.max(0, placeholder.top) + Math.min(innerHeight, placeholder.bottom)) / 2)
        : Math.abs(arrow.left + arrow.width / 2 - (Math.max(0, placeholder.left) + Math.min(innerWidth, placeholder.right)) / 2),
    );
  }), { message: '标准引导的高亮区域、遮罩开口和箭头应一起对准当前目标' }).toBeLessThanOrEqual(1.5);
}

test('首页数据延后加载时，标准引导锁定背景并准确框住自定义按钮', async ({ page, request }, testInfo) => {
  await request.post('/__fixture', {
    data: { reset: true, authed: true, installed: true, upgrade: null, failNext: null, tourSeen: [] },
  });
  await request.put('/api/skins/active', { data: { id: 'warm-ledger', version: '1.0.0' } });
  await page.addInitScript(() => localStorage.setItem('appearance.mode', 'light'));
  await page.setViewportSize({ width: 1440, height: 1080 });

  let releaseData!: () => void;
  const dataReady = new Promise<void>((resolve) => { releaseData = resolve; });
  await page.route('**/api/dashboard/**', async (route) => {
    await dataReady;
    await route.continue();
  });
  try {
    await page.goto('/');
    await expect(page.locator('.ant-tour.dashboard-tour')).toBeVisible();
    const target = page.locator('[data-tour-id="tour-customize"]');
    await expectSpotlightAligned(target);
    const initialLeft = await target.evaluate((element) => element.getBoundingClientRect().left);
    expect(await page.evaluate(() => document.documentElement.clientWidth)).toBe(1440);

    // 模拟晚于原来 120ms 补测的接口返回；不能靠固定延时侥幸避开布局变化。
    await page.waitForTimeout(300);
    releaseData();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(1080);
    expect(await page.evaluate(() => getComputedStyle(document.body).overflowY)).toBe('hidden');
    await expect.poll(() => target.evaluate((element) => element.getBoundingClientRect().left)).toBe(initialLeft);
    await expectSpotlightAligned(target);
    await page.screenshot({ path: testInfo.outputPath('tour-late-scrollbar.png') });

    await page.setViewportSize({ width: 1200, height: 900 });
    await expectSpotlightAligned(target);
    await page.mouse.move(900, 500);
    await page.mouse.wheel(0, 400);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await expectSpotlightAligned(target);
  } finally {
    releaseData();
  }
});

test('首次进入首页按高频顺序聚光箭头引导，跨端自动去重且双端配置独立保存', async ({ page, request }, testInfo) => {
  const consoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(`${msg.text()} [${msg.location().url}]`);
  });
  page.on('pageerror', (err) => consoleErrors.push(err.message));

  await request.post('/__fixture', {
    data: { reset: true, authed: true, installed: true, upgrade: null, failNext: null, tourSeen: [] },
  });
  await request.put('/api/skins/active', { data: { id: 'modern', version: '1.0.0' } });
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('__init_mode')) {
      localStorage.setItem('appearance.mode', 'light');
      sessionStorage.setItem('__init_mode', '1');
    }
  });

  // 1. 电脑端首次进入：1/4 自定义电脑端首页 -> 2/4 账单中心 -> 3/4 账单明细 -> 4/4 卡片管理
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const tour = page.locator('.ant-tour.dashboard-tour');
  await expect(tour).toBeVisible();
  await expect(tour.getByTestId('dashboard-tour-step')).toHaveText('1 / 4');
  await expect(tour).toContainText('自定义电脑端首页');
  await expectSpotlightAligned(page.locator('[data-tour-id="tour-customize"]'));
  await page.screenshot({ path: testInfo.outputPath('tour-pc-step1.png'), animations: 'disabled' });

  await tour.getByRole('button', { name: '下一步' }).click();
  await expect(tour.getByTestId('dashboard-tour-step')).toHaveText('2 / 4');
  await expect(tour).toContainText('账单中心');
  await expectSpotlightAligned(page.getByRole('menuitem', { name: '账单中心' }));

  await tour.getByRole('button', { name: '下一步' }).click();
  await expect(tour.getByTestId('dashboard-tour-step')).toHaveText('3 / 4');
  await expect(tour).toContainText('账单明细');
  await expectSpotlightAligned(page.getByRole('menuitem', { name: '账单明细' }));

  await tour.getByRole('button', { name: '下一步' }).click();
  await expect(tour.getByTestId('dashboard-tour-step')).toHaveText('4 / 4');
  await expect(tour).toContainText('卡片管理');
  await expectSpotlightAligned(page.getByRole('menuitem', { name: '卡片管理' }));

  await tour.getByRole('button', { name: '完成' }).click();
  await expect(tour).toHaveCount(0);

  // 2. 打开电脑端自定义：选择模板后手动改动排列，自动切换为「自定义」
  await page.locator('[data-tour-id="tour-customize"]').click();
  const presetGroup = page.getByRole('radiogroup', { name: '首页模板' });
  await presetGroup.getByText('还款优先', { exact: true }).click();
  await page.getByRole('radiogroup', { name: '排列' }).getByText('三列瀑布', { exact: true }).click();
  await expect(presetGroup).toContainText('自定义');
  await page.screenshot({ path: testInfo.outputPath('pc-customize-auto-custom.png'), animations: 'disabled' });
  await presetGroup.getByText('全能总览', { exact: true }).click();
  await page.getByRole('region', { name: '首页模板与布局设置' }).getByRole('button', { name: '完成' }).click();

  // 3. 手机端首次进入：已讲过的账单/卡片不重复提示，仅提示 1/2 手机端独立首页 -> 2/2 更多功能
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(tour).toBeVisible();
  await expect(tour.getByTestId('dashboard-tour-step')).toHaveText('1 / 2');
  await expect(tour).toContainText('手机端独立首页');
  await expect(tour).toContainText('不会影响电脑端布局');
  await expectSpotlightAligned(page.locator('[data-tour-id="tour-customize"]'));
  await page.screenshot({ path: testInfo.outputPath('tour-mobile-step1.png'), animations: 'disabled' });

  await tour.getByRole('button', { name: '下一步' }).click();
  await expect(tour.getByTestId('dashboard-tour-step')).toHaveText('2 / 2');
  await expect(tour).toContainText('更多功能');
  await expectSpotlightAligned(page.locator('.adm-tab-bar-item').filter({ has: page.locator('[data-tour-id="tour-more"]') }));
  await tour.getByRole('button', { name: '完成' }).click();

  // 4. 手机端「更多」（方案 A 圆角分组列表）：浅色/深色切换、窄屏防溢出与四项子页面往返
  await page.locator('[data-tour-id="tour-more"]').click();
  const moreSection = page.getByRole('region', { name: '更多功能' });
  await expect(moreSection).toBeVisible();
  await expect(moreSection.locator('.mobile-more-brand-sub')).toContainText('上次同步');
  await page.screenshot({ path: testInfo.outputPath('mobile-more-light.png'), animations: 'disabled' });

  const hasOverflow390 = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(hasOverflow390).toBe(false);

  await moreSection.locator('.mobile-more-appearance').getByText('深色', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-mode', 'dark');
  await page.screenshot({ path: testInfo.outputPath('mobile-more-dark.png'), animations: 'disabled' });

  await page.setViewportSize({ width: 340, height: 780 });
  const hasOverflow340 = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(hasOverflow340).toBe(false);
  await page.screenshot({ path: testInfo.outputPath('mobile-more-narrow-dark.png'), animations: 'disabled' });

  await page.setViewportSize({ width: 390, height: 844 });
  await moreSection.locator('.mobile-more-appearance').getByText('浅色', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-mode', 'light');

  await moreSection.getByRole('button', { name: '账单明细' }).click();
  await expect(page).toHaveURL(/\/transactions$/);
  // 在 /transactions 页直接点底栏「更多」时，顶栏应切回「更多」且底栏激活「更多」
  await page.locator('[data-tour-id="tour-more"]').click();
  await expect(moreSection).toBeVisible();
  await expect(page.locator('.mobile-nav-back-button')).toHaveCount(0);
  await expect(page.locator('[data-tour-id="tour-more"]')).toHaveAttribute('aria-current', 'page');
  await moreSection.getByRole('button', { name: '账单明细' }).click();
  await expect(page).toHaveURL(/\/transactions$/);
  await page.locator('.mobile-nav-back-button').click();
  await expect(moreSection).toBeVisible();

  for (const [label, urlPattern] of [
    ['邮箱绑定', /\/email$/],
    ['解析器中心', /\/parsers$/],
    ['系统设置', /\/settings$/],
  ] as const) {
    await moreSection.getByRole('button', { name: label }).click();
    await expect(page).toHaveURL(urlPattern);
    await page.locator('[data-tour-id="tour-more"]').click();
    await expect(moreSection).toBeVisible();
  }

  await page.getByRole('button', { name: '首页' }).click();

  // 验证 340px 极窄手机屏下首页 8 模块全开无横向溢出
  await page.setViewportSize({ width: 340, height: 780 });
  await expect(page.getByRole('region', { name: '待还与待办' })).toBeVisible();
  const homeOverflow340 = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(homeOverflow340).toBe(false);
  await page.setViewportSize({ width: 390, height: 844 });

  // 5. 手机端切为「极简专注」不影响电脑端 8 模块
  await page.locator('[data-tour-id="tour-customize"]').click();
  await page.getByRole('radiogroup', { name: '首页模板' }).getByText('极简专注', { exact: true }).click();
  await page.getByRole('region', { name: '首页模板与布局设置' }).getByRole('button', { name: '完成' }).click();
  await page.screenshot({ path: testInfo.outputPath('mobile-minimal.png'), animations: 'disabled' });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.getByRole('region', { name: '卡片档案与同步健康' })).toBeVisible();
  await expect(tour).toHaveCount(0);
  expect(consoleErrors).toEqual([]);
});

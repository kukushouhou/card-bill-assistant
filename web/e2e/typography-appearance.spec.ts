import { test, expect } from '@playwright/test';

for (const width of [360, 390]) test(`手机外观控件三档字号下等宽、等高并垂直居中 ${width}`, async ({ page, request }, testInfo) => {
  test.setTimeout(90_000);
  await request.post('/__fixture', { data: { reset: true, authed: true, installed: true, upgrade: null, failNext: null } });
  await request.put('/api/skins/active', { data: { id: 'modern', version: '1.0.0' } });
  await page.setViewportSize({ width, height: 1000 });
  await page.goto('/cards');
  await page.locator('[data-tour-id="tour-more"]').click();
  const card = page.locator('.mobile-more-appearance-card');
  for (const [preset, label] of [['standard', '标准'], ['large', '大'], ['extra-large', '特大']]) {
    await card.getByRole('radiogroup', { name: '手机端字体大小' }).getByText(label, { exact: true }).click();
    for (const [mode, label] of [['light', '浅色'], ['dark', '深色']]) {
      await card.getByRole('radiogroup', { name: '明暗模式' }).getByText(label, { exact: true }).click();
      await expect(page.locator('html')).toHaveAttribute('data-mode', mode);
      const layout = await card.evaluate(element => {
        const groups = [...element.querySelectorAll('.ant-segmented')].map(node => node.getBoundingClientRect().toJSON());
        const labels = [...element.querySelectorAll('.ant-segmented-item-label')].map(node => {
          const range = document.createRange(); range.selectNodeContents(node);
          const text = range.getBoundingClientRect(); const bounds = node.getBoundingClientRect();
          return { height: bounds.height, offset: Math.abs((text.top + text.bottom - bounds.top - bounds.bottom) / 2), fontSize: getComputedStyle(node).fontSize, overflow: node.scrollWidth - node.clientWidth };
        });
        return { groups, labels };
      });
      expect(Math.abs(layout.groups[0].width - layout.groups[1].width)).toBeLessThan(1);
      expect(Math.abs(layout.groups[0].height - layout.groups[1].height)).toBeLessThan(1);
      expect(new Set(layout.labels.map(item => item.fontSize)).size).toBe(1);
      for (const item of layout.labels) { expect(item.height).toBeGreaterThanOrEqual(44); expect(item.offset).toBeLessThan(3); expect(item.overflow).toBeLessThanOrEqual(1); }
      await card.screenshot({ path: testInfo.outputPath(`appearance-${width}-${preset}-${mode}.png`), animations: 'disabled' });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    }
  }
});

import express from 'express';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';
import { ApiError } from '../src/lib/errors';
import { today } from '../src/lib/dates';
import agenda from '../src/routes/agenda.routes';
import dashboard from '../src/routes/dashboard.routes';
import bills from '../src/routes/bills.routes';
import reminders from '../src/routes/reminders.routes';
import settings from '../src/routes/settings.routes';

// 留一条应当有期次的启用规则；只提供读取方法，查询中意外启动写事务就会失败。
vi.mock('../src/lib/prisma', () => ({ prisma: {
  card: { findMany: async () => [] }, bill: { findMany: async () => [] },
  billTransaction: { findMany: async () => [] }, mailLog: { findMany: async () => [] },
  notificationChannel: { count: async () => 0 }, notifyLog: { count: async () => 0 },
  emailAccount: { findMany: async () => [] }, appSetting: { findUnique: async () => null, findMany: async () => [] },
  customReminder: { findMany: async () => [{
    id: 1, name: '测试提醒', type: 'daily', interval: 1, anchorDate: today(), daysBefore: [0], enabled: true,
  }] }, customReminderOccurrence: { findMany: async () => [] },
} }));
vi.mock('../src/routes/middleware', () => ({ requireAuth: (_req: unknown, _res: unknown, next: () => void) => next() }));

it('首页、账单与日程并发读取时，不会因为期次尚未生成而尝试写库', async () => {
  const app = express();
  app.use(express.json());
  app.use('/dashboard', dashboard);
  app.use('/bills', bills);
  app.use('/reminders', reminders);
  app.use('/agenda', agenda);
  app.use('/settings', settings);
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err instanceof ApiError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err && typeof err === 'object' && 'issues' in err && Array.isArray((err as { issues: unknown }).issues)) {
      res.status(400).json({ error: '校验失败' });
      return;
    }
    res.status(500).json({ error: '服务器内部错误' });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    const paths = [
      '/dashboard/summary', '/dashboard/work', '/dashboard/schedule', '/dashboard/insights',
      '/settings/dashboard-config', '/bills', '/bills/summary', '/bills/trend?months=6&currency=CNY',
      '/reminders/todos', '/reminders/today', '/reminders/upcoming?days=14', '/agenda?view=today', '/agenda?view=upcoming',
    ];
    await Promise.all(paths.map(async path => {
      const response = await fetch(base + path);
      expect(response.status, path).toBe(200);
      await response.json();
    }));

    // 验证 Zod 4 superRefine 下传入非法日历日期返回 HTTP 400 而非 500
    for (const badEndpoint of ['/reminders/custom', '/reminders/custom/preview']) {
      const badRes = await fetch(base + badEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: '非法日期测试',
          businessType: 'general',
          type: 'once',
          specificDate: '2026-02-30',
        }),
      });
      expect(badRes.status, badEndpoint).toBe(400);
    }

    // 验证非法账单期次与越界年份在路由层返回 400 而非触发 Invalid Date / DB 溢出 500
    const badMark = await fetch(base + '/bills/mark', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cardId: 1, period: '2026-13', mode: 'none' }),
    });
    expect(badMark.status).toBe(400);

    const badUpcoming = await fetch(base + '/reminders/upcoming?date=9999-12-15');
    expect(badUpcoming.status).toBe(400);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

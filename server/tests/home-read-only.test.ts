import express from 'express';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';
import { today } from '../src/lib/dates';
import agenda from '../src/routes/agenda.routes';
import dashboard from '../src/routes/dashboard.routes';
import bills from '../src/routes/bills.routes';
import reminders from '../src/routes/reminders.routes';

// 留一条应当有期次的启用规则；只提供读取方法，查询中意外启动写事务就会失败。
vi.mock('../src/lib/prisma', () => ({ prisma: {
  card: { findMany: async () => [] }, bill: { findMany: async () => [] },
  emailAccount: { findMany: async () => [] }, appSetting: { findUnique: async () => null },
  customReminder: { findMany: async () => [{
    id: 1, name: '测试提醒', type: 'daily', interval: 1, anchorDate: today(), daysBefore: [0], enabled: true,
  }] }, customReminderOccurrence: { findMany: async () => [] },
} }));
vi.mock('../src/routes/middleware', () => ({ requireAuth: (_req: unknown, _res: unknown, next: () => void) => next() }));

it('首页、账单与日程并发读取时，不会因为期次尚未生成而尝试写库', async () => {
  const app = express();
  app.use('/dashboard', dashboard);
  app.use('/bills', bills);
  app.use('/reminders', reminders);
  app.use('/agenda', agenda);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    const paths = ['/dashboard/summary', '/bills', '/bills/summary', '/bills/trend?months=6&currency=CNY',
      '/reminders/todos', '/reminders/today', '/reminders/upcoming?days=14', '/agenda?view=today', '/agenda?view=upcoming'];
    await Promise.all(paths.map(async path => {
      const response = await fetch(base + path);
      expect(response.status, path).toBe(200);
      await response.json();
    }));
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

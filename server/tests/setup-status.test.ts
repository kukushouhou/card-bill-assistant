import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';

const db = vi.hoisted(() => ({ findUnique: vi.fn(), adminCount: vi.fn(), transaction: vi.fn() }));
vi.mock('../src/lib/prisma', () => ({ prisma: { appSetting: { findUnique: db.findUnique }, admin: { count: db.adminCount }, $transaction: db.transaction } }));
import router from '../src/routes/setup.routes';

let server: http.Server;
let address: string;
beforeAll(async () => {
  const app = express(); app.use(express.json()); app.use('/api/setup', router);
  app.use((error: any, _req: any, res: any, _next: any) => res.status(error.status ?? 500).json({ error: error.message }));
  server = app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
  address = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
});
afterAll(async () => { await new Promise<void>(resolve => server.close(() => resolve())); });
beforeEach(() => { vi.clearAllMocks(); });

describe('安装状态的真实 HTTP 错误边界', () => {
  it('成功查询且没有记录，才返回首次安装', async () => {
    db.findUnique.mockResolvedValue(null);
    const response = await fetch(address + '/api/setup/status');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ installed: false, dbOk: true, installedAt: null });
  });
  it('认证、连接或查询失败返回 503，不伪造未安装状态，也不泄露驱动细节', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      db.findUnique.mockRejectedValue(Object.assign(new Error('synthetic-sensitive-driver-detail'), { code: 'P2010' }));
      const response = await fetch(address + '/api/setup/status');
      expect(response.status).toBe(503);
      const body = await response.json();
      expect(body).toEqual({ error: '暂时无法读取数据库状态，请稍后重试' });
      expect(body).not.toHaveProperty('installed');
      expect(JSON.stringify(log.mock.calls)).not.toContain('synthetic-sensitive-driver-detail');
      const install = await fetch(address + '/api/setup/install', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      expect(install.status).toBe(503);
      expect(db.adminCount).not.toHaveBeenCalled();
      expect(db.transaction).not.toHaveBeenCalled();
    } finally { log.mockRestore(); }
  });
  it('连接恢复后读取原标记，不要求重装', async () => {
    db.findUnique.mockResolvedValue({ value: '2026-01-01T00:00:00.000Z' });
    const response = await fetch(address + '/api/setup/status');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ installed: true, dbOk: true, installedAt: '2026-01-01T00:00:00.000Z' });
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { ConfigProvider } from 'antd';

const mocks = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('./api/client', async () => ({ ...(await vi.importActual<typeof import('./api/client')>('./api/client')), api: { get: mocks.get } }));
vi.mock('./pages/Setup', () => ({ default: () => <div>首次安装向导</div> }));
vi.mock('./pages/Login', () => ({ default: () => <div>管理员登录</div> }));
vi.mock('./components/Layout', () => ({ default: () => <div>业务页面</div> }));
vi.mock('./components/AppRouter', async () => {
  const { MemoryRouter } = await import('react-router');
  return { default: ({ children }: { children: ReactNode }) => <MemoryRouter>{children}</MemoryRouter> };
});
import App from './App';

beforeEach(() => { mocks.get.mockReset(); });
const installed = { installed: true, dbOk: true, installedAt: '2026-01-01T00:00:00.000Z' };
const renderApp = () => render(<ConfigProvider button={{ autoInsertSpace: false }}><App /></ConfigProvider>);
const prepare = (status: () => Promise<unknown>) => mocks.get.mockImplementation((url: string) => {
  if (url === '/api/app') return Promise.resolve({ name: '测试应用', version: '0.9.2' });
  if (url === '/api/setup/status') return status();
  return Promise.reject(new Error('未登录'));
});

describe('启动时只在安装状态明确时进入向导', () => {
  it('连接异常不进入安装，重试成功后使用原安装状态进入登录', async () => {
    const status = vi.fn().mockRejectedValueOnce(new Error('暂时无法读取数据库状态，请稍后重试')).mockResolvedValue(installed);
    prepare(status); renderApp();
    await screen.findByText('连接暂未就绪');
    expect(screen.queryByText('首次安装向导')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: '重试' }));
    await screen.findByText('管理员登录');
    expect(screen.queryByText('首次安装向导')).toBeNull();
    expect(status).toHaveBeenCalledTimes(2);
  });
  it('兼容旧服务返回的 dbOk=false，不能把它当首次安装', async () => {
    prepare(() => Promise.resolve({ installed: false, dbOk: false, installedAt: null }));
    renderApp(); await screen.findByText('连接暂未就绪');
    expect(screen.queryByText('首次安装向导')).toBeNull();
  });
  it('数据库正常且明确未安装时保留原安装流程', async () => {
    prepare(() => Promise.resolve({ installed: false, dbOk: true, installedAt: null }));
    renderApp(); await screen.findByText('首次安装向导');
    expect(screen.queryByText('连接暂未就绪')).toBeNull();
  });
});

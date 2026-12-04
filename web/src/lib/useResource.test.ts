import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { useResource } from './useResource';

vi.mock('../api/client', () => ({ api: { get: vi.fn() } }));
function deferred() {
  let resolve!: (value: unknown) => void, reject!: (reason: Error) => void;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
beforeEach(() => vi.clearAllMocks());

it('并行刷新中，旧请求等最新读取，晚到旧数据不能覆盖新账单状态', async () => {
  vi.mocked(api.get).mockResolvedValue({ count: 4 });
  const { result } = renderHook(() => useResource<{ count: number }>('/api/agenda'));
  await waitFor(() => expect(result.current.data?.count).toBe(4));
  const older = deferred(), newer = deferred();
  vi.mocked(api.get).mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
  let first!: Promise<boolean>, second!: Promise<boolean>;
  act(() => { first = result.current.refresh(); second = result.current.refresh(); });
  let firstFinished = false;
  void first.then(() => { firstFinished = true; });
  await act(async () => { older.resolve({ count: 3 }); });
  expect(firstFinished).toBe(false);
  expect(result.current.data?.count).toBe(4);
  await act(async () => { newer.resolve({ count: 2 }); await Promise.all([first, second]); });
  expect(result.current.data?.count).toBe(2);
  expect(result.current.loading).toBe(false);
});

it('刷新失败保留原内容并返回失败，重试后返回成功', async () => {
  vi.mocked(api.get).mockResolvedValueOnce({ count: 4 }).mockRejectedValueOnce(new Error('读取失败')).mockResolvedValue({ count: 2 });
  const { result } = renderHook(() => useResource<{ count: number }>('/api/agenda'));
  await waitFor(() => expect(result.current.data?.count).toBe(4));
  await act(async () => { expect(await result.current.refresh()).toBe(false); });
  expect(result.current.data?.count).toBe(4);
  expect(result.current.error).toBe('读取失败');
  await act(async () => { expect(await result.current.refresh()).toBe(true); });
  expect(result.current.data?.count).toBe(2);
});

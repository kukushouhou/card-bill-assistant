import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { notifyDataChanged, useDataChanged } from './dataChanged';

it('离开来源页面后的还款通知等待当前页面读取，卸载后不再回调', async () => {
  let finish!: (value: boolean) => void;
  const read = new Promise<boolean>(resolve => { finish = resolve; });
  const handler = vi.fn(() => read);
  const { unmount } = renderHook(() => useDataChanged(handler));
  let done = false;
  const notification = notifyDataChanged('payment').then(result => { done = true; return result; });
  expect(handler).toHaveBeenCalledWith('payment');
  await act(async () => { await Promise.resolve(); });
  expect(done).toBe(false);
  finish(false);
  expect(await notification).toBe(false);
  unmount();
  expect(await notifyDataChanged('payment')).toBe(true);
  expect(handler).toHaveBeenCalledTimes(1);
});

it('普通通知及既有无参数事件仍能触发刷新', async () => {
  const handler = vi.fn();
  renderHook(() => useDataChanged(handler));
  await notifyDataChanged();
  window.dispatchEvent(new Event('app:data-changed'));
  expect(handler.mock.calls).toEqual([[undefined], [undefined]]);
});

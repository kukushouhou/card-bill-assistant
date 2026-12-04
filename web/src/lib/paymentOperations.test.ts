import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { paymentKey, retryPayment, startPayment, usePaymentOperations, type PaymentRequest } from './paymentOperations';

vi.mock('../api/client', () => ({ api: { put: vi.fn(), post: vi.fn() } }));
const target = (id: number) => ({ billId: id, cardId: id, bankName: '示例银行', cardLast4: '1234', period: '2026-11' });
const request = (id: number): PaymentRequest => ({ method: 'put', url: `/api/bills/${id}/paid`, body: { action: 'partial', paidAmount: 12.34 }, success: '已标记部分已还' });
function deferred() {
  let resolve!: (value?: unknown) => void;
  const promise = new Promise(yes => { resolve = yes; });
  return { promise, resolve };
}
beforeEach(() => vi.clearAllMocks());

describe('每笔账单独立标记', () => {
  it('多笔可并行，重复点击同笔不再写入，乱序返回互不影响', async () => {
    const a = deferred(), b = deferred();
    vi.mocked(api.put).mockImplementation(path => path.includes('/101/') ? a.promise : b.promise);
    const { result } = renderHook(() => usePaymentOperations());
    const refreshA = vi.fn(async () => true), refreshB = vi.fn(async () => true);
    act(() => {
      expect(startPayment(target(101), request(101), refreshA, vi.fn())).toBe(true);
      expect(startPayment(target(102), request(102), refreshB, vi.fn())).toBe(true);
      expect(startPayment(target(101), request(101), refreshA, vi.fn())).toBe(false);
    });
    expect(api.put).toHaveBeenCalledTimes(2);
    expect(result.current.get('bill:101')?.status).toBe('pending');
    expect(result.current.get('bill:102')?.status).toBe('pending');
    await act(async () => { b.resolve(); });
    expect(result.current.has('bill:102')).toBe(false);
    expect(result.current.get('bill:101')?.status).toBe('pending');
    expect(refreshA).not.toHaveBeenCalled();
    await act(async () => { a.resolve(); });
    expect(result.current.has('bill:101')).toBe(false);
  });

  it('标记失败只重试该笔，并保留已确认的金额快照', async () => {
    vi.mocked(api.put).mockRejectedValueOnce(new Error('暂时失败')).mockResolvedValue({});
    const { result } = renderHook(() => usePaymentOperations());
    const command = request(201), marked = vi.fn();
    act(() => { startPayment(target(201), command, async () => true, marked); });
    command.body.paidAmount = 99;
    await waitFor(() => expect(result.current.get('bill:201')?.status).toBe('error'));
    expect(result.current.get('bill:201')?.marked).toBe(false);
    act(() => { retryPayment(target(201)); });
    await waitFor(() => expect(result.current.has('bill:201')).toBe(false));
    expect(vi.mocked(api.put).mock.calls.map(call => call[1])).toEqual([
      { action: 'partial', paidAmount: 12.34 }, { action: 'partial', paidAmount: 12.34 },
    ]);
    expect(marked).toHaveBeenCalledTimes(1);
  });

  it('标记成功后仍等待读取完成，读取失败时重试不重复标记', async () => {
    vi.mocked(api.put).mockResolvedValue({});
    const read = deferred();
    const refresh = vi.fn().mockImplementationOnce(() => read.promise).mockResolvedValue(true);
    const { result } = renderHook(() => usePaymentOperations());
    const marked = vi.fn();
    act(() => { startPayment(target(301), request(301), refresh, marked); });
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(result.current.get('bill:301')).toMatchObject({ status: 'pending', marked: true });
    await act(async () => { read.resolve(false); });
    expect(result.current.get('bill:301')).toMatchObject({ status: 'error', marked: true });
    act(() => { expect(startPayment(target(301), request(301), refresh, marked)).toBe(false); retryPayment(target(301)); });
    await waitFor(() => expect(result.current.has('bill:301')).toBe(false));
    expect(api.put).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(marked).toHaveBeenCalledTimes(1);
  });

  it('真实账单、自定义账单与不同币种缺账单拥有独立身份', () => {
    expect(new Set([
      paymentKey(target(1)),
      paymentKey({ ...target(1), targetType: 'custom', occurrenceId: 1 }),
      paymentKey({ ...target(1), billId: undefined, currency: 'CNY' }),
      paymentKey({ ...target(1), billId: undefined, currency: 'USD' }),
    ]).size).toBe(4);
  });
});

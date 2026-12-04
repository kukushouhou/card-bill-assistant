import { useSyncExternalStore } from 'react';
import { api } from '../api/client';
import type { MarkPaidTarget } from '../components/MarkPaidModal';

export type PaymentRefresh = () => void | boolean | Promise<void | boolean>;
export interface PaymentRequest {
  method: 'post' | 'put';
  url: string;
  body: Record<string, unknown>;
  success: string;
}
export interface PaymentOperation {
  target: MarkPaidTarget;
  request: PaymentRequest;
  status: 'pending' | 'error';
  /** 写入成功后仅重试读取，不能把刷新失败当作标记失败再次写入。 */
  marked: boolean;
  error?: string;
  refresh: PaymentRefresh;
  onMarked: (text: string) => void;
}

export function paymentKey(target: MarkPaidTarget): string {
  if (target.targetType === 'custom') return `custom:${target.occurrenceId}`;
  if (target.billId != null) return `bill:${target.billId}`;
  return `missing:${target.cardId}:${target.period}:${target.currency ?? 'CNY'}`;
}

// 与浏览状态使用同样的订阅方式；请求独立于弹窗生命周期，关闭后仍能继续处理。
let operations: ReadonlyMap<string, PaymentOperation> = new Map();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const snapshot = () => operations;
export const usePaymentOperations = () => useSyncExternalStore(subscribe, snapshot, snapshot);
export function usePaymentOperation(target: MarkPaidTarget | null) {
  const current = usePaymentOperations();
  return target ? current.get(paymentKey(target)) : undefined;
}
function publish(key: string, operation?: PaymentOperation) {
  const next = new Map(operations);
  if (operation) next.set(key, operation);
  else next.delete(key);
  operations = next;
  listeners.forEach(listener => listener());
}

async function run(key: string, operation: PaymentOperation) {
  let current = { ...operation, status: 'pending' as const, error: undefined };
  publish(key, current);
  try {
    if (!current.marked) {
      await api[current.request.method](current.request.url, current.request.body);
      current = { ...current, marked: true };
      publish(key, current);
      current.onMarked(current.request.success);
    }
    if (await current.refresh() === false) throw new Error('账单更新失败，请重试');
    publish(key);
  } catch (reason) {
    publish(key, { ...current, status: 'error', error: reason instanceof Error ? reason.message : '操作失败，请重试' });
  }
}

export function startPayment(target: MarkPaidTarget, request: PaymentRequest, refresh: PaymentRefresh, onMarked: (text: string) => void) {
  const key = paymentKey(target);
  // 同一账单防重，其他账单不共享锁。重试保留原来的金额与操作。
  const previous = operations.get(key);
  if (previous?.status === 'pending' || previous?.marked) return false;
  void run(key, { target: { ...target }, request: { ...request, body: { ...request.body } }, refresh, onMarked, status: 'pending', marked: false });
  return true;
}

export function retryPayment(target: MarkPaidTarget) {
  const key = paymentKey(target);
  const operation = operations.get(key);
  if (operation?.status === 'error') void run(key, operation);
}

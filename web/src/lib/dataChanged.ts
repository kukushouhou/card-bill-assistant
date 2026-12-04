import { useEffect, useRef } from 'react';

const EVENT = 'app:data-changed';
type ChangeDetail = { reason?: 'payment'; pending: Promise<unknown>[] };

/**
 * 全局业务数据已变化（升级迁移落库、跨页面流程写库等），
 * 所有挂载中的业务页面应重新加载，不得继续展示变更前的数据。
 */
export async function notifyDataChanged(reason?: 'payment'): Promise<boolean> {
  const detail: ChangeDetail = { reason, pending: [] };
  window.dispatchEvent(new CustomEvent(EVENT, { detail }));
  const results = await Promise.allSettled(detail.pending);
  return results.every(result => result.status === 'fulfilled' && result.value !== false);
}

/** 订阅全局数据变化；组件卸载自动取消订阅，回调引用始终取最新。 */
export function useDataChanged(handler: (reason?: 'payment') => unknown): void {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<ChangeDetail | undefined>).detail;
      try {
        const result = ref.current(detail?.reason);
        detail?.pending.push(Promise.resolve(result));
      }
      catch (error) { detail?.pending.push(Promise.reject(error)); }
    };
    window.addEventListener(EVENT, listener);
    return () => window.removeEventListener(EVENT, listener);
  }, []);
}

import type { NextFunction, Request, Response } from 'express';

export type UpgradeRuntimeMode = 'ready' | 'required_wait' | 'optional_wait' | 'executing' | 'failed';

export interface UpgradeRuntimeState {
  mode: UpgradeRuntimeMode;
  planId: number | null;
  message: string | null;
}

let runtimeState: UpgradeRuntimeState = { mode: 'ready', planId: null, message: null };
let activeBusinessWrites = 0;
const idleWaiters = new Set<() => void>();

export function getUpgradeRuntimeState(): UpgradeRuntimeState {
  return { ...runtimeState };
}

export function setUpgradeRuntimeState(next: UpgradeRuntimeState): void {
  runtimeState = { ...next };
}

/** 必选等待/实际执行才阻止业务；邮箱故障须允许在迁移内重新配置，不锁住邮箱设置。 */
export function isUpgradeBusinessBlocked(): boolean {
  return ['required_wait', 'executing'].includes(runtimeState.mode);
}

function releaseBusinessWrite(): void {
  activeBusinessWrites = Math.max(0, activeBusinessWrites - 1);
  if (activeBusinessWrites === 0) {
    for (const resolve of idleWaiters) resolve();
    idleWaiters.clear();
  }
}

/** 升级执行前等待已进入的业务写请求完成。 */
export async function waitForBusinessWrites(): Promise<void> {
  if (activeBusinessWrites === 0) return;
  await new Promise<void>((resolve) => idleWaiters.add(resolve));
}

const noticeSettings = new Map([
  ['/settings/overdue-basis', 'overdue-basis-notice-v1'],
]);

/**
 * 挂载在业务 API 之前：可选迁移等待期间正常放行；必选等待和执行期间禁止业务写入，允许只读查询。
 */
export async function upgradeBusinessGate(req: Request, res: Response, next: NextFunction): Promise<void> {
  const writeLike = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  // 混合计划中，notice 需要先保存所选设置，随后才能提交整份计划的决定。
  const noticeKey = req.method === 'PUT' ? noticeSettings.get(req.path) : undefined;
  let noticeSetting = false;
  if (runtimeState.mode === 'required_wait' && runtimeState.planId != null && noticeKey) {
    const planId = runtimeState.planId;
    const { prisma } = await import('../../lib/prisma');
    const pending = await prisma.upgradeTask.findFirst({ where: {
      planId, key: noticeKey, mode: 'notice', status: 'awaiting_decision',
    }, select: { id: true } });
    noticeSetting = !!pending && runtimeState.mode === 'required_wait' && runtimeState.planId === planId;
  }
  if (isUpgradeBusinessBlocked() && writeLike && !noticeSetting) {
    res.status(503).json({ error: '系统正在处理版本升级，完成后即可继续操作' });
    return;
  }
  if (!writeLike) {
    next();
    return;
  }
  activeBusinessWrites++;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    releaseBusinessWrite();
  };
  res.once('finish', release);
  res.once('close', release);
  next();
}

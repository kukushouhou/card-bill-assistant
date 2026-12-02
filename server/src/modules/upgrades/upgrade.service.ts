import type { Prisma } from '../../generated/prisma/client';
import { ApiError } from '../../lib/errors';
import { prisma } from '../../lib/prisma';
import { recomputePrimary } from '../../lib/card-groups';
import { runOccurrenceJob } from '../../jobs/occurrence-job';
import { waitForScheduledJobs } from '../../jobs/scheduler';
import { APP_VERSION } from '../../version';
import {
  applicableMigrations,
  classifyUpgradePreflight,
  compareVersions,
  migrationByKey,
  validateMigrationRegistry,
} from './migration.registry';
import type { MigrationInspection, MigrationMode, VersionMigration } from './migration.types';
import {
  getUpgradeRuntimeState,
  isUpgradeBusinessBlocked,
  setUpgradeRuntimeState,
  waitForBusinessWrites,
  type UpgradeRuntimeMode,
} from './upgrade.runtime';

const INSTALLED_VERSION_KEY = 'installedVersion';
const LEGACY_EMAIL_VERSION = '0.1.0';
const FINAL_TASK_STATUSES = new Set(['completed', 'ignored']);
let activeExecution: Promise<void> | null = null;

async function resolveVersionCursor(
  db: Pick<Prisma.TransactionClient, 'emailAccount'>,
  storedVersion: string | null,
): Promise<{ cursor: string; missingWithoutEmail: boolean }> {
  if (storedVersion) return { cursor: storedVersion, missingWithoutEmail: false };
  const emailAccounts = await db.emailAccount.count();
  return emailAccounts > 0
    ? { cursor: LEGACY_EMAIL_VERSION, missingWithoutEmail: false }
    : { cursor: APP_VERSION, missingWithoutEmail: true };
}

interface ManifestEntry {
  key: string;
  targetVersion: string;
  order: number;
  mode: MigrationMode;
  title: string;
  description: string;
  total: number;
  summary: string | null;
}

export interface UpgradeTaskView {
  key: string;
  mode: MigrationMode;
  targetVersion: string;
  order: number;
  title: string;
  description: string;
  executeLabel: string;
  ignoreLabel: string | null;
  ignoreWarning: string | null;
  status: string;
  total: number;
  processed: number;
  succeeded: number;
  unchanged: number;
  failed: number;
  error: string | null;
}

export interface UpgradePlanView {
  id: number;
  fromVersion: string | null;
  toVersion: string;
  status: string;
  hasRequired: boolean;
  runtimeMode: UpgradeRuntimeMode;
  error: string | null;
  migrations: ManifestEntry[];
  tasks: UpgradeTaskView[];
  mailboxFailures: Array<{ id: number; email: string; imapHost: string; imapPort: number; tls: boolean; authUser: string }>;
}

export interface UpgradeInitialization {
  runtimeMode: UpgradeRuntimeMode;
  shouldResumeExecution: boolean;
}

function asJson(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

function parseManifest(value: unknown): ManifestEntry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const row = entry as Record<string, unknown>;
    if (
      typeof row.key !== 'string'
      || typeof row.targetVersion !== 'string'
      || typeof row.order !== 'number'
      || !['silent', 'optional', 'required', 'notice'].includes(String(row.mode))
      || typeof row.title !== 'string'
      || typeof row.description !== 'string'
    ) return [];
    // 旧计划保留原执行快照，展示文案使用当前定义，避免旧提示一直留在界面。
    const migration = migrationByKey(row.key);
    return [{
      key: row.key,
      targetVersion: row.targetVersion,
      order: row.order,
      mode: row.mode as MigrationMode,
      title: migration?.title ?? row.title,
      description: migration?.description ?? row.description,
      total: Number(row.total ?? 0),
      summary: typeof row.summary === 'string' ? row.summary : null,
    }];
  });
}

function taskView(task: {
  key: string;
  mode: string;
  toVersion: string;
  migrationOrder: number;
  title: string;
  description: string;
  executeLabel: string;
  ignoreLabel: string | null;
  status: string;
  total: number;
  processed: number;
  succeeded: number;
  unchanged: number;
  failed: number;
  error: string | null;
}): UpgradeTaskView {
  const migration = migrationByKey(task.key);
  return {
    key: task.key,
    mode: task.mode as MigrationMode,
    targetVersion: task.toVersion,
    order: task.migrationOrder,
    title: migration?.title ?? task.title,
    description: migration?.description ?? task.description,
    executeLabel: migration?.executeLabel ?? task.executeLabel,
    ignoreLabel: task.mode === 'optional' ? migration?.ignoreLabel ?? task.ignoreLabel : null,
    ignoreWarning: task.mode === 'optional'
      ? migration?.ignoreWarning ?? '系统将不再提供本次迁移服务。'
      : null,
    status: task.status,
    total: task.total,
    processed: task.processed,
    succeeded: task.succeeded,
    unchanged: task.unchanged,
    failed: task.failed,
    error: task.error,
  };
}

async function planView(planId: number): Promise<UpgradePlanView | null> {
  const plan = await prisma.upgradePlan.findUnique({ where: { id: planId }, include: { tasks: true } });
  if (!plan) return null;
  const tasks = plan.tasks
    .map(taskView)
    .sort((a, b) => compareVersions(a.targetVersion, b.targetVersion) || a.order - b.order);
  const migrations = parseManifest(plan.manifest).map((entry) => {
    const task = plan.tasks.find((candidate) => candidate.key === entry.key);
    const migration = migrationByKey(entry.key);
    return {
      ...entry,
      // 旧框架已将实际银行保存在 payload 中，显示范围不需要重读邮箱或改写任务。
      summary: task ? migration?.describeImpact?.({ total: task.total, payload: task.payload }) ?? entry.summary : entry.summary,
    };
  });
  const mailboxFailures = await failedMailboxes(plan);
  return {
    id: plan.id,
    fromVersion: plan.fromVersion,
    toVersion: plan.toVersion,
    status: plan.status,
    hasRequired: plan.hasRequired,
    runtimeMode: getUpgradeRuntimeState().mode,
    error: plan.error,
    migrations,
    tasks,
    mailboxFailures,
  };
}

/** 明确邮箱失败才展示原邮箱配置；不返回授权码，不按一条普通邮件错误猜测邮箱故障。 */
async function failedMailboxes(plan: { status: string; tasks: Array<{ id: number; status: string }> }) {
  const failedTaskIds = plan.tasks.filter((task) => task.status === 'failed').map((task) => task.id);
  if (plan.status !== 'failed' && failedTaskIds.length === 0) return [];
  const rows = await prisma.upgradeTaskItem.findMany({
    where: { taskId: { in: failedTaskIds }, status: 'failed' },
    select: { payload: true },
  });
  const ids = [...new Set(rows.flatMap(row => {
    const payload = row.payload as { accountId?: number; failureKind?: string } | null;
    return payload?.failureKind === 'mailbox_unavailable' && Number.isSafeInteger(payload.accountId) ? [payload.accountId!] : [];
  }))];
  if (!ids.length) return [];
  return prisma.emailAccount.findMany({ where: { id: { in: ids } }, orderBy: { id: 'asc' },
    select: { id: true, email: true, imapHost: true, imapPort: true, tls: true, authUser: true } });
}

/** 历史修复改回可选时，同步旧计划的策略元数据；不执行修复，不更改用户决定或版本游标。 */
async function reconcilePlanModes(plan: NonNullable<Awaited<ReturnType<typeof activePlan>>>) {
  const downgraded = plan.tasks.filter(task => task.mode === 'required' && migrationByKey(task.key)?.mode === 'optional');
  if (!downgraded.length) return plan;
  const keys = new Set(downgraded.map(task => task.key));
  const hasRequired = plan.tasks.some(task => task.mode === 'required' && !keys.has(task.key));
  const manifest = parseManifest(plan.manifest).map(entry => keys.has(entry.key) ? { ...entry, mode: 'optional' as const } : entry);
  await prisma.$transaction(async tx => {
    for (const task of downgraded) await tx.upgradeTask.update({ where: { id: task.id },
      data: { mode: 'optional', ignoreLabel: migrationByKey(task.key)?.ignoreLabel ?? '忽略更新' } });
    await tx.upgradePlan.update({ where: { id: plan.id }, data: { hasRequired, manifest: asJson(manifest) } });
  });
  return { ...plan, hasRequired, manifest: manifest as unknown as Prisma.JsonValue, tasks: plan.tasks.map(task => keys.has(task.key)
    ? { ...task, mode: 'optional', ignoreLabel: migrationByKey(task.key)?.ignoreLabel ?? '忽略更新' } : task) };
}

async function activePlan() {
  return prisma.upgradePlan.findFirst({
    where: { status: { in: ['awaiting_decision', 'executing', 'failed'] } },
    include: { tasks: true },
    orderBy: { createdAt: 'desc' },
  });
}

function decisionsComplete(tasks: Array<{ status: string }>): boolean {
  return tasks.every((task) => ['approved', 'completed', 'ignored'].includes(task.status));
}

function waitingMode(plan: { hasRequired: boolean }): UpgradeRuntimeMode {
  return plan.hasRequired ? 'required_wait' : 'optional_wait';
}

async function ignoreTasksPastCursor(cursor: string): Promise<void> {
  const tasks = await prisma.upgradeTask.findMany({
    where: { status: { notIn: ['completed', 'ignored'] } },
    select: { id: true, toVersion: true },
  });
  for (const task of tasks) {
    if (compareVersions(task.toVersion, cursor) > 0) continue;
    await prisma.upgradeTask.update({
      where: { id: task.id },
      data: { status: 'ignored', error: null, ignoredAt: new Date(), finishedAt: new Date() },
    });
  }
}

async function restoreInterruptedTasks(): Promise<void> {
  const interrupted = await prisma.upgradeTask.findMany({
    where: { status: 'running' },
    select: { id: true },
  });
  if (interrupted.length === 0) return;
  const ids = interrupted.map((task) => task.id);
  await prisma.upgradeTaskItem.updateMany({
    where: { taskId: { in: ids }, status: 'running' },
    data: { status: 'pending', error: null, processedAt: null },
  });
  await prisma.upgradeTask.updateMany({
    where: { id: { in: ids } },
    data: { status: 'approved', error: null, finishedAt: null },
  });
}

function manifestEntry(migration: VersionMigration, inspection: MigrationInspection): ManifestEntry {
  return {
    key: migration.key,
    targetVersion: migration.targetVersion,
    order: migration.order,
    mode: migration.mode,
    title: migration.title,
    description: migration.description,
    total: inspection.total,
    summary: migration.describeImpact?.(inspection) ?? inspection.summary ?? null,
  };
}

async function createOrAttachTask(
  tx: Prisma.TransactionClient,
  planId: number,
  fromVersion: string | null,
  migration: VersionMigration,
  inspection: MigrationInspection,
) {
  const existing = await tx.upgradeTask.findUnique({ where: { key: migration.key } });
  const metadata = {
    key: migration.key,
    planId,
    fromVersion,
    toVersion: migration.targetVersion,
    mode: migration.mode,
    migrationOrder: migration.order,
    title: migration.title,
    description: migration.description,
    executeLabel: migration.executeLabel ?? (migration.mode === 'required' ? '确认并执行' : '现在执行'),
    ignoreLabel: migration.mode === 'optional' ? migration.ignoreLabel ?? '忽略更新' : null,
    payload: inspection.payload,
    total: inspection.total,
  };
  if (existing) {
    const existingItemCount = (await tx.upgradeTaskItem?.count?.({ where: { taskId: existing.id } })) ?? 0;
    const nextMetadata = existingItemCount > 0 ? { ...metadata, total: existing.total } : metadata;
    const updated = await tx.upgradeTask.update({ where: { id: existing.id }, data: nextMetadata });
    return updated ?? ({ ...existing, ...nextMetadata } as typeof existing);
  }
  const created = await tx.upgradeTask.create({ data: { ...metadata, status: 'awaiting_decision' } });
  return created ?? ({ ...metadata, status: 'awaiting_decision' } as NonNullable<typeof existing>);
}

/** 启动时只读盘点完整版本区间；存在交互迁移时不执行任何数据迁移。 */
export async function initializeUpgradeState(installed: boolean): Promise<UpgradeInitialization> {
  validateMigrationRegistry();
  if (!installed) {
    setUpgradeRuntimeState({ mode: 'ready', planId: null, message: null });
    return { runtimeMode: 'ready', shouldResumeExecution: false };
  }

  await restoreInterruptedTasks();
  const stored = await prisma.appSetting.findUnique({ where: { key: INSTALLED_VERSION_KEY } });
  const resolvedCursor = await resolveVersionCursor(prisma, stored?.value ?? null);
  const cursor = resolvedCursor.cursor;
  if (!stored && resolvedCursor.missingWithoutEmail) {
    await prisma.appSetting.upsert({
      where: { key: INSTALLED_VERSION_KEY },
      create: { key: INSTALLED_VERSION_KEY, value: APP_VERSION },
      update: { value: APP_VERSION },
    });
  }
  if (compareVersions(cursor, APP_VERSION) > 0) {
    throw new Error(`数据库版本 ${cursor} 高于当前程序 ${APP_VERSION}，不支持降级启动`);
  }
  await ignoreTasksPastCursor(cursor);

  let existingPlan = await activePlan();
  let supersededPlanId: number | null = null;
  // 新补救项接替旧迁移时重建计划；旧任务及明细保留，其他任务复用原决定和进度。
  if (existingPlan && compareVersions(existingPlan.toVersion, APP_VERSION) < 0) {
    const oldKeys = new Set(existingPlan.tasks.map((task) => task.key));
    const replaced = applicableMigrations(cursor, APP_VERSION)
      .some((migration) => migration.supersedes?.some((key) => oldKeys.has(key)));
    if (replaced) {
      supersededPlanId = existingPlan.id;
      await prisma.upgradePlan.update({
        where: { id: existingPlan.id }, data: { status: 'superseded', error: null, finishedAt: new Date() },
      });
      existingPlan = null;
    }
  }
  if (existingPlan) {
    existingPlan = await reconcilePlanModes(existingPlan);
    const taskStates = existingPlan.tasks.map((task) => task.status);
    if (existingPlan.status === 'failed' || taskStates.includes('failed')) {
      // 若所有子任务均已终结（无子任务失败），说明上次为计划级瞬时故障，重启时自动恢复执行
      if (!taskStates.includes('failed') && decisionsComplete(existingPlan.tasks)) {
        await prisma.upgradePlan.update({
          where: { id: existingPlan.id },
          data: { status: 'executing', startedAt: existingPlan.startedAt ?? new Date(), error: null },
        });
        setUpgradeRuntimeState({ mode: 'executing', planId: existingPlan.id, message: null });
        return { runtimeMode: 'executing', shouldResumeExecution: true };
      }
      const resolvedError = existingPlan.error ?? existingPlan.tasks.find((t) => t.status === 'failed')?.error ?? null;
      if (existingPlan.status !== 'failed') {
        await prisma.upgradePlan.update({
          where: { id: existingPlan.id },
          data: { status: 'failed', error: resolvedError },
        });
      }
      setUpgradeRuntimeState({ mode: 'failed', planId: existingPlan.id, message: resolvedError });
      return { runtimeMode: 'failed', shouldResumeExecution: false };
    }
    if (decisionsComplete(existingPlan.tasks)) {
      if (existingPlan.status !== 'executing') {
        await prisma.upgradePlan.update({
          where: { id: existingPlan.id },
          data: { status: 'executing', startedAt: existingPlan.startedAt ?? new Date(), error: null },
        });
      }
      setUpgradeRuntimeState({ mode: 'executing', planId: existingPlan.id, message: null });
      return { runtimeMode: 'executing', shouldResumeExecution: true };
    }
    let mode = waitingMode(existingPlan);
    if (mode !== 'required_wait' && compareVersions(existingPlan.toVersion, APP_VERSION) < 0) {
      const futureRequired = applicableMigrations(existingPlan.toVersion, APP_VERSION).filter(
        (migration) => migration.mode === 'required',
      );
      for (const migration of futureRequired) {
        if (await migration.inspect(prisma)) {
          mode = 'required_wait';
          break;
        }
      }
    }
    setUpgradeRuntimeState({ mode, planId: existingPlan.id, message: null });
    return { runtimeMode: mode, shouldResumeExecution: false };
  }

  if (compareVersions(cursor, APP_VERSION) === 0) {
    setUpgradeRuntimeState({ mode: 'ready', planId: null, message: null });
    return { runtimeMode: 'ready', shouldResumeExecution: false };
  }

  let initialization: UpgradeInitialization = {
    runtimeMode: 'ready', shouldResumeExecution: false,
  };
  await prisma.$transaction(async (tx) => {
    await tx.$queryRawUnsafe("SELECT `key` FROM `AppSetting` WHERE `key` = 'installedAt' FOR UPDATE");
    const concurrentPlan = await tx.upgradePlan.findFirst({
      where: {
        status: { in: ['awaiting_decision', 'executing', 'failed'] },
        ...(supersededPlanId != null ? { id: { not: supersededPlanId } } : {}),
      },
      include: { tasks: true },
      orderBy: { createdAt: 'desc' },
    });
    if (concurrentPlan && concurrentPlan.id !== supersededPlanId) {
      const taskStates = concurrentPlan.tasks.map((task) => task.status);
      if (concurrentPlan.status === 'failed' || taskStates.includes('failed')) {
        if (!taskStates.includes('failed') && decisionsComplete(concurrentPlan.tasks)) {
          await tx.upgradePlan.update({
            where: { id: concurrentPlan.id },
            data: { status: 'executing', startedAt: concurrentPlan.startedAt ?? new Date(), error: null },
          });
          setUpgradeRuntimeState({ mode: 'executing', planId: concurrentPlan.id, message: null });
          initialization = { runtimeMode: 'executing', shouldResumeExecution: true };
          return;
        }
        const resolvedError = concurrentPlan.error ?? concurrentPlan.tasks.find((t) => t.status === 'failed')?.error ?? null;
        if (concurrentPlan.status !== 'failed') {
          await tx.upgradePlan.update({
            where: { id: concurrentPlan.id },
            data: { status: 'failed', error: resolvedError },
          });
        }
        setUpgradeRuntimeState({ mode: 'failed', planId: concurrentPlan.id, message: resolvedError });
        initialization = { runtimeMode: 'failed', shouldResumeExecution: false };
        return;
      }
      if (decisionsComplete(concurrentPlan.tasks)) {
        if (concurrentPlan.status !== 'executing') {
          await tx.upgradePlan.update({
            where: { id: concurrentPlan.id },
            data: { status: 'executing', startedAt: concurrentPlan.startedAt ?? new Date(), error: null },
          });
        }
        setUpgradeRuntimeState({ mode: 'executing', planId: concurrentPlan.id, message: null });
        initialization = { runtimeMode: 'executing', shouldResumeExecution: true };
        return;
      }
      let mode = waitingMode(concurrentPlan);
      if (mode !== 'required_wait' && compareVersions(concurrentPlan.toVersion, APP_VERSION) < 0) {
        const futureRequired = applicableMigrations(concurrentPlan.toVersion, APP_VERSION).filter(
          (migration) => migration.mode === 'required',
        );
        for (const migration of futureRequired) {
          if (await migration.inspect(tx)) {
            mode = 'required_wait';
            break;
          }
        }
      }
      setUpgradeRuntimeState({ mode, planId: concurrentPlan.id, message: null });
      initialization = { runtimeMode: mode, shouldResumeExecution: false };
      return;
    }
    const latest = await tx.appSetting.findUnique({ where: { key: INSTALLED_VERSION_KEY } });
    const resolved = await resolveVersionCursor(tx, latest?.value ?? null);
    const from = resolved.cursor;
    if (!latest && resolved.missingWithoutEmail) {
      await tx.appSetting.upsert({
        where: { key: INSTALLED_VERSION_KEY },
        create: { key: INSTALLED_VERSION_KEY, value: APP_VERSION },
        update: { value: APP_VERSION },
      });
      return;
    }
    if (compareVersions(from, APP_VERSION) === 0) return;
    if (compareVersions(from, APP_VERSION) > 0) throw new Error('数据库版本高于当前程序');

    const inspections: Array<{ migration: VersionMigration; inspection: MigrationInspection }> = [];
    for (const migration of applicableMigrations(from, APP_VERSION)) {
      const inspection = await migration.inspect(tx);
      if (inspection) inspections.push({ migration, inspection });
    }

    if (inspections.length === 0) {
      await tx.appSetting.upsert({
        where: { key: INSTALLED_VERSION_KEY },
        create: { key: INSTALLED_VERSION_KEY, value: APP_VERSION },
        update: { value: APP_VERSION },
      });
      return;
    }

    const preflightMode = classifyUpgradePreflight(inspections.map(({ migration }) => migration));
    const hasRequired = preflightMode === 'required_wait';
    const interactive = inspections.filter(({ migration }) => migration.mode !== 'silent');
    const plan = await tx.upgradePlan.create({
      data: {
        fromVersion: latest?.value ?? null,
        toVersion: APP_VERSION,
        status: interactive.length > 0 ? 'awaiting_decision' : 'executing',
        hasRequired,
        manifest: asJson(inspections.map(({ migration, inspection }) => manifestEntry(migration, inspection))),
        startedAt: interactive.length > 0 ? null : new Date(),
      },
    });
    const attachedTasks = [];
    for (const { migration, inspection } of interactive) {
      attachedTasks.push(await createOrAttachTask(tx, plan.id, latest?.value ?? null, migration, inspection));
    }

    if (interactive.length > 0) {
      const failedAttached = attachedTasks.find((task) => task.status === 'failed');
      if (failedAttached) {
        await tx.upgradePlan.update({
          where: { id: plan.id },
          data: { status: 'failed', error: failedAttached.error ?? null },
        });
        setUpgradeRuntimeState({ mode: 'failed', planId: plan.id, message: failedAttached.error ?? null });
        initialization = { runtimeMode: 'failed', shouldResumeExecution: false };
        return;
      }
      if (decisionsComplete(attachedTasks)) {
        await tx.upgradePlan.update({
          where: { id: plan.id },
          data: { status: 'executing', startedAt: new Date(), error: null },
        });
        setUpgradeRuntimeState({ mode: 'executing', planId: plan.id, message: null });
        initialization = { runtimeMode: 'executing', shouldResumeExecution: true };
        return;
      }
      const mode: UpgradeRuntimeMode = preflightMode === 'required_wait' ? 'required_wait' : 'optional_wait';
      setUpgradeRuntimeState({ mode, planId: plan.id, message: null });
      initialization = { runtimeMode: mode, shouldResumeExecution: false };
      return;
    }

    for (const { migration } of inspections) {
      const result = await migration.executeSilent!(tx);
      if (result.failed > 0) throw new Error(result.error ?? `静默迁移失败: ${migration.key}`);
      console.log(`[upgrade] 静默迁移完成: ${migration.key}, 更新 ${result.succeeded} 项`);
    }
    await tx.appSetting.upsert({
      where: { key: INSTALLED_VERSION_KEY },
      create: { key: INSTALLED_VERSION_KEY, value: APP_VERSION },
      update: { value: APP_VERSION },
    });
    await tx.upgradePlan.update({ where: { id: plan.id }, data: { status: 'completed', finishedAt: new Date() } });
  });

  if (initialization.runtimeMode === 'ready') {
    setUpgradeRuntimeState({ mode: 'ready', planId: null, message: null });
  }
  return initialization;
}

export async function recordInstalledVersion(): Promise<void> {
  await prisma.appSetting.upsert({
    where: { key: INSTALLED_VERSION_KEY },
    create: { key: INSTALLED_VERSION_KEY, value: APP_VERSION },
    update: { value: APP_VERSION },
  });
}

export async function getUpgradePlan(): Promise<UpgradePlanView | null> {
  let plan = await activePlan();
  // 两段版本计划交接期间，前端收到 null 会结束轮询；等后续盘点完成再返回。
  if (!plan && activeExecution) {
    await activeExecution;
    plan = await activePlan();
  }
  // 若中间版本计划已完成但后续版本盘点曾遇瞬时异常，前端查询时自动重试盘点以自愈恢复
  if (!plan && getUpgradeRuntimeState().mode === 'failed' && getUpgradeRuntimeState().planId === null) {
    try {
      const next = await initializeUpgradeState(true);
      if (next.shouldResumeExecution) void resumeUpgradeExecution();
      plan = await activePlan();
    } catch {
      // 数据库仍不可达时保持 failed 状态，等待下次重试
    }
  }
  return plan ? planView(plan.id) : null;
}

/** 一次确认整份选择，全部校验通过后才原子保存并启动升级。 */
export async function submitUpgradeDecisions(
  planId: number,
  decisions: Array<{ key: string; action: 'approve' | 'ignore' }>,
): Promise<UpgradePlanView | null> {
  await prisma.$transaction(async (tx) => {
    await tx.$queryRawUnsafe('SELECT `id` FROM `UpgradePlan` WHERE `id` = ? FOR UPDATE', planId);
    const plan = await tx.upgradePlan.findUnique({ where: { id: planId }, include: { tasks: true } });
    if (!plan || !['awaiting_decision', 'failed'].includes(plan.status)) {
      throw new ApiError(409, '更新状态已变化，请刷新后重试');
    }
    const pending = plan.tasks.filter((task) => ['awaiting_decision', 'failed'].includes(task.status));
    const selected = new Map(decisions.map((decision) => [decision.key, decision.action]));
    const stored = await tx.appSetting.findUnique({ where: { key: INSTALLED_VERSION_KEY } });
    const { cursor } = await resolveVersionCursor(tx, stored?.value ?? null);
    const isPlanLevelRetry =
      plan.status === 'failed' &&
      pending.length === 0 &&
      decisions.length === 0 &&
      !plan.tasks.some((task) => task.status === 'running') &&
      compareVersions(cursor, plan.toVersion) < 0;
    if (
      !isPlanLevelRetry &&
      (pending.length === 0 ||
        decisions.length !== pending.length ||
        selected.size !== decisions.length ||
        pending.some((task) => !selected.has(task.key)) ||
        plan.tasks.some((task) => task.status === 'running'))
    ) {
      throw new ApiError(409, '更新项目已变化，请刷新后重新选择');
    }
    // 先校验整批，禁止前项已经保存、后项才发现不能忽略。
    for (const task of pending) {
      if (compareVersions(cursor, task.toVersion) >= 0) throw new ApiError(409, '这项更新已结束，无法再次执行');
      if (!migrationByKey(task.key)) throw new ApiError(409, '更新项目不可用，请刷新后重试');
      if (!['optional', 'notice'].includes(task.mode) && selected.get(task.key) === 'ignore') {
        throw new ApiError(400, '必须更新的项目不能忽略');
      }
    }
    const now = new Date();
    for (const task of pending) {
      const ignored = selected.get(task.key) === 'ignore';
      await tx.upgradeTask.update({
        where: { id: task.id },
        data: {
          status: ignored ? 'ignored' : 'approved',
          approvedAt: ignored ? task.approvedAt : now,
          ignoredAt: ignored ? now : null,
          finishedAt: ignored ? now : null,
          error: null,
        },
      });
    }
    await tx.upgradePlan.update({
      where: { id: planId },
      data: { status: 'executing', startedAt: plan.startedAt ?? now, error: null },
    });
  });
  setUpgradeRuntimeState({ mode: 'executing', planId, message: null });
  void resumeUpgradeExecution();
  return getUpgradePlan();
}

/** 统一在 UpgradePlan 行级锁内完成计划状态、并发任务与版本游标校验，杜绝锁外预检导致的 TOCTOU 覆盖。 */
async function applySingleTaskDecision(key: string, action: 'approve' | 'ignore'): Promise<UpgradePlanView> {
  const initial = await prisma.upgradeTask.findUnique({ where: { key }, include: { plan: true } });
  if (!initial || !initial.plan) throw new ApiError(404, '迁移任务不存在');
  if (initial.plan.status === 'superseded') throw new ApiError(409, '更新计划已被新版本接替，请刷新后重试');
  if (action === 'ignore' && !['optional', 'notice'].includes(initial.mode)) {
    throw new ApiError(400, '必选迁移不允许忽略');
  }
  const planId = initial.planId ?? initial.plan.id;
  let readyToExecute = false;
  let waitingState: UpgradeRuntimeMode = 'optional_wait';
  let waitingMessage: string | null = null;

  await prisma.$transaction(async (tx) => {
    await tx.$queryRawUnsafe('SELECT `id` FROM `UpgradePlan` WHERE `id` = ? FOR UPDATE', planId);
    const task = await tx.upgradeTask.findUnique({ where: { key }, include: { plan: true } });
    if (!task || !task.plan) throw new ApiError(404, '迁移任务不存在');
    if (task.plan.status === 'superseded') throw new ApiError(409, '更新计划已被新版本接替，请刷新后重试');
    if (action === 'ignore' && !['optional', 'notice'].includes(task.mode)) {
      throw new ApiError(400, '必选迁移不允许忽略');
    }
    if (!['awaiting_decision', 'failed'].includes(task.plan.status)) {
      throw new ApiError(409, '更新状态已变化，请刷新后重试');
    }
    const stored = await tx.appSetting.findUnique({ where: { key: INSTALLED_VERSION_KEY } });
    const { cursor } = await resolveVersionCursor(tx, stored?.value ?? null);
    if (compareVersions(cursor, task.toVersion) >= 0) {
      throw new ApiError(409, '版本游标已越过该迁移，不能再执行');
    }
    if (FINAL_TASK_STATUSES.has(task.status)) throw new ApiError(409, '该迁移已取得最终结果');
    if (task.status === 'running') throw new ApiError(409, '该迁移正在执行');

    const plan = await tx.upgradePlan.findUnique({ where: { id: planId }, include: { tasks: true } });
    if (!plan || !['awaiting_decision', 'failed'].includes(plan.status)) {
      throw new ApiError(409, '更新状态已变化，请刷新后重试');
    }
    if (plan.tasks.some((candidate) => candidate.status === 'running')) {
      throw new ApiError(409, '该迁移正在执行');
    }

    const now = new Date();
    const ignored = action === 'ignore';
    await tx.upgradeTask.update({
      where: { id: task.id },
      data: {
        status: ignored ? 'ignored' : 'approved',
        approvedAt: ignored ? task.approvedAt : now,
        ignoredAt: ignored ? now : null,
        error: null,
        finishedAt: ignored ? now : null,
      },
    });

    const nextStatus = ignored ? 'ignored' : 'approved';
    const nextTasks = plan.tasks.map((candidate) =>
      candidate.id === task.id || candidate.key === task.key ? { ...candidate, status: nextStatus } : candidate,
    );
    if (!decisionsComplete(nextTasks)) {
      if (plan.status === 'failed' || nextTasks.some((candidate) => candidate.status === 'failed')) {
        waitingState = 'failed';
        waitingMessage = plan.error;
      } else {
        waitingState = waitingMode(plan);
      }
      return;
    }
    await tx.upgradePlan.update({
      where: { id: planId },
      data: { status: 'executing', startedAt: plan.startedAt ?? now, error: null },
    });
    readyToExecute = true;
  });

  if (readyToExecute) {
    setUpgradeRuntimeState({ mode: 'executing', planId, message: null });
    void resumeUpgradeExecution();
  } else {
    setUpgradeRuntimeState({ mode: waitingState, planId, message: waitingMessage });
  }
  return (await planView(planId))!;
}

export async function approveUpgradeTask(key: string): Promise<UpgradePlanView> {
  return applySingleTaskDecision(key, 'approve');
}

export async function ignoreUpgradeTask(key: string): Promise<UpgradePlanView> {
  return applySingleTaskDecision(key, 'ignore');
}

async function executeInteractiveTask(task: NonNullable<Awaited<ReturnType<typeof prisma.upgradeTask.findUnique>>>): Promise<boolean> {
  if (task.status === 'ignored' || task.status === 'completed') return true;
  const migration = migrationByKey(task.key);
  if (!migration?.executeTask || !migration.prepareTask) throw new Error(`迁移执行器不存在: ${task.key}`);
  await prisma.upgradeTask.update({
    where: { id: task.id },
    data: { status: 'running', error: null, startedAt: task.startedAt ?? new Date(), finishedAt: null },
  });
  let result;
  try {
    await migration.prepareTask(task.id);
    result = await migration.executeTask(task.id);
  } catch (error) {
    // 预处理或执行器整体异常也要留下可重试状态，不能把任务一直留在 running。
    await prisma.upgradeTask.update({ where: { id: task.id }, data: {
      status: 'failed', error: error instanceof Error ? error.message.slice(0, 512) : '更新执行失败，请重试',
      finishedAt: new Date(),
    } });
    return false;
  }
  const status = result.failed > 0 ? 'failed' : 'completed';
  await prisma.upgradeTask.update({
    where: { id: task.id },
    data: {
      status,
      succeeded: result.succeeded,
      unchanged: result.unchanged,
      failed: result.failed,
      processed: result.succeeded + result.unchanged + result.failed,
      error: result.error?.slice(0, 512) ?? null,
      finishedAt: new Date(),
    },
  });
  return status === 'completed';
}

async function runUpgradePlan(planId: number): Promise<void> {
  setUpgradeRuntimeState({ mode: 'executing', planId, message: null });
  await waitForScheduledJobs();
  await waitForBusinessWrites();
  const plan = await prisma.upgradePlan.findUnique({ where: { id: planId }, include: { tasks: true } });
  if (!plan) throw new Error('升级计划不存在');
  if (!decisionsComplete(plan.tasks)) {
    setUpgradeRuntimeState({ mode: waitingMode(plan), planId, message: null });
    return;
  }

  const cursorRow = await prisma.appSetting.findUnique({ where: { key: INSTALLED_VERSION_KEY } });
  const resolvedCursor = await resolveVersionCursor(prisma, cursorRow?.value ?? null);
  let cursor = resolvedCursor.cursor;
  const migrations = applicableMigrations(cursor, plan.toVersion);
  const versions = [...new Set(migrations.map((migration) => migration.targetVersion))].sort(compareVersions);

  for (const targetVersion of versions) {
    const group = migrations.filter((migration) => migration.targetVersion === targetVersion);
    for (const migration of group) {
      if (migration.mode === 'silent') {
        if (!(await migration.inspect(prisma))) continue;
        await prisma.$transaction(async (tx) => {
          const result = await migration.executeSilent!(tx);
          if (result.failed > 0) throw new Error(result.error ?? `静默迁移失败: ${migration.key}`);
        });
        continue;
      }
      const task = await prisma.upgradeTask.findUnique({ where: { key: migration.key } });
      if (!task) {
        if (!(await migration.inspect(prisma))) continue;
        // 等待期间同步进了新邮件导致新增待决策项：接替当前计划并立即重新盘点生成含新任务的计划，避免进入无待决项的死锁失败态
        await prisma.upgradePlan.update({
          where: { id: planId },
          data: { status: 'superseded', error: null, finishedAt: new Date() },
        });
        await initializeUpgradeState(true);
        return;
      }
      if (!(await executeInteractiveTask(task))) {
        const failed = await prisma.upgradeTask.findUnique({ where: { id: task.id } });
        const message = failed?.error ?? '迁移执行失败';
        await prisma.upgradePlan.update({ where: { id: planId }, data: { status: 'failed', error: message } });
        setUpgradeRuntimeState({ mode: 'failed', planId, message });
        return;
      }
    }
    await prisma.appSetting.upsert({
      where: { key: INSTALLED_VERSION_KEY },
      create: { key: INSTALLED_VERSION_KEY, value: targetVersion },
      update: { value: targetVersion },
    });
    cursor = targetVersion;
  }

  if (compareVersions(cursor, plan.toVersion) < 0) {
    await prisma.appSetting.upsert({
      where: { key: INSTALLED_VERSION_KEY },
      create: { key: INSTALLED_VERSION_KEY, value: plan.toVersion },
      update: { value: plan.toVersion },
    });
  }
  await prisma.upgradePlan.update({
    where: { id: planId },
    data: { status: 'completed', error: null, finishedAt: new Date() },
  });
  // 若仍有后续程序版本待盘点，保持 executing 门禁直至下一轮 initializeUpgradeState 完成，杜绝跨阶段空窗
  if (compareVersions(plan.toVersion, APP_VERSION) >= 0) {
    setUpgradeRuntimeState({ mode: 'ready', planId: null, message: null });
  }
}

export async function resumeUpgradeExecution(): Promise<void> {
  if (activeExecution) return activeExecution;
  let ranAnyPlan = false;
  activeExecution = (async () => {
    while (true) {
      const plan = await activePlan();
      if (!plan || plan.status !== 'executing') break;
      ranAnyPlan = true;
      try {
        await runUpgradePlan(plan.id);
      } catch (error) {
        const message = (error instanceof Error ? error.message : String(error)).slice(0, 512);
        await prisma.upgradePlan.update({ where: { id: plan.id }, data: { status: 'failed', error: message } }).catch(() => undefined);
        setUpgradeRuntimeState({ mode: 'failed', planId: plan.id, message });
        console.error('[upgrade] 迁移链执行失败:', error);
        break;
      }
      // 若执行中途因新增待决策数据已接替并生成了新 executing 计划，继续循环执行
      if (getUpgradeRuntimeState().mode === 'executing' && compareVersions(plan.toVersion, APP_VERSION) >= 0) {
        const nextActive = await activePlan();
        if (nextActive && nextActive.id !== plan.id && nextActive.status === 'executing') {
          continue;
        }
      }
      // 升级程序时可能还有上一版待确认的计划。完成旧计划后继续盘点剩余版本并自动续跑已就绪任务。
      if (compareVersions(plan.toVersion, APP_VERSION) < 0 && getUpgradeRuntimeState().mode !== 'failed') {
        try {
          const next = await initializeUpgradeState(true);
          if (next.shouldResumeExecution || getUpgradeRuntimeState().mode === 'executing') {
            continue;
          }
        } catch (error) {
          const message = (error instanceof Error ? error.message : String(error)).slice(0, 512);
          setUpgradeRuntimeState({ mode: 'failed', planId: null, message });
          console.error('[upgrade] 后续版本盘点失败，保留原游标以便重试:', error);
        }
      }
      break;
    }
    if (ranAnyPlan && !isUpgradeBusinessBlocked()) {
      await recomputePrimary().catch((err) => console.error('[cards] 优先显示重算失败:', err));
      await runOccurrenceJob().catch((err) => console.error('[reminders] 升级后补齐期次失败:', err));
    }
  })().finally(() => {
    activeExecution = null;
  });
  return activeExecution;
}

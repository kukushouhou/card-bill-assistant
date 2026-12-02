import type { CustomReminder, Prisma } from '../../generated/prisma/client';
import { addDays, shanghaiMidnight } from '../../lib/dates';
import { prisma } from '../../lib/prisma';
import { customTargetDatesBetween, occurrenceAvailableDate } from './custom-schedule';

/** 账单中心的实际预览窗口；首页读取其中最近 14 天。 */
export const OCCURRENCE_PREVIEW_DAYS = 30;

const pendingRuleSaves = new Set<Promise<unknown>>();

/** 零点前已开始的保存可能在零点后才提交。当天扫描须能看见这些新增或重新启用的规则。 */
export function trackRuleSave<T>(write: Promise<T>): Promise<T> {
  pendingRuleSaves.add(write);
  return write.finally(() => { pendingRuleSaves.delete(write); });
}

/** 生成、修改和删除同一条规则时，先取得规则行锁再读取当前配置。 */
export function withReminderLock<T>(id: number, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM CustomReminder WHERE id = ${id} FOR UPDATE`;
    return fn(tx);
  });
}

/** 在持有规则锁（或刚刚新建规则）的事务中执行。普通补齐只插缺口。 */
export async function prepareReminderOccurrences(
  tx: Prisma.TransactionClient,
  reminder: CustomReminder,
  day: Date,
  rebuildOpen = false,
  preserveBeforeAnchor = reminder.type !== 'once',
  minGenerateDate?: Date,
): Promise<void> {
  const daysBefore = ((reminder.daysBefore as number[]) ?? []).filter(Number.isInteger);
  const lead = Math.max(0, ...daysBefore);
  const dayMidnight = shanghaiMidnight(day);
  const cutoff = shanghaiMidnight(reminder.enabled ? day : reminder.disabledAt ?? day);
  const previous = await tx.customReminderOccurrence.findMany({
    where: { reminderId: reminder.id },
    select: { id: true, targetDate: true, availableDate: true, status: true, amount: true, businessType: true },
  });
  const byDate = new Map(previous.map(row => [row.targetDate.getTime(), row]));

  // 停用态不变量：只清除尚未进入办理期的未来预览，保留并同步此前已生效的未处理项；历史已停用规则绝不凭空新造期次。
  if (!reminder.enabled) {
    if (rebuildOpen) {
      await tx.customReminderOccurrence.deleteMany({
        where: { reminderId: reminder.id, status: 'open', availableDate: { gt: cutoff } },
      });
      if (previous.some(row => row.status === 'open' && (!row.availableDate || row.availableDate <= cutoff))) {
        await tx.customReminderOccurrence.updateMany({
          where: { reminderId: reminder.id, status: 'open', availableDate: { lte: cutoff } },
          data: {
            name: reminder.name,
            note: reminder.note,
            suspended: reminder.hideOpenWhenDisabled,
          },
        });
      }
    }
    if (cutoff.getTime() === dayMidnight.getTime()) {
      const disabledHorizon = addDays(cutoff, lead);
      const disabledTargets = customTargetDatesBetween(reminder, reminder.anchorDate, disabledHorizon);
      const pendingToday: Prisma.CustomReminderOccurrenceCreateManyInput[] = [];
      for (const targetDate of disabledTargets) {
        if (byDate.has(targetDate.getTime())) continue;
        const availableDate = occurrenceAvailableDate(targetDate, daysBefore);
        if (availableDate > cutoff) continue;
        pendingToday.push({
          reminderId: reminder.id,
          name: reminder.name,
          note: reminder.note,
          businessType: reminder.businessType,
          targetDate,
          availableDate,
          daysBefore,
          amount: reminder.businessType === 'fixed_bill' ? reminder.fixedAmount : null,
          suspended: reminder.hideOpenWhenDisabled,
        });
      }
      if (pendingToday.length) await tx.customReminderOccurrence.createMany({ data: pendingToday });
    }
    return;
  }

  const horizon = addDays(cutoff, Math.max(lead, OCCURRENCE_PREVIEW_DAYS));
  const anchorMidnight = shanghaiMidnight(reminder.anchorDate);
  // 往期保护水位为今日零点：仅保护已过到期日（targetDate < 今日零点）的未处理期次保留原金额与类型；
  // 今日及以后的未到期期次在 rebuildOpen 时按最新规则重建，同时未指定 minGenerateDate 时仍不早于未来 anchorDate 生成。
  const preserveFloor = dayMidnight;
  const rebuildStart = anchorMidnight > dayMidnight ? anchorMidnight : dayMidnight;
  const targetStart = minGenerateDate
    ? shanghaiMidnight(minGenerateDate)
    : rebuildOpen && preserveBeforeAnchor
      ? rebuildStart
      : reminder.anchorDate;
  const targets = customTargetDatesBetween(reminder, targetStart, horizon);
  // 单次提醒在到期日后经历停用重开（anchorDate 晚于 specificDate）且此前已保留该目标日的未处理逾期期次时，
  // 后续仅修改名称/备注/金额不得将这笔既有未结清期次删空，而应将其作为唯一有效目标原地重建更新。
  if (
    rebuildOpen
    && !preserveBeforeAnchor
    && reminder.type === 'once'
    && reminder.specificDate
    && targets.length === 0
  ) {
    const specificMidnight = shanghaiMidnight(reminder.specificDate);
    if (byDate.get(specificMidnight.getTime())?.status === 'open') {
      targets.push(specificMidnight);
    }
  }
  if (rebuildOpen) {
    // 仅重建保护水位及之后的未处理期次；早于保护水位的往期未结清账单/提醒仅同步名称、备注与挂起状态（原为单次提醒且未转周期除外）。
    if (preserveBeforeAnchor && previous.some(row => row.status === 'open' && row.targetDate < preserveFloor)) {
      await tx.customReminderOccurrence.updateMany({
        where: { reminderId: reminder.id, status: 'open', targetDate: { lt: preserveFloor } },
        data: {
          name: reminder.name,
          note: reminder.note,
          suspended: false,
        },
      });
    }
    await tx.customReminderOccurrence.deleteMany({
      where: {
        reminderId: reminder.id,
        status: 'open',
        ...(preserveBeforeAnchor ? { targetDate: { gte: preserveFloor } } : {}),
      },
    });
  }
  const data: Prisma.CustomReminderOccurrenceCreateManyInput[] = [];
  for (const targetDate of targets) {
    const old = byDate.get(targetDate.getTime());
    if (old && (!rebuildOpen || old.status !== 'open' || (preserveBeforeAnchor && targetDate < preserveFloor))) continue;
    let amount = reminder.businessType === 'fixed_bill' ? reminder.fixedAmount : null;
    if (reminder.businessType === 'dynamic_bill' && old?.businessType === 'dynamic_bill') amount = old.amount;
    data.push({
      // 同一目标日期沿用编号，通知防重和已有页面引用都以此识别同一期。
      ...(old && { id: old.id }),
      reminderId: reminder.id, name: reminder.name, note: reminder.note, businessType: reminder.businessType,
      targetDate, availableDate: occurrenceAvailableDate(targetDate, daysBefore), daysBefore, amount,
      suspended: false,
    });
  }
  if (data.length) await tx.customReminderOccurrence.createMany({ data });
}

/** 每条规则独立提交。只有所有规则完成，调度器才能推进成功日期。 */
export async function prepareAllReminderOccurrences(day: Date): Promise<void> {
  await Promise.allSettled([...pendingRuleSaves]);
  const rules = await prisma.customReminder.findMany({ where: { enabled: true }, select: { id: true }, orderBy: { id: 'asc' } });
  const errors: unknown[] = [];
  for (const { id } of rules) {
    try {
      await withReminderLock(id, async tx => {
        const reminder = await tx.customReminder.findUnique({ where: { id } });
        if (reminder?.enabled) await prepareReminderOccurrences(tx, reminder, day);
      });
    } catch (error) {
      console.error(`[reminders] 规则 ${id} 期次生成失败:`, error);
      errors.push(error);
    }
  }
  if (errors.length) throw new AggregateError(errors, `${errors.length} 条提醒规则未完成`);
}

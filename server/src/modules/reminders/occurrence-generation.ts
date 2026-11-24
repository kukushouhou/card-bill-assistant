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
  tx: Prisma.TransactionClient, reminder: CustomReminder, day: Date, rebuildOpen = false,
): Promise<void> {
  const daysBefore = ((reminder.daysBefore as number[]) ?? []).filter(Number.isInteger);
  const lead = Math.max(0, ...daysBefore);
  const cutoff = shanghaiMidnight(reminder.enabled ? day : reminder.disabledAt ?? day);
  // 停用后只保留当时已生效的未处理项，尚未生效的预览不能随日历变成待还。
  const horizon = addDays(cutoff, reminder.enabled ? Math.max(lead, OCCURRENCE_PREVIEW_DAYS) : lead);
  const targets = customTargetDatesBetween(reminder, reminder.anchorDate, horizon);
  const previous = await tx.customReminderOccurrence.findMany({
    where: { reminderId: reminder.id },
    select: { id: true, targetDate: true, status: true, amount: true, businessType: true },
  });
  const byDate = new Map(previous.map(row => [row.targetDate.getTime(), row]));
  if (rebuildOpen) {
    await tx.customReminderOccurrence.deleteMany({ where: { reminderId: reminder.id, status: 'open' } });
  }
  const data: Prisma.CustomReminderOccurrenceCreateManyInput[] = [];
  for (const targetDate of targets) {
    const old = byDate.get(targetDate.getTime());
    if (old && (!rebuildOpen || old.status !== 'open')) continue;
    let amount = reminder.businessType === 'fixed_bill' ? reminder.fixedAmount : null;
    if (reminder.businessType === 'dynamic_bill' && old?.businessType === 'dynamic_bill') amount = old.amount;
    data.push({
      // 同一目标日期沿用编号，通知防重和已有页面引用都以此识别同一期。
      ...(old && { id: old.id }),
      reminderId: reminder.id, name: reminder.name, note: reminder.note, businessType: reminder.businessType,
      targetDate, availableDate: occurrenceAvailableDate(targetDate, daysBefore), daysBefore, amount,
      suspended: !reminder.enabled && reminder.hideOpenWhenDisabled,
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

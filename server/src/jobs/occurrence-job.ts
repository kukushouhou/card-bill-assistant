import { addDays, shanghaiMidnight, ymd } from '../lib/dates';
import { prisma } from '../lib/prisma';
import { prepareAllReminderOccurrences } from '../modules/reminders/occurrence-generation';
import { isUpgradeBusinessBlocked } from '../modules/upgrades/upgrade.runtime';

const SUCCESS_DAY_KEY = 'reminders.occurrences.generatedThrough';
let successDay: string | undefined;
let retryAt = 0;
let running: Promise<void> | null = null;

function nextRetry(time: number, day: Date): number {
  const minute = 60_000;
  const elapsed = (time - day.getTime()) / minute;
  if (elapsed < 10) return day.getTime() + 10 * minute;
  if (elapsed < 20) return day.getTime() + 20 * minute;
  return Math.min(day.getTime() + (Math.floor(elapsed / 60) + 1) * 60 * minute, addDays(day, 1).getTime());
}

/** 启动、升级恢复、十分钟检查及每日推送前兜底共用；跨零点结束时只登记实际处理的业务日。 */
export async function runOccurrenceJob(now = new Date(), options?: { force?: boolean }): Promise<void> {
  if (isUpgradeBusinessBlocked()) {
    retryAt = 0;
    return;
  }
  while (running) {
    await running;
    if (isUpgradeBusinessBlocked()) {
      retryAt = 0;
      return;
    }
  }
  const date = ymd(now);
  if (options?.force && successDay !== date) {
    retryAt = 0;
  }
  if (successDay === date || now.getTime() < retryAt) return;
  const day = shanghaiMidnight(now);
  const tracked: Promise<void> = (async () => {
    if (successDay === undefined) {
      if (!prisma?.appSetting?.findMany) return;
      const settings = await prisma.appSetting.findMany({
        where: { key: { in: ['installedAt', SUCCESS_DAY_KEY] } }, select: { key: true, value: true },
      });
      if (!settings.some(row => row.key === 'installedAt')) return;
      successDay = settings.find(row => row.key === SUCCESS_DAY_KEY)?.value ?? '';
      if (successDay === date) return;
    }
    await prepareAllReminderOccurrences(day);
    await prisma.appSetting.upsert({
      where: { key: SUCCESS_DAY_KEY }, create: { key: SUCCESS_DAY_KEY, value: date }, update: { value: date },
    });
    successDay = date;
    retryAt = 0;
  })().catch(error => {
    retryAt = nextRetry(Math.max(Date.now(), now.getTime()), day);
    console.error(`[reminders] ${date} 期次未补齐，下次重试 ${new Date(retryAt).toISOString()}`, error);
  }).finally(() => {
    if (running === tracked) running = null;
  });
  running = tracked;
  await tracked;
}

export async function waitForOccurrenceJob(): Promise<void> {
  while (running) await running;
}

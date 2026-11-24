import { describe, expect, it, vi } from 'vitest';
import type { CustomReminder, Prisma } from '../src/generated/prisma/client';
import { addDays, fromYmd } from '../src/lib/dates';
import { prepareReminderOccurrences } from '../src/modules/reminders/occurrence-generation';

const day = fromYmd('2026-11-24');
const target = addDays(day, 3);
function rule(overrides: Partial<CustomReminder> = {}): CustomReminder {
  return { id: 12, name: '房租', type: 'once', businessType: 'fixed_bill', interval: 1, anchorDate: day,
    specificDate: target, daysBefore: [1], fixedAmount: 3000, enabled: true, hideOpenWhenDisabled: false,
    note: null, disabledAt: null, ...overrides } as CustomReminder;
}
function fixture(rows: object[] = []) {
  const occurrences = { findMany: vi.fn().mockResolvedValue(rows), createMany: vi.fn(), deleteMany: vi.fn() };
  return { occurrences, tx: { customReminderOccurrence: occurrences } as unknown as Prisma.TransactionClient };
}

describe('按规则准备真实期次', () => {
  it('24 日已备好 27 日的预览，最早办理日仍为 26 日', async () => {
    const { tx, occurrences } = fixture();
    await prepareReminderOccurrences(tx, rule(), day);
    expect(occurrences.createMany.mock.calls[0][0].data).toEqual([expect.objectContaining({
      reminderId: 12, targetDate: target, availableDate: addDays(day, 2), amount: 3000,
    })]);
  });

  it('最长提前天数超过三十天时，覆盖今天已经生效的期次', async () => {
    const { tx, occurrences } = fixture();
    await prepareReminderOccurrences(tx, rule({ daysBefore: [45], specificDate: addDays(day, 45) }), day);
    expect(occurrences.createMany.mock.calls[0][0].data[0].availableDate).toEqual(day);
  });

  it.each(['open', 'paid', 'completed'])('补齐时跳过已存在的 %s 记录，不重建编号', async status => {
    const { tx, occurrences } = fixture([{ id: 7, targetDate: target, status }]);
    await prepareReminderOccurrences(tx, rule(), day);
    expect(occurrences.createMany).not.toHaveBeenCalled();
    expect(occurrences.deleteMany).not.toHaveBeenCalled();
  });

  it('停用时清除未生效的预览，只保留当时已生效的未处理项', async () => {
    const { tx, occurrences } = fixture();
    await prepareReminderOccurrences(tx, rule({ enabled: false, disabledAt: day, hideOpenWhenDisabled: true,
      type: 'daily', specificDate: null, daysBefore: [0] }), day, true);
    expect(occurrences.createMany.mock.calls[0][0].data).toEqual([
      expect.objectContaining({ targetDate: day, suspended: true }),
    ]);
  });

  it('编辑动态账单时保留同日期的原编号和已填写金额', async () => {
    const { tx, occurrences } = fixture([{ id: 42, status: 'open', targetDate: target, businessType: 'dynamic_bill', amount: 88.6 }]);
    await prepareReminderOccurrences(tx, rule({ businessType: 'dynamic_bill' }), day, true);
    expect(occurrences.createMany.mock.calls[0][0].data[0]).toMatchObject({ id: 42, amount: 88.6 });
  });
});

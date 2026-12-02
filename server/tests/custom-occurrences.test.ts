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
  const occurrences = {
    findMany: vi.fn().mockResolvedValue(rows),
    createMany: vi.fn(),
    deleteMany: vi.fn(),
    updateMany: vi.fn(),
  };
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

  it('停用重开或改周期推进锚点后，保留早于新锚点的往期未结清账单不被误删', async () => {
    const overdueDate = fromYmd('2026-11-15');
    const futureOldDate = fromYmd('2026-12-15');
    const { tx, occurrences } = fixture([
      { id: 10, status: 'open', targetDate: overdueDate, businessType: 'fixed_bill', amount: 3000 },
      { id: 11, status: 'open', targetDate: futureOldDate, businessType: 'fixed_bill', amount: 3000 },
    ]);
    await prepareReminderOccurrences(
      tx,
      rule({ type: 'monthly', specificDate: null, dayOfMonth: 28, anchorDate: day, name: '新房租名' }),
      day,
      true,
    );
    expect(occurrences.updateMany).toHaveBeenCalledWith({
      where: { reminderId: 12, status: 'open', targetDate: { lt: day } },
      data: { name: '新房租名', note: null, suspended: false },
    });
    expect(occurrences.deleteMany).toHaveBeenCalledWith({
      where: { reminderId: 12, status: 'open', targetDate: { gte: day } },
    });
  });

  it('将原周期规则改为单次提醒时，仍保留早于新锚点的历史未结清期次', async () => {
    const overdueDate = fromYmd('2026-11-15');
    const { tx, occurrences } = fixture([
      { id: 10, status: 'open', targetDate: overdueDate, businessType: 'fixed_bill', amount: 3000 },
    ]);
    await prepareReminderOccurrences(
      tx,
      rule({ type: 'once', specificDate: fromYmd('2026-12-15'), anchorDate: day }),
      day,
      true,
      true,
    );
    expect(occurrences.deleteMany).toHaveBeenCalledWith({
      where: { reminderId: 12, status: 'open', targetDate: { gte: day } },
    });
  });

  it('周期账单未改日期仅改金额或类型时，旧锚点早于今天仍保护已到期往期账单不被回溯覆盖或唯一键冲突', async () => {
    const oldAnchor = fromYmd('2026-10-01');
    const overdueOct = fromYmd('2026-10-20');
    const upcomingDec = fromYmd('2026-12-20');
    const { tx, occurrences } = fixture([
      { id: 21, status: 'open', targetDate: overdueOct, businessType: 'fixed_bill', amount: 3000 },
      { id: 22, status: 'open', targetDate: upcomingDec, businessType: 'fixed_bill', amount: 3000 },
    ]);
    await prepareReminderOccurrences(
      tx,
      rule({
        type: 'monthly',
        specificDate: null,
        dayOfMonth: 20,
        anchorDate: oldAnchor,
        fixedAmount: 3500 as unknown as CustomReminder['fixedAmount'],
        name: '房租调价',
      }),
      day, // 2026-11-24
      true,
      true,
    );
    expect(occurrences.updateMany).toHaveBeenCalledWith({
      where: { reminderId: 12, status: 'open', targetDate: { lt: day } },
      data: { name: '房租调价', note: null, suspended: false },
    });
    expect(occurrences.deleteMany).toHaveBeenCalledWith({
      where: { reminderId: 12, status: 'open', targetDate: { gte: day } },
    });
    // createMany 只重建 12-20（3500），不重复插入已保留的 10-20（3000）
    const createdDates = occurrences.createMany.mock.calls[0][0].data.map((d: { targetDate: Date; amount: number }) => ({
      targetDate: d.targetDate,
      amount: d.amount,
    }));
    expect(createdDates).toEqual([{ targetDate: upcomingDec, amount: 3500 }]);
  });

  it('停用态不凭空补造新期次、保留已进办理期的活跃期次，且多周期（每季度）重开保留原相位锚点', async () => {
    // 1) 停用时同时缩窄 daysBefore：已进入办理期（availableDate <= cutoff）的未结清账单必须保留不被删除
    const activeTarget = fromYmd('2026-11-27');
    const futurePreview = fromYmd('2026-12-27');
    const { tx: tx1, occurrences: occ1 } = fixture([
      { id: 31, status: 'open', targetDate: activeTarget, availableDate: fromYmd('2026-11-22'), businessType: 'fixed_bill', amount: 1500 },
      { id: 32, status: 'open', targetDate: futurePreview, availableDate: fromYmd('2026-12-22'), businessType: 'fixed_bill', amount: 1500 },
    ]);
    await prepareReminderOccurrences(
      tx1,
      rule({ type: 'monthly', specificDate: null, dayOfMonth: 27, daysBefore: [1], enabled: false, disabledAt: day, hideOpenWhenDisabled: false }),
      day,
      true,
    );
    expect(occ1.deleteMany).toHaveBeenCalledWith({
      where: { reminderId: 12, status: 'open', availableDate: { gt: day } },
    });
    expect(occ1.updateMany).toHaveBeenCalledWith({
      where: { reminderId: 12, status: 'open', availableDate: { lte: day } },
      data: { name: '房租', note: null, suspended: false },
    });

    // 2) 历史已停用规则（disabledAt < day）再次执行时绝不新造期次
    const { tx: tx2, occurrences: occ2 } = fixture([]);
    await prepareReminderOccurrences(
      tx2,
      rule({ type: 'monthly', specificDate: null, dayOfMonth: 25, daysBefore: [10], enabled: false, disabledAt: fromYmd('2026-11-10') }),
      day,
      true,
    );
    expect(occ2.createMany).not.toHaveBeenCalled();

    // 3) 每季度（interval=3, anchor=2026-11-01, dayOfMonth=15）规则在 2027-01-20 重开：保持 11月->2月 相位生成 2027-02-15，不生成错位月份
    const reopenDay = fromYmd('2027-01-20');
    const { tx: tx3, occurrences: occ3 } = fixture([]);
    await prepareReminderOccurrences(
      tx3,
      rule({ type: 'monthly', interval: 3, specificDate: null, dayOfMonth: 15, anchorDate: fromYmd('2026-11-01'), enabled: true }),
      reopenDay,
      false,
      true,
      reopenDay,
    );
    expect(occ3.createMany.mock.calls[0][0].data.map((r: { targetDate: Date }) => r.targetDate)).toEqual([
      fromYmd('2027-02-15'),
    ]);

    // 4) 单次提醒在停用期间已过目标日，重开后将持久 anchorDate 推进至重开日，次日零点无第 6 参调度也不回补过期账单
    const { tx: tx4, occurrences: occ4 } = fixture([]);
    await prepareReminderOccurrences(
      tx4,
      rule({ type: 'once', specificDate: fromYmd('2026-11-20'), anchorDate: reopenDay, enabled: true }),
      fromYmd('2027-01-21'),
    );
    expect(occ4.createMany).not.toHaveBeenCalled();

    // 5) 季度规则重开时 anchorDate 推进至原相位首个目标日 2027-02-15，次日零点无第 6 参调度同样不回补停用空窗期
    const { tx: tx5, occurrences: occ5 } = fixture([]);
    await prepareReminderOccurrences(
      tx5,
      rule({ type: 'monthly', interval: 3, specificDate: null, dayOfMonth: 15, anchorDate: fromYmd('2027-02-15'), enabled: true }),
      fromYmd('2027-01-21'),
    );
    expect(occ5.createMany.mock.calls[0][0].data.map((r: { targetDate: Date }) => r.targetDate)).toEqual([
      fromYmd('2027-02-15'),
    ]);

    // 6) 单次账单在到期日后经历停用重开且已保留 open 逾期期次时，后续仅修改金额/名称不会将该逾期期次删空
    const { tx: tx6, occurrences: occ6 } = fixture([
      {
        id: 88,
        status: 'open',
        targetDate: fromYmd('2026-11-20'),
        availableDate: fromYmd('2026-11-15'),
        businessType: 'fixed_bill',
        amount: 300,
      },
    ]);
    await prepareReminderOccurrences(
      tx6,
      rule({
        type: 'once',
        specificDate: fromYmd('2026-11-20'),
        anchorDate: reopenDay,
        fixedAmount: 360 as never,
        name: '物业费调整',
        enabled: true,
      }),
      fromYmd('2027-01-25'),
      true,
      false,
    );
    expect(occ6.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          id: 88,
          name: '物业费调整',
          targetDate: fromYmd('2026-11-20'),
          amount: 360,
        }),
      ],
    });
  });
});

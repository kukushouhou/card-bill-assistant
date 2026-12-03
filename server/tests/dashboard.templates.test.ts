import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fromYmd } from '../src/lib/dates';
import { dashboardSchedule, dashboardWork } from '../src/modules/bills/dashboard';

const mocks = vi.hoisted(() => ({
  cards: vi.fn(), bills: vi.fn(), occurrences: vi.fn(), snapshot: vi.fn(),
}));
vi.mock('../src/lib/prisma', () => ({ prisma: {
  card: { findMany: mocks.cards }, bill: { findMany: mocks.bills }, customReminderOccurrence: { findMany: mocks.occurrences },
} }));
vi.mock('../src/modules/bills/ledger-data', () => ({ loadLedgerData: mocks.snapshot }));
const now = fromYmd('2026-11-20');
const card = { bankName: '测试银行', cardLast4: '1234', status: 'active', statementDay: 20, dueRule: 'offset',
  dueOffsetDays: 20, dueDay: null, annualFeeDate: fromYmd('2026-11-26'), businessPrimaryId: null };

describe('首页模板共用的账单事实', () => {
  beforeEach(() => vi.clearAllMocks());
  it('完整返回超过一页的未还，固定和动态账单只在清单中出现，常规提醒按原待办范围处理', async () => {
    const source = { cardId: 1, period: '2026-11', statementDate: now, dueDate: now, paidAt: null, paidStatus: 'unpaid', daysOverdue: null };
    mocks.snapshot.mockResolvedValue({ scopeCards: [{ id: 1 }], rows: [...Array.from({ length: 105 }, (_, i) => ({ ...source, id: i + 1 })),
      { ...source, id: 200, paidStatus: 'paid' }, { ...source, id: 201, paidStatus: 'partial', dueDate: fromYmd('2026-11-19') }] });
    const occurrence = { reminderId: 1, availableDate: now, targetDate: now, daysBefore: [0], status: 'open', amount: null, suspended: false, completedAt: null };
    mocks.occurrences.mockResolvedValue(['general','fixed_bill','dynamic_bill'].map((businessType, id) => ({ ...occurrence, id: id + 1, name: businessType, businessType }))
      .concat([{ ...occurrence, id: 9, name: '未来常规提醒', businessType: 'general', targetDate: fromYmd('2026-12-01') }]));
    const result = await dashboardWork(now);
    expect(result.bills).toHaveLength(108);
    expect(result.urgentKeys).toHaveLength(107);
    expect(result.urgentKeys).not.toContain('bill:201');
    expect(result.reminders.map(r => r.id)).toEqual([1]);
    expect(result.bills[0]?.id).toBe(201);
    expect(mocks.occurrences).toHaveBeenCalledWith({ where: { status: 'open', suspended: false, availableDate: { lte: now } } });
  });
  it('合并邮件按一份计数，两张卡可同时已取得；同日年费完整显示，区分收取日和出账日', async () => {
    mocks.cards.mockResolvedValue([{ ...card, id: 1 }, { ...card, id: 2, cardLast4: '5678' }, { ...card, id: 3, annualFeeDate: null }]);
    const bill = { cardId: 1, mailLogId: 87, period: '2026-11', dueDate: now, currency: 'CNY', paidStatus: 'unpaid', source: 'email', cards: [{ cardId: 2 }] };
    const autoNoneBill = { id: 12, cardId: 3, mailLogId: null, period: '2026-11', dueDate: now, currency: 'CNY', paidStatus: 'paid', amount: 0, source: 'auto-none', cards: [] };
    mocks.bills.mockResolvedValue([{ ...bill, id: 10 }, { ...bill, id: 11, currency: 'USD' }]);
    const result = await dashboardSchedule(now);
    const group = result.statements.find(g => g.date === '2026-11-20')!;
    expect(group.mailCount).toBe(1);
    expect(group.cards.map(c => c.received)).toEqual([true,true,false]);
    expect(result.fees.map(f => [f.date, f.chargeDate])).toEqual(Array(2).fill(['2026-12-20', '2026-11-26']));
    expect(mocks.bills.mock.calls[0][0].where.source).toBeUndefined();
    const following = await dashboardSchedule(fromYmd('2026-11-21'));
    expect(following.statements.find(g => g.date === '2026-11-20')).toMatchObject({
      mailCount: 1, cards: [{ received: true }, { received: true }, { received: false }],
    });
    // 多卡一户零账单（auto-none）同样计为已收齐，不再长期误报待收账单
    mocks.bills.mockResolvedValueOnce([{ ...bill, id: 10 }, autoNoneBill]);
    const settled = await dashboardSchedule(fromYmd('2026-11-21'));
    expect(settled.statements.find(g => g.date === '2026-11-20')).toBeUndefined();
  });
  it('跨年后不再保留去年十二月的年费预提醒，下一次年费顺延至本年', async () => {
    mocks.cards.mockResolvedValue([{ ...card, id: 1, annualFeeDate: fromYmd('2025-12-28') }]);
    mocks.bills.mockResolvedValue([]);
    expect((await dashboardSchedule(fromYmd('2026-01-10'))).fees[0]).toMatchObject({ chargeDate: '2026-12-28', date: '2027-01-20' });
  });
});

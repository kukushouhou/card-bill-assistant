import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyParsedBill,
  applyParsedBills,
  applyParsedBillsInTransaction,
  applyCurrentCycleTransactions,
  diffCardRule,
  normalizeTransactionDate,
  type CardRuleSnapshot,
} from '../src/parsers/pipeline';
import type { ParsedBill, ParsedTransaction } from '../src/parsers/types';
import { isAccountBillParser } from '../src/parsers/registry';
import { fromYmd } from '../src/lib/dates';

// mock prisma：$transaction 直接把 tx 传给回调，不落真库
const tx = vi.hoisted(() => ({
  card: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    delete: vi.fn(),
  },
  cardAlias: { findMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn() },
  bill: {
    upsert: vi.fn(),
    findMany: vi.fn(),
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    deleteMany: vi.fn(),
    count: vi.fn(),
  },
  billCard: { count: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn(), upsert: vi.fn(), findMany: vi.fn() },
  billTransaction: {
    deleteMany: vi.fn(),
    createMany: vi.fn(),
    findMany: vi.fn(),
    count: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
}));
vi.mock('../src/lib/prisma', () => ({
  prisma: { $transaction: (fn: (t: typeof tx) => unknown) => fn(tx) },
}));

function makeCard(overrides: Partial<CardRuleSnapshot> = {}): CardRuleSnapshot {
  return { statementDay: 5, dueRule: 'offset', dueDay: null, dueOffsetDays: 18, ...overrides };
}

describe('diffCardRule', () => {
  it('规则与账单一致时无更新', () => {
    // 出账 8/5 + 18 天 = 8/23，与账单还款日一致
    const patch = diffCardRule(makeCard(), fromYmd('2026-08-05'), fromYmd('2026-08-23'));
    expect(patch).toBeNull();
  });

  it('还款日变化时同步偏移天数', () => {
    // 银行调整：还款日从 8/23 变为 8/25（偏移 18 → 20）
    const patch = diffCardRule(makeCard(), fromYmd('2026-08-05'), fromYmd('2026-08-25'));
    expect(patch).toEqual({ dueRule: 'offset', dueOffsetDays: 20, dueDay: null });
  });

  it('出账日变化时同步出账日', () => {
    // 出账日从 5 号变 7 号，偏移不变（7+18=25 与账单一致）
    const patch = diffCardRule(makeCard(), fromYmd('2026-08-07'), fromYmd('2026-08-25'));
    expect(patch).toEqual({ statementDay: 7 });
  });

  it('出账日与还款日同时变化时全部同步', () => {
    const patch = diffCardRule(makeCard(), fromYmd('2026-08-10'), fromYmd('2026-09-05'));
    expect(patch).toEqual({ statementDay: 10, dueRule: 'offset', dueOffsetDays: 26, dueDay: null });
  });

  it('月末截断的出账日不算变化（31 号出账的卡在 2 月落在 28 号）', () => {
    const card = makeCard({ statementDay: 31, dueOffsetDays: 20 });
    // 2/28 + 20 = 3/20，规则推算与账单一致，仅出账日被截断
    const patch = diffCardRule(card, fromYmd('2026-02-28'), fromYmd('2026-03-20'));
    expect(patch).toBeNull();
  });

  it('非截断原因的出账日前移仍会同步（31 → 28 发生在 31 天的月份）', () => {
    const card = makeCard({ statementDay: 31, dueOffsetDays: 20 });
    // 8 月有 31 天，出账 8/28 不是截断 → 银行确实改了出账日
    const patch = diffCardRule(card, fromYmd('2026-08-28'), fromYmd('2026-09-17'));
    expect(patch).toEqual({ statementDay: 28 });
  });

  it('fixed 规则：还款日推算不符时重推为 offset 规则', () => {
    const card = makeCard({ dueRule: 'fixed', dueDay: 25, dueOffsetDays: null });
    // fixed 25 号 → 推算 8/25，实际账单还款日 8/28 → 重推 offset+23
    const patch = diffCardRule(card, fromYmd('2026-08-05'), fromYmd('2026-08-28'));
    expect(patch).toEqual({ dueRule: 'offset', dueOffsetDays: 23, dueDay: null });
  });

  it('fixed 规则：还款日早于出账日属次月（每月19日出账、次月8日还款）', () => {
    const card = makeCard({ statementDay: 19, dueRule: 'fixed', dueDay: 8, dueOffsetDays: null });
    // 8/19 出账 → fixed 8 号在 8 月早于出账日，推算次月 9/8，与账单一致
    const patch = diffCardRule(card, fromYmd('2026-08-19'), fromYmd('2026-09-08'));
    expect(patch).toBeNull();
  });

  it('fixed 规则：12 月出账、次年还款不会误判规则变化', () => {
    const card = makeCard({ statementDay: 19, dueRule: 'fixed', dueDay: 8, dueOffsetDays: null });
    const patch = diffCardRule(card, fromYmd('2026-12-19'), fromYmd('2027-01-08'));
    expect(patch).toBeNull();
  });

  it('fixed 规则跨月推算不符时重推', () => {
    const card = makeCard({ statementDay: 19, dueRule: 'fixed', dueDay: 8, dueOffsetDays: null });
    // 实际还款日变为 9/10，推算 9/8 不符 → offset+22
    const patch = diffCardRule(card, fromYmd('2026-08-19'), fromYmd('2026-09-10'));
    expect(patch).toEqual({ dueRule: 'offset', dueOffsetDays: 22, dueDay: null });
  });

  it('offset 规则超 40 天时重推为 fixed 规则', () => {
    const card = makeCard({ dueOffsetDays: 18 });
    // 出账 8/5，还款 10/16（+72 天）→ fixed 每月 16 日
    const patch = diffCardRule(card, fromYmd('2026-08-05'), fromYmd('2026-10-16'));
    expect(patch).toEqual({ dueRule: 'fixed', dueOffsetDays: null, dueDay: 16 });
  });

  it('规则字段缺失（脏数据）时按账单重建', () => {
    const card = makeCard({ dueRule: 'offset', dueOffsetDays: null });
    const patch = diffCardRule(card, fromYmd('2026-08-05'), fromYmd('2026-08-23'));
    expect(patch).toEqual({ dueRule: 'offset', dueOffsetDays: 18, dueDay: null });
  });
});

describe('normalizeTransactionDate', () => {
  it('统一银行常见的完整日期、月日和紧凑日期格式', () => {
    const statementDate = fromYmd('2026-08-20');
    expect(normalizeTransactionDate('2026/08/18', statementDate)).toEqual(fromYmd('2026-08-18'));
    expect(normalizeTransactionDate('08/18', statementDate)).toEqual(fromYmd('2026-08-18'));
    expect(normalizeTransactionDate('0818', statementDate)).toEqual(fromYmd('2026-08-18'));
    expect(normalizeTransactionDate('260818', statementDate)).toEqual(fromYmd('2026-08-18'));
  });

  it('月日跨年时归入出账日前最近的一年', () => {
    const statementDate = fromYmd('2026-01-05');
    expect(normalizeTransactionDate('1231', statementDate)).toEqual(fromYmd('2025-12-31'));
    expect(normalizeTransactionDate('251231', statementDate)).toEqual(fromYmd('2025-12-31'));
  });
});

describe('applyParsedBill 明细元数据落库', () => {
  function makeBill(transactions?: ParsedTransaction[]): ParsedBill {
    return {
      bankName: '测试银行',
      cardLast4: '1234',
      amount: 100,
      currency: 'CNY',
      statementDate: fromYmd('2026-08-05'),
      dueDate: fromYmd('2026-08-23'),
      period: '2026-08',
      transactions,
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    tx.bill.upsert.mockResolvedValue({ id: 101 });
    tx.bill.findMany.mockResolvedValue([]);
    tx.bill.findFirst.mockResolvedValue(null);
    tx.bill.findUnique.mockResolvedValue(null);
    tx.bill.count.mockResolvedValue(0);
    tx.card.findMany.mockResolvedValue([]);
    // 单卡场景：BillCard 关联数与卡数一致，不触发重建
    tx.billCard.count.mockResolvedValue(1);
    tx.billTransaction.findMany.mockResolvedValue([]);
    tx.billTransaction.count.mockResolvedValue(0);
    // 已有卡档案：规则与账单一致，不触发改卡逻辑
    tx.card.findUnique.mockResolvedValue({
      id: 7,
      holderName: '张三',
      statementDay: 5,
      dueRule: 'offset',
      dueDay: null,
      dueOffsetDays: 18,
      annualFeeDate: null,
      annualFeeDateManual: false,
    });
  });

  it('含明细账单写入 mailLogId + hasDetails + 年费合计 + source=email', async () => {
    const id = await applyParsedBill(55, 'cmb2026', makeBill([
      { date: '08-01', description: '超市消费', amount: 88 },
      { date: '08-02', description: '信用卡年费', amount: 300 },
    ]));
    expect(id).toBe(101);
    expect(tx.bill.upsert).toHaveBeenCalledTimes(1);
    const arg = tx.bill.upsert.mock.calls[0]![0] as { create: Record<string, unknown>; update: Record<string, unknown> };
    expect(arg.create).toMatchObject({ mailLogId: 55, hasDetails: true, annualFeeAmount: 300, source: 'email' });
    expect(arg.update).toMatchObject({ mailLogId: 55, hasDetails: true, annualFeeAmount: 300, source: 'email' });
  });

  it.each(['email', 'manual'])('历史补录保留 %s 卡片的当前账期规则，正常合账仍写入账单', async source => {
    tx.card.findUnique.mockResolvedValue({ id: 7, holderName: '张三', source,
      statementDay: 1, dueRule: 'fixed', dueDay: 8, dueOffsetDays: null,
      businessRole: 'primary', businessRelationDate: fromYmd('2026-09-01'),
      annualFeeDate: null, annualFeeDateManual: false });
    const protectedIds = source === 'email' ? new Set([7]) : new Set<number>();
    await applyParsedBillsInTransaction(tx as unknown as Parameters<typeof applyParsedBillsInTransaction>[0], 55, 'cgb2026',
      [{ ...makeBill(), businessCards: { primaryCardLast4: '1234', supplementaryCards: [] } }], protectedIds);
    expect(tx.bill.upsert).toHaveBeenCalledTimes(1);
    expect(tx.card.update.mock.calls.some(([arg]) => ['statementDay', 'dueRule', 'dueDay', 'dueOffsetDays'].some(key => key in arg.data))).toBe(false);
    expect(tx.card.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: {
      businessPrimaryId: { in: [7] }, id: { notIn: [...protectedIds] }, source: { not: 'manual' },
    } }));
  });

  it('按账单顺序持久化卡片归属、标准日期和原交易币种', async () => {
    await applyParsedBill(55, 'cmb2026', makeBill([
      {
        date: '08/01',
        description: '境外消费',
        amount: 88,
        currency: 'CNY',
        originalAmount: 12.5,
        originalCurrency: 'USD',
        cardLast4: '1234',
      },
    ]));

    expect(tx.billTransaction.deleteMany).toHaveBeenCalledWith({ where: { billId: 101 } });
    expect(tx.billTransaction.createMany).toHaveBeenCalledWith({
      data: [{
        billId: 101,
        bankName: '测试银行',
        cardId: 7,
        cardLast4: '1234',
        sourceCardLast4: '1234',
        transactionDate: fromYmd('2026-08-01'),
        dateText: '08/01',
        description: '境外消费',
        amount: 88,
        currency: 'CNY',
        originalAmount: 12.5,
        originalCurrency: 'USD',
        sequence: 0,
      }],
    });
    expect(tx.bill.update).toHaveBeenCalledWith({ where: { id: 101 }, data: { hasDetails: true } });
  });

  it('原交易金额与入账金额完全相同时不重复持久化', async () => {
    await applyParsedBill(55, 'icbc2026', makeBill([
      {
        date: '08/01',
        description: '人民币消费',
        amount: 88,
        currency: 'CNY',
        originalAmount: 88,
        originalCurrency: 'CNY',
        cardLast4: '1234',
      },
    ]));

    expect(tx.billTransaction.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ originalAmount: null, originalCurrency: null })],
    });
  });

  it('同一邮件的 CNY/USD 账单使用独立唯一键并在一次事务入口完成', async () => {
    tx.bill.upsert
      .mockResolvedValueOnce({ id: 101 })
      .mockResolvedValueOnce({ id: 102 });
    const cny = makeBill();
    const usd = { ...makeBill(), amount: 2.68, minAmount: 0.14, currency: 'USD' };

    const ids = await applyParsedBills(60, 'ceb2026', [cny, usd]);

    expect(ids).toEqual([101, 102]);
    expect(tx.bill.upsert.mock.calls.map((call) => call[0].where)).toEqual([
      { cardId_period_currency: { cardId: 7, period: '2026-08', currency: 'CNY' } },
      { cardId_period_currency: { cardId: 7, period: '2026-08', currency: 'USD' } },
    ]);
  });

  it('历史重读改变账单归属时原子替换旧行并承接手动还款状态', async () => {
    tx.bill.findMany.mockResolvedValue([{
      id: 89,
      cardId: 99,
      period: '2027-08',
      currency: 'CNY',
      paidStatus: 'partial',
      paidAt: fromYmd('2026-08-20'),
      paidAmount: 40,
    }]);

    await applyParsedBill(66, 'icbc2026', {
      ...makeBill(),
      period: '2027-08',
      statementDate: fromYmd('2027-08-05'),
      dueDate: fromYmd('2027-08-23'),
    });

    const moved = tx.bill.upsert.mock.calls[0]![0] as { create: Record<string, unknown> };
    expect(moved.create).toMatchObject({
      paidStatus: 'partial',
      paidAt: fromYmd('2026-08-20'),
      paidAmount: 40,
    });
    expect(tx.bill.deleteMany).toHaveBeenCalledWith({ where: { mailLogId: 66, id: { notIn: [101] } } });
    expect(tx.card.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ priority: expect.any(Number) }) }),
    );
  });

  it('入账币种与所属账单不一致时拒绝写入整封邮件', async () => {
    await expect(applyParsedBill(61, 'test', makeBill([
      { date: '08/01', description: '错误币种', amount: 1, currency: 'USD' },
    ]))).rejects.toThrow('CNY 账单包含 USD 入账明细');
    expect(tx.billTransaction.createMany).not.toHaveBeenCalled();
  });

  it('零金额及溢缴款账单初始化为已结清', async () => {
    await applyParsedBill(62, 'test', {
      ...makeBill(),
      amount: -10,
      period: '2027-08',
      statementDate: fromYmd('2027-08-05'),
      dueDate: fromYmd('2027-08-23'),
    });
    const arg = tx.bill.upsert.mock.calls[0]![0] as { create: Record<string, unknown> };
    expect(arg.create).toMatchObject({ paidStatus: 'paid', paidAmount: -10 });
  });

  it('无明细账单 hasDetails=false 且年费为 null', async () => {
    await applyParsedBill(56, 'cmb2026', makeBill());
    const arg = tx.bill.upsert.mock.calls[0]![0] as { create: Record<string, unknown> };
    expect(arg.create).toMatchObject({ mailLogId: 56, hasDetails: false, annualFeeAmount: null });
  });

  it('正式账单有明细时整段删除同账期未出账记录', async () => {
    await applyParsedBill(63, 'cmb2026', {
      ...makeBill([{ date: '08/03', description: '正式消费', amount: 10 }]),
      bankName: '招商银行',
      cycleStartDate: fromYmd('2026-07-09'),
      statementDate: fromYmd('2026-08-08'),
    });
    expect(tx.billTransaction.deleteMany).toHaveBeenCalledWith({
      where: {
        billId: null, statementMailLogId: null,
        dailyMailLogId: { not: null },
        bankName: '招商银行',
        transactionDate: {
          gte: fromYmd('2026-07-09'),
          lte: new Date(fromYmd('2026-08-08').getTime() + 86_400_000 - 1),
        },
      },
    });
  });

  it('正式账单无明细时把周期内日度交易转入正式账期', async () => {
    tx.billTransaction.findMany.mockResolvedValue([{
      id: 901,
      billId: null,
      cardId: null,
      cardLast4: '1234',
      currency: 'CNY',
    }]);
    await applyParsedBill(64, 'cmb2026', {
      ...makeBill(),
      bankName: '招商银行',
      cycleStartDate: fromYmd('2026-07-09'),
      statementDate: fromYmd('2026-08-08'),
    });
    expect(tx.billTransaction.update).toHaveBeenCalledWith({
      where: { id: 901 },
      data: { billId: 101, cardId: 7, sequence: 0 },
    });
    expect(tx.bill.update).toHaveBeenCalledWith({ where: { id: 101 }, data: { hasDetails: true } });
  });

  it('原地重解析无官方明细的正式账单时保留并重归并日度明细，同源双币种或乱序不触发 sequence 唯一冲突', async () => {
    tx.billTransaction.updateMany.mockResolvedValue({ count: 2 });
    tx.bill.findMany.mockResolvedValue([
      { id: 101, cardId: 7, period: '2026-08', currency: 'CNY', paidStatus: 'unpaid', paidAt: null, paidAmount: null },
      { id: 102, cardId: 7, period: '2026-08', currency: 'USD', paidStatus: 'unpaid', paidAt: null, paidAmount: null },
    ]);
    tx.bill.upsert
      .mockResolvedValueOnce({ id: 101 })
      .mockResolvedValueOnce({ id: 102 });
    tx.billTransaction.findMany.mockResolvedValue([
      { id: 911, dailyMailLogId: 500, sequence: 1, billId: null, cardId: 7, cardLast4: '1234', currency: 'CNY' },
      { id: 910, dailyMailLogId: 500, sequence: 0, billId: null, cardId: 7, cardLast4: '1234', currency: 'USD' },
    ]);

    await applyParsedBills(65, 'cmb2026', [
      {
        ...makeBill(),
        bankName: '招商银行',
        currency: 'CNY',
        cycleStartDate: fromYmd('2026-07-09'),
        statementDate: fromYmd('2026-08-08'),
      },
      {
        ...makeBill(),
        bankName: '招商银行',
        currency: 'USD',
        amount: 20,
        cycleStartDate: fromYmd('2026-07-09'),
        statementDate: fromYmd('2026-08-08'),
      },
    ]);

    expect(tx.billTransaction.deleteMany).toHaveBeenCalledWith({
      where: { billId: 101, dailyMailLogId: null },
    });
    expect(tx.billTransaction.update).toHaveBeenNthCalledWith(1, { where: { id: 911 }, data: { sequence: -1 } });
    expect(tx.billTransaction.update).toHaveBeenNthCalledWith(2, { where: { id: 910 }, data: { sequence: -2 } });
    expect(tx.billTransaction.update).toHaveBeenNthCalledWith(3, {
      where: { id: 911 },
      data: { billId: 101, cardId: 7, sequence: 0 },
    });
    expect(tx.billTransaction.update).toHaveBeenNthCalledWith(4, {
      where: { id: 910 },
      data: { billId: 102, cardId: 7, sequence: 1 },
    });
  });

  it('冻结卡收到真实邮件账单时仍入库，且不改写卡片状态', async () => {
    tx.card.findUnique.mockResolvedValue({
      id: 7,
      holderName: '张三',
      statementDay: 5,
      dueRule: 'offset',
      dueDay: null,
      dueOffsetDays: 18,
      annualFeeDate: null,
      annualFeeDateManual: false,
      status: 'frozen',
    });

    await applyParsedBill(59, 'cmb2026', makeBill());

    expect(tx.bill.upsert).toHaveBeenCalledTimes(1);
    expect(tx.card.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: expect.anything() }) }),
    );
  });

  it('零元年费减免识别日期但不计年费金额，返还行仍排除', async () => {
    await applyParsedBill(57, 'cmb2026', makeBill([
      { date: '08-01', description: '年费返还', amount: 300 },
      { date: '08-02', description: '已为您减免本年度年费', amount: 0 },
    ]));
    const arg = tx.bill.upsert.mock.calls[0]![0] as { create: Record<string, unknown> };
    expect(arg.create).toMatchObject({ hasDetails: true, annualFeeAmount: null });
    expect(tx.card.update).toHaveBeenCalledWith({
      where: { id: 7 },
      data: { annualFeeDate: fromYmd('2026-08-02') },
    });
  });

  it('明细含年费且日期可解析时自动识别年费收取日', async () => {
    await applyParsedBill(58, 'cmb2026', makeBill([
      { date: '2026-08-02', description: '信用卡年费', amount: 300 },
    ]));
    expect(tx.card.update).toHaveBeenCalledWith({
      where: { id: 7 },
      data: { annualFeeDate: fromYmd('2026-08-02') },
    });
  });

  it('年费收取日已被手动设置时不覆盖', async () => {
    tx.card.findUnique.mockResolvedValue({
      id: 7,
      holderName: '张三',
      statementDay: 5,
      dueRule: 'offset',
      dueDay: null,
      dueOffsetDays: 18,
      annualFeeDate: fromYmd('2024-03-15'),
      annualFeeDateManual: true,
    });
    await applyParsedBill(58, 'cmb2026', makeBill([
      { date: '2026-08-02', description: '信用卡年费', amount: 300 },
    ]));
    expect(tx.card.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ annualFeeDate: expect.anything() }) }),
    );
  });

  it('同一卡多条年费日期证据取最新一条', async () => {
    await applyParsedBill(58, 'cmb2026', makeBill([
      { date: '08-01', description: '年费', amount: 300 },
      { date: '08-03', description: '消费6次免年费300元', amount: 0 },
    ]));
    expect(tx.card.update).toHaveBeenCalledWith({
      where: { id: 7 },
      data: { annualFeeDate: fromYmd('2026-08-03') },
    });
  });

  it('历史旧账单重放不覆盖更新年份的自动年费日', async () => {
    tx.card.findUnique.mockResolvedValue({
      id: 7,
      holderName: '张三',
      statementDay: 5,
      dueRule: 'offset',
      dueDay: null,
      dueOffsetDays: 18,
      annualFeeDate: fromYmd('2026-08-02'),
      annualFeeDateManual: false,
    });
    await applyParsedBill(58, 'cmb2026', {
      ...makeBill([{ date: '2025-07-15', description: '信用卡年费', amount: 300 }]),
      period: '2025-08',
      statementDate: fromYmd('2025-08-05'),
      dueDate: fromYmd('2025-08-23'),
    });
    expect(tx.card.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ annualFeeDate: expect.anything() }) }),
    );
  });
});

describe('applyCurrentCycleTransactions 未出账落库', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tx.billTransaction.count.mockResolvedValue(0);
    tx.card.findUnique.mockResolvedValue({ id: 19 });
  });

  it('只关联已有卡片并以来源邮件序号保证幂等', async () => {
    const transactionAt = new Date(fromYmd('2026-08-19').getTime() + 2 * 3_600_000 + 38 * 60_000 + 56_000);
    const count = await applyCurrentCycleTransactions(88, [{
      bankName: '招商银行',
      transactions: [{
        date: '2026/08/19 02:38:56',
        transactionAt,
        description: '邮购 COMMANDCODE.AI',
        amount: 1.36,
        currency: 'USD',
        cardLast4: '2111',
      }],
    }], fromYmd('2026-08-08'));

    expect(count).toBe(1);
    expect(tx.card.create).not.toHaveBeenCalled();
    expect(tx.billTransaction.createMany).toHaveBeenCalledWith({
      data: [{
        billId: null, statementMailLogId: null,
        bankName: '招商银行',
        dailyMailLogId: 88,
        cardId: 19,
        cardLast4: '2111',
        transactionDate: transactionAt,
        dateText: '2026/08/19 02:38:56',
        description: '邮购 COMMANDCODE.AI',
        amount: 1.36,
        currency: 'USD',
        originalAmount: null,
        originalCurrency: null,
        sequence: 0,
      }],
    });
  });

  it('已转入正式账期的日度来源不会被重复重建，且账单日当天日内消费不误作新账期未出账入库', async () => {
    tx.billTransaction.count.mockResolvedValueOnce(2);
    const count = await applyCurrentCycleTransactions(88, [], fromYmd('2026-08-08'));
    expect(count).toBe(2);
    expect(tx.billTransaction.deleteMany).not.toHaveBeenCalled();
    expect(tx.billTransaction.createMany).not.toHaveBeenCalled();

    tx.billTransaction.count.mockResolvedValueOnce(0);
    const sameStatementDayAfternoon = new Date(fromYmd('2026-08-08').getTime() + 14 * 3_600_000 + 20 * 60_000);
    const createdSameDay = await applyCurrentCycleTransactions(
      89,
      [{
        bankName: '招商银行',
        transactions: [{
          date: '2026/08/08 14:20:00',
          transactionAt: sameStatementDayAfternoon,
          description: '账单日当天消费',
          amount: 58,
          currency: 'CNY',
          cardLast4: '2111',
        }],
      }],
      fromYmd('2026-08-08'),
    );
    expect(createdSameDay).toBe(0);
    expect(tx.billTransaction.createMany).not.toHaveBeenCalled();
  });
});

describe('applyParsedBill 合并账单多卡', () => {
  function makeMergedBill(): ParsedBill {
    return {
      bankName: '邮储银行',
      cardLast4: '5888',
      cardLast4s: ['5888', '6666'],
      amount: 2000,
      currency: 'CNY',
      statementDate: fromYmd('2026-08-05'),
      dueDate: fromYmd('2026-08-23'),
      period: '2026-08',
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    tx.bill.upsert.mockResolvedValue({ id: 201 });
    tx.bill.findMany.mockResolvedValue([]);
    tx.bill.findFirst.mockResolvedValue(null);
    tx.bill.findUnique.mockResolvedValue(null);
    tx.bill.count.mockResolvedValue(0);
    tx.card.findMany.mockResolvedValue([]);
    tx.billCard.count.mockResolvedValue(0);
    // 主卡已有档案；副卡无档案（走自动建卡）
    tx.card.findUnique.mockImplementation(async ({ where }: { where: { bankName_cardLast4: { cardLast4: string } } }) => {
      if (where.bankName_cardLast4.cardLast4 === '5888') {
        return {
          id: 7,
          holderName: '张三',
          statementDay: 5,
          dueRule: 'offset',
          dueDay: null,
          dueOffsetDays: 18,
          annualFeeDate: null,
          annualFeeDateManual: false,
        };
      }
      return null;
    });
    tx.card.create.mockImplementation(async ({ data }: { data: { cardLast4: string } }) => ({
      id: data.cardLast4 === '6666' ? 8 : 9,
      ...data,
    }));
  });

  it('为全部卡尾建档案并重建 BillCard 关联', async () => {
    const id = await applyParsedBill(77, 'psbc', makeMergedBill());
    expect(id).toBe(201);
    // 副卡自动建卡
    expect(tx.card.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ bankName: '邮储银行', cardLast4: '6666' }) }),
    );
    // 账单挂在主卡
    const arg = tx.bill.upsert.mock.calls[0]![0] as {
      where: { cardId_period_currency: { cardId: number } };
      create: Record<string, unknown>;
    };
    expect(arg.where.cardId_period_currency.cardId).toBe(7);
    expect(arg.create).toMatchObject({ cardId: 7, source: 'email' });
    // 重建关联：先删后建，两卡都关联
    expect(tx.billCard.deleteMany).toHaveBeenCalledWith({ where: { billId: 201 } });
    expect(tx.billCard.createMany).toHaveBeenCalledWith({
      data: [
        { billId: 201, cardId: 7 },
        { billId: 201, cardId: 8 },
      ],
    });
  });

  it('明确业务关系只建主副卡，手机信用卡明细归入主卡', async () => {
    await applyParsedBill(79, 'icbc2026', {
      ...makeMergedBill(),
      businessCards: {
        primaryCardLast4: '5888',
        secondaryCardLast4s: ['6666'],
        mobileCardLast4s: ['9999'],
      },
      transactions: [{
        date: '08-01',
        description: '支付宝消费',
        amount: 88,
        currency: 'CNY',
        cardLast4: '9999',
      }],
    });

    expect(tx.card.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        cardLast4: '6666',
        businessRole: 'secondary',
        businessPrimaryId: 7,
      }),
    }));
    expect(tx.card.create).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ cardLast4: '9999' }) }),
    );
    expect(tx.cardAlias.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ cardLast4: '9999', primaryCardId: 7, type: 'mobile' }),
    }));
    expect(tx.billTransaction.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({
        cardId: 7,
        cardLast4: '5888',
        sourceCardLast4: '9999',
        description: '支付宝消费（手机信用卡尾号 9999）',
      })],
    });
  });

  it('后续账单未重复标注时沿用已确认的手机信用卡关系', async () => {
    tx.cardAlias.findMany.mockResolvedValue([{ cardLast4: '9999' }]);
    await applyParsedBill(81, 'icbc2026', {
      ...makeMergedBill(),
      cardLast4s: ['5888', '6666', '9999'],
      businessCards: {
        primaryCardLast4: '5888',
        secondaryCardLast4s: ['6666', '9999'],
      },
      transactions: [{
        date: '08-01',
        description: '唯品会',
        amount: 137.18,
        currency: 'CNY',
        cardLast4: '9999',
      }],
    });

    expect(tx.card.create).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ cardLast4: '9999' }) }),
    );
    expect(tx.billTransaction.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({
        cardId: 7,
        cardLast4: '5888',
        sourceCardLast4: '9999',
      })],
    });
  });

  it('同封账单的多组主附卡分别保留各自业务主卡', async () => {
    tx.card.create.mockImplementation(async ({ data }: { data: { cardLast4: string } }) => ({
      id: data.cardLast4 === '7777' ? 9 : data.cardLast4 === '8888' ? 10 : 8,
      ...data,
    }));
    await applyParsedBill(80, 'pab2026', {
      ...makeMergedBill(),
      cardLast4s: ['5888', '7777', '8888'],
      businessCards: {
        primaryCardLast4: '5888',
        additionalPrimaryCardLast4s: ['7777'],
        supplementaryCards: [{
          cardLast4: '8888',
          holderName: '王小花',
          primaryCardLast4: '7777',
        }],
      },
      transactions: [
        { date: '08-01', description: '主卡消费', amount: 50, cardLast4: '5888' },
        { date: '08-02', description: '另一主卡消费', amount: 70, cardLast4: '7777' },
        { date: '08-03', description: '附属卡消费', amount: 80, cardLast4: '8888' },
      ],
    });

    expect(tx.card.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ cardLast4: '7777', businessRole: 'primary', businessPrimaryId: null }),
    }));
    expect(tx.card.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        cardLast4: '8888',
        holderName: '王小花',
        businessRole: 'supplementary',
        businessPrimaryId: 9,
      }),
    }));
    expect(tx.bill.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ cardId: 7 }),
    }));
  });

  it('附属卡未显式标注主卡时回退账单承接卡建立关联', async () => {
    tx.card.create.mockImplementation(async ({ data }: { data: { cardLast4: string } }) => ({
      id: data.cardLast4 === '7777' ? 9 : 8,
      ...data,
    }));
    // 广发式账单：附卡条目只带卡尾，不带 primaryCardLast4
    await applyParsedBill(81, 'cgb2026', {
      ...makeMergedBill(),
      cardLast4s: ['5888', '7777'],
      businessCards: {
        primaryCardLast4: '5888',
        supplementaryCards: [{ cardLast4: '7777', holderName: null }],
      },
    });

    expect(tx.card.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        cardLast4: '7777',
        businessRole: 'supplementary',
        businessPrimaryId: 7,
      }),
    }));
  });

  it('历史遗留的空关联附属卡在下次账单到达时自动挂回承接卡', async () => {
    tx.card.findUnique.mockImplementation(async ({ where }: { where: { bankName_cardLast4: { cardLast4: string } } }) => {
      const tail = where.bankName_cardLast4.cardLast4;
      if (tail === '5888') {
        return {
          id: 7,
          holderName: '张三',
          statementDay: 5,
          dueRule: 'offset',
          dueDay: null,
          dueOffsetDays: 18,
          annualFeeDate: null,
          annualFeeDateManual: false,
          businessRole: 'primary',
          businessPrimaryId: null,
        };
      }
      if (tail === '7777') {
        return {
          id: 10,
          holderName: '张三',
          statementDay: 5,
          dueRule: 'offset',
          dueDay: null,
          dueOffsetDays: 18,
          annualFeeDate: null,
          annualFeeDateManual: false,
          businessRole: 'supplementary',
          businessPrimaryId: null,
          businessRelationDate: fromYmd('2026-07-05'),
        };
      }
      return null;
    });
    await applyParsedBill(83, 'cgb2026', {
      ...makeMergedBill(),
      cardLast4s: ['5888', '7777'],
      businessCards: {
        primaryCardLast4: '5888',
        supplementaryCards: [{ cardLast4: '7777', holderName: null }],
      },
    });

    expect(tx.card.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 10 },
      data: expect.objectContaining({
        businessRole: 'supplementary',
        businessPrimaryId: 7,
        businessRelationDate: fromYmd('2026-08-05'),
      }),
    }));
  });

  it('当期未再列出附属卡对应主卡时保留已确认的历史归属', async () => {
    tx.card.findUnique.mockImplementation(async ({ where }: { where: { bankName_cardLast4: { cardLast4: string } } }) => {
      const tail = where.bankName_cardLast4.cardLast4;
      if (tail === '5888') {
        return {
          id: 7,
          holderName: '张三',
          statementDay: 5,
          dueRule: 'offset',
          dueDay: null,
          dueOffsetDays: 18,
          annualFeeDate: null,
          annualFeeDateManual: false,
          businessRole: 'primary',
          businessPrimaryId: null,
        };
      }
      if (tail === '8888') {
        return {
          id: 10,
          holderName: '王小花',
          statementDay: 5,
          dueRule: 'offset',
          dueDay: null,
          dueOffsetDays: 18,
          annualFeeDate: null,
          annualFeeDateManual: false,
          businessRole: 'supplementary',
          businessPrimaryId: 9,
          businessRelationDate: fromYmd('2026-07-05'),
        };
      }
      return null;
    });

    await applyParsedBill(82, 'pab2026', {
      ...makeMergedBill(),
      cardLast4s: ['5888', '8888'],
      businessCards: {
        primaryCardLast4: '5888',
        supplementaryCards: [{ cardLast4: '8888', holderName: '王小花' }],
      },
      transactions: [{ date: '08-03', description: '附属卡消费', amount: 80, cardLast4: '8888' }],
    });

    expect(tx.card.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 10 },
      data: expect.objectContaining({ businessRole: 'supplementary', businessPrimaryId: 9 }),
    }));
  });

  it('多卡账单按年费明细卡尾更新消费卡，不误写承接卡', async () => {
    await applyParsedBill(77, 'cmb2026', {
      ...makeMergedBill(),
      transactions: [
        { date: '0801', description: '消费6次免年费300元', amount: 0, cardLast4: '6666' },
      ],
    });
    expect(tx.card.update).toHaveBeenCalledWith({
      where: { id: 8 },
      data: { annualFeeDate: fromYmd('2026-08-01') },
    });
    expect(tx.card.update).not.toHaveBeenCalledWith({
      where: { id: 7 },
      data: { annualFeeDate: expect.anything() },
    });
    const arg = tx.bill.upsert.mock.calls[0]![0] as { create: Record<string, unknown> };
    expect(arg.create.annualFeeAmount).toBeNull();
  });

  it('同一期两张卡分别存在年费证据时分别更新，金额仍只合计实际年费', async () => {
    await applyParsedBill(77, 'cmb2026', {
      ...makeMergedBill(),
      transactions: [
        { date: '08-02', description: '信用卡年费', amount: 300, cardLast4: '5888' },
        { date: '08-01', description: '消费6次免年费300元', amount: 0, cardLast4: '6666' },
      ],
    });
    expect(tx.card.update).toHaveBeenCalledWith({
      where: { id: 7 },
      data: { annualFeeDate: fromYmd('2026-08-02') },
    });
    expect(tx.card.update).toHaveBeenCalledWith({
      where: { id: 8 },
      data: { annualFeeDate: fromYmd('2026-08-01') },
    });
    const arg = tx.bill.upsert.mock.calls[0]![0] as { create: Record<string, unknown> };
    expect(arg.create.annualFeeAmount).toBe(300);
  });

  it('无卡尾年费明细与持久化规则一致，回落到套卡优先显示卡', async () => {
    tx.card.findUnique.mockImplementation(async ({ where }: { where: { bankName_cardLast4: { cardLast4: string } } }) => {
      const tail = where.bankName_cardLast4.cardLast4;
      if (tail !== '5888' && tail !== '6666') return null;
      return {
        id: tail === '5888' ? 7 : 8,
        holderName: tail === '5888' ? '张三' : null,
        statementDay: 5,
        dueRule: 'offset',
        dueDay: null,
        dueOffsetDays: 18,
        annualFeeDate: null,
        annualFeeDateManual: false,
        primaryManual: false,
        priority: tail === '6666' ? 100 : 0,
      };
    });
    await applyParsedBill(77, 'cmb2026', {
      ...makeMergedBill(),
      transactions: [
        { date: '08-01', description: '年费减免', amount: 0, cardLast4: null },
      ],
    });
    expect(tx.card.update).toHaveBeenCalledWith({
      where: { id: 8 },
      data: { annualFeeDate: fromYmd('2026-08-01') },
    });
    expect(tx.billTransaction.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ cardId: 8, cardLast4: '6666' })],
    });
  });

  it('单卡账单关联数一致时不重建关联', async () => {
    tx.billCard.count.mockResolvedValue(1);
    await applyParsedBill(78, 'cmb2026', {
      bankName: '邮储银行',
      cardLast4: '5888',
      amount: 100,
      currency: 'CNY',
      statementDate: fromYmd('2026-08-05'),
      dueDate: fromYmd('2026-08-23'),
      period: '2026-08',
    });
    expect(tx.billCard.deleteMany).not.toHaveBeenCalled();
    expect(tx.billCard.createMany).not.toHaveBeenCalled();
  });
});

describe('applyParsedBill 账户级账单（---- 占位）挂卡规则', () => {
  function makeAccountBill(): ParsedBill {
    return {
      bankName: '招商银行',
      cardLast4: '----',
      amount: 3000,
      currency: 'CNY',
      statementDate: fromYmd('2026-08-05'),
      dueDate: fromYmd('2026-08-23'),
      period: '2026-08',
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    tx.bill.upsert.mockResolvedValue({ id: 301 });
    tx.bill.findMany.mockResolvedValue([]);
    tx.bill.findFirst.mockResolvedValue(null);
    tx.bill.findUnique.mockResolvedValue(null);
    tx.bill.count.mockResolvedValue(0);
    tx.billCard.count.mockResolvedValue(1);
  });

  it('银行已有 ---- 档案时直接挂（始终无卡号，---- 是身份不删）', async () => {
    tx.card.findUnique.mockResolvedValue({
      id: 7,
      holderName: null,
      statementDay: 5,
      dueRule: 'offset',
      dueDay: null,
      dueOffsetDays: 18,
      annualFeeDate: null,
      annualFeeDateManual: false,
    });
    await applyParsedBill(88, 'cmb2026', makeAccountBill());
    const arg = tx.bill.upsert.mock.calls[0]![0] as { where: { cardId_period_currency: { cardId: number } } };
    expect(arg.where.cardId_period_currency.cardId).toBe(7);
    expect(tx.card.create).not.toHaveBeenCalled();
    expect(tx.card.delete).not.toHaveBeenCalled();
  });

  it('无 ---- 档案且该银行有卡出账日/还款日规则与账单吻合时挂该卡', async () => {
    tx.card.findUnique.mockResolvedValue(null);
    tx.card.findMany.mockResolvedValue([
      // 出账日不同（10 号），不匹配
      { id: 8, statementDay: 10, dueRule: 'offset', dueDay: null, dueOffsetDays: 18, annualFeeDate: null, annualFeeDateManual: false },
      // 出账 8/5 + 18 天 = 8/23，与账单完全吻合
      { id: 9, statementDay: 5, dueRule: 'offset', dueDay: null, dueOffsetDays: 18, annualFeeDate: null, annualFeeDateManual: false },
    ]);
    await applyParsedBill(89, 'cmb2026', makeAccountBill());
    const arg = tx.bill.upsert.mock.calls[0]![0] as { where: { cardId_period_currency: { cardId: number } } };
    expect(arg.where.cardId_period_currency.cardId).toBe(9);
    expect(tx.card.create).not.toHaveBeenCalled();
  });

  it('无 ---- 档案且该银行的卡规则均不吻合时新建 ---- 档案', async () => {
    tx.card.findUnique.mockResolvedValue(null);
    tx.card.findMany.mockResolvedValue([
      // 出账日/还款日推算均与账单不符
      { id: 9, statementDay: 10, dueRule: 'offset', dueDay: null, dueOffsetDays: 18, annualFeeDate: null, annualFeeDateManual: false },
      { id: 10, statementDay: 5, dueRule: 'offset', dueDay: null, dueOffsetDays: 25, annualFeeDate: null, annualFeeDateManual: false },
    ]);
    tx.card.create.mockImplementation(async ({ data }: { data: { cardLast4: string } }) => ({
      id: 11,
      ...data,
    }));
    await applyParsedBill(90, 'cmb2026', makeAccountBill());
    expect(tx.card.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ bankName: '招商银行', cardLast4: '----' }) }),
    );
    const arg = tx.bill.upsert.mock.calls[0]![0] as { where: { cardId_period_currency: { cardId: number } } };
    expect(arg.where.cardId_period_currency.cardId).toBe(11);
  });

  it('银行无任何卡时新建 ---- 档案（首次见卡）', async () => {
    tx.card.findUnique.mockResolvedValue(null);
    tx.card.findMany.mockResolvedValue([]);
    tx.card.create.mockImplementation(async ({ data }: { data: { cardLast4: string } }) => ({
      id: 11,
      ...data,
    }));
    await applyParsedBill(91, 'cmb2026', makeAccountBill());
    expect(tx.card.create).toHaveBeenCalledTimes(1);
    const arg = tx.bill.upsert.mock.calls[0]![0] as { where: { cardId_period_currency: { cardId: number } } };
    expect(arg.where.cardId_period_currency.cardId).toBe(11);
  });
});

describe('applyParsedBill 按卡尾写入持卡人 + 占位切归属', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tx.bill.upsert.mockResolvedValue({ id: 401 });
    tx.bill.findMany.mockResolvedValue([]);
    tx.bill.findFirst.mockResolvedValue(null);
    tx.bill.findUnique.mockResolvedValue(null);
    tx.bill.count.mockResolvedValue(0);
    tx.card.findMany.mockResolvedValue([]);
    tx.billCard.count.mockResolvedValue(0);
  });

  it('holderMap 按卡尾写入对应卡，不得用抬头覆盖附卡', async () => {
    tx.card.findUnique.mockResolvedValue(null);
    tx.card.create.mockImplementation(async ({ data }: { data: { cardLast4: string } }) => ({
      id: data.cardLast4 === '1765' ? 21 : 22,
      ...data,
    }));
    await applyParsedBill(92, 'pab2026', {
      bankName: '平安银行',
      cardLast4: '1765',
      cardLast4s: ['1765', '8837'],
      holderName: '张三',
      holderMap: { '1765': '张三', '8837': '王小花' },
      amount: 1756.01,
      currency: 'CNY',
      statementDate: fromYmd('2026-08-17'),
      dueDate: fromYmd('2026-09-05'),
      period: '2026-08',
    });
    expect(tx.card.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ cardLast4: '1765', holderName: '张三' }) }),
    );
    expect(tx.card.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ cardLast4: '8837', holderName: '王小花' }) }),
    );
  });

  it('旧月份占位卡在后续月份出现同周期真实卡时隐藏，不删卡不改挂', async () => {
    tx.card.findUnique.mockResolvedValue({
      id: 31,
      holderName: null,
      statementDay: 5,
      dueRule: 'offset',
      dueDay: null,
      dueOffsetDays: 18,
      annualFeeDate: null,
      annualFeeDateManual: false,
      hidden: false,
      priority: 0,
      displayLast4: '3096',
    });
    tx.card.findMany.mockResolvedValue([
      { id: 9, bankName: '招商银行', cardLast4: '----', displayLast4: '----', hidden: false,
        statementDay: 5, dueRule: 'offset', dueDay: null, dueOffsetDays: 18 },
      { id: 31, bankName: '招商银行', cardLast4: '3096', displayLast4: '3096', hidden: false,
        statementDay: 5, dueRule: 'offset', dueDay: null, dueOffsetDays: 18 },
    ]);
    tx.bill.findUnique.mockResolvedValue(null);
    await applyParsedBill(93, 'cmb2026', {
      bankName: '招商银行',
      cardLast4: '3096',
      amount: 100,
      currency: 'CNY',
      statementDate: fromYmd('2026-08-05'),
      dueDate: fromYmd('2026-08-23'),
      period: '2026-08',
    });
    expect(tx.card.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [9] }, hidden: false },
      data: { hidden: true, isPrimary: false, primaryManual: false },
    });
    expect(tx.card.delete).not.toHaveBeenCalled();
    expect(tx.bill.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ cardId: expect.anything() }) }),
    );
  });

  it('已完善占位卡碰同尾号时匹配尾号从 ---- 改成真号', async () => {
    tx.card.findUnique.mockResolvedValue(null);
    tx.card.findMany.mockResolvedValue([
      { id: 9, cardLast4: '----', displayLast4: '3096', hidden: false, priority: 0, holderName: null, statementDay: 5, dueRule: 'offset', dueDay: null, dueOffsetDays: 18, annualFeeDate: null, annualFeeDateManual: false, primaryManual: false },
    ]);
    tx.card.update.mockImplementation(async ({ where, data }: { where: { id: number }; data: Record<string, unknown> }) => ({
      id: where.id,
      cardLast4: data.cardLast4 ?? '----',
      displayLast4: data.displayLast4 ?? '3096',
      hidden: false,
      priority: 0,
      holderName: null,
      statementDay: 5,
      dueRule: 'offset',
      dueDay: null,
      dueOffsetDays: 18,
      annualFeeDate: null,
      annualFeeDateManual: false,
      primaryManual: false,
    }));
    tx.bill.findUnique.mockResolvedValue(null);
    await applyParsedBill(96, 'cmb2026', {
      bankName: '招商银行',
      cardLast4: '3096',
      amount: 100,
      currency: 'CNY',
      statementDate: fromYmd('2026-08-05'),
      dueDate: fromYmd('2026-08-23'),
      period: '2026-08',
    });
    expect(tx.card.update).toHaveBeenCalledWith({
      where: { id: 9 },
      data: { cardLast4: '3096', displayLast4: '3096' },
    });
    expect(tx.card.create).not.toHaveBeenCalled();
    expect(tx.card.delete).not.toHaveBeenCalled();
  });

  it('无映射的附卡复用同封承接卡已有姓名', async () => {
    tx.card.findUnique.mockImplementation(async ({ where }: { where: { bankName_cardLast4: { cardLast4: string } } }) => {
      if (where.bankName_cardLast4.cardLast4 === '1765') {
        return {
          id: 21,
          holderName: '张三',
          statementDay: 17,
          dueRule: 'offset',
          dueDay: null,
          dueOffsetDays: 19,
          annualFeeDate: null,
          annualFeeDateManual: false,
          primaryManual: false,
        };
      }
      return null;
    });
    tx.card.create.mockImplementation(async ({ data }: { data: { cardLast4: string } }) => ({
      id: 22,
      ...data,
    }));
    await applyParsedBill(94, 'pab2026', {
      bankName: '平安银行',
      cardLast4: '1765',
      cardLast4s: ['1765', '8837'],
      amount: 1756.01,
      currency: 'CNY',
      statementDate: fromYmd('2026-08-17'),
      dueDate: fromYmd('2026-09-05'),
      period: '2026-08',
    });
    expect(tx.card.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ cardLast4: '8837', holderName: null }) }),
    );
    expect(tx.card.update).toHaveBeenCalledWith({ where: { id: 22 }, data: { holderName: '张三' } });
  });

  it('多卡时 BillCard 含优先显示卡（承接卡）', async () => {
    tx.card.findUnique.mockImplementation(async ({ where }: { where: { bankName_cardLast4: { cardLast4: string } } }) => {
      if (where.bankName_cardLast4.cardLast4 === '1765') {
        return {
          id: 21,
          holderName: null,
          statementDay: 17,
          dueRule: 'offset',
          dueDay: null,
          dueOffsetDays: 19,
          annualFeeDate: null,
          annualFeeDateManual: false,
          primaryManual: false,
        };
      }
      return null;
    });
    tx.card.create.mockImplementation(async ({ data }: { data: { cardLast4: string } }) => ({
      id: 22,
      ...data,
    }));
    await applyParsedBill(95, 'pab2026', {
      bankName: '平安银行',
      cardLast4: '1765',
      cardLast4s: ['1765', '8837'],
      amount: 1756.01,
      currency: 'CNY',
      statementDate: fromYmd('2026-08-17'),
      dueDate: fromYmd('2026-09-05'),
      period: '2026-08',
      transactions: [
        { date: '2026-07-15', description: '账单分期手续费', amount: 50, cardLast4: null },
      ],
    });
    expect(tx.billCard.createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        { billId: 401, cardId: 21 },
        { billId: 401, cardId: 22 },
      ]),
    });
  });
});

describe('applyParsedBill priority 累加', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tx.bill.upsert.mockResolvedValue({ id: 501 });
    tx.bill.findMany.mockResolvedValue([]);
    tx.bill.findFirst.mockResolvedValue(null);
    tx.bill.findUnique.mockResolvedValue(null);
    tx.bill.findFirst.mockResolvedValue(null);
    tx.bill.count.mockResolvedValue(0);
    tx.card.findMany.mockResolvedValue([]);
    tx.billCard.count.mockResolvedValue(1);
    tx.card.update.mockResolvedValue({});
    tx.card.findUnique.mockResolvedValue({
      id: 7,
      holderName: '张三',
      statementDay: 5,
      dueRule: 'offset',
      dueDay: null,
      dueOffsetDays: 18,
      annualFeeDate: null,
      annualFeeDateManual: false,
      hidden: false,
      priority: 10,
      displayLast4: '1234',
      primaryManual: false,
    });
  });

  it('无明细时按该期总金额累加', async () => {
    await applyParsedBill(101, 'cmb2026', {
      bankName: '测试银行',
      cardLast4: '1234',
      amount: 100,
      currency: 'CNY',
      statementDate: fromYmd('2026-08-05'),
      dueDate: fromYmd('2026-08-23'),
      period: '2026-08',
    });
    expect(tx.card.update).toHaveBeenCalledWith({ where: { id: 7 }, data: { priority: 110 } });
  });

  it('同期已存在账单不再累加', async () => {
    tx.bill.findUnique.mockResolvedValue({ id: 501 });
    await applyParsedBill(102, 'cmb2026', {
      bankName: '测试银行',
      cardLast4: '1234',
      amount: 100,
      currency: 'CNY',
      statementDate: fromYmd('2026-08-05'),
      dueDate: fromYmd('2026-08-23'),
      period: '2026-08',
    });
    expect(tx.card.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ priority: expect.anything() }) }),
    );
  });

  it('有明细时各加各的金额', async () => {
    tx.billCard.count.mockResolvedValue(0);
    tx.card.findUnique.mockImplementation(async ({ where }: { where: { bankName_cardLast4: { cardLast4: string } } }) => {
      if (where.bankName_cardLast4.cardLast4 === '1111') {
        return {
          id: 11,
          holderName: null,
          statementDay: 5,
          dueRule: 'offset',
          dueDay: null,
          dueOffsetDays: 18,
          annualFeeDate: null,
          annualFeeDateManual: false,
          hidden: false,
          priority: 0,
          displayLast4: '1111',
          primaryManual: false,
        };
      }
      if (where.bankName_cardLast4.cardLast4 === '2222') {
        return {
          id: 12,
          holderName: null,
          statementDay: 5,
          dueRule: 'offset',
          dueDay: null,
          dueOffsetDays: 18,
          annualFeeDate: null,
          annualFeeDateManual: false,
          hidden: false,
          priority: 5,
          displayLast4: '2222',
          primaryManual: true,
        };
      }
      return null;
    });
    await applyParsedBill(103, 'cmb2026', {
      bankName: '测试银行',
      cardLast4: '1111',
      cardLast4s: ['1111', '2222'],
      amount: 300,
      currency: 'CNY',
      statementDate: fromYmd('2026-08-05'),
      dueDate: fromYmd('2026-08-23'),
      period: '2026-08',
      transactions: [
        { date: '08-01', description: '超市', amount: 80, cardLast4: '1111' },
        { date: '08-02', description: '加油', amount: 120, cardLast4: '2222' },
        { date: '08-03', description: '会员费', amount: 100, cardLast4: null },
      ],
    });
    expect(tx.card.update).toHaveBeenCalledWith({ where: { id: 11 }, data: { priority: 80 } });
    expect(tx.card.update).toHaveBeenCalledWith({ where: { id: 12 }, data: { priority: 125 } });
  });

  it('负数与 0 值明细一律不计入，只有正数消费和费用累加', async () => {
    await applyParsedBill(104, 'cmb2026', {
      bankName: '测试银行',
      cardLast4: '1234',
      amount: 0,
      currency: 'CNY',
      statementDate: fromYmd('2026-08-05'),
      dueDate: fromYmd('2026-08-23'),
      period: '2026-08',
      transactions: [
        { date: '08-01', description: '超市', amount: 80, cardLast4: '1234' },
        { date: '08-02', description: '自动还款', amount: -500, cardLast4: '1234' },
        { date: '08-03', description: '退款冲抵', amount: -80, cardLast4: '1234' },
        { date: '08-04', description: '积分返还', amount: 0, cardLast4: '1234' },
      ],
    });
    // 仅正数 80 计入；负数不扣分、0 不计入
    expect(tx.card.update).toHaveBeenCalledWith({ where: { id: 7 }, data: { priority: 90 } });
  });

  it('混合明细时跳过负数与 0，只加正数合计', async () => {
    tx.billCard.count.mockResolvedValue(0);
    tx.card.findUnique.mockImplementation(async ({ where }: { where: { bankName_cardLast4: { cardLast4: string } } }) => {
      if (where.bankName_cardLast4.cardLast4 === '1111') {
        return {
          id: 11,
          holderName: null,
          statementDay: 5,
          dueRule: 'offset',
          dueDay: null,
          dueOffsetDays: 18,
          annualFeeDate: null,
          annualFeeDateManual: false,
          hidden: false,
          priority: 0,
          displayLast4: '1111',
          primaryManual: false,
        };
      }
      if (where.bankName_cardLast4.cardLast4 === '2222') {
        return {
          id: 12,
          holderName: null,
          statementDay: 5,
          dueRule: 'offset',
          dueDay: null,
          dueOffsetDays: 18,
          annualFeeDate: null,
          annualFeeDateManual: false,
          hidden: false,
          priority: 0,
          displayLast4: '2222',
          primaryManual: false,
        };
      }
      return null;
    });
    await applyParsedBill(105, 'cmb2026', {
      bankName: '测试银行',
      cardLast4: '1111',
      cardLast4s: ['1111', '2222'],
      amount: 300,
      currency: 'CNY',
      statementDate: fromYmd('2026-08-05'),
      dueDate: fromYmd('2026-08-23'),
      period: '2026-08',
      transactions: [
        { date: '08-01', description: '超市', amount: 80, cardLast4: '1111' },
        { date: '08-02', description: '还款', amount: -300, cardLast4: '1111' },
        { date: '08-03', description: '加油', amount: 120, cardLast4: '2222' },
        { date: '08-04', description: '退款', amount: -120, cardLast4: '2222' },
        { date: '08-05', description: '分期手续费', amount: 0, cardLast4: '2222' },
      ],
    });
    expect(tx.card.update).toHaveBeenCalledWith({ where: { id: 11 }, data: { priority: 80 } });
    expect(tx.card.update).toHaveBeenCalledWith({ where: { id: 12 }, data: { priority: 120 } });
  });
});

describe('applyParsedBill 户级零账单（billScope account）', () => {
  function householdCards(): Array<Record<string, unknown>> {
    return [
      { id: 7, holderName: '张三', currency: 'CNY', status: 'active', businessRole: 'standalone', businessPrimaryId: null, statementDay: 5, dueRule: 'offset', dueDay: null, dueOffsetDays: 18 },
      { id: 8, holderName: '张三', currency: 'CNY', status: 'active', businessRole: 'standalone', businessPrimaryId: null, statementDay: 5, dueRule: 'offset', dueDay: null, dueOffsetDays: 18 },
      { id: 9, holderName: '李四', currency: 'CNY', status: 'active', businessRole: 'standalone', businessPrimaryId: null, statementDay: 5, dueRule: 'offset', dueDay: null, dueOffsetDays: 18 },
    ];
  }
  function ownerCard() {
    return {
      id: 7,
      holderName: '张三',
      statementDay: 5,
      dueRule: 'offset',
      dueDay: null,
      dueOffsetDays: 18,
      annualFeeDate: null,
      annualFeeDateManual: false,
    };
  }
  function makeCmbBill(overrides: Partial<ParsedBill> = {}): ParsedBill {
    return {
      bankName: '招商银行',
      cardLast4: '1234',
      amount: 500,
      currency: 'CNY',
      statementDate: fromYmd('2026-08-05'),
      dueDate: fromYmd('2026-08-23'),
      period: '2026-08',
      ...overrides,
    };
  }
  function upsertCalls() {
    return tx.bill.upsert.mock.calls.map((call) => call[0] as {
      where: { cardId_period_currency: { cardId: number; period: string; currency: string } };
      create?: Record<string, unknown>;
      update: Record<string, unknown>;
    });
  }
  function zeroUpsert(cardId: number) {
    return upsertCalls().find((call) => call.where.cardId_period_currency.cardId === cardId && call.create?.source === 'auto-none');
  }

  beforeEach(() => {
    vi.clearAllMocks();
    tx.bill.upsert.mockResolvedValue({ id: 601 });
    tx.bill.findMany.mockResolvedValue([]);
    tx.bill.findFirst.mockResolvedValue(null);
    tx.bill.findUnique.mockResolvedValue(null);
    tx.bill.count.mockResolvedValue(0);
    tx.billCard.count.mockResolvedValue(1);
    tx.billCard.findMany.mockResolvedValue([]);
    tx.card.findMany.mockResolvedValue([]);
    tx.card.findUnique.mockResolvedValue(ownerCard());
  });

  it('isAccountBillParser 按 billScope 识别', () => {
    expect(isAccountBillParser('cmb2026')).toBe(true);
    expect(isAccountBillParser('bob2026')).toBe(true);
    expect(isAccountBillParser('bob2021')).toBe(true);
    expect(isAccountBillParser('cscb2026')).toBe(true);
    expect(isAccountBillParser('hnb2026')).toBe(true);
    expect(isAccountBillParser('njcb2026')).toBe(true);
    expect(isAccountBillParser('njcb2023')).toBe(true);
    expect(isAccountBillParser('spdb2026')).toBe(true);
    expect(isAccountBillParser('spdb2021')).toBe(true);
    expect(isAccountBillParser('cmbdaily2026')).toBe(false);
    expect(isAccountBillParser('citic2023')).toBe(false);
    expect(isAccountBillParser('hnnxs2026')).toBe(false);
    expect(isAccountBillParser('不存在')).toBe(false);
  });

  it('同户未出账卡落无需还款零账单，规则按最新账单全户传播', async () => {
    tx.card.findMany.mockResolvedValue(householdCards());
    await applyParsedBill(110, 'cmb2026', makeCmbBill());

    expect(tx.card.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [7, 8] } },
      data: { statementDay: 5, dueRule: 'offset', dueDay: null, dueOffsetDays: 18 },
    });
    const zero = zeroUpsert(8);
    expect(zero).toBeDefined();
    expect(zero!.where.cardId_period_currency).toMatchObject({ cardId: 8, period: '2026-08', currency: 'CNY' });
    expect(zero!.create).toMatchObject({
      amount: 0,
      minAmount: null,
      paidStatus: 'paid',
      paidAmount: 0,
      source: 'auto-none',
      mailLogId: null,
      hasDetails: false,
    });
    expect(zero!.update).toEqual({});
    expect(zeroUpsert(9)).toBeUndefined();
    expect(zeroUpsert(7)).toBeUndefined();
  });

  it('外人卡不参与同户判定，无传播无零账单', async () => {
    tx.card.findMany.mockResolvedValue(householdCards().filter((card) => card.id !== 8));
    await applyParsedBill(111, 'cmb2026', makeCmbBill());

    expect(tx.card.updateMany).toHaveBeenCalledTimes(1);
    expect((tx.card.updateMany.mock.calls[0]![0] as { where: { id: { in: number[] } } }).where.id.in).toEqual([7]);
    expect(tx.bill.upsert).toHaveBeenCalledTimes(1);
  });

  it('候选卡持卡人姓名缺失时身份不明，不判定', async () => {
    tx.card.findMany.mockResolvedValue([
      ...householdCards().filter((card) => card.id === 7),
      { id: 8, holderName: null, currency: 'CNY', status: 'active', businessRole: 'standalone', businessPrimaryId: null, statementDay: 5, dueRule: 'offset', dueDay: null, dueOffsetDays: 18 },
    ]);
    await applyParsedBill(112, 'cmb2026', makeCmbBill());

    expect(zeroUpsert(8)).toBeUndefined();
  });

  it('附属卡按关联主卡持卡人姓名归户并生成零账单', async () => {
    tx.card.findMany.mockResolvedValue([
      ...householdCards().filter((card) => card.id === 7),
      { id: 11, holderName: '王小花', currency: 'CNY', status: 'active', businessRole: 'supplementary', businessPrimaryId: 7, statementDay: 5, dueRule: 'offset', dueDay: null, dueOffsetDays: 18 },
    ]);
    await applyParsedBill(113, 'cmb2026', makeCmbBill());

    const zero = zeroUpsert(11);
    expect(zero).toBeDefined();
    expect(zero!.create).toMatchObject({ source: 'auto-none', paidStatus: 'paid' });
  });

  it('未关联主卡的附属卡身份不明，不生成零账单', async () => {
    tx.card.findMany.mockResolvedValue([
      ...householdCards().filter((card) => card.id === 7),
      { id: 11, holderName: '王小花', currency: 'CNY', status: 'active', businessRole: 'supplementary', businessPrimaryId: null, statementDay: 5, dueRule: 'offset', dueDay: null, dueOffsetDays: 18 },
    ]);
    await applyParsedBill(114, 'cmb2026', makeCmbBill());

    expect(zeroUpsert(11)).toBeUndefined();
    expect(zeroUpsert(8)).toBeUndefined();
  });

  it('该期已有账单（含手动标记）的同户卡不重复生成', async () => {
    tx.card.findMany.mockResolvedValue(householdCards());
    tx.bill.findMany.mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
      if ('mailLogId' in where) return [];
      return [{ cardId: 8 }];
    });
    await applyParsedBill(115, 'cmb2026', makeCmbBill());

    expect(tx.bill.upsert).toHaveBeenCalledTimes(1);
  });

  it('真实账单覆盖 auto-none 零账单时回正为未还', async () => {
    tx.bill.findUnique.mockResolvedValue({ id: 602, source: 'auto-none' });
    const statement = new Date();
    statement.setDate(statement.getDate() - 1);
    const due = new Date(statement);
    due.setDate(due.getDate() + 18);
    const period = `${statement.getFullYear()}-${String(statement.getMonth() + 1).padStart(2, '0')}`;
    await applyParsedBill(116, 'cmb2026', makeCmbBill({ statementDate: statement, dueDate: due, period }));

    const arg = upsertCalls()[0]!;
    expect(arg.update).toMatchObject({ paidStatus: 'unpaid', paidAt: null, paidAmount: null });
  });

  it('历史真实账单覆盖 auto-none 时按账期自动已还', async () => {
    tx.bill.findUnique.mockResolvedValue({ id: 603, source: 'auto-none' });
    await applyParsedBill(117, 'cmb2026', makeCmbBill());

    const arg = upsertCalls()[0]!;
    expect(arg.update).toMatchObject({ paidStatus: 'paid', paidAt: expect.anything(), paidAmount: 500 });
  });

  it('单卡单户解析器不触发零账单', async () => {
    tx.card.findUnique.mockResolvedValue({ id: 20, holderName: '张三', statementDay: 5, dueRule: 'offset', dueDay: null, dueOffsetDays: 18, annualFeeDate: null, annualFeeDateManual: false });
    await applyParsedBill(118, 'citic2023', {
      bankName: '中信银行',
      cardLast4: '1234',
      amount: 100,
      currency: 'CNY',
      statementDate: fromYmd('2026-08-05'),
      dueDate: fromYmd('2026-08-23'),
      period: '2026-08',
    });

    expect(tx.card.updateMany).not.toHaveBeenCalled();
    expect(tx.bill.upsert).toHaveBeenCalledTimes(1);
  });

  it('多币种账单同卡同期只补一张零账单', async () => {
    tx.card.findMany.mockResolvedValue(householdCards());
    let candidateCalls = 0;
    tx.bill.findMany.mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
      if ('mailLogId' in where) return [];
      candidateCalls += 1;
      return candidateCalls >= 2 ? [{ cardId: 8 }] : [];
    });
    await applyParsedBills(119, 'cmb2026', [
      makeCmbBill(),
      makeCmbBill({ currency: 'USD', amount: 80 }),
    ]);

    expect(zeroUpsert(8)).toBeDefined();
    expect(upsertCalls().filter((call) => call.where.cardId_period_currency.cardId === 8 && call.create?.source === 'auto-none')).toHaveLength(1);
    expect(upsertCalls().filter((call) => call.where.cardId_period_currency.cardId === 7 && call.create?.source === 'email')).toHaveLength(2);
  });

  it('原地重同步往期历史账单时：若同户已有更新账期账单，既不回退规则也不回填历史 auto-none 零账单', async () => {
    tx.card.findMany.mockResolvedValue(householdCards());
    tx.bill.findFirst.mockResolvedValue({ id: 999 });
    await applyParsedBill(120, 'cmb2026', makeCmbBill({
      period: '2024-05',
      statementDate: fromYmd('2024-05-10'),
      dueDate: fromYmd('2024-05-30'),
    }));

    expect(tx.card.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ statementDay: 10 }) }),
    );
    expect(tx.card.updateMany).not.toHaveBeenCalled();
    expect(zeroUpsert(8)).toBeUndefined();
  });

  it('原地重解析已隐藏占位卡或手机信用卡的历史邮件时不触发 P2002 且保留占位卡原历史归属', async () => {
    // 1. 已隐藏 ---- 占位卡的历史邮件重解析：不迁移到真实卡、不调用 card.create 触发 P2002
    tx.bill.findMany.mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
      if ('mailLogId' in where) {
        return [{ id: 501, cardId: 9, period: '2024-06', currency: 'CNY', paidStatus: 'paid', paidAt: fromYmd('2024-06-23'), paidAmount: 300 }];
      }
      return [];
    });
    tx.card.findUnique.mockResolvedValue({
      id: 9,
      bankName: '南京银行',
      cardLast4: '----',
      displayLast4: '----',
      hidden: true,
      holderName: '张三',
      statementDay: 12,
      dueRule: 'offset',
      dueDay: null,
      dueOffsetDays: 25,
      annualFeeDate: null,
      annualFeeDateManual: false,
    });
    tx.card.findMany.mockResolvedValue([
      {
        id: 20,
        bankName: '南京银行',
        cardLast4: '2039',
        displayLast4: '2039',
        hidden: false,
        holderName: '张三',
        statementDay: 15,
        dueRule: 'offset',
        dueDay: null,
        dueOffsetDays: 20,
      },
    ]);
    await applyParsedBill(121, 'njcb2023', {
      bankName: '南京银行',
      cardLast4: '----',
      amount: 300,
      currency: 'CNY',
      statementDate: fromYmd('2024-06-12'),
      dueDate: fromYmd('2024-07-07'),
      period: '2024-06',
    });
    expect(tx.card.create).not.toHaveBeenCalled();
    expect(upsertCalls()[0]!.where.cardId_period_currency.cardId).toBe(9);

    // 2. 已隐藏手机信用卡在早期账单重解析时走 CardAlias 归入主卡，不重新 create 同卡尾触发 P2002
    vi.clearAllMocks();
    tx.bill.upsert.mockResolvedValue({ id: 605 });
    tx.bill.findMany.mockResolvedValue([]);
    tx.billCard.count.mockResolvedValue(0);
    tx.card.findUnique.mockImplementation(async ({ where }: { where: { bankName_cardLast4: { cardLast4: string } } }) => {
      if (where.bankName_cardLast4.cardLast4 === '5888') {
        return { id: 7, holderName: '张三', statementDay: 5, dueRule: 'offset', dueDay: null, dueOffsetDays: 18, hidden: false, annualFeeDate: null, annualFeeDateManual: false };
      }
      if (where.bankName_cardLast4.cardLast4 === '9999') {
        return { id: 30, holderName: '张三', statementDay: 5, dueRule: 'offset', dueDay: null, dueOffsetDays: 18, hidden: true, annualFeeDate: null, annualFeeDateManual: false };
      }
      return null;
    });
    tx.cardAlias.findUnique.mockResolvedValue({ type: 'mobile', primaryCardId: 7 });
    await applyParsedBill(122, 'icbc2026', {
      bankName: '工商银行',
      cardLast4: '5888',
      cardLast4s: ['5888', '9999'],
      amount: 88,
      currency: 'CNY',
      statementDate: fromYmd('2025-01-05'),
      dueDate: fromYmd('2025-01-23'),
      period: '2025-01',
      transactions: [{ date: '01-02', description: '快捷支付', amount: 88, currency: 'CNY', cardLast4: '9999' }],
    });
    expect(tx.card.create).not.toHaveBeenCalled();
    expect(tx.billTransaction.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ cardId: 7, cardLast4: '5888', sourceCardLast4: '9999' })],
    });
  });

  it('无卡号新账单在隐藏占位卡存在且跨大小月偏移变化时挂回同出账日可见真卡，绝不埋入隐藏卡或生成假无需还款', async () => {
    tx.card.findUnique.mockResolvedValue({
      id: 9,
      bankName: '浦发银行',
      cardLast4: '----',
      displayLast4: '----',
      hidden: true,
      holderName: '张三',
      statementDay: 19,
      dueRule: 'offset',
      dueDay: null,
      dueOffsetDays: 20,
      annualFeeDate: null,
      annualFeeDateManual: false,
    });
    tx.card.findMany.mockResolvedValue([
      {
        id: 25,
        bankName: '浦发银行',
        cardLast4: '1234',
        displayLast4: '1234',
        hidden: false,
        status: 'active',
        isPrimary: true,
        holderName: '张三',
        currency: 'CNY',
        businessRole: 'standalone',
        businessPrimaryId: null,
        statementDay: 19,
        dueRule: 'offset',
        dueDay: null,
        dueOffsetDays: 20,
        annualFeeDate: null,
        annualFeeDateManual: false,
      },
    ]);
    await applyParsedBill(123, 'spdb2026', {
      bankName: '浦发银行',
      cardLast4: '----',
      holderName: '张三',
      amount: 5000,
      currency: 'CNY',
      // 30天小月：19日出账、次月8日还款（相差19天，与原 offset+20 差1天）
      statementDate: fromYmd('2026-11-19'),
      dueDate: fromYmd('2026-12-08'),
      period: '2026-11',
    });

    expect(upsertCalls()[0]!.where.cardId_period_currency.cardId).toBe(25);
    expect(zeroUpsert(25)).toBeUndefined();
  });

  it('历史补拉早于 relationDate 且无 business 结构的账单时仍识别已知手机虚拟卡，不误建可见卡片', async () => {
    tx.cardAlias.findMany.mockResolvedValue([{ cardLast4: '9999', primaryCardId: 7 }]);
    tx.card.findUnique.mockImplementation(async ({ where }: { where: { bankName_cardLast4: { cardLast4: string } } }) => {
      if (where.bankName_cardLast4.cardLast4 === '5888') {
        return { id: 7, holderName: '张三', statementDay: 5, dueRule: 'offset', dueDay: null, dueOffsetDays: 18, hidden: false, annualFeeDate: null, annualFeeDateManual: false };
      }
      return null;
    });
    await applyParsedBill(124, 'icbc2026', {
      bankName: '工商银行',
      cardLast4: '5888',
      cardLast4s: ['5888', '9999'],
      amount: 120,
      currency: 'CNY',
      statementDate: fromYmd('2024-06-05'),
      dueDate: fromYmd('2024-06-23'),
      period: '2024-06',
      transactions: [{ date: '06-02', description: '线上支付', amount: 120, currency: 'CNY', cardLast4: '9999' }],
    });

    expect(tx.card.create).not.toHaveBeenCalled();
    expect(tx.billTransaction.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ cardId: 7, cardLast4: '5888', sourceCardLast4: '9999' })],
    });
  });

  it('无卡号 ---- 账单排除副卡/附属卡归属主卡，且异持卡人或异出账日新待还账单不覆盖他人真实卡', async () => {
    // 1) 附属卡 id=445 小于主卡 id=446 时，---- 账单仍归属业务主卡 446
    tx.card.findUnique.mockResolvedValue(null);
    tx.card.findMany.mockResolvedValue([
      {
        id: 445,
        cardLast4: '1119',
        displayLast4: '1119',
        hidden: false,
        status: 'active',
        isPrimary: false,
        primaryManual: false,
        priority: 0,
        holderName: '李四',
        currency: 'CNY',
        businessRole: 'supplementary',
        businessPrimaryId: 446,
        statementDay: 19,
        dueRule: 'offset',
        dueDay: null,
        dueOffsetDays: 20,
        annualFeeDate: null,
        annualFeeDateManual: false,
      },
      {
        id: 446,
        cardLast4: '6736',
        displayLast4: '6736',
        hidden: false,
        status: 'active',
        isPrimary: true,
        primaryManual: false,
        priority: 100,
        holderName: '张三',
        currency: 'CNY',
        businessRole: 'primary',
        businessPrimaryId: null,
        statementDay: 19,
        dueRule: 'offset',
        dueDay: null,
        dueOffsetDays: 20,
        annualFeeDate: null,
        annualFeeDateManual: false,
      },
    ]);
    await applyParsedBill(125, 'pab2026', {
      bankName: '平安银行',
      cardLast4: '----',
      holderName: '张三',
      amount: 320,
      currency: 'CNY',
      statementDate: fromYmd('2026-11-19'),
      dueDate: fromYmd('2026-12-09'),
      period: '2026-11',
    });
    expect(upsertCalls()[0]!.where.cardId_period_currency.cardId).toBe(446);

    // 2) 同邮箱异出账日或异持卡人收到 ---- 新待还账单时，恢复 ---- 占位卡可见并覆盖旧持卡人姓名，绝不污染张三真实卡 446
    tx.bill.upsert.mockClear();
    tx.card.update.mockClear();
    tx.card.updateMany.mockClear();
    const hiddenPlaceholder = {
      id: 24,
      cardLast4: '----',
      displayLast4: '----',
      hidden: true,
      status: 'active',
      isPrimary: false,
      primaryManual: false,
      priority: 0,
      holderName: '张三',
      currency: 'CNY',
      businessRole: 'standalone',
      businessPrimaryId: null,
      statementDay: 19,
      dueRule: 'offset',
      dueDay: null,
      dueOffsetDays: 20,
      annualFeeDate: null,
      annualFeeDateManual: false,
    };
    tx.card.findUnique.mockResolvedValue(hiddenPlaceholder);
    tx.card.update.mockImplementation(async ({ where, data }: { where: { id: number }; data: Record<string, unknown> }) => ({
      ...hiddenPlaceholder,
      id: where.id,
      ...data,
    }));
    await applyParsedBill(126, 'spdb2026', {
      bankName: '浦发银行',
      cardLast4: '----',
      holderName: '王五',
      amount: 880,
      currency: 'CNY',
      statementDate: fromYmd('2099-11-05'),
      dueDate: fromYmd('2099-11-25'),
      period: '2099-11',
    });
    expect(tx.card.update).toHaveBeenCalledWith({ where: { id: 24 }, data: { hidden: false } });
    expect(tx.card.update).toHaveBeenCalledWith({
      where: { id: 24 },
      data: expect.objectContaining({ holderName: '王五', statementDay: 5 }),
    });
    expect(upsertCalls()[0]!.where.cardId_period_currency.cardId).toBe(24);
    expect(zeroUpsert(446)).toBeUndefined();

    // 3) 往期已结清异持卡人 ---- 历史账单不得唤醒已隐藏占位卡或篡改其规则与持卡人
    tx.bill.upsert.mockClear();
    tx.card.update.mockClear();
    tx.card.findUnique.mockResolvedValue({ ...hiddenPlaceholder, hidden: true, holderName: '张三', statementDay: 19 });
    await applyParsedBill(127, 'spdb2026', {
      bankName: '浦发银行',
      cardLast4: '----',
      holderName: '王五',
      amount: 120,
      currency: 'CNY',
      statementDate: fromYmd('2024-03-05'),
      dueDate: fromYmd('2024-03-25'),
      period: '2024-03',
    });
    expect(tx.card.update).not.toHaveBeenCalledWith({ where: { id: 24 }, data: { hidden: false } });
    expect(upsertCalls()[0]!.where.cardId_period_currency.cardId).toBe(24);

    // 4) 当 ---- 占位卡处于可见态（如属于异持卡人王五）时，张三的新 ---- 账单仍优先命中张三真实主卡 446，不短路错挂到占位卡
    tx.bill.upsert.mockClear();
    const visibleOtherPlaceholder = { ...hiddenPlaceholder, id: 24, hidden: false, holderName: '王五', statementDay: 5 };
    const zhangRealCard = {
      id: 446,
      cardLast4: '6736',
      displayLast4: '6736',
      hidden: false,
      status: 'active',
      isPrimary: true,
      primaryManual: false,
      priority: 100,
      holderName: '张三',
      currency: 'CNY',
      businessRole: 'primary',
      businessPrimaryId: null,
      statementDay: 19,
      dueRule: 'offset',
      dueDay: null,
      dueOffsetDays: 20,
      annualFeeDate: null,
      annualFeeDateManual: false,
    };
    tx.card.findUnique.mockResolvedValue(visibleOtherPlaceholder);
    tx.card.findMany.mockResolvedValue([visibleOtherPlaceholder, zhangRealCard]);
    await applyParsedBill(128, 'spdb2026', {
      bankName: '浦发银行',
      cardLast4: '----',
      holderName: '张三',
      amount: 5000,
      currency: 'CNY',
      statementDate: fromYmd('2099-11-19'),
      dueDate: fromYmd('2099-12-09'),
      period: '2099-11',
    });
    expect(upsertCalls()[0]!.where.cardId_period_currency.cardId).toBe(446);
  });

  it('无官方明细账单接管日度消费时解析手机虚拟卡别名至可见主卡，绝不绑回隐藏虚拟卡', async () => {
    const ownerCard = {
      id: 10,
      bankName: '招商银行',
      cardLast4: '3096',
      displayLast4: '3096',
      hidden: false,
      status: 'active',
      isPrimary: true,
      primaryManual: false,
      priority: 100,
      holderName: '张三',
      currency: 'CNY',
      businessRole: 'primary',
      businessPrimaryId: null,
      statementDay: 8,
      dueRule: 'offset',
      dueDay: null,
      dueOffsetDays: 18,
      annualFeeDate: null,
      annualFeeDateManual: false,
    };
    const hiddenVirtualCard = { ...ownerCard, id: 99, cardLast4: '9999', displayLast4: '9999', hidden: true, isPrimary: false };
    tx.card.findUnique.mockImplementation(async ({ where }: { where: { id?: number; bankName_cardLast4?: { cardLast4: string } } }) => {
      if (where.id === 10 || where.bankName_cardLast4?.cardLast4 === '3096') return ownerCard;
      if (where.id === 99 || where.bankName_cardLast4?.cardLast4 === '9999') return hiddenVirtualCard;
      return null;
    });
    tx.card.findMany.mockResolvedValue([ownerCard]);
    tx.cardAlias.findUnique.mockImplementation(async ({ where }: { where: { bankName_cardLast4?: { cardLast4: string } } }) => {
      if (where.bankName_cardLast4?.cardLast4 === '9999') return { type: 'mobile', primaryCardId: 10, relationDate: fromYmd('2026-07-08') };
      return null;
    });
    tx.bill.upsert.mockResolvedValue({ id: 501 });
    tx.billTransaction.findMany.mockResolvedValue([
      {
        id: 7001,
        dailyMailLogId: 88,
        cardId: 99,
        cardLast4: '9999',
        currency: 'CNY',
        sequence: 0,
        transactionDate: fromYmd('2026-08-01'),
      },
    ]);

    await applyParsedBill(129, 'cmb2026', {
      bankName: '招商银行',
      cardLast4: '3096',
      amount: 268,
      currency: 'CNY',
      cycleStartDate: fromYmd('2026-07-09'),
      statementDate: fromYmd('2026-08-08'),
      dueDate: fromYmd('2026-08-26'),
      period: '2026-08',
    });

    expect(tx.billTransaction.update).toHaveBeenCalledWith({
      where: { id: 7001 },
      data: { billId: 501, cardId: 10, sequence: 0 },
    });
    expect(tx.billCard.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { billId_cardId: { billId: 501, cardId: 10 } },
      }),
    );
    expect(tx.billCard.upsert).not.toHaveBeenCalledWith(
      expect.objectContaining({
        where: { billId_cardId: { billId: 501, cardId: 99 } },
      }),
    );

    // 跨账单日分段的同源日度邮件存在区间外已占用的 sequence=0 时，自动顺延为 sequence=1 防冲突
    tx.billTransaction.update.mockClear();
    tx.billTransaction.findMany
      .mockResolvedValueOnce([
        {
          id: 7002,
          dailyMailLogId: 89,
          cardId: 10,
          cardLast4: '3096',
          currency: 'CNY',
          sequence: 1,
          transactionDate: fromYmd('2026-08-08'),
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 7003,
          dailyMailLogId: 89,
          sequence: 0,
        },
      ]);
    await applyParsedBill(130, 'cmb2026', {
      bankName: '招商银行',
      cardLast4: '3096',
      amount: 300,
      currency: 'CNY',
      cycleStartDate: fromYmd('2026-07-09'),
      statementDate: fromYmd('2026-08-08'),
      dueDate: fromYmd('2026-08-26'),
      period: '2026-08',
    });
    expect(tx.billTransaction.update).toHaveBeenCalledWith({
      where: { id: 7002 },
      data: { billId: 501, cardId: 10, sequence: 1 },
    });

    // 重解析早于当前 CardAlias.relationDate 的历史旧账单时，不回退改绑当前未出账日度流水或覆盖新别名
    tx.billTransaction.updateMany.mockClear();
    tx.cardAlias.upsert.mockClear();
    tx.cardAlias.findUnique.mockResolvedValueOnce({
      type: 'mobile',
      primaryCardId: 10,
      relationDate: fromYmd('2026-10-08'),
    });
    await applyParsedBill(131, 'cmb2026', {
      bankName: '招商银行',
      cardLast4: '3096',
      businessCards: { primaryCardLast4: '3096', mobileCardLast4s: ['9999'] },
      amount: 100,
      currency: 'CNY',
      statementDate: fromYmd('2024-08-08'),
      dueDate: fromYmd('2024-08-26'),
      period: '2024-08',
    });
    expect(tx.cardAlias.upsert).not.toHaveBeenCalled();
    expect(tx.billTransaction.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: { cardId: 10 } }),
    );
  });
});

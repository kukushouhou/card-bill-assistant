import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fromYmd } from '../src/lib/dates';
import {
  buildDeviceConfigFromPreset,
  createDefaultDashboardBundle,
  dashboardDeviceConfigSchema,
  readDashboardConfig,
  serializeDeviceConfigRows,
  writeDashboardConfigPatch,
} from '../src/modules/bills/dashboard-config';

const mocks = vi.hoisted(() => ({
  snapshot: vi.fn(),
  occurrences: vi.fn(),
  customRules: vi.fn(),
  emailAccounts: vi.fn(),
  mailLogs: vi.fn(),
  billTransactions: vi.fn(),
  channelCount: vi.fn(),
  notifyCount: vi.fn(),
  appSettingFindMany: vi.fn(),
  appSettingFindUnique: vi.fn(),
}));

vi.mock('../src/lib/prisma', () => ({
  prisma: {
    customReminderOccurrence: { findMany: mocks.occurrences },
    customReminder: { findMany: mocks.customRules },
    emailAccount: { findMany: mocks.emailAccounts },
    mailLog: { findMany: mocks.mailLogs },
    billTransaction: { findMany: mocks.billTransactions },
    notificationChannel: { count: mocks.channelCount },
    notifyLog: { count: mocks.notifyCount },
    appSetting: {
      findMany: mocks.appSettingFindMany,
      findUnique: mocks.appSettingFindUnique,
    },
  },
}));

vi.mock('../src/modules/bills/ledger-data', () => ({
  loadLedgerData: mocks.snapshot,
}));

import { dashboardInsights } from '../src/modules/bills/dashboard-insights';

describe('首页双端独立配置与去重引导持久化', () => {
  it('双端配置独立保存、所有序列化键值严格低于 VARCHAR(191)，且引导知识点跨端并集归并', async () => {
    const store = new Map<string, string>();
    const db = {
      appSetting: {
        findMany: async ({ where }: { where?: { key?: { startsWith?: string } } }) => {
          const prefix = where?.key?.startsWith ?? '';
          return [...store.entries()]
            .filter(([k]) => k.startsWith(prefix))
            .map(([key, value]) => ({ key, value }));
        },
        findUnique: async ({ where }: { where: { key: string } }) => {
          const v = store.get(where.key);
          return v == null ? null : { key: where.key, value: v };
        },
        upsert: ({ where, create, update }: { where: { key: string }; create: { key: string; value: string }; update: { value: string } }) => {
          store.set(where.key, store.has(where.key) ? update.value : create.value);
          return Promise.resolve({ key: where.key, value: store.get(where.key)! });
        },
      },
      $transaction: async (ops: Array<Promise<unknown>>) => Promise.all(ops),
    };

    const desk = buildDeviceConfigFromPreset('pay', false);
    desk.activePreset = 'custom';
    desk.layoutMode = 'masonry3';
    desk.containerWidth = 'centered';
    desk.density = 'compact';
    desk.equalCols = 3;
    desk.overduePill = 'solid';
    desk.modules = [...desk.modules].reverse().map((m, idx) => {
      if (m.id === 'stats') {
        return { ...m, span: 'full', slot: 'full', cardStyle: 'tiles', digestLayout: 'inline', mWeek14: true, mYtd: true };
      }
      return idx === 7 ? { ...m, visible: false } : m;
    });

    const mob = buildDeviceConfigFromPreset('minimal', true);

    for (const row of [...serializeDeviceConfigRows(desk, 'd.'), ...serializeDeviceConfigRows(mob, 'm.')]) {
      expect(row.key.length).toBeLessThan(64);
      expect(row.value.length).toBeLessThan(150);
    }

    // 先保存电脑端与电脑端引导项
    await writeDashboardConfigPatch(db as unknown as Parameters<typeof writeDashboardConfigPatch>[0], {
      desktop: desk,
      seenTips: ['pc_custom', 'bills', 'txs', 'cards'],
    });
    // 再单独保存手机端与手机端增量引导项，验证不会覆盖电脑端配置与已读引导项
    const loaded = await writeDashboardConfigPatch(db as unknown as Parameters<typeof writeDashboardConfigPatch>[0], {
      mobile: mob,
      seenTips: ['mob_custom', 'mob_more'],
    });

    expect(loaded.desktop).toEqual(desk);
    expect(loaded.mobile).toEqual(mob);
    expect(loaded.seenTips).toEqual(['pc_custom', 'bills', 'txs', 'cards', 'mob_custom', 'mob_more']);

    const reread = await readDashboardConfig(db as unknown as Parameters<typeof readDashboardConfig>[0]);
    expect(reread).toEqual(loaded);
  });

  it('4 套预设模板各自生成差异化的布局与模块组合，且禁止全部隐藏', () => {
    const overview = buildDeviceConfigFromPreset('overview', false);
    const pay = buildDeviceConfigFromPreset('pay', false);
    const check = buildDeviceConfigFromPreset('check', false);
    const minimal = buildDeviceConfigFromPreset('minimal', false);

    expect(overview.layoutMode).toBe('masonry2');
    expect(overview.modules.filter((m) => m.visible)).toHaveLength(8);
    expect(pay.layoutMode).toBe('asymmetric');
    expect(pay.modules.filter((m) => m.visible)).toHaveLength(5);
    expect(check.density).toBe('compact');
    expect(check.modules[1]?.id).toBe('statements');
    expect(minimal.layoutMode).toBe('equal');
    expect(minimal.modules.filter((m) => m.visible)).toHaveLength(3);

    const invalid = createDefaultDashboardBundle().desktop;
    invalid.modules = invalid.modules.map((m) => ({ ...m, visible: false }));
    expect(dashboardDeviceConfigSchema.safeParse(invalid).success).toBe(false);
  });
});

describe('首页多维统计洞察聚合 (dashboardInsights)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.occurrences.mockResolvedValue([]);
    mocks.customRules.mockResolvedValue([]);
    mocks.emailAccounts.mockResolvedValue([]);
    mocks.mailLogs.mockResolvedValue([]);
    mocks.billTransactions.mockResolvedValue([]);
    mocks.channelCount.mockResolvedValue(1);
    mocks.notifyCount.mockResolvedValue(2);
    mocks.appSettingFindMany.mockResolvedValue([]);
    mocks.appSettingFindUnique.mockResolvedValue(null);
  });

  it.each([
    ['2026-11-23', 1],
    ['2026-11-24', 0],
    ['2026-11-25', 0],
    ['2026-12-04', 0],
    ['2026-12-23', 0],
  ])('没有年费账单时，首页预提醒仅保留到年费日前一天：%s', async (date, count) => {
    const card = {
      id: 1, bankName: '农业银行', cardLast4: '5097', displayLast4: '5097',
      currency: 'CNY', statementDay: 23, dueRule: 'offset', dueDay: null, dueOffsetDays: 20,
      status: 'active', hidden: false, businessRole: 'standalone', businessPrimaryId: null,
      annualFeeDate: fromYmd('2025-11-24'), createdAt: fromYmd('2025-01-01'),
    };
    mocks.snapshot.mockResolvedValue({ allCards: [card], scopeCards: [card], bills: [], rows: [] });

    const result = await dashboardInsights(fromYmd(date));
    expect(result.preAnnualFees).toHaveLength(count);
    if (count > 0) {
      expect(result.preAnnualFees[0]).toMatchObject({ feeDate: '2026-11-24', feeStatement: '2026-12-23' });
    } else {
      expect(result.statementsExtended.some((item) => item.feeMonth)).toBe(false);
    }
  });

  it('排除 auto-none 零账单不进走势与应还总额，按上海时区归属月初交易，准确区分无最低额账单与待收账单未出账额', async () => {
    const now = fromYmd('2026-11-21');
    const cmbCard = {
      id: 1,
      bankName: '招商银行',
      cardLast4: '3096',
      displayLast4: '3096',
      currency: 'CNY',
      statementDay: 20,
      dueRule: 'offset',
      dueDay: null,
      dueOffsetDays: 20,
      remindDaysBefore: [3, 1, 0],
      status: 'active',
      hidden: false,
      businessRole: 'primary',
      businessPrimaryId: null,
      annualFeeDate: fromYmd('2026-11-25'),
      cardNoFullEnc: Buffer.from('x'),
      expDateEnc: null,
      cvvEnc: null,
      createdAt: fromYmd('2026-01-01'),
    };
    const spdbCard = {
      ...cmbCard,
      id: 2,
      bankName: '浦发银行',
      cardLast4: '4410',
      displayLast4: '4410',
      statementDay: 18, // 11-18 已过但未收到账单，同时生成 11-18 待收与 12-18 下次出账两行
      annualFeeDate: null,
      cardNoFullEnc: null,
    };

    mocks.snapshot.mockResolvedValue({
      allCards: [cmbCard, spdbCard],
      scopeCards: [cmbCard, spdbCard],
      bills: [
        {
          id: 10,
          cardId: 1,
          period: '2026-11',
          statementDate: fromYmd('2026-11-20'),
          dueDate: fromYmd('2026-12-10'),
          amount: 3000,
          minAmount: null, // 无最低额的未还账单，unknownMinCardCount 应记录为 1
          paidAmount: 1000,
          paidStatus: 'partial',
          paidAt: fromYmd('2026-11-21'),
          currency: 'CNY',
          source: 'email',
          mailLogId: 99,
          cards: [],
        },
        {
          id: 11,
          cardId: 2,
          period: '2026-10',
          statementDate: fromYmd('2026-10-18'),
          dueDate: fromYmd('2026-11-07'),
          amount: 0,
          minAmount: 0,
          paidAmount: 0,
          paidStatus: 'paid',
          paidAt: fromYmd('2026-10-18'),
          currency: 'CNY',
          source: 'auto-none',
          mailLogId: null,
          cards: [],
        },
      ],
      rows: [
        {
          id: 10,
          cardId: 1,
          bankName: '招商银行',
          cardLast4: '3096',
          cardTails: ['3096'],
          period: '2026-11',
          statementDate: fromYmd('2026-11-20'),
          dueDate: fromYmd('2026-12-10'),
          amount: 3000,
          remainingAmount: 2000,
          minAmount: null,
          paidAmount: 1000,
          paidStatus: 'partial',
          paidAt: fromYmd('2026-11-21'),
          currency: 'CNY',
          hasDetails: true,
          annualFeeAmount: null,
          source: 'email',
          missing: false,
          daysOverdue: null,
        },
        {
          id: 11,
          cardId: 2,
          bankName: '浦发银行',
          cardLast4: '4410',
          cardTails: ['4410'],
          period: '2026-10',
          statementDate: fromYmd('2026-10-18'),
          dueDate: fromYmd('2026-11-07'),
          amount: 0,
          remainingAmount: 0,
          minAmount: 0,
          paidAmount: 0,
          paidStatus: 'paid',
          paidAt: fromYmd('2026-10-18'),
          currency: 'CNY',
          hasDetails: false,
          annualFeeAmount: null,
          source: 'auto-none',
          missing: false,
          daysOverdue: null,
        },
      ],
    });

    // 第 1 次查询：unbilledTxRows；第 2 次查询：billedTxRows
    mocks.billTransactions
      .mockResolvedValueOnce([
        {
          id: 501,
          billId: null,
          statementMailLogId: null,
          cardId: 2,
          bankName: '浦发银行',
          cardLast4: '4410',
          dateText: '11-01 00:30',
          // 2026-11-01 00:30+08:00 的 UTC 为 2026-10-31T16:30Z，必须按上海时区归入 2026-11
          transactionDate: new Date('2026-11-01T00:30:00+08:00'),
          description: '山姆会员商店生鲜采购',
          amount: 680,
          currency: 'CNY',
          originalAmount: null,
          originalCurrency: null,
          bill: null,
          card: { cardLast4: '4410', displayLast4: '4410' },
        },
        {
          id: 502,
          billId: null,
          statementMailLogId: null,
          cardId: 2,
          bankName: '浦发银行',
          cardLast4: '4410',
          dateText: '11-21 15:00',
          transactionDate: fromYmd('2026-11-21'),
          description: '京东退货退款',
          amount: -180,
          currency: 'CNY',
          originalAmount: null,
          originalCurrency: null,
          bill: null,
          card: { cardLast4: '4410', displayLast4: '4410' },
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 601,
          billId: 10,
          statementMailLogId: null,
          cardId: 1,
          bankName: '招商银行',
          cardLast4: '3096',
          dateText: '10-25',
          transactionDate: new Date('2026-10-25T12:00:00+08:00'),
          description: '高铁12306出行购票',
          amount: 1200,
          currency: 'CNY',
          originalAmount: null,
          originalCurrency: null,
          bill: { id: 10, period: '2026-11', statementDate: fromYmd('2026-11-20'), paidStatus: 'partial', card: { cardLast4: '3096', displayLast4: '3096' } },
          statementMailLog: null,
          card: { cardLast4: '3096', displayLast4: '3096' },
        },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);

    const res = await dashboardInsights(now);
    expect(res.cycleProgress.billedTotalCny).toBe(3000);
    expect(res.cycleProgress.paidTotalCny).toBe(1000);
    expect(res.cycleProgress.unpaidTotalCny).toBe(2000);
    expect(res.cycleProgress.zeroBillCardCount).toBe(1);
    expect(res.cycleProgress.unknownMinCardCount).toBe(1);
    expect(res.cycleProgress.knownMinCardCount).toBe(0);

    // 未出账净额 680 - 180 = 500，且 11-01 00:30+08:00 交易准确归入 2026-11
    expect(res.transactions.unbilledNetCny).toBe(500);
    expect(res.transactions.unbilledItems[0]?.period).toBe('2026-11');

    // 浦发 11-18 待收账单行不重复累加未出账额，仅 12-18 未来出账行携带 500 元未出账额
    const spdbPast = res.statementsExtended.find((s) => s.bank === '浦发银行' && s.date === '2026-11-18')!;
    const spdbNext = res.statementsExtended.find((s) => s.bank === '浦发银行' && s.date === '2026-12-18')!;
    expect(spdbPast.unbilledAmount).toBe(0);
    expect(spdbNext.unbilledAmount).toBe(500);

    // 历史最早账单为 2026-11，更早月份标记 hasData=false
    const cnyTrend = res.trends.byCurrency.CNY!;
    expect(cnyTrend.find((t) => t.period === '2026-10')?.hasData).toBe(false);
    expect(cnyTrend.find((t) => t.period === '2026-11')?.hasData).toBe(true);

    expect(res.preAnnualFees).toHaveLength(1);
    expect(res.breakdowns.unpaid.bank).toEqual([{ name: '招商银行', amount: 2000, count: 1 }]);
    expect(res.breakdowns.cycle.bank).toEqual([{ name: '招商银行', amount: 3000, count: 1 }]);
    expect('scene' in res.breakdowns.unpaid).toBe(false);
  });

  it('附属卡未出账归集主卡、跨出账日与月初生活账单对齐本期构成、溢缴款负账单与未取得账单占位行不误算 100%', async () => {
    const now = fromYmd('2026-12-03');
    const primaryCard = {
      id: 1,
      bankName: '招商银行',
      cardLast4: '3096',
      displayLast4: '3096',
      currency: 'CNY',
      statementDay: 20,
      dueRule: 'offset',
      dueDay: null,
      dueOffsetDays: 20,
      remindDaysBefore: [3, 1, 0],
      status: 'active',
      hidden: false,
      businessRole: 'primary',
      businessPrimaryId: null,
      annualFeeDate: null,
      cardNoFullEnc: null,
      expDateEnc: null,
      cvvEnc: null,
      createdAt: fromYmd('2026-01-01'),
    };
    const suppCard = {
      ...primaryCard,
      id: 2,
      cardLast4: '8812',
      displayLast4: '8812',
      businessRole: 'supplementary',
      businessPrimaryId: 1,
    };
    const earlyStmtCard = {
      ...primaryCard,
      id: 3,
      bankName: '中信银行',
      cardLast4: '8855',
      displayLast4: '8855',
      statementDay: 2,
    };
    const creditCard = {
      ...primaryCard,
      id: 4,
      bankName: '工商银行',
      cardLast4: '1234',
      displayLast4: '1234',
      statementDay: 2,
    };
    const missingCard = {
      ...primaryCard,
      id: 5,
      bankName: '交通银行',
      cardLast4: '0988',
      displayLast4: '0988',
      statementDay: 1,
    };

    mocks.snapshot.mockResolvedValue({
      allCards: [primaryCard, suppCard, earlyStmtCard, creditCard, missingCard],
      scopeCards: [primaryCard, suppCard, earlyStmtCard, creditCard, missingCard],
      bills: [
        // 招行上月 11-20 出账、12-10 到期未还 ¥5000
        {
          id: 201,
          cardId: 1,
          period: '2026-11',
          statementDate: fromYmd('2026-11-20'),
          dueDate: fromYmd('2026-12-10'),
          amount: 5000,
          minAmount: 500,
          paidAmount: 5000,
          paidStatus: 'paid',
          paidAt: fromYmd('2026-12-01'),
          currency: 'CNY',
          source: 'email',
          mailLogId: 1,
          cards: [{ cardId: 2 }],
        },
        // 中信本月 12-02 已出账 ¥200（已还清）
        {
          id: 202,
          cardId: 3,
          period: '2026-12',
          statementDate: fromYmd('2026-12-02'),
          dueDate: fromYmd('2026-12-22'),
          amount: 200,
          minAmount: 20,
          paidAmount: 200,
          paidStatus: 'paid',
          paidAt: fromYmd('2026-12-02'),
          currency: 'CNY',
          source: 'email',
          mailLogId: 2,
          cards: [],
        },
        // 工行溢缴款负账单 -300（自动标已还，不应破坏 应还 = 已还 + 待还）
        {
          id: 203,
          cardId: 4,
          period: '2026-12',
          statementDate: fromYmd('2026-12-02'),
          dueDate: fromYmd('2026-12-22'),
          amount: -300,
          minAmount: 0,
          paidAmount: 0,
          paidStatus: 'paid',
          paidAt: fromYmd('2026-12-02'),
          currency: 'CNY',
          source: 'email',
          mailLogId: 3,
          cards: [],
        },
      ],
      rows: [
        {
          id: 201,
          cardId: 1,
          bankName: '招商银行',
          cardLast4: '3096',
          cardTails: ['3096', '8812'],
          period: '2026-11',
          statementDate: fromYmd('2026-11-20'),
          dueDate: fromYmd('2026-12-10'),
          amount: 5000,
          remainingAmount: 0,
          minAmount: 500,
          paidAmount: 5000,
          paidStatus: 'paid',
          paidAt: fromYmd('2026-12-01'),
          currency: 'CNY',
          hasDetails: true,
          annualFeeAmount: null,
          source: 'email',
          missing: false,
          daysOverdue: null,
        },
        {
          id: 202,
          cardId: 3,
          bankName: '中信银行',
          cardLast4: '8855',
          cardTails: ['8855'],
          period: '2026-12',
          statementDate: fromYmd('2026-12-02'),
          dueDate: fromYmd('2026-12-22'),
          amount: 200,
          remainingAmount: 0,
          minAmount: 20,
          paidAmount: 200,
          paidStatus: 'paid',
          paidAt: fromYmd('2026-12-02'),
          currency: 'CNY',
          hasDetails: false,
          annualFeeAmount: null,
          source: 'email',
          missing: false,
          daysOverdue: null,
        },
        {
          id: 203,
          cardId: 4,
          bankName: '工商银行',
          cardLast4: '1234',
          cardTails: ['1234'],
          period: '2026-12',
          statementDate: fromYmd('2026-12-02'),
          dueDate: fromYmd('2026-12-22'),
          amount: -300,
          remainingAmount: 0,
          minAmount: 0,
          paidAmount: 0,
          paidStatus: 'paid',
          paidAt: fromYmd('2026-12-02'),
          currency: 'CNY',
          hasDetails: false,
          annualFeeAmount: null,
          source: 'email',
          missing: false,
          daysOverdue: null,
        },
        // 交行未取得账单占位行：即使已知账单均已结清，完成率也不应误报 100%
        {
          id: null,
          cardId: 5,
          bankName: '交通银行',
          cardLast4: '0988',
          cardTails: ['0988'],
          period: '2026-12',
          statementDate: fromYmd('2026-12-01'),
          dueDate: fromYmd('2026-12-21'),
          amount: null,
          remainingAmount: null,
          minAmount: null,
          paidAmount: null,
          paidStatus: 'unpaid',
          paidAt: null,
          currency: 'CNY',
          hasDetails: false,
          annualFeeAmount: null,
          source: null,
          missing: true,
          daysOverdue: null,
        },
      ],
    });

    mocks.occurrences.mockResolvedValue([
      {
        id: 901,
        reminderId: 77,
        name: '12月房租',
        businessType: 'fixed_bill',
        targetDate: fromYmd('2026-12-05'),
        availableDate: fromYmd('2026-12-02'),
        daysBefore: [3, 0],
        note: null,
        amount: 2800,
        status: 'open',
        completedAt: null,
        suspended: false,
      },
    ]);

    mocks.billTransactions
      // unbilledTxRows：记在附属卡 cardId=2 名下的未出账消费 360 元 + 无卡尾日度流水 40 元
      .mockResolvedValueOnce([
        {
          id: 701,
          billId: null,
          statementMailLogId: null,
          cardId: 2,
          bankName: '招商银行',
          cardLast4: '8812',
          dateText: '12-02 18:00',
          transactionDate: new Date('2026-12-02T18:00:00+08:00'),
          description: '盒马鲜生附属卡消费',
          amount: 360,
          currency: 'CNY',
          originalAmount: null,
          originalCurrency: null,
          bill: null,
          card: { cardLast4: '8812', displayLast4: '8812' },
        },
        {
          id: 702,
          billId: null,
          statementMailLogId: null,
          cardId: null,
          bankName: '招商银行',
          cardLast4: null,
          dateText: '12-02 19:00',
          transactionDate: new Date('2026-12-02T19:00:00+08:00'),
          description: '掌上生活无卡尾快捷消费',
          amount: 40,
          currency: 'CNY',
          originalAmount: null,
          originalCurrency: null,
          bill: null,
          card: null,
        },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);

    const res = await dashboardInsights(now);

    // 1) 统计模块纯看信用卡账单（不混入房租 2800），且溢缴款 -300 不污染应还分母：应还 = 5000 + 200 = 5200
    expect(res.cycleProgress.billedTotalCny).toBe(5200);
    expect(res.cycleProgress.paidTotalCny).toBe(5200);
    expect(res.cycleProgress.unpaidTotalCny).toBe(0);
    // 仍有 1 张交行未取得账单占位行，信用卡完成率封顶 99.9% 而非 100%，待还笔数同步计为 1
    expect(res.cycleProgress.paidPct).toBe(99.9);
    expect(res.cycleProgress.settledCount).toBe(2);
    expect(res.cycleProgress.unpaidCount).toBe(1);

    // 核心概览（overviewProgress）与「当前待还」同口径，纳入房租 2800（应还 = 5200 + 2800 = 8000，已还 = 5200，完成率 65%）
    expect(res.overviewProgress).toEqual({
      billedTotalCny: 8000,
      paidTotalCny: 5200,
      paidPct: 65,
    });

    // 2) 本期账单构成仅涵盖信用卡账单（11 月出账招行 5000、12 月出账中信 200），不含生活账单
    expect(res.breakdowns.cycle.bank).toEqual([
      { name: '招商银行', amount: 5000, count: 1 },
      { name: '中信银行', amount: 200, count: 1 },
    ]);
    expect('type' in res.breakdowns.cycle).toBe(false);

    // 3) 附属卡 8812 未出账 360 元 + 同银行无卡尾未出账 40 元准确归集到主卡 3096 的下次出账周期（400 元）
    const cmbStmt = res.statementsExtended.find((s) => s.bank === '招商银行' && s.date === '2026-12-20')!;
    expect(cmbStmt.unbilledAmount).toBe(400);

    // 4) 大额查询明确过滤 currency='CNY'，防大面额外币挤占名额
    const topQueryWhere = mocks.billTransactions.mock.calls[3]?.[0]?.where;
    expect(JSON.stringify(topQueryWhere)).toContain('"currency":"CNY"');
  });

  it('已过出账日的待收账单组只保留尚未收账的卡片，不混入同套已出账卡片', async () => {
    const now = fromYmd('2026-12-01');
    const c1 = {
      id: 1, bankName: '交通银行', cardLast4: '0988', displayLast4: '0988',
      currency: 'CNY', statementDay: 10, dueRule: 'offset', dueDay: null, dueOffsetDays: 25,
      status: 'active', hidden: false, businessRole: 'standalone', businessPrimaryId: null,
      annualFeeDate: null, createdAt: fromYmd('2025-01-01'),
    };
    const c2 = { ...c1, id: 2, cardLast4: '6677', displayLast4: '6677' };
    mocks.snapshot.mockResolvedValue({
      allCards: [c1, c2],
      scopeCards: [c1, c2],
      bills: [
        {
          id: 101, cardId: 1, period: '2026-11', statementDate: fromYmd('2026-11-10'),
          dueDate: fromYmd('2026-12-05'), amount: 8.8, minAmount: 0.44, paidAmount: null,
          paidStatus: 'unpaid', paidAt: null, currency: 'CNY', source: 'email',
          mailLogId: 1, cards: [],
        },
      ],
      rows: [],
    });
    mocks.occurrences.mockResolvedValue([]);
    mocks.customRules.mockResolvedValue([]);
    mocks.emailAccounts.mockResolvedValue([]);
    mocks.mailLogs.mockResolvedValue([]);
    mocks.billTransactions.mockResolvedValue([]);

    const res = await dashboardInsights(now);
    const pastPending = res.statementsExtended.find((s) => s.bank === '交通银行' && s.date === '2026-11-10')!;
    const futureNext = res.statementsExtended.find((s) => s.bank === '交通银行' && s.date === '2026-12-10')!;
    expect(pastPending.cardIds).toEqual([2]);
    expect(pastPending.tails).toEqual(['6677']);
    expect(pastPending.received).toBe(false);
    expect(futureNext.cardIds).toEqual([1, 2]);
    expect(futureNext.tails).toEqual(['0988', '6677']);
  });
});

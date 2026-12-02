import { prisma } from '../../lib/prisma';
import {
  dayOfMonthClamped,
  daysBetween,
  monthParts,
  shanghaiMidnight,
  today,
  ymd,
} from '../../lib/dates';
import { groupCardsByCycle } from '../../lib/card-groups';
import { computeRuleDueDate, isSecondaryCoveredByMergedBill, openMissingCycle, periodShift } from './ledger';
import { loadLedgerData } from './ledger-data';
import { readOverdueBasis, remainingOf, type OverdueBasis } from './paid';
import { annualFeeSchedule, buildBillsByCard } from '../reminders/reminder.engine';

export const PRE_FEE_PREFIX = 'dashboard.fee.';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function isAnnualFeeTx(description: string, amount: number): boolean {
  return amount > 0 && /年费/.test(description) && !/退|返|冲|免|减/.test(description);
}

export interface DashboardTransactionItem {
  id: number;
  billId: number | null;
  cardId: number | null;
  bankName: string;
  cardLast4: string | null;
  date: string | null;
  transactionDate: string | null;
  period: string;
  description: string;
  amount: number;
  currency: string;
  originalAmount: number | null;
  originalCurrency: string | null;
  unbilled: boolean;
  annualFee: boolean;
}

export interface DashboardStatementItem {
  key: string;
  date: string;
  dueDate: string;
  graceDays: number;
  bank: string;
  cardIds: number[];
  tails: string[];
  unbilledAmount: number;
  feeMonth: boolean;
  received: boolean;
  mailCount: number;
}

export interface PreAnnualFeeItem {
  cardId: number;
  bankName: string;
  tail: string;
  feeDate: string;
  feeStatement: string;
  feePeriod: string;
  daysUntilFee: number;
  handled: boolean;
}

export interface BreakdownEntry {
  name: string;
  amount: number;
  count: number;
}

export type BreakdownScope = 'unpaid' | 'cycle' | '3m' | '6m' | 'ytd';
export type BreakdownDimension = 'bank' | 'card';

export async function dashboardInsights(now = today()) {
  const nowStr = ymd(now);
  const { year: curYear, month: curMonth } = monthParts(now);
  const currentPeriod = `${curYear}-${String(curMonth).padStart(2, '0')}`;
  const prevPeriod = periodShift(currentPeriod, -1);
  const monthStart = dayOfMonthClamped(curYear, curMonth, 1);
  const nextMonth = monthParts(now, 1);
  const nextMonthStart = dayOfMonthClamped(nextMonth.year, nextMonth.month, 1);
  const from3m = periodShift(currentPeriod, -2);
  const from6m = periodShift(currentPeriod, -5);
  const fromYtd = `${curYear}-01`;
  const earliestScopePeriod = fromYtd < from6m ? fromYtd : from6m;

  const nonHiddenTxWhere = {
    OR: [{ cardId: null }, { card: { hidden: false } }],
  };
  const visibleBillWhere = {
    OR: [{ card: { hidden: false } }, { cards: { some: { card: { hidden: false } } } }],
  };
  const txInclude = {
    bill: {
      select: {
        id: true,
        period: true,
        statementDate: true,
        paidStatus: true,
        card: { select: { cardLast4: true, displayLast4: true } },
      },
    },
    statementMailLog: {
      select: {
        bills: {
          where: visibleBillWhere,
          select: { id: true, period: true, currency: true, statementDate: true, paidStatus: true },
        },
      },
    },
    card: { select: { displayLast4: true, cardLast4: true } },
  } as const;

  const billedScopeOr = {
    OR: [
      { bill: { period: { gte: earliestScopePeriod }, ...visibleBillWhere } },
      {
        billId: null,
        statementMailLog: {
          bills: { some: { period: { gte: earliestScopePeriod }, ...visibleBillWhere } },
        },
      },
    ],
  };

  const [
    snapshot,
    overdueBasis,
    occurrences,
    customRules,
    emailAccounts,
    monthMailLogs,
    unbilledTxRows,
    billedCardTxRows,
    billedSharedTxRows,
    topCnySpendTxRows,
    channelsCount,
    pushedTodayCount,
    feeHandledRows,
  ] = await Promise.all([
    loadLedgerData({}, now),
    readOverdueBasis(prisma),
    prisma.customReminderOccurrence.findMany({
      where: { suspended: false, availableDate: { lte: now } },
    }),
    prisma.customReminder.findMany(),
    prisma.emailAccount.findMany({ orderBy: { id: 'asc' } }),
    prisma.mailLog.findMany({
      where: {
        OR: [
          { mailDate: { gte: monthStart, lt: nextMonthStart } },
          { status: 'error', processedAt: { gte: monthStart, lt: nextMonthStart } },
        ],
      },
    select: { id: true, status: true, mailDate: true, bills: { select: { id: true } }, dailyTransactions: { select: { id: true } } },
    }),
    prisma.billTransaction.findMany({
      where: {
        AND: [
          nonHiddenTxWhere,
          { billId: null, statementMailLogId: null },
        ],
      },
      include: txInclude,
      orderBy: [{ transactionDate: 'desc' }, { id: 'desc' }],
    }),
    prisma.billTransaction.findMany({
      where: {
        AND: [
          nonHiddenTxWhere,
          { billId: { not: null }, bill: { period: { gte: earliestScopePeriod }, ...visibleBillWhere } },
        ],
      },
      include: txInclude,
      orderBy: [{ bill: { statementDate: 'desc' } }, { transactionDate: 'desc' }, { id: 'desc' }],
      take: 120,
    }),
    prisma.billTransaction.findMany({
      where: {
        AND: [
          nonHiddenTxWhere,
          {
            billId: null,
            statementMailLog: {
              bills: { some: { period: { gte: earliestScopePeriod }, ...visibleBillWhere } },
            },
          },
        ],
      },
      include: txInclude,
      orderBy: [{ statementMailLog: { mailDate: 'desc' } }, { id: 'desc' }],
      take: 60,
    }),
    prisma.billTransaction.findMany({
      where: {
        AND: [
          nonHiddenTxWhere,
          { currency: 'CNY', amount: { gt: 0 } },
          billedScopeOr,
        ],
      },
      include: txInclude,
      orderBy: [{ amount: 'desc' }, { id: 'desc' }],
      take: 80,
    }),
    prisma.notificationChannel.count({ where: { enabled: true } }),
    prisma.notifyLog.count({ where: { fireDate: now, status: 'sent' } }),
    prisma.appSetting.findMany({ where: { key: { startsWith: PRE_FEE_PREFIX } } }),
  ]);

  const visibleCards = snapshot.scopeCards;
  const visibleCardIds = new Set(visibleCards.map((c) => c.id));
  const cardById = new Map(snapshot.allCards.map((c) => [c.id, c]));
  const visibleBills = snapshot.bills.filter(
    (b) => visibleCardIds.has(b.cardId) || (b.cards ?? []).some((bc: { cardId: number }) => visibleCardIds.has(bc.cardId)),
  );
  const visibleBillIds = new Set(visibleBills.map((b) => b.id));

  // 1. 待办中的常规提醒（全量 open 且已进入可提醒期）
  const openGeneralReminders = occurrences
    .filter((row) => row.businessType === 'general' && row.status === 'open')
    .sort((a, b) => +a.targetDate - +b.targetDate || a.id - b.id)
    .map((row) => ({
      id: row.id,
      name: row.name,
      note: row.note,
      date: ymd(row.targetDate),
      daysDiff: daysBetween(now, shanghaiMidnight(row.targetDate)),
    }));

  // 2. 本期/当前结清进度与现金流指标（零账单 auto-none 及溢缴款负账单不计入应还/待还分母，保证 应还 = 已还 + 待还）
  const visibleRows = snapshot.rows.filter(
    (r) => visibleCardIds.has(r.cardId) || (r.id != null && visibleBillIds.has(r.id)),
  );
  const isZeroPaidBill = (r: { amount: number | null; paidStatus: string | null }) =>
    r.amount != null && r.amount === 0 && r.paidStatus === 'paid';
  const isNonPayableBill = (r: { amount: number | null; paidStatus: string | null }) =>
    r.amount != null && r.amount <= 0;

  // 按 (cardId, currency) 去重本周期代表账单：未还清行保留全部逾期+当期，已结清行同卡同币种最多取最新一期避免跨月重复累加
  const unpaidCycleRows = visibleRows.filter((r) => !isNonPayableBill(r) && r.paidStatus !== 'paid');
  const paidCycleCandidates = visibleRows.filter(
    (r) =>
      !isNonPayableBill(r) &&
      r.paidStatus === 'paid' &&
      (r.period === currentPeriod || (r.period === prevPeriod && r.paidAt != null && r.paidAt >= monthStart)),
  );
  const unpaidCardCurrencyKeys = new Set(unpaidCycleRows.map((r) => `${r.cardId}:${r.currency}`));
  const latestPaidByCardCurrency = new Map<string, (typeof paidCycleCandidates)[number]>();
  for (const r of paidCycleCandidates) {
    const k = `${r.cardId}:${r.currency}`;
    if (unpaidCardCurrencyKeys.has(k)) continue;
    const prev = latestPaidByCardCurrency.get(k);
    if (!prev || r.period > prev.period) latestPaidByCardCurrency.set(k, r);
  }
  const currentCycleCardRows = [...unpaidCycleRows, ...latestPaidByCardCurrency.values()];

  const computeCompletionPct = (paidAmt: number, billedAmt: number, hasUnsettled: boolean): number => {
    if (billedAmt > 0) {
      const rawPct = Math.round((paidAmt / billedAmt) * 1000) / 10;
      return hasUnsettled ? Math.min(99.9, rawPct) : Math.min(100, rawPct);
    }
    return hasUnsettled ? 0 : 100;
  };

  let billedTotalCny = 0;
  let paidTotalCny = 0;
  let unpaidTotalCny = 0;
  let minRemainCny = 0;
  let knownMinCardCount = 0;
  let unknownMinCardCount = 0;
  let foreignUnmetMinCount = 0;
  let settledCount = 0;
  let partialCount = 0;
  let unpaidCount = 0;

  for (const r of currentCycleCardRows) {
    if (r.paidStatus === 'paid') settledCount++;
    else if (r.paidStatus === 'partial') partialCount++;
    else unpaidCount++; // 含真实未还与 missing 未取得账单占位行，与结清四宫格信用卡待还笔数对齐

    if (r.paidStatus !== 'paid' && !r.missing) {
      if (r.minAmount == null) {
        unknownMinCardCount++;
      } else {
        knownMinCardCount++;
        const minGap = Math.max(0, r.minAmount - (r.paidAmount ?? 0));
        if (r.currency === 'CNY') {
          minRemainCny += minGap;
        } else if (minGap > 0) {
          foreignUnmetMinCount++;
        }
      }
    }

    if (r.currency === 'CNY' && r.amount != null && r.amount > 0) {
      const rem = remainingOf({ amount: r.amount, paidStatus: r.paidStatus ?? 'unpaid', paidAmount: r.paidAmount });
      const paid = Math.max(0, r.amount - rem);
      billedTotalCny += r.amount;
      paidTotalCny += paid;
      unpaidTotalCny += rem;
    }
  }

  // 当月已还累计 & 本年累计 YTD（仅统计信用卡账单，不含隐藏卡、零账单与溢缴款负账单）
  let monthPaidCny = 0;
  let ytdCny = 0;
  for (const b of visibleBills) {
    const amt = b.amount == null ? null : Number(b.amount);
    if (amt != null && amt <= 0 && b.paidStatus === 'paid') continue;
    if (b.currency === 'CNY') {
      if (b.period >= fromYtd && b.period <= currentPeriod && amt != null && amt > 0) {
        ytdCny += amt;
      }
      if (b.paidAt && b.paidAt >= monthStart && b.paidAt < nextMonthStart) {
        const p = b.paidStatus === 'paid' ? (amt ?? 0) : Number(b.paidAmount ?? 0);
        monthPaidCny += Math.max(0, p);
      }
    }
  }

  const zeroBillCardCount = new Set(
    visibleRows
      .filter((r) => (r.period === currentPeriod || r.period === prevPeriod) && isZeroPaidBill(r))
      .map((r) => r.cardId),
  ).size;

  const hasAnyUnsettled = unpaidCount + partialCount > 0;
  const paidPct = computeCompletionPct(paidTotalCny, billedTotalCny, hasAnyUnsettled);

  // 核心概览（stats）综合进度：与「当前待还」同口径，合并信用卡账单与自定义账单（fixed_bill / dynamic_bill）
  const customBillOccurrences = occurrences.filter(
    (row) => row.businessType === 'fixed_bill' || row.businessType === 'dynamic_bill',
  );
  const unpaidCustomBillRows = customBillOccurrences.filter((row) => row.status !== 'paid');
  const openCustomReminderIds = new Set(
    unpaidCustomBillRows.map((row) => row.reminderId).filter((id): id is number => id != null),
  );
  const latestPaidCustomByKey = new Map<string, (typeof customBillOccurrences)[number]>();
  for (const row of customBillOccurrences) {
    if (row.status !== 'paid') continue;
    const targetPeriod = ymd(row.targetDate).slice(0, 7);
    const inCurrentCycle =
      targetPeriod === currentPeriod ||
      (row.completedAt != null && row.completedAt >= monthStart && row.completedAt < nextMonthStart);
    if (!inCurrentCycle) continue;
    if (row.reminderId != null && openCustomReminderIds.has(row.reminderId)) continue;
    const key = row.reminderId != null ? `r:${row.reminderId}` : `o:${row.id}`;
    const prev = latestPaidCustomByKey.get(key);
    if (!prev || row.targetDate > prev.targetDate) latestPaidCustomByKey.set(key, row);
  }
  let overviewBilledCny = billedTotalCny;
  let overviewPaidCny = paidTotalCny;
  for (const row of unpaidCustomBillRows) {
    const amt = row.amount == null ? null : Number(row.amount);
    if (amt != null && amt > 0) overviewBilledCny += amt;
  }
  for (const row of latestPaidCustomByKey.values()) {
    const amt = row.amount == null ? null : Number(row.amount);
    if (amt != null && amt > 0) {
      overviewBilledCny += amt;
      overviewPaidCny += amt;
    }
  }
  const overviewHasUnsettled = hasAnyUnsettled || unpaidCustomBillRows.length > 0;
  const overviewPaidPct = computeCompletionPct(overviewPaidCny, overviewBilledCny, overviewHasUnsettled);

  // 3. 多月深度趋势（仅统计信用卡账单；标记最早有数据月份之前的空月 hasData=false，金额为 null 或 0 元已结清不计入）
  const currencies = Array.from(
    new Set(['CNY', ...visibleBills.map((b) => b.currency)]),
  ).sort((a, b) => (a === 'CNY' ? -1 : b === 'CNY' ? 1 : a.localeCompare(b)));

  const trendsByCurrency: Record<
    string,
    Array<{
      period: string;
      total: number;
      hasData: boolean;
      count: number;
      yoyPct: number | null;
    }>
  > = {};

  for (const cur of currencies) {
    const cardPeriodMap = new Map<string, { amt: number; count: number }>();
    let earliestPeriod: string | null = null;
    for (const b of visibleBills) {
      if (b.currency !== cur) continue;
      const amt = b.amount == null ? null : Number(b.amount);
      if (amt == null) continue;
      if (amt === 0 && b.paidStatus === 'paid') continue;
      const entry = cardPeriodMap.get(b.period) ?? { amt: 0, count: 0 };
      entry.amt += amt;
      entry.count++;
      cardPeriodMap.set(b.period, entry);
      if (!earliestPeriod || b.period < earliestPeriod) earliestPeriod = b.period;
    }

    const list: Array<{
      period: string;
      total: number;
      hasData: boolean;
      count: number;
      yoyPct: number | null;
    }> = [];
    for (let i = 11; i >= 0; i--) {
      const p = periodShift(currentPeriod, -i);
      const prevYearP = periodShift(p, -12);
      const cNow = cardPeriodMap.get(p) ?? { amt: 0, count: 0 };
      const totalNow = round2(cNow.amt);
      const monthCount = cNow.count;

      const hasData = earliestPeriod != null && p >= earliestPeriod && monthCount > 0;
      const cPrevYear = cardPeriodMap.get(prevYearP);
      const prevYearTotal = cPrevYear?.amt ?? 0;
      const yoyPct =
        hasData && prevYearTotal > 0 ? Math.round(((totalNow - prevYearTotal) / prevYearTotal) * 1000) / 10 : null;

      list.push({
        period: p,
        total: totalNow,
        hasData,
        count: monthCount,
        yoyPct,
      });
    }
    trendsByCurrency[cur] = list;
  }

  // 4. 交易明细（全量未出账实时汇总 + 最近流水 + 同币种大额排行 + 每卡未出账映射）
  const unbilledByCardId = new Map<number, number>();
  const unbilledCardlessByBank = new Map<string, number>();
  let unbilledNetCny = 0;
  let unbilledCnyCount = 0;
  let unbilledSpendCount = 0;
  let unbilledRefundCount = 0;
  const unbilledTotalCount = unbilledTxRows.length;

  let topSpendTxRows = topCnySpendTxRows ?? [];
  const hasAnyCnyPositiveInInitial =
    topSpendTxRows.length > 0 || unbilledTxRows.some((r) => r.currency === 'CNY' && Number(r.amount) > 0);
  const primaryForeignCurrency = currencies.find((c) => c !== 'CNY');
  if (
    !hasAnyCnyPositiveInInitial &&
    primaryForeignCurrency &&
    (visibleBills.some((b) => b.currency === primaryForeignCurrency && Number(b.amount ?? 0) > 0) ||
      unbilledTxRows.some((r) => r.currency === primaryForeignCurrency && Number(r.amount) > 0))
  ) {
    const fxRows = await prisma.billTransaction.findMany({
      where: {
        AND: [
          nonHiddenTxWhere,
          { currency: primaryForeignCurrency, amount: { gt: 0 } },
          billedScopeOr,
        ],
      },
      include: txInclude,
      orderBy: [{ amount: 'desc' }, { id: 'desc' }],
      take: 80,
    });
    topSpendTxRows = fxRows ?? [];
  }

  const billedById = new Map<number, (typeof unbilledTxRows)[number]>();
  for (const r of [...billedCardTxRows, ...(billedSharedTxRows ?? []), ...topSpendTxRows]) {
    if (!billedById.has(r.id)) billedById.set(r.id, r);
  }
  const billedTxRows = [...billedById.values()];

  const mapTxRow = (row: (typeof unbilledTxRows)[number], unbilled: boolean): DashboardTransactionItem => {
    const amount = Number(row.amount);
    const nonPlaceholder = (...vals: Array<string | null | undefined>) =>
      vals.find((v) => v && v !== '----' && v !== '0000') ?? vals.find((v) => Boolean(v)) ?? null;
    const tail = nonPlaceholder(
      row.cardLast4,
      row.card?.displayLast4,
      row.card?.cardLast4,
      row.bill?.card.displayLast4,
      row.bill?.card.cardLast4,
    );
    // 已出账明细优先归属账单周期（双币合并账单按同币种匹配），未出账明细按上海时区提取月份
    const naturalMonth = row.transactionDate
      ? ymd(shanghaiMidnight(row.transactionDate)).slice(0, 7)
      : currentPeriod;
    const matchedSharedBill =
      row.statementMailLog?.bills.find((b) => b.currency === row.currency) ?? row.statementMailLog?.bills[0];
    const txPeriod = unbilled
      ? naturalMonth
      : row.bill?.period ?? matchedSharedBill?.period ?? naturalMonth;

    if (unbilled) {
      if (row.currency === 'CNY') {
        unbilledNetCny += amount;
        unbilledCnyCount++;
        if (row.cardId != null) {
          // 附属卡无独立账期，未出账金额归集到其关联主卡，确保下次出账模块与顶部未出账净额口径一致
          const txCard = cardById.get(row.cardId);
          const ownerCardId =
            txCard?.businessPrimaryId != null && cardById.has(txCard.businessPrimaryId)
              ? txCard.businessPrimaryId
              : row.cardId;
          unbilledByCardId.set(ownerCardId, (unbilledByCardId.get(ownerCardId) ?? 0) + amount);
        } else if (row.bankName) {
          unbilledCardlessByBank.set(row.bankName, (unbilledCardlessByBank.get(row.bankName) ?? 0) + amount);
        }
      }
      if (amount > 0) unbilledSpendCount++;
      else if (amount < 0) unbilledRefundCount++;
    }

    return {
      id: row.id,
      billId: row.billId ?? matchedSharedBill?.id ?? null,
      cardId: row.cardId,
      bankName: row.bankName,
      cardLast4: tail,
      date: row.dateText,
      transactionDate: row.transactionDate?.toISOString() ?? null,
      period: txPeriod,
      description: row.description,
      amount: round2(amount),
      currency: row.currency,
      originalAmount: row.originalAmount == null ? null : Number(row.originalAmount),
      originalCurrency: row.originalCurrency,
      unbilled,
      annualFee: isAnnualFeeTx(row.description, amount),
    };
  };

  const sortKeyByTxId = new Map<number, string>();
  for (const r of unbilledTxRows) {
    sortKeyByTxId.set(r.id, r.transactionDate?.toISOString() ?? now.toISOString());
  }
  for (const r of billedTxRows) {
    const matchedSharedBill =
      r.statementMailLog?.bills.find((b) => b.currency === r.currency) ?? r.statementMailLog?.bills[0];
    sortKeyByTxId.set(
      r.id,
      r.transactionDate?.toISOString()
        ?? r.bill?.statementDate?.toISOString()
        ?? matchedSharedBill?.statementDate?.toISOString()
        ?? '',
    );
  }

  const mappedUnbilled = unbilledTxRows.map((r) => mapTxRow(r, true));
  const mappedBilled = billedTxRows.map((r) => mapTxRow(r, false));
  const combinedTxs = [...mappedUnbilled, ...mappedBilled].sort((a, b) => {
    const ta = sortKeyByTxId.get(a.id) ?? a.transactionDate ?? '';
    const tb = sortKeyByTxId.get(b.id) ?? b.transactionDate ?? '';
    return tb.localeCompare(ta) || b.id - a.id;
  });

  // 返回充裕的候选条目，确保前端开启「仅看大额」过滤后再按 limit 截取不至于被提前截空
  const unbilledItems = mappedUnbilled.slice(0, 40);
  const recentItems = combinedTxs.slice(0, 40);
  const hasCnySpend = combinedTxs.some((t) => t.currency === 'CNY' && t.amount > 0);
  const topPrimaryCurrency = hasCnySpend ? 'CNY' : combinedTxs.find((t) => t.amount > 0)?.currency ?? 'CNY';
  const topItems = combinedTxs
    .filter((t) => t.currency === topPrimaryCurrency && t.amount > 0)
    .sort((a, b) => b.amount - a.amount || b.id - a.id)
    .slice(0, 40);

  // 5. 多维度占比构成（仅统计信用卡账单：unpaid / cycle / 3m / 6m / ytd × bank / card）
  const scopes: BreakdownScope[] = ['unpaid', 'cycle', '3m', '6m', 'ytd'];
  const inHistoricalRange = (period: string, scope: '3m' | '6m' | 'ytd') => {
    if (scope === '3m') return period >= from3m && period <= currentPeriod;
    if (scope === '6m') return period >= from6m && period <= currentPeriod;
    return period >= fromYtd && period <= currentPeriod;
  };

  const breakdowns: Record<BreakdownScope, Record<BreakdownDimension, BreakdownEntry[]>> = {
    unpaid: { bank: [], card: [] },
    cycle: { bank: [], card: [] },
    '3m': { bank: [], card: [] },
    '6m': { bank: [], card: [] },
    ytd: { bank: [], card: [] },
  };

  const resolveCardBreakdownLabel = (
    cardId: number,
    fallbackBank?: string,
    fallbackTail?: string,
    linkedCards?: ReadonlyArray<{ cardId: number }>,
  ) => {
    const candidateId =
      visibleCardIds.has(cardId)
        ? cardId
        : (linkedCards?.map((c) => c.cardId).find((id) => visibleCardIds.has(id)) ?? cardId);
    const owner = cardById.get(candidateId);
    const bankName = owner?.bankName ?? fallbackBank ?? '信用卡';
    const tail =
      (owner && !owner.hidden ? (owner.displayLast4 || owner.cardLast4) : fallbackTail) ||
      owner?.displayLast4 ||
      owner?.cardLast4 ||
      '----';
    return { bankName, cardLabel: `${bankName} (${tail})` };
  };

  for (const scope of scopes) {
    const bankMap = new Map<string, BreakdownEntry>();
    const cardMap = new Map<string, BreakdownEntry>();
    const acc = (m: Map<string, BreakdownEntry>, name: string, amount: number) => {
      if (!amount || amount <= 0) return;
      const cur = m.get(name) ?? { name, amount: 0, count: 0 };
      cur.amount = round2(cur.amount + amount);
      cur.count += 1;
      m.set(name, cur);
    };

    if (scope === 'unpaid') {
      for (const r of unpaidCycleRows) {
        if (r.currency !== 'CNY' || r.remainingAmount == null || r.remainingAmount <= 0) continue;
        const linked = r.id != null ? snapshot.billById?.get(r.id)?.linkedCardIds.map((id) => ({ cardId: id })) : undefined;
        const { bankName, cardLabel } = resolveCardBreakdownLabel(r.cardId, r.bankName, r.cardLast4, linked);
        acc(bankMap, bankName, r.remainingAmount);
        acc(cardMap, cardLabel, r.remainingAmount);
      }
    } else if (scope === 'cycle') {
      for (const r of currentCycleCardRows) {
        if (r.currency !== 'CNY' || r.amount == null || r.amount <= 0) continue;
        const linked = r.id != null ? snapshot.billById?.get(r.id)?.linkedCardIds.map((id) => ({ cardId: id })) : undefined;
        const { bankName, cardLabel } = resolveCardBreakdownLabel(r.cardId, r.bankName, r.cardLast4, linked);
        acc(bankMap, bankName, r.amount);
        acc(cardMap, cardLabel, r.amount);
      }
    } else {
      for (const b of visibleBills) {
        if (b.currency !== 'CNY' || !inHistoricalRange(b.period, scope)) continue;
        const amt = b.amount == null ? 0 : Number(b.amount);
        if (amt <= 0) continue;
        const { bankName, cardLabel } = resolveCardBreakdownLabel(b.cardId, undefined, undefined, b.cards);
        acc(bankMap, bankName, amt);
        acc(cardMap, cardLabel, amt);
      }
    }

    const toSorted = (m: Map<string, BreakdownEntry>) =>
      [...m.values()].sort((a, b) => b.amount - a.amount);

    breakdowns[scope] = {
      bank: toSorted(bankMap),
      card: toSorted(cardMap),
    };
  }

  // 6. 下次出账与今日刷卡免息天数 + 出账前年费日提醒（纳入 email / auto-none / manual 全部有效账单）
  const activeVisibleCards = snapshot.allCards.filter((c) => !c.hidden && c.status === 'active');
  const byCard = buildBillsByCard(visibleBills);
  const mailByBill = new Map(visibleBills.map((b) => [b.id, b.mailLogId]));
  const feeHandledMap = new Map(feeHandledRows.map((r) => [r.key, r.value]));

  const stmtGroupMap = new Map<
    string,
    {
      date: string;
      dueDate: string;
      graceDays: number;
      bank: string;
      cardIds: number[];
      tails: string[];
      unbilledAmount: number;
      feeMonth: boolean;
      receivedCount: number;
      mails: Set<number>;
    }
  >();
  const preAnnualFees: PreAnnualFeeItem[] = [];
  const pendingSuppFeeMarks: Array<{ primaryCardId: number; feeStmtYmd: string }> = [];

  for (const card of activeVisibleCards) {
    const linked = byCard.get(card.id) ?? [];
    const tail = card.displayLast4 || card.cardLast4;
    const reminderCard = {
      ...card,
      remindDaysBefore: (card.remindDaysBefore as number[]) ?? [],
    };
    const fee = annualFeeSchedule(reminderCard, linked, now);
    if (fee) {
      const daysUntil = daysBetween(now, shanghaiMidnight(fee.feeDate));
      if ((now >= fee.prevDue || daysUntil <= 14) && now <= fee.feeStatement) {
        preAnnualFees.push({
          cardId: card.id,
          bankName: card.bankName,
          tail,
          feeDate: ymd(fee.feeDate),
          feeStatement: ymd(fee.feeStatement),
          feePeriod: fee.feePeriod,
          daysUntilFee: daysUntil,
          handled: feeHandledMap.get(`${PRE_FEE_PREFIX}${card.id}`) === fee.feePeriod,
        });
      }
    }

    const thisStmt = dayOfMonthClamped(curYear, curMonth, card.statementDay);
    const nextStmt = thisStmt >= now ? thisStmt : dayOfMonthClamped(nextMonth.year, nextMonth.month, card.statementDay);
    const nextStmtStr = ymd(nextStmt);
    const swipeStmt = thisStmt >= now ? thisStmt : nextStmt;
    const swipeDue = computeRuleDueDate(card, swipeStmt);
    const graceDays = Math.max(1, daysBetween(now, swipeDue));
    const nextDue = computeRuleDueDate(card, nextStmt);

    const candidateDates = [nextStmt];
    const missing = openMissingCycle(card, now);
    if (missing && ymd(missing.statementDate) !== nextStmtStr) {
      candidateDates.push(missing.statementDate);
    }

    for (const stmtDate of candidateDates) {
      const dStr = ymd(stmtDate);
      const isFutureNextStmt = dStr === nextStmtStr;
      const records = linked.filter((b) => b.period === dStr.slice(0, 7));
      // 已过出账日的补收周期仅统计尚未收到账单的卡片，避免已收账卡片混入「待收账单」分组
      if (!isFutureNextStmt && records.length > 0) {
        continue;
      }
      if (card.businessPrimaryId != null && !records.length) {
        if (fee && ymd(fee.feeStatement) === dStr) {
          pendingSuppFeeMarks.push({ primaryCardId: card.businessPrimaryId, feeStmtYmd: dStr });
        }
        continue;
      }
      if (!isFutureNextStmt && !records.length && isSecondaryCoveredByMergedBill(card.id, dStr.slice(0, 7), visibleBills)) {
        continue;
      }
      const dueStr = isFutureNextStmt ? ymd(nextDue) : ymd(computeRuleDueDate(card, stmtDate));
      // 按 出账日 + 还款日 + 银行 归组，杜绝同日不同还款规则卡片混淆还款日与免息天数
      const key = `${dStr}|${dueStr}|${card.bankName}`;
      const rowGrace = isFutureNextStmt ? graceDays : 0;
      const g = stmtGroupMap.get(key) ?? {
        date: dStr,
        dueDate: dueStr,
        graceDays: rowGrace,
        bank: card.bankName,
        cardIds: [],
        tails: [],
        unbilledAmount: 0,
        feeMonth: false,
        receivedCount: 0,
        mails: new Set<number>(),
      };
      g.cardIds.push(card.id);
      if (!g.tails.includes(tail)) g.tails.push(tail);
      // 仅在未来待出账周期累加未出账流水，避免已过出账日的待收账单行重复计入同一笔未出账金额
      if (isFutureNextStmt) {
        g.unbilledAmount = round2(g.unbilledAmount + (unbilledByCardId.get(card.id) ?? 0));
        g.graceDays = Math.max(g.graceDays, graceDays);
      }
      if (fee && ymd(fee.feeStatement) === dStr) g.feeMonth = true;
      if (records.length > 0) g.receivedCount++;
      for (const rec of records) {
        const ml = rec.id == null ? null : mailByBill.get(rec.id);
        if (ml != null) g.mails.add(ml);
      }
      stmtGroupMap.set(key, g);
    }
  }

  for (const mark of pendingSuppFeeMarks) {
    for (const g of stmtGroupMap.values()) {
      if (g.date === mark.feeStmtYmd && g.cardIds.includes(mark.primaryCardId)) {
        g.feeMonth = true;
      }
    }
  }
  for (const [bankName, cardlessAmt] of unbilledCardlessByBank.entries()) {
    const futureGroups = [...stmtGroupMap.values()].filter((g) => g.bank === bankName && g.date >= nowStr);
    if (futureGroups.length === 1) {
      futureGroups[0]!.unbilledAmount = round2(futureGroups[0]!.unbilledAmount + cardlessAmt);
    }
  }

  preAnnualFees.sort((a, b) => a.feeDate.localeCompare(b.feeDate) || a.cardId - b.cardId);

  const statementsExtended: DashboardStatementItem[] = [...stmtGroupMap.entries()]
    .filter(([, g]) => g.date >= nowStr || g.receivedCount < g.cardIds.length)
    .sort((a, b) => a[1].date.localeCompare(b[1].date) || a[1].bank.localeCompare(b[1].bank, 'zh-CN'))
    .map(([key, g]) => ({
      key,
      date: g.date,
      dueDate: g.dueDate,
      graceDays: g.graceDays,
      bank: g.bank,
      cardIds: g.cardIds,
      tails: g.tails,
      unbilledAmount: g.unbilledAmount,
      feeMonth: g.feeMonth,
      received: g.receivedCount === g.cardIds.length && g.cardIds.length > 0,
      mailCount: g.mails.size,
    }));

  // 7. 卡片结构、邮箱同步与提醒健康度
  const nonHiddenCards = snapshot.allCards.filter((c) => !c.hidden);
  const cardGroups = groupCardsByCycle(activeVisibleCards).size;
  const lastSyncAt = emailAccounts.reduce<Date | null>(
    (latest, a) => (!a.lastSyncAt ? latest : !latest || a.lastSyncAt > latest ? a.lastSyncAt : latest),
    null,
  )?.toISOString() ?? null;

  let monthBillsParsed = 0;
  let monthDailyTxParsed = 0;
  let mailErrorCount = 0;
  for (const log of monthMailLogs) {
    if (log.status === 'error') mailErrorCount++;
    if (log.mailDate >= monthStart && log.mailDate < nextMonthStart) {
      if (log.bills.length > 0) monthBillsParsed += 1;
      monthDailyTxParsed += log.dailyTransactions.length;
    }
  }

  const enabledCustomRules = customRules.filter((r) => r.enabled);

  return {
    date: nowStr,
    cycleProgress: {
      overdueBasis: overdueBasis as OverdueBasis,
      billedTotalCny: round2(billedTotalCny),
      paidTotalCny: round2(paidTotalCny),
      unpaidTotalCny: round2(unpaidTotalCny),
      paidPct,
      minRemainCny: round2(minRemainCny),
      knownMinCardCount,
      unknownMinCardCount,
      foreignUnmetMinCount,
      monthPaidCny: round2(monthPaidCny),
      ytdCny: round2(ytdCny),
      settledCount,
      partialCount,
      unpaidCount,
      zeroBillCardCount,
    },
    overviewProgress: {
      billedTotalCny: round2(overviewBilledCny),
      paidTotalCny: round2(overviewPaidCny),
      paidPct: overviewPaidPct,
    },
    allOpenReminders: openGeneralReminders,
    trends: {
      currencies,
      byCurrency: trendsByCurrency,
    },
    breakdowns,
    transactions: {
      unbilledNetCny: round2(unbilledNetCny),
      unbilledCnyCount,
      unbilledSpendCount,
      unbilledRefundCount,
      unbilledTotalCount,
      unbilledItems,
      recentItems,
      topItems,
    },
    statementsExtended,
    preAnnualFees,
    systemHealth: {
      cards: {
        total: nonHiddenCards.length,
        active: activeVisibleCards.length,
        frozen: nonHiddenCards.filter((c) => c.status === 'frozen').length,
        closed: nonHiddenCards.filter((c) => c.status === 'closed').length,
        groups: cardGroups,
        supplementary: activeVisibleCards.filter((c) => c.businessRole === 'supplementary').length,
        withSecret: nonHiddenCards.filter((c) => c.cardNoFullEnc || c.expDateEnc || c.cvvEnc).length,
      },
      mail: {
        totalAccounts: emailAccounts.length,
        enabledAccounts: emailAccounts.filter((a) => a.enabled).length,
        lastSyncAt,
        monthBills: monthBillsParsed,
        monthDailyTx: monthDailyTxParsed,
        errorCount: mailErrorCount,
      },
      reminders: {
        fixedCount: enabledCustomRules.filter((r) => r.businessType === 'fixed_bill').length,
        dynamicCount: enabledCustomRules.filter((r) => r.businessType === 'dynamic_bill').length,
        generalCount: enabledCustomRules.filter((r) => r.businessType === 'general').length,
        channelsEnabled: channelsCount,
        pushedToday: pushedTodayCount,
      },
    },
  };
}

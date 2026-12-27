import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { ApiError, asyncHandler, MAX_INT32 } from '../lib/errors';
import { requireAuth } from './middleware';
import { isValidYm, monthParts, today } from '../lib/dates';
import { readOverdueBasis, remainingOf } from '../modules/bills/paid';
import { buildLedger, type LedgerBillInput, type LedgerCard } from '../modules/bills/ledger';
import {
  ANNUAL_FEE_NOTICE_CURSOR_KEY,
  CIB_SERVICE_FEE,
  nextAnnualFee,
  parseAnnualFeeNoticeCursor,
  serializeAnnualFeeNoticeCursor,
} from '../modules/bills/annual-fee-notice';
import { buildBillsByCard, collectUpcoming, type CardLike } from '../modules/reminders/reminder.engine';
import { occurrenceToView } from '../modules/reminders/custom-occurrences';

import { dashboardSchedule, dashboardWork } from '../modules/bills/dashboard';
import { dashboardInsights, PRE_FEE_PREFIX } from '../modules/bills/dashboard-insights';

const router = Router();
router.use(requireAuth);
router.get('/work', asyncHandler(async (_req, res) => { res.json(await dashboardWork()); }));
router.get('/schedule', asyncHandler(async (_req, res) => { res.json(await dashboardSchedule()); }));
router.get('/insights', asyncHandler(async (_req, res) => { res.json(await dashboardInsights()); }));

const preAnnualFeeHandleSchema = z.object({
  cardId: z.number().int().positive().max(MAX_INT32),
  feePeriod: z.string().refine(isValidYm, '非法账单期次'),
  handled: z.boolean(),
}).strict();

router.post(
  '/pre-annual-fee/handle',
  asyncHandler(async (req, res) => {
    const input = preAnnualFeeHandleSchema.parse(req.body);
    const card = await prisma.card.findUnique({ where: { id: input.cardId }, select: { id: true, hidden: true } });
    if (!card || card.hidden) throw new ApiError(404, '卡档案不存在');
    const key = `${PRE_FEE_PREFIX}${input.cardId}`;
    if (input.handled) {
      await prisma.appSetting.upsert({
        where: { key },
        create: { key, value: input.feePeriod },
        update: { value: input.feePeriod },
      });
    } else {
      await prisma.appSetting.deleteMany({ where: { key, value: input.feePeriod } });
    }
    res.json({ ok: true });
  }),
);

const acknowledgeAnnualFeeNoticeSchema = z.object({
  billId: z.number().int().positive().max(MAX_INT32),
  chargeKey: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

// 这里只筛候选，兼容银行把“年费”拆行的摘要。用途和逐笔配对仅供首页判断，不改账单入库金额。
const feeTransactions = {
  where: { OR: [
    { AND: [{ description: { contains: '年' } }, { description: { contains: '费' } }] },
    { bankName: CIB_SERVICE_FEE.bankName, description: { contains: CIB_SERVICE_FEE.description } },
  ] },
  select: { sequence: true, dateText: true, transactionDate: true, cardId: true, cardLast4: true,
    sourceCardLast4: true, bankName: true, description: true, amount: true, currency: true } as const,
};

router.get(
  '/summary',
  asyncHandler(async (_req, res) => {
    const now = today();
    const { year, month } = monthParts(now);
    const period = `${year}-${String(month).padStart(2, '0')}`;

    const [cards, billRows, customs, emailAccounts, customOccurrenceRows, annualFeeCursorRow] = await Promise.all([
      prisma.card.findMany(),
      prisma.bill.findMany({
        include: {
          cards: { select: { cardId: true } },
          transactions: feeTransactions,
        },
      }),
      prisma.customReminder.findMany(),
      prisma.emailAccount.findMany(),
      prisma.customReminderOccurrence.findMany({ where: { suspended: false } }),
      prisma.appSetting.findUnique({ where: { key: ANNUAL_FEE_NOTICE_CURSOR_KEY } }),
    ]);

    const visibleCards = cards.filter((c) => !c.hidden);
    const visibleCardIds = new Set(visibleCards.map((c) => c.id));
    const visibleBillRows = billRows.filter(
      (b) => visibleCardIds.has(b.cardId) || b.cards.some((bc) => visibleCardIds.has(bc.cardId)),
    );
    const activeCards = visibleCards.filter((c) => c.status === 'active');

    // 当前待还：buildLedger 未还清全集（含逾期上期真实账单 + 未取得账单占位行）
    // 作用域与今日待办一致：hidden 卡不进 scopeCards；allLedgerCards 传入全量卡片以保留合并账单关联可见副卡
    const toLedgerCard = (c: (typeof cards)[number]): LedgerCard => ({
      id: c.id,
      bankName: c.bankName,
      cardLast4: c.cardLast4,
      currency: c.currency,
      statementDay: c.statementDay,
      dueRule: c.dueRule,
      dueDay: c.dueDay,
      dueOffsetDays: c.dueOffsetDays,
      status: c.status,
      createdAt: c.createdAt,
      businessRole: c.businessRole,
      businessPrimaryId: c.businessPrimaryId,
    });
    const ledgerCards = visibleCards.map(toLedgerCard);
    const allLedgerCards = cards.map(toLedgerCard);
    const ledgerBills: LedgerBillInput[] = visibleBillRows.map((b) => ({
      id: b.id,
      cardId: b.cardId,
      period: b.period,
      statementDate: b.statementDate,
      dueDate: b.dueDate,
      amount: b.amount != null ? Number(b.amount) : null,
      minAmount: b.minAmount != null ? Number(b.minAmount) : null,
      currency: b.currency,
      paidStatus: b.paidStatus,
      paidAt: b.paidAt,
      paidAmount: b.paidAmount != null ? Number(b.paidAmount) : null,
      hasDetails: b.hasDetails,
      annualFeeAmount: b.annualFeeAmount != null ? Number(b.annualFeeAmount) : null,
      source: b.source,
      linkedCardIds: [b.cardId, ...b.cards.map((bc) => bc.cardId)].filter(
        (id, idx, arr) => arr.indexOf(id) === idx,
      ),
    }));
    const overdueBasis = await readOverdueBasis(prisma);
    const unpaidLedger = buildLedger(ledgerCards, allLedgerCards, ledgerBills, now, overdueBasis)
      .filter((row) => row.paidStatus !== 'paid' && !(row.amount != null && row.amount <= 0));
    const unpaidCustomBills = customOccurrenceRows.filter((row) =>
      (row.businessType === 'fixed_bill' || row.businessType === 'dynamic_bill')
      && row.availableDate <= now && row.status !== 'paid',
    );
    const byCurrency = new Map<string, { unpaidCount: number; unpaidTotal: number; annualFeeTotal: number }>();
    let unknownAmountCount = 0;
    let annualFeeCount = 0;
    for (const row of unpaidLedger) {
      const entry = byCurrency.get(row.currency) ?? { unpaidCount: 0, unpaidTotal: 0, annualFeeTotal: 0 };
      entry.unpaidCount++;
      entry.unpaidTotal += remainingOf({
        amount: row.amount,
        paidStatus: row.paidStatus ?? 'unpaid',
        paidAmount: row.paidAmount,
      });
      if (row.amount == null) unknownAmountCount++;
      if (row.annualFeeAmount != null && row.annualFeeAmount > 0) {
        entry.annualFeeTotal += row.annualFeeAmount;
        annualFeeCount++;
      }
      byCurrency.set(row.currency, entry);
    }
    for (const row of unpaidCustomBills) {
      const entry = byCurrency.get('CNY') ?? { unpaidCount: 0, unpaidTotal: 0, annualFeeTotal: 0 };
      entry.unpaidCount++;
      if (row.amount == null) {
        unknownAmountCount++;
      } else {
        entry.unpaidTotal += remainingOf({
          amount: Number(row.amount),
          paidStatus: 'unpaid',
          paidAmount: null,
        });
      }
      byCurrency.set('CNY', entry);
    }
    const totalsByCurrency = [...byCurrency.entries()]
      .map(([currency, entry]) => ({
        currency,
        unpaidCount: entry.unpaidCount,
        unpaidTotal: Math.round(entry.unpaidTotal * 100) / 100,
        annualFeeTotal: Math.round(entry.annualFeeTotal * 100) / 100,
      }))
      .sort((a, b) => (a.currency === 'CNY' ? -1 : b.currency === 'CNY' ? 1 : a.currency.localeCompare(b.currency)));
    const cny = totalsByCurrency.find((entry) => entry.currency === 'CNY');
    const annualFeeNotice = nextAnnualFee(
      visibleBillRows,
      cards,
      parseAnnualFeeNoticeCursor(annualFeeCursorRow?.value),
    )?.notice ?? null;

    // 即将到期视图（14 天，合并账单按关联分桶，排除已隐藏占位卡）
    const billsByCard = buildBillsByCard(visibleBillRows);
    const enabledRules = new Set(customs.filter(rule => rule.enabled).map(rule => rule.id));
    const upcoming = collectUpcoming(
      visibleCards.map((c) => ({ ...c, remindDaysBefore: (c.remindDaysBefore as number[]) ?? [3, 1, 0] }) as CardLike),
      billsByCard,
      customOccurrenceRows.filter(row => row.reminderId != null && enabledRules.has(row.reminderId)).map(occurrenceToView),
      now,
      14,
    );

    res.json({
      date: now.toISOString(),
      cards: {
        total: visibleCards.length,
        active: activeCards.length,
        withSecret: visibleCards.filter((c) => c.cardNoFullEnc || c.expDateEnc || c.cvvEnc).length,
      },
      currentPeriod: {
        period,
        bills: unpaidLedger.length + unpaidCustomBills.length,
        unpaidCount: unpaidLedger.length + unpaidCustomBills.length,
        unpaidTotal: cny?.unpaidTotal ?? 0,
        totalsByCurrency,
        unknownAmountCount,
        annualFeeCount,
        annualFeeTotal: cny?.annualFeeTotal ?? 0,
        currency: 'CNY',
      },
      annualFeeNotice,
      upcoming14d: {
        dueCount: upcoming.filter((i) =>
          (i.type === 'due' && !i.paid)
          || (i.type === 'custom' && (i.customBusinessType === 'fixed_bill' || i.customBusinessType === 'dynamic_bill')),
        ).length,
        statementCount: upcoming.filter((i) => i.type === 'statement').length,
        feeCount: upcoming.filter((i) => i.type === 'fee').length,
        customCount: upcoming.filter((i) => i.type === 'custom').length,
      },
      email: {
        total: emailAccounts.length,
        enabled: emailAccounts.filter((a) => a.enabled).length,
        lastSyncAt: emailAccounts.reduce<Date | null>(
          (latest, a) => (!a.lastSyncAt ? latest : !latest || a.lastSyncAt > latest ? a.lastSyncAt : latest),
          null,
        )?.toISOString() ?? null,
      },
      customs: { total: customs.length, enabled: customs.filter((c) => c.enabled).length },
    });
  }),
);

router.post(
  '/annual-fee-notice/acknowledge',
  asyncHandler(async (req, res) => {
    const input = acknowledgeAnnualFeeNoticeSchema.parse(req.body);
    const key = ANNUAL_FEE_NOTICE_CURSOR_KEY;
    const stored = await prisma.appSetting.findUnique({ where: { key } });
    const cursor = parseAnnualFeeNoticeCursor(stored?.value);
    const [cards, bills] = await Promise.all([
      prisma.card.findMany(),
      prisma.bill.findMany({
        where: {
          OR: [{ card: { hidden: false } }, { cards: { some: { card: { hidden: false } } } }],
          annualFeeAmount: { gt: 0 },
          paidStatus: { notIn: ['partial', 'paid'] },
          ...(cursor && { createdAt: { gte: cursor.createdAt } }),
        },
        select: {
          id: true,
          cardId: true,
          period: true,
          createdAt: true,
          annualFeeAmount: true,
          paidStatus: true,
          currency: true,
          cards: { select: { cardId: true } },
          transactions: feeTransactions,
        },
      }),
    ]);
    // 客户端只能确认屏幕上这一笔。另一个标签页已确认，或账单已更新时，刷新即可。
    const next = nextAnnualFee(bills, cards, cursor);
    if (!next || next.notice.billId !== input.billId || next.notice.chargeKey !== input.chargeKey) {
      res.json({ ok: true, updated: false });
      return;
    }
    const value = serializeAnnualFeeNoticeCursor(next.after);
    const result = stored
      ? await prisma.appSetting.updateMany({ where: { key, value: stored.value }, data: { value } })
      : await prisma.appSetting.createMany({ data: [{ key, value }], skipDuplicates: true });
    res.json({ ok: true, updated: result.count === 1 });
  }),
);

export default router;

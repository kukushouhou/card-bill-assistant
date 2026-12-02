import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import type { CustomReminderOccurrence, Prisma } from '../generated/prisma/client';
import { ApiError, asyncHandler, parsePositiveInt } from '../lib/errors';
import { requireAuth } from './middleware';
import { addDays, fromYmd, isValidYmd, today, ymd } from '../lib/dates';
import { buildBillsByCard, collectTodayEvents, collectUpcoming, type CardLike } from '../modules/reminders/reminder.engine';
import { collectTodoItems } from '../modules/reminders/todos';
import { readOverdueBasis } from '../modules/bills/paid';
import type { LedgerBillInput, LedgerCard } from '../modules/bills/ledger';
import {
  customOccurrenceDaysOverdue,
  occurrenceToView,
} from '../modules/reminders/custom-occurrences';
import {
  OCCURRENCE_PREVIEW_DAYS,
  prepareReminderOccurrences,
  trackRuleSave,
  withReminderLock,
} from '../modules/reminders/occurrence-generation';
import { customTargetDatesBetween, nextCustomTargetDates, scheduleFromInput } from '../modules/reminders/custom-schedule';

const router = Router();
router.use(requireAuth);

const ymdSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式应为 YYYY-MM-DD')
  .refine(isValidYmd, '非法日历日期');
const customBaseSchema = z
  .object({
    name: z.string().trim().min(1, '名称不能为空').max(64),
    businessType: z.enum(['general', 'fixed_bill', 'dynamic_bill']),
    type: z.enum(['once', 'daily', 'weekly', 'monthly', 'yearly']),
    interval: z.number().int().min(1, '周期必须大于 0').max(999).default(1),
    dayOfWeek: z.number().int().min(1).max(7).nullable().optional(),
    dayOfMonth: z.number().int().min(1).max(31).nullable().optional(),
    monthOfYear: z.number().int().min(1).max(12).nullable().optional(),
    specificDate: ymdSchema.nullable().optional(),
    daysBefore: z.array(z.number().int().min(0).max(60)).max(20).default([3, 0]),
    fixedAmount: z.number().positive('固定金额必须大于 0').max(99_999_999).nullable().optional(),
    note: z.string().trim().max(255).nullable().optional(),
    enabled: z.boolean().default(true),
    disableMode: z.enum(['keep_open', 'suspend_open']).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.type === 'once' && !value.specificDate) {
      ctx.addIssue({ code: 'custom', path: ['specificDate'], message: '请选择日期' });
    }
    if (value.type === 'weekly' && !value.dayOfWeek) {
      ctx.addIssue({ code: 'custom', path: ['dayOfWeek'], message: '请选择星期' });
    }
    if (value.type === 'monthly' && !value.dayOfMonth) {
      ctx.addIssue({ code: 'custom', path: ['dayOfMonth'], message: '请选择每月日期' });
    }
    if (value.type === 'yearly' && (!value.monthOfYear || !value.dayOfMonth)) {
      ctx.addIssue({ code: 'custom', path: ['monthOfYear'], message: '请选择月日' });
    } else if (
      value.type === 'yearly' &&
      value.monthOfYear &&
      value.dayOfMonth &&
      !isValidYmd(`2024-${String(value.monthOfYear).padStart(2, '0')}-${String(value.dayOfMonth).padStart(2, '0')}`)
    ) {
      ctx.addIssue({ code: 'custom', path: ['dayOfMonth'], message: '所选月份不存在该日期' });
    }
    if (value.businessType === 'fixed_bill' && value.fixedAmount == null) {
      ctx.addIssue({ code: 'custom', path: ['fixedAmount'], message: '请输入固定金额' });
    }
  });

const customCreateSchema = customBaseSchema.superRefine((value, ctx) => {
  if (
    value.type === 'once' &&
    value.specificDate &&
    isValidYmd(value.specificDate) &&
    fromYmd(value.specificDate) < today()
  ) {
    ctx.addIssue({ code: 'custom', path: ['specificDate'], message: '日期不能早于今天' });
  }
});

type CustomInput = z.infer<typeof customBaseSchema>;

const customPreviewSchema = z
  .object({
    type: z.enum(['once', 'daily', 'weekly', 'monthly', 'yearly']),
    interval: z.number().int().min(1).max(999).default(1),
    dayOfWeek: z.number().int().min(1).max(7).nullable().optional(),
    dayOfMonth: z.number().int().min(1).max(31).nullable().optional(),
    monthOfYear: z.number().int().min(1).max(12).nullable().optional(),
    specificDate: ymdSchema.nullable().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.type === 'once' && !value.specificDate) {
      ctx.addIssue({ code: 'custom', path: ['specificDate'], message: '请选择日期' });
    } else if (
      value.type === 'once' &&
      value.specificDate &&
      isValidYmd(value.specificDate) &&
      fromYmd(value.specificDate) < today()
    ) {
      ctx.addIssue({ code: 'custom', path: ['specificDate'], message: '日期不能早于今天' });
    }
    if (value.type === 'weekly' && !value.dayOfWeek) {
      ctx.addIssue({ code: 'custom', path: ['dayOfWeek'], message: '请选择星期' });
    }
    if (value.type === 'monthly' && !value.dayOfMonth) {
      ctx.addIssue({ code: 'custom', path: ['dayOfMonth'], message: '请选择每月日期' });
    }
    if (value.type === 'yearly' && (!value.monthOfYear || !value.dayOfMonth)) {
      ctx.addIssue({ code: 'custom', path: ['monthOfYear'], message: '请选择月日' });
    } else if (
      value.type === 'yearly' &&
      value.monthOfYear &&
      value.dayOfMonth &&
      !isValidYmd(`2024-${String(value.monthOfYear).padStart(2, '0')}-${String(value.dayOfMonth).padStart(2, '0')}`)
    ) {
      ctx.addIssue({ code: 'custom', path: ['dayOfMonth'], message: '所选月份不存在该日期' });
    }
  });

function cleanDaysBefore(values: number[]): number[] {
  return [...new Set(values)].sort((a, b) => b - a);
}

function scheduleFieldsChanged(existing: {
  type: string;
  interval: number;
  dayOfWeek: number | null;
  dayOfMonth: number | null;
  monthOfYear: number | null;
  specificDate: Date | null;
}, input: CustomInput): boolean {
  return existing.type !== input.type
    || existing.interval !== input.interval
    || existing.dayOfWeek !== (input.type === 'weekly' ? input.dayOfWeek ?? null : null)
    || existing.dayOfMonth !== (input.type === 'monthly' || input.type === 'yearly' ? input.dayOfMonth ?? null : null)
    || existing.monthOfYear !== (input.type === 'yearly' ? input.monthOfYear ?? null : null)
    || (existing.specificDate ? ymd(existing.specificDate) : null) !== (input.type === 'once' ? input.specificDate ?? null : null);
}

function customData(input: CustomInput, anchorDate?: Date) {
  return {
    name: input.name,
    businessType: input.businessType,
    type: input.type,
    interval: input.type === 'once' ? 1 : input.interval,
    ...(anchorDate ? { anchorDate } : {}),
    dayOfWeek: input.type === 'weekly' ? input.dayOfWeek ?? null : null,
    dayOfMonth: input.type === 'monthly' || input.type === 'yearly' ? input.dayOfMonth ?? null : null,
    monthOfYear: input.type === 'yearly' ? input.monthOfYear ?? null : null,
    specificDate: input.type === 'once' && input.specificDate ? fromYmd(input.specificDate) : null,
    daysBefore: cleanDaysBefore(input.daysBefore),
    fixedAmount: input.businessType === 'fixed_bill' ? input.fixedAmount : null,
    note: input.note || null,
    enabled: input.enabled,
  };
}

function customView(reminder: {
  id: number;
  name: string;
  businessType: string;
  type: string;
  interval: number;
  anchorDate: Date;
  dayOfWeek: number | null;
  dayOfMonth: number | null;
  monthOfYear: number | null;
  specificDate: Date | null;
  daysBefore: unknown;
  fixedAmount: unknown;
  note: string | null;
  enabled: boolean;
}) {
  const nextDates = nextCustomTargetDates(reminder, today(), 3).map(ymd);
  return {
    id: reminder.id,
    name: reminder.name,
    businessType: reminder.businessType,
    type: reminder.type,
    interval: reminder.interval,
    dayOfWeek: reminder.dayOfWeek,
    dayOfMonth: reminder.dayOfMonth,
    monthOfYear: reminder.monthOfYear,
    specificDate: reminder.specificDate ? ymd(reminder.specificDate) : null,
    daysBefore: (reminder.daysBefore as number[]) ?? [],
    fixedAmount: reminder.fixedAmount == null ? null : Number(reminder.fixedAmount),
    note: reminder.note,
    enabled: reminder.enabled,
    nextDates,
  };
}

router.post('/custom/preview', asyncHandler(async (req, res) => {
  const input = customPreviewSchema.parse(req.body);
  const dates = nextCustomTargetDates(scheduleFromInput({ ...input, anchorDate: today() }), today(), 3).map(ymd);
  res.json({ dates });
}));

router.get('/custom', asyncHandler(async (_req, res) => {
  const list = await prisma.customReminder.findMany({ orderBy: { id: 'desc' } });
  res.json(list.map(customView));
}));

router.post('/custom', asyncHandler(async (req, res) => {
  const input = customCreateSchema.parse(req.body);
  const now = today();
  const created = await trackRuleSave(prisma.$transaction(async tx => {
    const reminder = await tx.customReminder.create({
      data: { ...customData(input, now), disabledAt: input.enabled ? null : now, hideOpenWhenDisabled: !input.enabled },
    });
    if (reminder.enabled) await prepareReminderOccurrences(tx, reminder, now);
    return reminder;
  }));
  res.status(201).json({ id: created.id });
}));

router.put('/custom/:id', asyncHandler(async (req, res) => {
  const id = parsePositiveInt(req.params.id, '提醒 ID');
  const input = customBaseSchema.parse(req.body);
  await trackRuleSave(withReminderLock(id, async tx => {
    const existing = await tx.customReminder.findUnique({ where: { id } });
    if (!existing) throw new ApiError(404, '提醒不存在');
    const now = today();
    const existingSpecificYmd = existing.specificDate ? ymd(existing.specificDate) : null;
    if (
      input.type === 'once' &&
      input.specificDate &&
      fromYmd(input.specificDate) < now &&
      !(existing.type === 'once' && existingSpecificYmd === input.specificDate)
    ) {
      throw new ApiError(400, '日期不能早于今天');
    }
    if (existing.enabled && !input.enabled && !input.disableMode) {
      throw new ApiError(400, '停用时请选择如何处理当前未处理项');
    }

    const scheduleChanged = scheduleFieldsChanged(existing, input);
    const daysChanged = JSON.stringify(cleanDaysBefore((existing.daysBefore as number[]) ?? []))
      !== JSON.stringify(cleanDaysBefore(input.daysBefore));
    const billRuleChanged = existing.businessType !== input.businessType
      || Number(existing.fixedAmount ?? 0) !== Number(input.businessType === 'fixed_bill' ? input.fixedAmount ?? 0 : 0);
    const enabling = !existing.enabled && input.enabled;
    const disabling = existing.enabled && !input.enabled;
    // 周期定义字段变化时重置为今日；停用重开但未改周期时，推进到原周期相位下首个不早于今日的目标日（若无则取今日），既保留多跨度相位，又持久化重开水位防止次日零点回补停用空窗期
    const nextAnchor = scheduleChanged
      ? now
      : enabling
        ? (nextCustomTargetDates(existing, now, 1)[0] ?? now)
        : undefined;
    const saved = await tx.customReminder.update({
      where: { id },
      data: {
        ...customData(input, nextAnchor),
        disabledAt: input.enabled ? null : disabling ? now : existing.disabledAt ?? now,
        hideOpenWhenDisabled: input.enabled
          ? false
          : disabling
            ? input.disableMode === 'suspend_open'
            : existing.hideOpenWhenDisabled,
      },
    });

    if (!input.enabled && !disabling) {
      // 原本已处于停用态且继续保持停用：仅同步留存未处理项的名称/备注/挂起标记，绝不新造期次或误删留存项
      await tx.customReminderOccurrence.updateMany({
        where: { reminderId: id, status: 'open' },
        data: { name: input.name, note: input.note || null, suspended: saved.hideOpenWhenDisabled },
      });
    } else if (disabling) {
      await prepareReminderOccurrences(
        tx,
        {
          ...existing,
          name: saved.name,
          note: saved.note,
          enabled: false,
          disabledAt: saved.disabledAt,
          hideOpenWhenDisabled: saved.hideOpenWhenDisabled,
        },
        now,
        true,
      );
    } else if (enabling && !scheduleChanged && !daysChanged && !billRuleChanged) {
      const openRows = (await tx.customReminderOccurrence.findMany?.({
        where: { reminderId: id, status: 'open' },
      })) ?? [];
      const todayKey = ymd(now);
      const rowsToCheck = saved.type === 'once'
        ? openRows
        : openRows.filter((row) => ymd(row.targetDate) >= todayKey);
      let hasStaleOpen = false;
      if (rowsToCheck.length > 0) {
        const expectedDays = cleanDaysBefore((saved.daysBefore as number[]) ?? []);
        const lead = Math.max(0, ...expectedDays);
        const validTargets = saved.type === 'once'
          ? new Set(saved.specificDate ? [ymd(saved.specificDate)] : [])
          : new Set(
              customTargetDatesBetween(saved, now, addDays(now, Math.max(lead, OCCURRENCE_PREVIEW_DAYS))).map(ymd),
            );
        hasStaleOpen = rowsToCheck.some(
          (row) =>
            !validTargets.has(ymd(row.targetDate))
            || row.businessType !== saved.businessType
            || (saved.businessType === 'fixed_bill' && Number(row.amount ?? Number.NaN) !== Number(saved.fixedAmount ?? Number.NaN))
            || JSON.stringify(cleanDaysBefore((row.daysBefore as number[]) ?? [])) !== JSON.stringify(expectedDays),
        );
      }
      if (hasStaleOpen) {
        const preserveBeforeAnchor = !(saved.type === 'once');
        await prepareReminderOccurrences(tx, saved, now, true, preserveBeforeAnchor, now);
      } else {
        // 恢复停用前留存的期次；保持原周期相位且仅生成今日及以后的期次，不回补停用空窗期
        await tx.customReminderOccurrence.updateMany({
          where: { reminderId: id, status: 'open' },
          data: { suspended: false, name: input.name, note: input.note || null },
        });
        await prepareReminderOccurrences(tx, saved, now, false, true, now);
      }
    } else {
      const preserveBeforeAnchor = !(existing.type === 'once' && input.type === 'once' && (scheduleChanged || !enabling));
      await prepareReminderOccurrences(tx, saved, now, true, preserveBeforeAnchor, enabling ? now : undefined);
    }
  }));
  res.json({ ok: true });
}));

router.delete('/custom/:id', asyncHandler(async (req, res) => {
  const id = parsePositiveInt(req.params.id, '提醒 ID');
  await withReminderLock(id, async tx => {
    const existing = await tx.customReminder.findUnique({ where: { id } });
    if (!existing) throw new ApiError(404, '提醒不存在');
    await tx.customReminderOccurrence.deleteMany({ where: { reminderId: id, status: 'open' } });
    await tx.customReminder.delete({ where: { id } });
  });
  res.json({ ok: true });
}));

async function saveOccurrenceAction(row: CustomReminderOccurrence, data: Prisma.CustomReminderOccurrenceUpdateManyMutationInput) {
  const day = today();
  if (row.availableDate > day) throw new ApiError(400, '该期尚未到办理日期');
  const update = (db: Pick<Prisma.TransactionClient, 'customReminderOccurrence'>) => db.customReminderOccurrence.updateMany({
    where: { id: row.id, availableDate: { lte: day }, suspended: false, businessType: row.businessType,
      status: row.status, amount: row.amount, updatedAt: row.updatedAt },
    data,
  });
  const result = row.reminderId == null ? await update(prisma) : await withReminderLock(row.reminderId, update);
  if (!result.count) throw new ApiError(409, '该期已变化，请刷新后重试');
}

router.post('/occurrences/:id/complete', asyncHandler(async (req, res) => {
  const id = parsePositiveInt(req.params.id, '期次 ID');
  const occurrence = await prisma.customReminderOccurrence.findUnique({ where: { id } });
  if (!occurrence || occurrence.suspended) throw new ApiError(404, '提醒期次不存在');
  if (occurrence.businessType !== 'general') throw new ApiError(400, '该期次应使用还款操作');
  if (occurrence.status !== 'open') throw new ApiError(400, '该提醒已经完成');
  await saveOccurrenceAction(occurrence, { status: 'completed', completedAt: new Date() });
  res.json({ ok: true });
}));

router.put('/occurrences/:id/paid', asyncHandler(async (req, res) => {
  const id = parsePositiveInt(req.params.id, '期次 ID');
  const input = z.object({
    action: z.enum(['paid', 'unpaid']),
    amount: z.number().min(0, '金额不能为负').max(99_999_999).optional(),
  }).parse(req.body);
  const occurrence = await prisma.customReminderOccurrence.findUnique({ where: { id } });
  if (!occurrence || occurrence.suspended) throw new ApiError(404, '账单期次不存在');
  if (occurrence.availableDate > today()) throw new ApiError(400, '该期尚未到办理日期');
  if (occurrence.businessType !== 'fixed_bill' && occurrence.businessType !== 'dynamic_bill') {
    throw new ApiError(400, '该期次不是账单');
  }
  if (input.action === 'unpaid') {
    await saveOccurrenceAction(occurrence, { status: 'open', completedAt: null });
    res.json({ ok: true });
    return;
  }
  const amount = occurrence.businessType === 'dynamic_bill'
    ? input.amount ?? (occurrence.amount == null ? null : Number(occurrence.amount))
    : occurrence.amount == null ? null : Number(occurrence.amount);
  if (amount == null) throw new ApiError(400, '请输入本期账单金额');
  await saveOccurrenceAction(occurrence, { status: 'paid', amount, completedAt: new Date() });
  res.json({ ok: true });
}));

router.get('/todos', asyncHandler(async (_req, res) => {
  const now = today();
  const overdueBasis = await readOverdueBasis(prisma);
  const [cards, allCards, billRows, customRows] = await Promise.all([
    prisma.card.findMany({ where: { hidden: false } }),
    prisma.card.findMany(),
    prisma.bill.findMany({ include: { cards: { select: { cardId: true } } } }),
    prisma.customReminderOccurrence.findMany({
      where: { status: 'open', suspended: false, availableDate: { lte: now }, targetDate: { lt: addDays(now, 3) } },
    }),
  ]);

  const toLedgerCard = (card: typeof cards[number]): LedgerCard => ({
    id: card.id,
    bankName: card.bankName,
    cardLast4: card.cardLast4,
    currency: card.currency,
    statementDay: card.statementDay,
    dueRule: card.dueRule,
    dueDay: card.dueDay,
    dueOffsetDays: card.dueOffsetDays,
    status: card.status,
    createdAt: card.createdAt,
    businessRole: card.businessRole,
    businessPrimaryId: card.businessPrimaryId,
  });
  const ledgerCards: LedgerCard[] = cards.map(toLedgerCard);
  const allLedgerCards: LedgerCard[] = (allCards.length > 0 ? allCards : cards).map(toLedgerCard);
  const visibleCardIds = new Set(cards.map((card) => card.id));
  const cardById = new Map((allCards.length > 0 ? allCards : cards).map((card) => [card.id, card]));
  const visibleBillRows = billRows.filter(
    (bill) => visibleCardIds.has(bill.cardId) || bill.cards.some((link) => visibleCardIds.has(link.cardId)),
  );
  const ledgerBills: LedgerBillInput[] = visibleBillRows.map((bill) => ({
    id: bill.id,
    cardId: bill.cardId,
    period: bill.period,
    statementDate: bill.statementDate,
    dueDate: bill.dueDate,
    amount: bill.amount != null ? Number(bill.amount) : null,
    minAmount: bill.minAmount != null ? Number(bill.minAmount) : null,
    currency: bill.currency,
    paidStatus: bill.paidStatus,
    paidAt: bill.paidAt,
    paidAmount: bill.paidAmount != null ? Number(bill.paidAmount) : null,
    hasDetails: bill.hasDetails,
    annualFeeAmount: bill.annualFeeAmount != null ? Number(bill.annualFeeAmount) : null,
    source: bill.source,
    linkedCardIds: [bill.cardId, ...bill.cards.map((card) => card.cardId)].filter(
      (value, index, values) => values.indexOf(value) === index,
    ),
  }));
  const billById = new Map(ledgerBills.map((bill) => [bill.id, bill]));

  const cardItems = collectTodoItems(ledgerCards, allLedgerCards, ledgerBills, now, overdueBasis).map((item) => {
    const linkedIds = item.billId == null ? [item.cardId] : billById.get(item.billId)?.linkedCardIds ?? [item.cardId];
    const linkedCards = linkedIds
      .map((id) => cardById.get(id))
      .filter((card): card is NonNullable<typeof card> => card != null);
    const visibleLinked = linkedCards.filter((card) => !card.hidden);
    const tailCards = visibleLinked.length > 0 ? visibleLinked : linkedCards;
    const cardTails = tailCards.length > 0
      ? tailCards.map((card) => card.displayLast4 || card.cardLast4)
      : item.cardTails;
    return {
      ...item,
      cardTails,
      recordType: 'card' as const,
      action: 'card_payment' as const,
      statementDate: item.statementDate.toISOString(),
      dueDate: item.dueDate.toISOString(),
    };
  });
  const customItems = customRows.map(occurrenceToView).map((occurrence) => ({
    recordType: 'custom' as const,
    action: occurrence.businessType === 'general' ? 'complete' as const : 'custom_payment' as const,
    occurrenceId: occurrence.id,
    businessType: occurrence.businessType,
    name: occurrence.name,
    note: occurrence.note,
    dueDate: occurrence.targetDate.toISOString(),
    amount: occurrence.amount,
    paidStatus: 'unpaid',
    daysOverdue: customOccurrenceDaysOverdue(occurrence, now),
  }));
  const items = [...cardItems, ...customItems].sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  res.json({ date: now.toISOString(), items });
}));

router.get('/today', asyncHandler(async (_req, res) => {
  const { now, cardEvents, customEvents } = await collectTodayEvents();
  res.json({ date: now.toISOString(), items: [...cardEvents, ...customEvents] });
}));

router.get('/upcoming', asyncHandler(async (req, res) => {
  const rawDays = Number(req.query.days);
  const days = Math.min(
    OCCURRENCE_PREVIEW_DAYS,
    Math.max(1, Number.isFinite(rawDays) && rawDays > 0 ? Math.trunc(rawDays) : OCCURRENCE_PREVIEW_DAYS),
  );
  let now = today();
  if (req.query.date !== undefined) {
    const parsedDate = ymdSchema.safeParse(String(req.query.date));
    if (!parsedDate.success) throw new ApiError(400, '日期格式应为 YYYY-MM-DD');
    try {
      now = fromYmd(parsedDate.data);
    } catch {
      throw new ApiError(400, '日期格式应为 YYYY-MM-DD');
    }
  }
  const [cards, billRows, occurrenceRows] = await Promise.all([
    prisma.card.findMany({ where: { status: 'active', hidden: false } }),
    prisma.bill.findMany({
      where: { card: { hidden: false } },
      include: { cards: { select: { cardId: true } } },
    }),
    prisma.customReminderOccurrence.findMany({ where: { status: 'open', suspended: false, reminder: { enabled: true }, targetDate: { gte: now, lte: addDays(now, days) } } }),
  ]);

  const items = collectUpcoming(
    cards.map((card) => ({ ...card, remindDaysBefore: (card.remindDaysBefore as number[]) ?? [3, 1, 0] }) as CardLike),
    buildBillsByCard(billRows),
    occurrenceRows.map(occurrenceToView), now, days, today(),
  );
  res.json({ days, items });
}));

export default router;

import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import type { Prisma } from '../generated/prisma/client';
import { addDays, daysBetween, fromYmd, isValidYm, isValidYmd, today } from '../lib/dates';
import { isOverdue, readOverdueBasis, remainingOf } from '../modules/bills/paid';
import { ApiError, asyncHandler, MAX_INT32, MAX_PAGE } from '../lib/errors';
import { requireAuth } from './middleware';

const router = Router();
router.use(requireAuth);

const queryPositiveInt = z.union([z.string().regex(/^\d+$/).transform(Number), z.number()])
  .pipe(z.number().int().positive().max(MAX_INT32));

const querySchema = z.object({
  page: z.coerce.number().int().min(1).max(MAX_PAGE).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  bank: z.string().trim().max(64).optional(),
  cardId: queryPositiveInt.optional(),
  billId: queryPositiveInt.optional(),
  scopeBillId: queryPositiveInt.optional(),
  period: z.string().refine(isValidYm, '非法账单期次').optional(),
  dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isValidYmd, '非法日历日期').optional(),
  dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isValidYmd, '非法日历日期').optional(),
  q: z.string().trim().max(100).optional(),
}).refine((input) => !(input.billId && input.scopeBillId), '请选择本账单或历史明细');

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const input = querySchema.parse(req.query);
    const contextId = input.billId ?? input.scopeBillId;
    const contextBill = contextId == null ? null : await prisma.bill.findUnique({
      where: { id: contextId },
      include: {
        card: { select: { id: true, bankName: true, cardLast4: true, displayLast4: true } },
        cards: { include: { card: { select: { id: true, cardLast4: true, displayLast4: true } } } },
      },
    });
    if (contextId != null && !contextBill) throw new ApiError(404, '账单不存在');
    const payment = contextBill ? {
      amount: contextBill.amount == null ? null : Number(contextBill.amount),
      minAmount: contextBill.minAmount == null ? null : Number(contextBill.minAmount),
      paidAmount: contextBill.paidAmount == null ? null : Number(contextBill.paidAmount),
      paidStatus: contextBill.paidStatus, dueDate: contextBill.dueDate,
    } : null;
    const now = today();
    const overdueBasis = await readOverdueBasis(prisma);
    const relatedCards = contextBill ? [...new Map([
      contextBill.card, ...contextBill.cards.map((link) => link.card),
    ].map((card) => [card.id, { id: card.id, cardLast4: card.displayLast4 || card.cardLast4 }])).values()] : [];
    const dateFrom = input.dateFrom ? fromYmd(input.dateFrom) : undefined;
    const dateToExclusive = input.dateTo ? addDays(fromYmd(input.dateTo), 1) : undefined;
    const and: Prisma.BillTransactionWhereInput[] = [];
    if (input.billId) and.push({ OR: [{ billId: input.billId }, ...(contextBill?.mailLogId ? [{ statementMailLogId: contextBill.mailLogId, currency: contextBill.currency }] : [])] });
    if (input.scopeBillId) and.push({ OR: [{ billId: { not: null }, cardId: { in: relatedCards.map((card) => card.id) } },
      ...(contextBill?.mailLogId ? [{ statementMailLogId: contextBill.mailLogId, currency: contextBill.currency }] : [])] });
    if (input.period) and.push({ OR: [{ bill: { period: input.period } }, { statementMailLog: { bills: { some: { period: input.period } } } }] });
    and.push({ OR: [{ statementMailLogId: null }, { statementMailLog: { bills: { some: {} } } }] });
    const where: Prisma.BillTransactionWhereInput = {
      AND: and,
      ...(input.bank ? { bankName: input.bank } : {}),
      ...(input.cardId ? { cardId: input.scopeBillId && !relatedCards.some((card) => card.id === input.cardId)
        ? { in: [] as number[] } : input.cardId } : {}),
      ...(dateFrom || dateToExclusive
        ? {
            transactionDate: {
              ...(dateFrom ? { gte: dateFrom } : {}),
              ...(dateToExclusive ? { lt: dateToExclusive } : {}),
            },
          }
        : {}),
      ...(input.q ? { description: { contains: input.q } } : {}),
    };

    const [total, rows] = await Promise.all([
      prisma.billTransaction.count({ where }),
      prisma.billTransaction.findMany({
        where,
        include: {
          card: { select: { cardLast4: true, displayLast4: true } },
          bill: { include: { card: { select: { cardLast4: true, displayLast4: true } } } },
          statementMailLog: { select: { bills: { select: { period: true, currency: true } } } },
        },
        orderBy: [
          { transactionDate: 'desc' },
          { bill: { statementDate: 'desc' } },
          { billId: 'desc' },
          { sequence: 'asc' },
        ],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      }),
    ]);

    res.json({
      total,
      page: input.page,
      pageSize: input.pageSize,
      ...(contextBill && payment ? { context: {
        billId: contextBill.id, cardId: contextBill.card.id,
        cardLast4: contextBill.card.displayLast4 || contextBill.card.cardLast4,
        bankName: contextBill.card.bankName, period: contextBill.period,
        currency: contextBill.currency, ...payment,
        annualFeeAmount: contextBill.annualFeeAmount == null ? null : Number(contextBill.annualFeeAmount),
        remainingAmount: payment.amount == null ? null : remainingOf(payment),
        daysOverdue: isOverdue(payment, now, overdueBasis) ? daysBetween(payment.dueDate, now) : null,
        statementDate: contextBill.statementDate, paidAt: contextBill.paidAt,
        mode: input.scopeBillId ? 'history' : 'bill', cards: relatedCards,
      } } : {}),
      items: rows.map((row) => ({
        id: row.id,
        billId: row.billId,
        period: row.bill?.period ?? row.statementMailLog?.bills.find((bill) => bill.currency === row.currency)?.period ?? (row.statementMailLogId ? '账户共享' : '未出账'),
        unbilled: row.billId == null && row.statementMailLogId == null,
        ...(row.statementMailLogId != null ? { statementShared: true } : {}),
        bankName: row.bankName,
        cardId: row.cardId,
        cardLast4:
          [row.cardLast4, row.card?.displayLast4, row.card?.cardLast4, row.bill?.card.displayLast4, row.bill?.card.cardLast4].find(
            (v) => v && v !== '----' && v !== '0000',
          ) ??
          row.cardLast4 ??
          row.card?.displayLast4 ??
          row.bill?.card.displayLast4 ??
          row.bill?.card.cardLast4 ??
          null,
        date: row.dateText,
        transactionDate: row.transactionDate?.toISOString() ?? null,
        description: row.description,
        amount: Number(row.amount),
        currency: row.currency,
        originalAmount: row.originalAmount == null ? null : Number(row.originalAmount),
        originalCurrency: row.originalCurrency,
      })),
    });
  }),
);

export default router;

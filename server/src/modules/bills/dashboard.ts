import { prisma } from '../../lib/prisma';
import { addDays, dayOfMonthClamped, fromYmd, monthParts, today, ymd } from '../../lib/dates';
import { agendaKey, cardBillView } from './agenda';
import { customBillView } from './custom-bills';
import { loadLedgerData } from './ledger-data';
import { computeRuleDueDate, isSecondaryCoveredByMergedBill, openMissingCycle } from './ledger';
import { annualFeeSchedule, buildBillsByCard } from '../reminders/reminder.engine';

export async function dashboardWork(now = today()) {
  const [snapshot, occurrences] = await Promise.all([
    loadLedgerData({}, now),
    prisma.customReminderOccurrence.findMany({ where: { status: 'open', suspended: false, availableDate: { lte: now } } }),
  ]);
  const horizon = addDays(now, 3);
  const visibleCardIds = new Set(snapshot.scopeCards.map(card => card.id));
  const visibleBillIds = new Set((snapshot.bills ?? []).map(bill => bill.id));
  const bills = [
    ...snapshot.rows
      .filter(
        row =>
          row.paidStatus !== 'paid' &&
          !(row.amount != null && row.amount <= 0) &&
          (visibleCardIds.has(row.cardId) || (row.id != null && visibleBillIds.has(row.id))),
      )
      .map(cardBillView),
    ...occurrences.filter(row => row.businessType !== 'general').map(row => {
      const bill = customBillView(row, now);
      return { ...bill, dueDate: bill.dueDate.toISOString(), paidAt: bill.paidAt?.toISOString() ?? null };
    }),
  ].sort((a, b) => a.dueDate.localeCompare(b.dueDate) || agendaKey(a).localeCompare(agendaKey(b)));
  const urgent = bills.filter(bill => bill.dueDate < horizon.toISOString()
    && (bill.dueDate >= now.toISOString() || bill.daysOverdue != null));
  const reminders = occurrences.filter(row => row.businessType === 'general' && row.targetDate < horizon)
    .sort((a, b) => +a.targetDate - +b.targetDate || a.id - b.id)
    .map(row => ({ id: row.id, name: row.name, note: row.note, date: ymd(row.targetDate) }));
  return { bills, urgentKeys: urgent.map(agendaKey), overdueCount: urgent.filter(r => r.daysOverdue != null).length, reminders, date: ymd(now) };
}

interface StatementGroup {
  date: string;
  bank: string;
  cards: { id: number; tail: string; received: boolean }[];
  mails: Set<number>;
}

export async function dashboardSchedule(now = today()) {
  const twoMonthsAgo = monthParts(now, -2);
  const [cards, bills] = await Promise.all([
    prisma.card.findMany({
      where: { hidden: false, status: 'active' }, orderBy: { id: 'asc' },
      select: { id: true, bankName: true, cardLast4: true, displayLast4: true, status: true, statementDay: true,
        dueRule: true, dueDay: true, dueOffsetDays: true, remindDaysBefore: true, businessPrimaryId: true, annualFeeDate: true },
    }),
    prisma.bill.findMany({
      where: { period: { gte: ymd(dayOfMonthClamped(twoMonthsAgo.year, twoMonthsAgo.month, 1)).slice(0, 7) } },
      select: { id: true, cardId: true, mailLogId: true, period: true, dueDate: true, currency: true, paidStatus: true, amount: true, minAmount: true, paidAmount: true, annualFeeAmount: true, source: true,
        cards: { select: { cardId: true } } },
    }),
  ]);
  const byCard = buildBillsByCard(bills);
  const mailByBill = new Map(bills.map(b => [b.id, b.mailLogId]));
  const groups = new Map<string, StatementGroup>();
  const annual: { id: number; bank: string; tail: string; date: string; chargeDate: string }[] = [];
  const current = monthParts(now), next = monthParts(now, 1);
  for (const card of cards) {
    const linked = byCard.get(card.id) ?? [];
    const tail = card.displayLast4 || card.cardLast4;
    const reminderCard = { ...card, remindDaysBefore: (card.remindDaysBefore as number[]) ?? [] };
    const fee = annualFeeSchedule(reminderCard, linked, now);
    if (fee) annual.push({ id: card.id, bank: card.bankName, tail, date: ymd(fee.feeStatement), chargeDate: ymd(fee.feeDate) });

    const thisDate = dayOfMonthClamped(current.year, current.month, card.statementDay);
    const nextDate = thisDate >= now ? thisDate : dayOfMonthClamped(next.year, next.month, card.statementDay);
    const dates = [ymd(nextDate)];
    const missing = openMissingCycle(card, now);
    if (missing) dates.push(ymd(missing.statementDate));
    for (const date of new Set(dates)) {
      const records = linked.filter(b => b.period === date.slice(0, 7));
      // 附属卡没有独立账期，仅在真实合并账单覆盖时展示；独立副卡在相邻期合并账单中由主卡代表时也不误报待收账单。
      if (card.businessPrimaryId != null && !records.length) continue;
      if (date !== ymd(nextDate) && !records.length && isSecondaryCoveredByMergedBill(card.id, date.slice(0, 7), bills)) {
        continue;
      }
      const dueStr = ymd(computeRuleDueDate(card, fromYmd(date)));
      const key = `${date}|${dueStr}|${card.bankName}`;
      const group: StatementGroup = groups.get(key) ?? { date, bank: card.bankName, cards: [], mails: new Set<number>() };
      group.cards.push({ id: card.id, tail, received: records.length > 0 });
      for (const record of records) {
        const mail = record.id == null ? null : mailByBill.get(record.id);
        if (mail != null) group.mails.add(mail);
      }
      groups.set(key, group);
    }
  }
  annual.sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  return {
    date: ymd(now),
    statements: [...groups.values()]
      .filter(g => g.date >= ymd(now) || g.cards.some(c => !c.received))
      .sort((a, b) => a.date.localeCompare(b.date) || a.bank.localeCompare(b.bank, 'zh-CN'))
      .map(({ mails, ...group }) => ({ ...group, mailCount: mails.size })),
    fees: annual.filter(f => f.date === annual[0]?.date),
  };
}

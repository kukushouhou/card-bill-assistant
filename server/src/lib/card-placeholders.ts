import type { Prisma } from '../generated/prisma/client';
import { cycleRuleKey } from './card-groups';

const PLACEHOLDER_TAILS = new Set(['----', '0000']);

type CardStore = Pick<Prisma.TransactionClient, 'card'> & {
  bill?: Pick<Prisma.TransactionClient['bill'], 'findMany'>;
};

interface ReconcileOptions {
  bankNames?: string[];
}

export interface PlaceholderReconcileResult {
  hiddenCardIds: number[];
}

export async function findUnfinishedPlaceholderCardIds(
  db: CardStore,
  options: ReconcileOptions = {},
): Promise<number[]> {
  const cards = await db.card.findMany({
    where: {
      hidden: false,
      ...(options.bankNames?.length ? { bankName: { in: options.bankNames } } : {}),
    },
    select: {
      id: true,
      bankName: true,
      cardLast4: true,
      displayLast4: true,
      holderName: true,
      statementDay: true,
      dueRule: true,
      dueDay: true,
      dueOffsetDays: true,
    },
  });

  const realByCycle = new Map<string, Array<{ holderName: string | null }>>();
  for (const card of cards) {
    // 展示尾号已是四位数字即具有真实卡身份；包含真实 0000 和用户已完善的 ---- 档案。
    if (!/^\d{4}$/.test(card.displayLast4)) continue;
    const key = cycleRuleKey(card);
    const list = realByCycle.get(key) ?? [];
    list.push({ holderName: card.holderName ?? null });
    realByCycle.set(key, list);
  }

  const candidateIds = cards
    .filter((card) => {
      if (!PLACEHOLDER_TAILS.has(card.cardLast4) || card.displayLast4 !== '----') return false;
      const realList = realByCycle.get(cycleRuleKey(card));
      if (!realList || realList.length === 0) return false;
      const ph = card.holderName?.trim() || '';
      return realList.some((real) => {
        const rh = real.holderName?.trim() || '';
        return !ph || !rh || ph === rh;
      });
    })
    .map((card) => card.id)
    .sort((a, b) => a - b);

  if (candidateIds.length === 0 || !db.bill?.findMany) return candidateIds;

  // 仍承载未结清账单的 ---- 档案不能隐藏，否则该笔未还账单会从提醒、待办与账单列表中隐身
  const unpaidBills = await db.bill.findMany({
    where: { cardId: { in: candidateIds }, paidStatus: { not: 'paid' } },
    select: { cardId: true },
  });
  const hasUnpaidIds = new Set((unpaidBills ?? []).map((row) => row.cardId));
  return candidateIds.filter((id) => !hasUnpaidIds.has(id));
}

/**
 * 未完善占位卡是历史账单的合法归属；同周期真实卡出现后只隐藏档案，不改挂账单。
 * 调用方决定事务边界，并在隐藏后统一重算优先展示卡。
 */
export async function reconcileUnfinishedPlaceholderCards(
  db: CardStore,
  options: ReconcileOptions = {},
): Promise<PlaceholderReconcileResult> {
  const hiddenCardIds = await findUnfinishedPlaceholderCardIds(db, options);

  if (hiddenCardIds.length > 0) {
    await db.card.updateMany({
      where: { id: { in: hiddenCardIds }, hidden: false },
      data: { hidden: true, isPrimary: false, primaryManual: false },
    });
  }
  return { hiddenCardIds };
}

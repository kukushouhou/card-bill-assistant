import type { ParsedBill, ParsedCurrentCycleTransactions, ParsedTransaction } from './types';
import { prisma } from '../lib/prisma';
import type { Prisma } from '../generated/prisma/client';
import {
  detectAnnualFeeAmount,
  isAnnualFeeDateEvidence,
  normalizeCurrency,
  parseDate,
  UNKNOWN_CARD_TAIL,
} from './_util';
import { daysBetween, dayOf, lastDayOfMonth, monthParts, sameDay, shanghaiMidnight, ymd } from '../lib/dates';
import { pickPrimaryId } from '../lib/card-groups';
import { reconcileUnfinishedPlaceholderCards } from '../lib/card-placeholders';
import { computeRuleDueDate } from '../modules/bills/ledger';
import { isAccountBillParser } from './registry';

/** 无卡号占位（现行 ---- 与历史 0000） */
function isPlaceholderTail(tail: string): boolean {
  return tail === UNKNOWN_CARD_TAIL || tail === '0000';
}

/**
 * 解析结果落库流水线：
 * 1. 解析账单中出现的全部卡尾（合并账单多卡，主卡在前），逐个查/建卡档案
 *    - 无卡 → 自动建卡：由出账日/还款日反推提醒规则（优先"出账日+N天"），不写敏感字段
 *    - 主卡有卡 → diffCardRule 同步出账日/还款规则（银行调整账单日期时以最新账单为准）
 * 2. upsert 账单（主卡同期次去重，重复邮件刷新金额与日期），写入明细元数据
 *    （mailLogId 关联源邮件、hasDetails、annualFeeAmount 年费检测），并重建 BillCard 多卡关联
 * 3. 明细按卡尾解析实际所属卡并持久化；再按同一归属识别各卡年费日（手动设置不覆盖）
 * MailLog 由调用方（syncAccount）提前创建并传入 id。
 * 返回账单 ID。
 */
export async function applyParsedBill(mailLogId: number, parserId: string, bill: ParsedBill): Promise<number> {
  const ids = await applyParsedBills(mailLogId, parserId, [bill]);
  return ids[0]!;
}

/** 整封邮件的全部卡片/币种账单在同一事务中落库。 */
export async function applyParsedBills(mailLogId: number, parserId: string, bills: ParsedBill[]): Promise<number[]> {
  return withTransactionRetry(() =>
    prisma.$transaction(tx => applyParsedBillsInTransaction(tx, mailLogId, parserId, bills)),
  );
}

/** 升级恢复与任务状态共用外层事务，建卡、业务关系和明细仍走正常合账流程。 */
export async function applyParsedBillsInTransaction(
  tx: Prisma.TransactionClient, mailLogId: number, parserId: string, bills: ParsedBill[],
  preserveCardRuleIds?: ReadonlySet<number>,
): Promise<number[]> {
  // 历史重读时同一封邮件可能从错误的卡片归属移到业务主卡。
  // 先读取旧行用于承接手动还款状态，新结果全部成功后再在同一事务内清理未被复用的旧行。
  const previousRows = await tx.bill.findMany({
    where: { mailLogId },
    select: { id: true, cardId: true, period: true, currency: true, paidStatus: true, paidAt: true, paidAmount: true },
  });
  const previousContext: PreviousBillContext = { rows: previousRows, usedIds: new Set(), sharedSequence: 0, preserveCardRuleIds };
  await tx.billTransaction.deleteMany({ where: { statementMailLogId: mailLogId } });
  const hasOfficialDetails = bills.some((bill) => (bill.transactions?.length ?? 0) > 0);
  if (!hasOfficialDetails && previousRows.length > 0) {
    // 原地重解析无官方明细的正式账单时，先解绑此前归并入该账期的日度消费明细，由 reconcileCurrentCycleTransactions 重新归并，绝不物理删空
    await tx.billTransaction.updateMany?.({
      where: { billId: { in: previousRows.map((row) => row.id) }, dailyMailLogId: { not: null } },
      data: { billId: null },
    });
  }
  const applied: AppliedBill[] = [];
  for (const bill of bills) {
    applied.push(await applyParsedBillInTransaction(tx, mailLogId, parserId, bill, previousContext));
  }
  await reconcileCurrentCycleTransactions(tx, bills, applied);
  const sharedCurrencies = Array.from(
    new Set(
      bills
        .filter((bill) => bill.transactions?.some((row) => row.statementShared))
        .map((bill) => normalizeCurrency(bill.currency)),
    ),
  );
  if (sharedCurrencies.length) await tx.bill.updateMany({ where: { mailLogId, currency: { in: sharedCurrencies } }, data: { hasDetails: true } });
  const appliedIds = applied.map((row) => row.id);
  if (previousRows.some((row) => !appliedIds.includes(row.id))) {
    await tx.bill.deleteMany({
      where: { mailLogId, ...(appliedIds.length > 0 ? { id: { notIn: appliedIds } } : {}) },
    });
  }
  return appliedIds;
}

interface PreviousBillContext {
  preserveCardRuleIds?: ReadonlySet<number>;
  sharedSequence: number;
  rows: Array<{
    id: number;
    cardId: number;
    period: string;
    currency: string;
    paidStatus: string;
    paidAt: Date | null;
    paidAmount: Prisma.Decimal | null;
  }>;
  usedIds: Set<number>;
}

interface AppliedBill {
  id: number;
  currency: string;
  preferredId: number;
  cardByTail: Map<string, number>;
}

interface ResolvedCard {
  id: number;
  tail: string;
  holderName: string | null;
  primaryManual: boolean;
  isOwner: boolean;
  annualFeeDate: Date | null;
  annualFeeDateManual: boolean;
  priority: number;
  businessRole: string;
  businessPrimaryId: number | null;
}

interface ResolvedBillTransaction {
  source: ParsedTransaction;
  cardId: number | null;
  transactionDate: Date | null;
  data: Prisma.BillTransactionCreateManyInput;
}

async function applyParsedBillInTransaction(
  tx: Prisma.TransactionClient,
  mailLogId: number,
  parserId: string,
  bill: ParsedBill,
  previousContext: PreviousBillContext,
): Promise<AppliedBill> {
  const statementDate = shanghaiMidnight(bill.statementDate);
  const dueDate = shanghaiMidnight(bill.dueDate);
  const period = bill.period;
  const currency = normalizeCurrency(bill.currency);
    // 阶段 1：卡档案确定（空卡号按出账日匹配已有档案 / 真实卡号切归属）
    const business = bill.businessCards;
    const secondaryTails = new Set(business?.secondaryCardLast4s ?? []);
    const supplementaryByTail = new Map(
      (business?.supplementaryCards ?? []).map((card) => [card.cardLast4, card] as const),
    );
    const mobileTails = new Set(business?.mobileCardLast4s ?? []);
    const mobileAliasPrimaryIds = new Map<string, number>();
    const observedTails = Array.from(new Set([
      bill.cardLast4,
      ...(bill.cardLast4s ?? []),
      ...(bill.transactions ?? []).flatMap((transaction) => [
        transaction.cardLast4,
        transaction.sourceCardLast4,
      ]),
    ].filter((tail): tail is string => !!tail)));
    if (observedTails.length > 0) {
      const knownMobileAliases = await tx.cardAlias?.findMany?.({
        where: {
          bankName: bill.bankName,
          type: 'mobile',
          cardLast4: { in: observedTails },
        },
        select: { cardLast4: true, primaryCardId: true },
      });
      for (const alias of knownMobileAliases ?? []) {
        mobileTails.add(alias.cardLast4);
        if (alias.primaryCardId != null) mobileAliasPrimaryIds.set(alias.cardLast4, alias.primaryCardId);
      }
    }
    let businessPrimaryTail = business?.primaryCardLast4 ?? bill.cardLast4;
    if (mobileTails.has(businessPrimaryTail)) {
      const targetPrimaryId = mobileAliasPrimaryIds.get(businessPrimaryTail);
      const primaryRows = targetPrimaryId != null
        ? await tx.card.findMany({ where: { id: targetPrimaryId, hidden: false }, select: { cardLast4: true } })
        : [];
      if (primaryRows?.[0]?.cardLast4) {
        businessPrimaryTail = primaryRows[0].cardLast4;
      } else {
        mobileTails.delete(businessPrimaryTail);
      }
    }
    const businessPrimaryTails = Array.from(new Set([
      businessPrimaryTail,
      ...(business?.additionalPrimaryCardLast4s ?? []),
    ]));
    const tails = Array.from(new Set([
      ...businessPrimaryTails,
      ...(business
        ? [
            ...secondaryTails,
            ...supplementaryByTail.keys(),
            bill.cardLast4,
            ...(bill.cardLast4s ?? []),
          ]
        : [bill.cardLast4, ...(bill.cardLast4s ?? [])]),
    ])).filter((tail) => !mobileTails.has(tail));
    const rule = inferCardRule(statementDate, dueDate);

    const resolved: ResolvedCard[] = [];
    let ownerCard: (typeof resolved)[number] | null = null;
    let ownerCardHidden = false;
    let businessPrimaryId: number | null = null;
    const businessPrimaryIds = new Map<string, number>();

    for (const tail of tails) {
      const exactCard = await tx.card.findUnique({
        where: { bankName_cardLast4: { bankName: bill.bankName, cardLast4: tail } },
      });
      // 隐藏卡不承接新账单；但原地重解析已归属隐藏占位卡的历史邮件时保持原归属（不迁移历史账单、不触发 P2002）。
      // 若库中存在可见的未完善 ---- 占位卡，先尝试匹配同银行可见真实卡（排除占位卡自身），未命中时再回退至该占位卡。
      const pinnedToPreviousPlaceholder = Boolean(
        exactCard && isPlaceholderTail(tail) && previousContext.rows.some((row) => row.cardId === exactCard.id),
      );
      const deferVisibleUnfinishedPlaceholder = Boolean(
        exactCard
        && !exactCard.hidden
        && !pinnedToPreviousPlaceholder
        && isPlaceholderTail(tail)
        && exactCard.displayLast4 === UNKNOWN_CARD_TAIL,
      );
      let card = exactCard?.hidden
        ? pinnedToPreviousPlaceholder
          ? exactCard
          : null
        : deferVisibleUnfinishedPlaceholder
          ? null
          : exactCard;

      // 已完善占位卡：匹配尾号仍 ----，展示尾号与本次真号相同 → 必须升级匹配尾号
      if (!card && !isPlaceholderTail(tail)) {
        const placeholders = await tx.card.findMany({
          where: { bankName: bill.bankName, cardLast4: { in: [UNKNOWN_CARD_TAIL, '0000'] }, hidden: false },
        });
        const matchDisplay = placeholders.find((c) => c.displayLast4 === tail);
        if (matchDisplay) {
          card = await tx.card.update({
            where: { id: matchDisplay.id },
            data: { cardLast4: tail, displayLast4: tail },
          });
          console.log(`[pipeline] 匹配尾号升级: ${bill.bankName}(----) → ${tail}`);
        }
      }

      // 无卡号账单（---- 占位）：按出账日/还款日规则匹配该银行已有可见主卡/独立卡档案
      // （排除副卡/附属卡与异持卡人；匹配不到才新建或恢复 ---- 占位卡）
      let ownerCandidates: Awaited<ReturnType<typeof tx.card.findMany>> = [];
      if (!card && isPlaceholderTail(tail)) {
        const bankCards = await tx.card.findMany({ where: { bankName: bill.bankName, hidden: false } });
        const realBankCards = bankCards.filter(
          (c) => !(isPlaceholderTail(c.cardLast4) && c.displayLast4 === UNKNOWN_CARD_TAIL),
        );
        const incomingHolder = bill.holderName?.trim() || '';
        const hasConflictingHolder = (c: (typeof bankCards)[number]) => {
          const existingHolder = c.holderName?.trim() || '';
          return Boolean(incomingHolder && existingHolder && incomingHolder !== existingHolder);
        };
        ownerCandidates = realBankCards.filter((c) => c.businessPrimaryId == null && !hasConflictingHolder(c));
        const occupiedRows = ownerCandidates.length > 0
          ? await tx.bill?.findMany?.({
              where: {
                cardId: { in: ownerCandidates.map((c) => c.id) },
                period,
                currency,
              },
              select: { cardId: true, mailLogId: true, source: true, amount: true, hasDetails: true },
            })
          : [];
        const occupiedByOtherMailIds = new Set(
          (occupiedRows ?? [])
            .filter((row) => row.source !== 'auto-none' && row.mailLogId != null && row.mailLogId !== mailLogId)
            .map((row) => row.cardId),
        );
        const pickBest = (list: typeof ownerCandidates) =>
          list.find((c) => c.status === 'active' && c.isPrimary) ??
          list.find((c) => c.status === 'active') ??
          list[0] ??
          null;
        const exactRuleMatches = ownerCandidates.filter((c) => {
          if (diffCardRule(c, bill.statementDate, bill.dueDate) !== null) return false;
          // 匿名无卡号账单不得覆盖同账期已有其他邮件真实账单且持卡人非空或已含明细的真实卡
          if (!incomingHolder && occupiedByOtherMailIds.has(c.id)) {
            const existingRow = (occupiedRows ?? []).find((r) => r.cardId === c.id);
            const hasDiffAmount = existingRow?.amount != null && Number(existingRow.amount) !== bill.amount;
            const wouldLoseDetails = Boolean(existingRow?.hasDetails && !(bill.transactions?.length));
            if (c.holderName?.trim() || hasDiffAmount || wouldLoseDetails) return false;
          }
          return true;
        });
        card = pickBest(exactRuleMatches);
        // 存在未完善占位卡且同银行已有可见真实卡时，若跨大小月/节假日导致还款日微调未精确命中，
        // 仅在同出账日（或户级账单显式同名持卡人）且目标卡当期未被其他邮件真实账单占用时挂回可见主卡，
        // 严禁盲挂异出账日或覆盖其他卡当期已有真实账单与明细
        if (!card && exactCard && ownerCandidates.length > 0) {
          const freeCandidates = ownerCandidates.filter((c) => !occupiedByOtherMailIds.has(c.id));
          const actualDay = dayOf(statementDate);
          const { year, month } = monthParts(statementDate);
          const sameStmtDay = (c: (typeof freeCandidates)[number]) =>
            c.statementDay === actualDay || (actualDay < c.statementDay && actualDay === lastDayOfMonth(year, month));
          const placeholderHolder = exactCard.holderName?.trim() || '';
          const byStmt = freeCandidates.filter((c) => {
            if (!sameStmtDay(c)) return false;
            const cardHolder = c.holderName?.trim() || '';
            if (!incomingHolder && cardHolder && placeholderHolder && cardHolder !== placeholderHolder) return false;
            return true;
          });
          if (byStmt.length > 0) {
            card = pickBest(byStmt);
          } else if (isAccountBillParser(parserId) && incomingHolder) {
            const byHolder = freeCandidates.filter((c) => (c.holderName?.trim() || '') === incomingHolder);
            if (byHolder.length > 0) card = pickBest(byHolder);
          }
        }
        if (!card && deferVisibleUnfinishedPlaceholder && exactCard) {
          card = exactCard;
        }
      }

      let revivedHiddenPlaceholder = false;
      if (!card && exactCard?.hidden) {
        if (!isPlaceholderTail(tail) && tail !== businessPrimaryTail) {
          const alias = await tx.cardAlias?.findUnique?.({
            where: { bankName_cardLast4: { bankName: bill.bankName, cardLast4: tail } },
            select: { type: true },
          });
          if (alias?.type === 'mobile') {
            mobileTails.add(tail);
            continue;
          }
        }
        const isSettledHistorical = bill.amount <= 0 || dueDate.getTime() < shanghaiMidnight(new Date()).getTime();
        if (!isSettledHistorical) {
          revivedHiddenPlaceholder = isPlaceholderTail(tail);
          card = await tx.card.update({
            where: { id: exactCard.id },
            data: { hidden: false },
          });
        } else {
          card = exactCard;
        }
      }
      const isOwner = tail === businessPrimaryTail;
      const explicitBusinessRole = business
        ? businessPrimaryTails.includes(tail)
          ? 'primary'
          : supplementaryByTail.has(tail)
            ? 'supplementary'
            : secondaryTails.has(tail)
              ? 'secondary'
              : null
        : null;
      const mapped = bill.holderMap?.[tail] ?? supplementaryByTail.get(tail)?.holderName;
      const mappedName = typeof mapped === 'string' && mapped ? mapped : null;
      // 附属卡关联优先级：条目显式标注 → 已确认历史关联（不模糊抢卡）→ 回退本账单承接卡（保证首次能建立）
      const parentPrimaryTail = explicitBusinessRole === 'secondary'
        ? businessPrimaryTail
        : explicitBusinessRole === 'supplementary'
          ? supplementaryByTail.get(tail)?.primaryCardLast4 ?? null
          : null;
      const parentPrimaryId = parentPrimaryTail
        ? businessPrimaryIds.get(parentPrimaryTail) ?? null
        : explicitBusinessRole === 'supplementary' && card?.businessRole === 'supplementary' && card.businessPrimaryId != null
          ? card.businessPrimaryId
          : businessPrimaryIds.get(businessPrimaryTail) ?? null;
      // 账单级提取姓名只落到本封账单承接卡，不在解析器里猜附卡
      const extracted = isOwner && bill.holderName ? bill.holderName : null;

      if (!card) {
        card = await tx.card.create({
          data: {
            bankName: bill.bankName,
            cardLast4: tail,
            displayLast4: isPlaceholderTail(tail) ? UNKNOWN_CARD_TAIL : tail,
            holderName: mappedName || extracted || null,
            currency: normalizeCurrency(bill.currency),
            statementDay: rule.statementDay,
            dueRule: rule.dueRule,
            dueDay: rule.dueDay,
            dueOffsetDays: rule.dueOffsetDays,
            remindDaysBefore: [3, 1, 0],
            source: 'email',
            status: 'active',
            ...(explicitBusinessRole
              ? {
                  businessRole: explicitBusinessRole,
                  businessPrimaryId: explicitBusinessRole === 'primary' ? null : parentPrimaryId,
                  businessRelationDate: statementDate,
                }
              : {}),
          },
        });
        console.log(
          `[pipeline] 自动建卡: ${bill.bankName}(${tail})${isOwner ? '' : ' 合并账单副卡'} 出账日${rule.statementDay} 规则${rule.dueRule}` +
            (rule.dueRule === 'offset' ? `+${rule.dueOffsetDays}天` : `每月${rule.dueDay}日`),
        );
      } else {
        const patch: {
          statementDay?: number;
          dueRule?: string;
          dueDay?: number | null;
          dueOffsetDays?: number | null;
          holderName?: string | null;
          businessRole?: string;
          businessPrimaryId?: number | null;
          businessRelationDate?: Date;
        } = {};
        const candidateRulePatch = isOwner ? diffCardRule(card, statementDate, dueDate) : null;
        let preserveRule = Boolean(
          previousContext.preserveCardRuleIds?.has(card.id)
          || (previousContext.preserveCardRuleIds && card.source === 'manual')
          || (card.hidden && !pinnedToPreviousPlaceholder),
        );
        if (candidateRulePatch && !preserveRule && !revivedHiddenPlaceholder) {
          const newerBill = await tx.bill.findFirst?.({
            where: {
              OR: [{ cardId: card.id }, { cards: { some: { cardId: card.id } } }],
              source: 'email',
              statementDate: { gt: statementDate },
            },
            select: { id: true },
          });
          if (newerBill) preserveRule = true;
        }
        if (candidateRulePatch && !preserveRule) Object.assign(patch, candidateRulePatch);
        const nextHolder = mappedName || extracted || null;
        if (revivedHiddenPlaceholder) {
          if ((card.holderName ?? null) !== nextHolder) patch.holderName = nextHolder;
        } else if (!card.holderName && nextHolder && !card.hidden) {
          patch.holderName = nextHolder;
        }
        if (
          explicitBusinessRole
          && (!card.businessRelationDate || statementDate.getTime() >= card.businessRelationDate.getTime())
        ) {
          patch.businessRole = explicitBusinessRole;
          patch.businessPrimaryId = explicitBusinessRole === 'primary' ? null : parentPrimaryId;
          patch.businessRelationDate = statementDate;
        }
        if (Object.keys(patch).length) {
          await tx.card.update({ where: { id: card.id }, data: patch });
          if ('holderName' in patch) card.holderName = patch.holderName ?? null;
          console.log(`[pipeline] 规则更新: ${bill.bankName}(${tail}) ${JSON.stringify(patch)}`);
        }
      }

      const row: ResolvedCard = {
        id: card.id,
        tail,
        holderName: card.holderName ?? mappedName ?? extracted,
        primaryManual: card.primaryManual === true,
        isOwner,
        annualFeeDate: card.annualFeeDate ?? null,
        annualFeeDateManual: card.annualFeeDateManual === true,
        priority: card.priority ?? 0,
        businessRole: explicitBusinessRole ?? card.businessRole ?? 'standalone',
        businessPrimaryId: explicitBusinessRole === 'primary' ? null : parentPrimaryId ?? card.businessPrimaryId ?? null,
      };
      resolved.push(row);
      if (explicitBusinessRole === 'primary') businessPrimaryIds.set(tail, row.id);
      if (isOwner) {
        ownerCard = row;
        ownerCardHidden = card.hidden === true;
        if (business) businessPrimaryId = row.id;
      }
    }

    if (business && ownerCard && !ownerCardHidden) {
      for (const mobileTail of mobileTails) {
        const existingAlias = await tx.cardAlias.findUnique({
          where: { bankName_cardLast4: { bankName: bill.bankName, cardLast4: mobileTail } },
        });
        const isCurrentRelation = !existingAlias || statementDate.getTime() >= existingAlias.relationDate.getTime();
        if (isCurrentRelation) {
          await tx.cardAlias.upsert({
            where: { bankName_cardLast4: { bankName: bill.bankName, cardLast4: mobileTail } },
            create: {
              bankName: bill.bankName,
              cardLast4: mobileTail,
              type: 'mobile',
              primaryCardId: ownerCard.id,
              relationDate: statementDate,
            },
            update: { primaryCardId: ownerCard.id, relationDate: statementDate, type: 'mobile' },
          });
          const staleCard = await tx.card.findUnique({
            where: { bankName_cardLast4: { bankName: bill.bankName, cardLast4: mobileTail } },
          });
          if (staleCard && staleCard.id !== ownerCard.id && !staleCard.hidden) {
            await tx.card.update({
              where: { id: staleCard.id },
              data: { hidden: true, isPrimary: false, primaryManual: false },
            });
          }
          await tx.billTransaction.updateMany?.({
            where: {
              billId: null,
              dailyMailLogId: { not: null },
              bankName: bill.bankName,
              OR: [
                { cardId: null, cardLast4: mobileTail },
                ...(staleCard && staleCard.id !== ownerCard.id ? [{ cardId: staleCard.id }] : []),
              ],
            },
            data: { cardId: ownerCard.id },
          });
        }
      }
    }

    // 阶段 2：副卡姓名恒继承主卡；附属卡只使用自身区块中的持卡人。
    const ownerHolder = ownerCard?.holderName ?? null;
    for (const row of resolved) {
      if (row.businessRole === 'supplementary') continue;
      const inheritedHolder = row.businessRole === 'secondary'
        ? resolved.find((candidate) => candidate.id === row.businessPrimaryId)?.holderName ?? ownerHolder
        : ownerHolder;
      if (!inheritedHolder) continue;
      if (row.businessRole !== 'secondary' && row.holderName) continue;
      await tx.card.update({ where: { id: row.id }, data: { holderName: inheritedHolder } });
      row.holderName = inheritedHolder;
    }
    const parsedBusinessPrimaryIds = [...businessPrimaryIds.values()];
    if (parsedBusinessPrimaryIds.length > 0) {
      const newerPrimaryBill = await tx.bill.findFirst?.({
        where: {
          OR: [
            { cardId: { in: parsedBusinessPrimaryIds } },
            { cards: { some: { cardId: { in: parsedBusinessPrimaryIds } } } },
          ],
          source: 'email',
          statementDate: { gt: statementDate },
        },
        select: { id: true },
      });
      if (!newerPrimaryBill) {
        await tx.card.updateMany({
          where: {
            businessPrimaryId: { in: parsedBusinessPrimaryIds },
            ...(previousContext.preserveCardRuleIds
              ? { id: { notIn: [...previousContext.preserveCardRuleIds] }, source: { not: 'manual' } }
              : {}),
          },
          data: {
            statementDay: rule.statementDay,
            dueRule: rule.dueRule,
            dueDay: rule.dueDay,
            dueOffsetDays: rule.dueOffsetDays,
          },
        });
      }
    }

    // 阶段 3：本封账单套卡配置——多卡时优先显示卡 = 手动钉住压过自动 → priority 降序 → id 升序
    const persistedBusinessMembers = parsedBusinessPrimaryIds.length > 0
      ? await tx.card.findMany({
          where: {
            hidden: false,
            OR: [
              { id: { in: parsedBusinessPrimaryIds } },
              { businessPrimaryId: { in: parsedBusinessPrimaryIds } },
            ],
          },
          select: { id: true },
        })
      : [];
    const memberIds = Array.from(new Set([
      ...resolved.map((r) => r.id),
      ...persistedBusinessMembers.map((card) => card.id),
    ]));
    const priorities = new Map<number, number>(resolved.map((r) => [r.id, r.priority]));
    const preferredId = business && ownerCard
      ? ownerCard.id
      : pickPrimaryId(memberIds, {
          primaryManualIds: resolved.filter((r) => r.primaryManual).map((r) => r.id),
          priorities,
        }) ?? ownerCard?.id ?? memberIds[0]!;
    const primaryCard = resolved.find((r) => r.id === preferredId) ?? ownerCard ?? resolved[0]!;

    // 账单级年费金额与卡片级年费日分开处理；这里只计算实际年费金额。
    const annualFeeAmount = detectAnnualFeeAmount(bill.transactions?.filter((row) => !row.statementShared));

    // 历史账单自动已还：还款日已过（今天之前）必然已结清；当期/未来账单保持 unpaid
    const autoPaid = bill.amount <= 0 || dueDate.getTime() < shanghaiMidnight(new Date()).getTime();

    const billOwnerId = ownerCard?.id ?? primaryCard.id;
    const previousBill = previousContext.rows.find((row) => (
      !previousContext.usedIds.has(row.id)
      && row.period === period
      && normalizeCurrency(row.currency) === currency
      && row.cardId === billOwnerId
    )) ?? previousContext.rows.find((row) => (
      !previousContext.usedIds.has(row.id)
      && row.period === period
      && normalizeCurrency(row.currency) === currency
    ));
    if (previousBill) previousContext.usedIds.add(previousBill.id);
    const existingBill = await tx.bill.findUnique({
      where: { cardId_period_currency: { cardId: billOwnerId, period, currency } },
      select: { id: true, source: true },
    });
    const billRow = await tx.bill.upsert({
      where: { cardId_period_currency: { cardId: billOwnerId, period, currency } },
      create: {
        cardId: billOwnerId,
        period,
        cycleStartDate: bill.cycleStartDate ? shanghaiMidnight(bill.cycleStartDate) : null,
        statementDate,
        dueDate,
        amount: bill.amount,
        minAmount: bill.minAmount ?? null,
        currency,
        mailLogId,
        hasDetails: (bill.transactions?.length ?? 0) > 0,
        annualFeeAmount,
        source: 'email',
        paidStatus: previousBill?.paidStatus ?? (autoPaid ? 'paid' : 'unpaid'),
        paidAt: previousBill ? previousBill.paidAt : autoPaid ? dueDate : null,
        paidAmount: previousBill ? previousBill.paidAmount : autoPaid ? bill.amount : null,
      },
      update: {
        cycleStartDate: bill.cycleStartDate ? shanghaiMidnight(bill.cycleStartDate) : null,
        statementDate,
        dueDate,
        amount: bill.amount,
        minAmount: bill.minAmount ?? null,
        currency,
        mailLogId,
        hasDetails: (bill.transactions?.length ?? 0) > 0,
        annualFeeAmount,
        source: 'email',
        // 已存在的真实账单保留还款决定；仅自动零账单被真实账单接管时重新判定。
        ...(existingBill?.source === 'auto-none'
          ? autoPaid ? { paidStatus: 'paid' as const, paidAt: dueDate, paidAmount: bill.amount }
            : { paidStatus: 'unpaid' as const, paidAt: null, paidAmount: null }
          : {}),
      },
    });

    // 阶段 3.5：priority 累加写入（按金额、不按笔数；同期幂等；手动钉住照样更新）
    if (!existingBill && !previousBill) {
      const txns = bill.transactions ?? [];
      const deltas = new Map<number, number>();
      if (txns.length > 0) {
        const byTail = new Map<string, number>();
        for (const t of txns) {
          const tTail = t.cardLast4 && mobileTails.has(t.cardLast4) ? businessPrimaryTail : t.cardLast4;
          if (!tTail) continue;
          // 只加正数消费和费用：还款 / 返还 / 冲抵等负数与 0 一律不计入，不反向抹低优先级
          if (!(t.amount > 0)) continue;
          byTail.set(tTail, (byTail.get(tTail) ?? 0) + t.amount);
        }
        for (const row of resolved) {
          const delta = byTail.get(row.tail);
          if (delta != null) deltas.set(row.id, delta);
        }
        // 无卡号交易（费用行/分期）不单独加分；各卡只加自己带卡尾的金额
      } else {
        deltas.set(billOwnerId, bill.amount);
      }
      for (const [cardId, delta] of deltas) {
        const row = resolved.find((r) => r.id === cardId);
        const next = (row?.priority ?? 0) + delta;
        await tx.card.update({ where: { id: cardId }, data: { priority: next } });
        if (row) row.priority = next;
      }
    }

    // 阶段 4：无卡号交易（分期/费用行）挂优先显示卡——写入 BillCard 关联
    const cardIds = Array.from(new Set([...memberIds, preferredId]));
    if (cardIds.length > 1 || (await tx.billCard.count({ where: { billId: billRow.id } })) !== cardIds.length) {
      await tx.billCard.deleteMany({ where: { billId: billRow.id } });
      await tx.billCard.createMany({
        data: cardIds.map((cardId) => ({ billId: billRow.id, cardId })),
      });
    }

    // 阶段 4.5：明细跟随独立币种账单持久化；账户级行挂套卡优先显示卡；年费日复用同一归属。
    const cardByTail = new Map(resolved.map((row) => [row.tail, row.id] as const));
    const transactions = bill.transactions ?? [];
    const externalTails = [...new Set(transactions.filter((row) => row.statementShared || row.statementAccountCardLast4 === bill.cardLast4)
      .map((row) => row.cardLast4).filter((tail): tail is string => !!tail && !cardByTail.has(tail)))];
    const externalCards = externalTails.length ? await tx.card.findMany({ where: { bankName: bill.bankName, cardLast4: { in: externalTails } }, select: { id: true, cardLast4: true } }) : [];
    const externalByTail = new Map(externalCards.map((card) => [card.cardLast4, card.id]));
    for (const transaction of transactions) {
      const transactionCurrency = normalizeCurrency(transaction.currency ?? currency);
      if (transactionCurrency !== currency) {
        throw new Error(
          `${bill.bankName}(${bill.cardLast4}) ${period} ${currency} 账单包含 ${transactionCurrency} 入账明细`,
        );
      }
    }
    const resolvedTransactions: ResolvedBillTransaction[] = transactions.map((transaction, sequence) => {
      const rawTail = transaction.cardLast4 ?? null;
      const sourceTail = transaction.sourceCardLast4 ?? rawTail;
      const mobile = rawTail != null && mobileTails.has(rawTail);
      const explicitTail = rawTail && !mobile && !isPlaceholderTail(rawTail) ? rawTail : null;
      const accountConfirmed = transaction.statementShared || transaction.statementAccountCardLast4 === bill.cardLast4;
      const transactionCardId = mobile && ownerCard
        ? ownerCard.id
        : explicitTail
          ? cardByTail.get(explicitTail) ?? (accountConfirmed ? externalByTail.get(explicitTail) : undefined)
          : preferredId;
      if (explicitTail && transactionCardId == null && !accountConfirmed) {
        throw new Error(
          `${bill.bankName}(${bill.cardLast4}) ${period} 明细卡尾 ${explicitTail} 未进入账单套卡`,
        );
      }
      const cardId = transactionCardId ?? (explicitTail && accountConfirmed ? null : preferredId);
      const snapshotTail = mobile && ownerCard
        ? ownerCard.tail
        : explicitTail ?? resolved.find((row) => row.id === cardId)?.tail ?? primaryCard.tail;
      const description = mobile && rawTail && !transaction.description.includes(rawTail)
        ? `${transaction.description}（手机信用卡尾号 ${rawTail}）`
        : transaction.description;
      const transactionDate = normalizeTransactionDate(transaction.date, statementDate);
      const originalAmount = transaction.originalAmount ?? null;
      const originalCurrency = transaction.originalCurrency
        ? normalizeCurrency(transaction.originalCurrency)
        : null;
      const hasUsefulOriginalAmount = originalAmount != null
        && originalCurrency != null
        && (originalCurrency !== currency || Math.abs(originalAmount) !== Math.abs(transaction.amount));
      return {
        source: transaction,
        cardId,
        transactionDate,
        data: {
          billId: transaction.statementShared ? null : billRow.id,
          ...(transaction.statementShared ? { statementMailLogId: mailLogId } : {}),
          bankName: bill.bankName,
          cardId,
          cardLast4: snapshotTail,
          sourceCardLast4: sourceTail,
          transactionDate,
          dateText: transaction.date?.slice(0, 32) ?? null,
          description: description.slice(0, 512),
          amount: transaction.amount,
          currency,
          originalAmount: hasUsefulOriginalAmount ? originalAmount : null,
          originalCurrency: hasUsefulOriginalAmount ? originalCurrency : null,
          sequence: transaction.statementShared ? previousContext.sharedSequence++ : sequence,
        },
      };
    });
    if (transactions.length > 0) {
      await tx.billTransaction.deleteMany({ where: { billId: billRow.id } });
    } else {
      await tx.billTransaction.updateMany?.({
        where: { billId: billRow.id, dailyMailLogId: { not: null } },
        data: { billId: null },
      });
      await tx.billTransaction.deleteMany({ where: { billId: billRow.id, dailyMailLogId: null } });
    }
    if (resolvedTransactions.length > 0) {
      await tx.billTransaction.createMany({ data: resolvedTransactions.map((transaction) => transaction.data) });
    }
    await updateAnnualFeeDatesFromTransactions(tx, bill.bankName, resolved, resolvedTransactions);
    await tx.bill.update({
      where: { id: billRow.id },
      data: { hasDetails: transactions.length > 0 },
    });

    // 阶段 5：同银行、同出账日和还款规则出现真实卡后，隐藏未完善占位卡。
    // 占位卡保留历史账单归属；判定与账单月份无关。
    const hasRealTail = tails.some((t) => !isPlaceholderTail(t));
    if (hasRealTail) {
      const reconciled = await reconcileUnfinishedPlaceholderCards(tx, { bankNames: [bill.bankName] });
      for (const id of reconciled.hiddenCardIds) {
        console.log(`[pipeline] 未完善占位卡隐藏: ${bill.bankName}(----) id=${id}`);
      }
    }

    // 阶段 6：多卡一户银行（billScope 'account'）——本期账单未覆盖的同户卡确认无账单，
    // 落「无需还款」零账单；户内规则以最新账单为准传播（复用阶段 2 的 updateMany 模式）。
    if (isAccountBillParser(parserId) && !ownerCardHidden) {
      const zeroCount = await createSiblingZeroBills(tx, {
        bankName: bill.bankName,
        period,
        statementDate,
        dueDate,
        currency,
        excludeCardIds: cardIds,
        holderName: ownerCard?.holderName ?? primaryCard.holderName ?? null,
        preserveCardRuleIds: previousContext.preserveCardRuleIds,
      });
      if (zeroCount > 0) {
        console.log(`[pipeline] 户级零账单: ${bill.bankName} ${period} ${currency} 补 ${zeroCount} 张卡本期无需还款`);
      }
    }

    return { id: billRow.id, currency, preferredId, cardByTail };
}

/** 户级零账单落库输入。 */
export interface AccountZeroBillInput {
  bankName: string;
  period: string;
  statementDate: Date;
  dueDate: Date;
  currency: string;
  /** 本账单已覆盖的卡（卡尾解析 + 业务结构成员），不再生成零账单 */
  excludeCardIds: number[];
  /** 账单归属卡的持卡人姓名；为空视为户身份不明，整体跳过 */
  holderName: string | null;
  preserveCardRuleIds?: ReadonlySet<number>;
}

/**
 * 多卡一户银行（billScope 'account'）的合账收口：
 * 1. 规则传播：该类银行不支持按卡设置出账日/还款日，账单实际规则以阶段 2 同款
 *    updateMany 模式无条件传播到同户全部可见卡（账单变、全户变）；
 * 2. 零账单：同户活跃卡中未被本账单覆盖、该期也无任何账单（含 BillCard 关联与手动标记）的卡，
 *    落 0 元已结清的「无需还款」账单（source 'auto-none'），字段口径与手动「本期无需还款」一致。
 * 户身份：主卡/副卡/独立卡取自身持卡人姓名；附属卡取关联主卡（businessPrimaryId）的姓名。
 * 任一侧身份缺失或不一致即不判定（错误「无需还款」会掩盖真实待还，宁缺勿错）。
 * 返回落库的零账单数。
 */
export async function createSiblingZeroBills(
  tx: Prisma.TransactionClient,
  input: AccountZeroBillInput,
): Promise<number> {
  const holder = input.holderName?.trim() ?? '';
  if (!holder) return 0;

  const candidates = await tx.card.findMany({
    where: { bankName: input.bankName, hidden: false },
    select: {
      id: true,
      holderName: true,
      currency: true,
      status: true,
      source: true,
      businessRole: true,
      businessPrimaryId: true,
      statementDay: true,
      dueRule: true,
      dueDay: true,
      dueOffsetDays: true,
    },
  });
  const primaryIds = Array.from(
    new Set(candidates.map((card) => card.businessPrimaryId).filter((id): id is number => id != null)),
  );
  const primaryNames = new Map<number, string | null>();
  if (primaryIds.length > 0) {
    const primaries = await tx.card.findMany({
      where: { id: { in: primaryIds } },
      select: { id: true, holderName: true },
    });
    for (const primary of primaries) primaryNames.set(primary.id, primary.holderName);
  }
  // 附属卡的户身份走关联主卡姓名；其余卡直判
  const identityOf = (card: (typeof candidates)[number]): string | null => {
    const name = card.businessRole === 'supplementary' && card.businessPrimaryId != null
      ? primaryNames.get(card.businessPrimaryId) ?? null
      : card.holderName;
    return name?.trim() || null;
  };

  const household = candidates.filter((card) => identityOf(card) === holder);
  if (household.length === 0) return 0;

  const statementDate = shanghaiMidnight(input.statementDate);
  const dueDate = shanghaiMidnight(input.dueDate);

  // 原地重解析往期历史账单时：若同户已存在更新账期邮件账单，既不覆盖最新账期规则，也不向历史月份回填零账单
  const newerHouseholdBill = await tx.bill.findFirst?.({
    where: {
      cardId: { in: household.map((card) => card.id) },
      source: 'email',
      statementDate: { gt: statementDate },
    },
    select: { id: true },
  });
  if (newerHouseholdBill) return 0;

  // 规则传播：以最新账单为准，同户全部可见卡统一账期规则（历史恢复迁移受保护卡片除外）
  const rule = inferCardRule(input.statementDate, input.dueDate);
  const ruleTargetIds = household
    .filter((card) => !input.preserveCardRuleIds?.has(card.id) && !(input.preserveCardRuleIds && card.source === 'manual'))
    .map((card) => card.id);
  if (ruleTargetIds.length > 0) {
    await tx.card.updateMany({
      where: { id: { in: ruleTargetIds } },
      data: {
        statementDay: rule.statementDay,
        dueRule: rule.dueRule,
        dueDay: rule.dueDay,
        dueOffsetDays: rule.dueOffsetDays,
      },
    });
  }

  const excluded = new Set(input.excludeCardIds);
  const zeroCandidates = household.filter(
    (card) => card.status === 'active' && !excluded.has(card.id),
  );
  if (zeroCandidates.length === 0) return 0;

  // 该期已有账单（自有或关联，含手动标记）的卡不动
  const candidateIds = zeroCandidates.map((card) => card.id);
  const [ownBills, linkedBills] = await Promise.all([
    tx.bill.findMany({ where: { cardId: { in: candidateIds }, period: input.period }, select: { cardId: true } }),
    tx.billCard.findMany({
      where: { cardId: { in: candidateIds }, bill: { period: input.period } },
      select: { cardId: true },
    }),
  ]);
  const billed = new Set<number>([...ownBills, ...linkedBills].map((row) => row.cardId));
  const targets = zeroCandidates.filter((card) => !billed.has(card.id));

  for (const card of targets) {
    await tx.bill.upsert({
      where: { cardId_period_currency: { cardId: card.id, period: input.period, currency: input.currency } },
      create: {
        cardId: card.id,
        period: input.period,
        statementDate,
        dueDate,
        amount: 0,
        minAmount: null,
        currency: input.currency,
        mailLogId: null,
        hasDetails: false,
        annualFeeAmount: null,
        source: 'auto-none',
        paidStatus: 'paid',
        paidAt: new Date(),
        paidAmount: 0,
      },
      // 已有同名期次账单（并发或手动后到）保持原状
      update: {},
    });
  }
  return targets.length;
}

/** 按已解析的明细归属更新各卡年费日；多卡账单不再统一挂到账单承接卡。 */
async function updateAnnualFeeDatesFromTransactions(
  tx: Prisma.TransactionClient,
  bankName: string,
  cards: ResolvedCard[],
  transactions: ResolvedBillTransaction[],
): Promise<void> {
  const latestByCard = new Map<number, Date>();
  for (const transaction of transactions) {
    if (transaction.cardId == null) continue;
    if (!isAnnualFeeDateEvidence(transaction.source)) continue;
    if (!transaction.transactionDate) {
      console.log(
        `[pipeline] 年费收取日跳过: ${bankName}(${transaction.data.cardLast4 ?? UNKNOWN_CARD_TAIL}) 交易日不可解析`,
      );
      continue;
    }
    const current = latestByCard.get(transaction.cardId);
    if (!current || transaction.transactionDate > current) {
      latestByCard.set(transaction.cardId, transaction.transactionDate);
    }
  }

  for (const [cardId, latest] of latestByCard) {
    const card = cards.find((row) => row.id === cardId);
    if (!card || card.annualFeeDateManual) continue;
    const current = card.annualFeeDate;
    if (current && ymd(current).slice(5) === ymd(latest).slice(5)) continue;
    if (current && latest <= current) continue;
    await tx.card.update({ where: { id: cardId }, data: { annualFeeDate: latest } });
    card.annualFeeDate = latest;
    console.log(`[pipeline] 年费收取日识别: ${bankName}(${card.tail}) ${ymd(latest)}`);
  }
}

/**
 * 招商正式账单接管同一账期的日度交易。
 * 正式明细存在时整段替换；正式账单无明细时把日度交易转入正式期次。
 */
async function reconcileCurrentCycleTransactions(
  tx: Prisma.TransactionClient,
  bills: ParsedBill[],
  applied: AppliedBill[],
): Promise<void> {
  const cycleBill = bills.find((bill) => bill.cycleStartDate != null);
  if (!cycleBill?.cycleStartDate || applied.length === 0) return;

  const bankName = cycleBill.bankName;
  const cycleStartDate = shanghaiMidnight(cycleBill.cycleStartDate);
  const statementDate = shanghaiMidnight(cycleBill.statementDate);
  const range = {
    gte: cycleStartDate,
    lte: new Date(statementDate.getTime() + 86_400_000 - 1),
  };
  const hasOfficialDetails = bills.some((bill) => (bill.transactions?.length ?? 0) > 0);

  if (hasOfficialDetails) {
    await tx.billTransaction.deleteMany({
      where: {
        billId: null, statementMailLogId: null,
        dailyMailLogId: { not: null },
        bankName,
        transactionDate: range,
      },
    });
    return;
  }

  const rows = await tx.billTransaction.findMany({
    where: {
      billId: null,
      dailyMailLogId: { not: null },
      bankName,
      transactionDate: range,
    },
    orderBy: [{ transactionDate: 'asc' }, { id: 'asc' }],
  });
  if (rows.length === 0) return;

  const fallback = applied.find((row) => row.currency === 'CNY') ?? applied[0]!;
  // 同一 dailyMailLogId 可能含双币种、乱序或跨账单日分段的交易：先收集区间外同源已占用的 sequence，
  // 分配严格单调递增且避开外部同源占用的目标 sequence，并在同源重排时先做负数暂存避让，杜绝 @@unique([dailyMailLogId, sequence]) 冲突
  const countByDailyMailLog = new Map<number, number>();
  const dailyMailLogIds: number[] = [];
  const rowIdSet = new Set<number>();
  for (const row of rows) {
    rowIdSet.add(row.id);
    if (row.dailyMailLogId != null) {
      if (!countByDailyMailLog.has(row.dailyMailLogId)) dailyMailLogIds.push(row.dailyMailLogId);
      countByDailyMailLog.set(row.dailyMailLogId, (countByDailyMailLog.get(row.dailyMailLogId) ?? 0) + 1);
    }
  }
  const externalSeqByDailyLog = new Map<number, Set<number>>();
  let minExternalSeq = 0;
  if (dailyMailLogIds.length > 0) {
    const siblingDailyRows = (
      (await tx.billTransaction.findMany({
        where: {
          dailyMailLogId: { in: dailyMailLogIds },
          id: { notIn: Array.from(rowIdSet) },
        },
        select: { id: true, dailyMailLogId: true, sequence: true },
      })) ?? []
    ).filter((r) => !rowIdSet.has(r.id));
    for (const ext of siblingDailyRows) {
      if (ext.dailyMailLogId == null) continue;
      let set = externalSeqByDailyLog.get(ext.dailyMailLogId);
      if (!set) {
        set = new Set<number>();
        externalSeqByDailyLog.set(ext.dailyMailLogId, set);
      }
      set.add(ext.sequence);
      if (ext.sequence < minExternalSeq) minExternalSeq = ext.sequence;
    }
  }
  const plannedSequences: number[] = [];
  let seqCursor = 0;
  for (const row of rows) {
    const extOccupied = row.dailyMailLogId != null ? externalSeqByDailyLog.get(row.dailyMailLogId) : undefined;
    while (extOccupied?.has(seqCursor)) seqCursor++;
    plannedSequences.push(seqCursor);
    seqCursor++;
  }
  const needsTempSequenceShift = rows.some(
    (row, idx) =>
      row.dailyMailLogId != null
      && (countByDailyMailLog.get(row.dailyMailLogId) ?? 0) > 1
      && row.sequence !== plannedSequences[idx],
  );
  if (needsTempSequenceShift) {
    for (let idx = 0; idx < rows.length; idx++) {
      await tx.billTransaction.update({
        where: { id: rows[idx]!.id },
        data: { sequence: minExternalSeq - 1 - idx },
      });
    }
  }
  const assignedCountByBill = new Map<number, number>();
  for (let idx = 0; idx < rows.length; idx++) {
    const row = rows[idx]!;
    const target = applied.find((item) => item.currency === normalizeCurrency(row.currency)) ?? fallback;
    let cardId = row.cardId;
    if (row.cardLast4 && !isPlaceholderTail(row.cardLast4)) {
      cardId = target.cardByTail.get(row.cardLast4) ?? null;
      if (cardId == null) {
        const alias = await tx.cardAlias?.findUnique?.({
          where: { bankName_cardLast4: { bankName, cardLast4: row.cardLast4 } },
          select: { type: true, primaryCardId: true },
        });
        if (alias?.type === 'mobile' && alias.primaryCardId != null) {
          const primaryCard = await tx.card.findUnique({
            where: { id: alias.primaryCardId },
            select: { id: true, hidden: true },
          });
          if (primaryCard && !primaryCard.hidden) {
            cardId = primaryCard.id;
          }
        }
      }
      if (cardId == null) {
        const card = await tx.card.findUnique({
          where: { bankName_cardLast4: { bankName, cardLast4: row.cardLast4 } },
          select: { id: true, hidden: true },
        });
        if (card && !card.hidden) {
          cardId = card.id;
        } else if (row.cardId != null) {
          const existingOwner = await tx.card.findUnique({
            where: { id: row.cardId },
            select: { id: true, hidden: true },
          });
          cardId = existingOwner && !existingOwner.hidden ? existingOwner.id : null;
        }
      }
    } else {
      cardId = target.preferredId;
    }
    if (cardId != null) {
      await tx.billCard.upsert({
        where: { billId_cardId: { billId: target.id, cardId } },
        create: { billId: target.id, cardId },
        update: {},
      });
    }
    assignedCountByBill.set(target.id, (assignedCountByBill.get(target.id) ?? 0) + 1);
    await tx.billTransaction.update({
      where: { id: row.id },
      data: { billId: target.id, cardId, sequence: plannedSequences[idx]! },
    });
  }
  for (const target of applied) {
    if ((assignedCountByBill.get(target.id) ?? 0) === 0) continue;
    await tx.bill.update({ where: { id: target.id }, data: { hasDetails: true } });
  }
}

/** 日度邮件只写明细，不建账单、不建卡片。 */
export async function applyCurrentCycleTransactions(
  mailLogId: number,
  batches: ParsedCurrentCycleTransactions[],
  afterStatementDate: Date | null,
): Promise<number> {
  return withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const finalized = await tx.billTransaction.count({
        where: { dailyMailLogId: mailLogId, billId: { not: null } },
      });
      if (finalized > 0) return finalized;

      await tx.billTransaction.deleteMany({ where: { dailyMailLogId: mailLogId, billId: null } });
      // 与 reconcileCurrentCycleTransactions 的已结账期上界（出账日 23:59:59.999）严格对齐，避免账单日当天消费落入两期缝隙
      const afterStatementEnd = afterStatementDate == null
        ? null
        : new Date(shanghaiMidnight(afterStatementDate).getTime() + 86_400_000 - 1);
      let created = 0;
      let nextSequence = 0;
      for (const batch of batches) {
        const eligible = batch.transactions.filter(
          (transaction) => afterStatementEnd == null || transaction.transactionAt > afterStatementEnd,
        );
        if (eligible.length === 0) continue;
        const cardIds = new Map<string, number>();
        for (const transaction of eligible) {
          const tail = transaction.cardLast4 ?? null;
          if (!tail || cardIds.has(tail)) continue;
          const alias = await tx.cardAlias?.findUnique?.({
            where: { bankName_cardLast4: { bankName: batch.bankName, cardLast4: tail } },
            select: { type: true, primaryCardId: true },
          });
          if (alias?.type === 'mobile') {
            const primary = await tx.card.findMany({
              where: { id: alias.primaryCardId, hidden: false },
              select: { id: true },
            });
            if (primary?.[0]) cardIds.set(tail, primary[0].id);
            continue;
          }
          const card = await tx.card.findUnique({
            where: { bankName_cardLast4: { bankName: batch.bankName, cardLast4: tail } },
            select: { id: true, hidden: true },
          });
          if (card && !card.hidden) cardIds.set(tail, card.id);
        }
        await tx.billTransaction.createMany({
          data: eligible.map((transaction) => ({
            billId: null, statementMailLogId: null,
            bankName: batch.bankName,
            dailyMailLogId: mailLogId,
            cardId: transaction.cardLast4 ? cardIds.get(transaction.cardLast4) ?? null : null,
            cardLast4: transaction.cardLast4 ?? null,
            transactionDate: transaction.transactionAt,
            dateText: transaction.date?.slice(0, 32) ?? null,
            description: transaction.description.slice(0, 512),
            amount: transaction.amount,
            currency: normalizeCurrency(transaction.currency),
            originalAmount: null,
            originalCurrency: null,
            sequence: nextSequence++,
          })),
        });
        created += eligible.length;
      }
      return created;
    }),
  );
}

/** 交易日期归一化：完整日期直接解析，省略年份时取不晚于出账日的最近日期。 */
export function normalizeTransactionDate(raw: string | null | undefined, statementDate: Date): Date | null {
  if (!raw) return null;
  const full = parseDate(raw);
  if (full) return full;

  const compactWithYear = raw.trim().match(/^(\d{2})(\d{2})(\d{2})$/);
  if (compactWithYear) {
    const statementYear = Number(ymd(statementDate).slice(0, 4));
    let year = Math.floor(statementYear / 100) * 100 + Number(compactWithYear[1]);
    if (year > statementYear) year -= 100;
    return parseDate(`${year}-${compactWithYear[2]}-${compactWithYear[3]}`);
  }

  const compactMonthDay = raw.trim().match(/^(\d{2})(\d{2})$/);
  const separatedMonthDay = raw.trim().match(/^(\d{1,2})[-/.](\d{1,2})$/);
  const match = compactMonthDay ?? separatedMonthDay;
  if (!match) return null;
  const month = Number(match[1]);
  const day = Number(match[2]);
  const statementYear = Number(ymd(statementDate).slice(0, 4));
  for (const year of [statementYear, statementYear - 1]) {
    const candidate = parseDate(`${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
    if (candidate && candidate <= statementDate) return candidate;
  }
  return null;
}

/** 事务写冲突（P2034）短暂退避重试：历史全量拉取与定时同步并发场景 */
async function withTransactionRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code !== 'P2034' || i >= attempts - 1) throw err;
      await new Promise((r) => setTimeout(r, 50 * (i + 1) * (i + 1)));
    }
  }
}

/** 纯函数：由账单出账日/还款日反推建卡规则 */
export function inferCardRule(statementDate: Date, dueDate: Date): {
  statementDay: number;
  dueRule: 'offset' | 'fixed';
  dueOffsetDays: number | null;
  dueDay: number | null;
} {
  const sd = shanghaiMidnight(statementDate);
  const dd = shanghaiMidnight(dueDate);
  const diff = daysBetween(sd, dd);
  return diff >= 0 && diff <= 40
    ? { statementDay: dayOf(sd), dueRule: 'offset', dueOffsetDays: diff, dueDay: null }
    : { statementDay: dayOf(sd), dueRule: 'fixed', dueOffsetDays: null, dueDay: dayOf(dd) };
}

/** 卡档案规则字段的快照（便于纯函数测试与复用） */
export interface CardRuleSnapshot {
  statementDay: number;
  dueRule: string; // 'fixed' | 'offset'
  dueDay: number | null;
  dueOffsetDays: number | null;
}

/**
 * 卡片规则与真实账单的差异检测：出账日或还款日变化时返回待更新字段，无变化返回 null。
 * 月末截断不算变化（如 31 号出账的卡在 2 月账单日落在当月最后一天）。
 */
export function diffCardRule(card: CardRuleSnapshot, statementDate: Date, dueDate: Date): Partial<CardRuleSnapshot> | null {
  const sd = shanghaiMidnight(statementDate);
  const dd = shanghaiMidnight(dueDate);
  const patch: Partial<CardRuleSnapshot> = {};

  // 1. 出账日同步
  const actualDay = dayOf(sd);
  if (actualDay !== card.statementDay) {
    const { year, month } = monthParts(sd);
    const monthEndClamped = actualDay < card.statementDay && actualDay === lastDayOfMonth(year, month);
    if (!monthEndClamped) patch.statementDay = actualDay;
  }

  // 2. 还款规则同步：现有规则按本次出账日推算的还款日与实际不符时，以账单为准重推规则
  const predicted = predictDueDate(card, sd);
  if (!predicted || !sameDay(predicted, dd)) {
    const rule = inferCardRule(sd, dd);
    patch.dueRule = rule.dueRule;
    patch.dueOffsetDays = rule.dueOffsetDays;
    patch.dueDay = rule.dueDay;
  }

  return Object.keys(patch).length ? patch : null;
}

/** 按现有规则由出账日推算还款日（fixed 规则的还款日早于出账日时属次月，如每月19日出账、次月8日还款） */
function predictDueDate(card: CardRuleSnapshot, statementDate: Date): Date | null {
  if (card.dueRule === 'fixed' && card.dueDay != null) return computeRuleDueDate(card, statementDate);
  if (card.dueRule === 'offset' && card.dueOffsetDays != null) return computeRuleDueDate(card, statementDate);
  return null;
}

import { createHash } from 'node:crypto';
import { sameDay } from '../../lib/dates';
import { isAnnualFeeCharge, parseDate } from '../../parsers/_util';

export const ANNUAL_FEE_NOTICE_CURSOR_KEY = 'annualFeeNoticeReadThrough';
export const CIB_SERVICE_FEE = { bankName: '兴业银行', description: '帐户/卡服务费用' };

const PAID_STATUSES = new Set(['partial', 'paid']);
const CURSOR_ID_WIDTH = 20;

export interface AnnualFeeNoticeCursor {
  createdAt: Date;
  billId: number;
  /** 同一账单有多笔年费时，暂存已确认到的那笔；无后缀即沿用原有整张已读标记。 */
  chargeKey?: string;
}

export interface AnnualFeeNoticeBillLike {
  id: number;
  cardId: number;
  period: string;
  createdAt: Date;
  annualFeeAmount: unknown;
  cards?: Array<{ cardId: number }>;
  paidStatus: string;
  currency: string;
  transactions?: Array<{
    sequence: number;
    dateText: string | null;
    transactionDate?: Date | null;
    cardId: number | null;
    cardLast4: string | null;
    sourceCardLast4?: string | null;
    bankName: string;
    description: string;
    amount: unknown;
    currency: string;
  }>;
}

export interface AnnualFeeNoticeCardLike {
  id: number;
  bankName: string;
  cardLast4: string;
  displayLast4?: string | null;
}

export interface AnnualFeeNotice {
  billId: number;
  chargeKey: string;
  bankName: string;
  cardTail: string | null;
  period: string;
  currency: string;
  amount: number;
}

export function serializeAnnualFeeNoticeCursor(cursor: AnnualFeeNoticeCursor): string {
  const bill = `${cursor.createdAt.toISOString()}|${String(cursor.billId).padStart(CURSOR_ID_WIDTH, '0')}`;
  return cursor.chargeKey ? bill + '|' + cursor.chargeKey : bill;
}

export function parseAnnualFeeNoticeCursor(value: string | null | undefined): AnnualFeeNoticeCursor | null {
  if (!value) return null;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)\|(\d{20})(?:\|([a-f0-9]{64}))?$/.exec(value);
  if (!match) return null;
  const createdAt = new Date(match[1]);
  const billId = Number(match[2]);
  if (Number.isNaN(createdAt.getTime()) || !Number.isSafeInteger(billId) || billId <= 0) return null;
  return match[3] ? { createdAt, billId, chargeKey: match[3] } : { createdAt, billId };
}

export function compareAnnualFeeNoticeCursor(a: AnnualFeeNoticeCursor, b: AnnualFeeNoticeCursor): number {
  const timeDifference = a.createdAt.getTime() - b.createdAt.getTime();
  return timeDifference === 0 ? a.billId - b.billId : timeDifference;
}

export function annualFeeBillCursor(bill: Pick<AnnualFeeNoticeBillLike, 'id' | 'createdAt'>): AnnualFeeNoticeCursor {
  return { createdAt: bill.createdAt, billId: bill.id };
}

export function isAnnualFeeNoticeUnread(
  bill: AnnualFeeNoticeBillLike,
  cursor: AnnualFeeNoticeCursor | null,
): boolean {
  const amount = bill.annualFeeAmount == null ? 0 : Number(bill.annualFeeAmount);
  if (!Number.isFinite(amount) || amount <= 0 || PAID_STATUSES.has(bill.paidStatus)) return false;
  if (cursor == null) return true;
  const order = compareAnnualFeeNoticeCursor(annualFeeBillCursor(bill), cursor);
  return order > 0 || (order === 0 && cursor.chargeKey != null);
}

function displayTail(card: AnnualFeeNoticeCardLike): string {
  return card.displayLast4?.trim() || card.cardLast4;
}

type FeeRow = NonNullable<AnnualFeeNoticeBillLike['transactions']>[number] & { amount: number };

// 按实际入账摘要识别用途。邮储退回时只写“年费”，交行的交易类型与摘要会重复。
const annualFeeCredits = new Set([
  '年费', '信用卡年费', '年费退还', '年费退回', '年费返还', '年费冲销', '年费冲正', '年费减免',
  '符合条件减免年费', '调减白金卡首年年费', '年费撤销', '调减年费KF', '服务事件年费调减', '年费调减',
  '兑换已出年费', '积分换年费', '积分兑换年费', '(返还)年费返还', '冲减年费', '年费返还年费返还',
  '人工调帐-调减年费',
]);

function isAnnualFeeCredit(row: FeeRow): boolean {
  // 合账会为手机卡补展示后缀。只剥掉与原卡尾相符的这一段，保留原文用于明细与确认标识。
  const suffix = `（手机信用卡尾号 ${row.sourceCardLast4}）`;
  const description = row.sourceCardLast4 && row.description.endsWith(suffix)
    ? row.description.slice(0, -suffix.length) : row.description;
  const text = description.normalize('NFKC').replace(/\s+/g, '');
  // 建行自动冲减前、农行客服贷调后可能带数字编号。
  return annualFeeCredits.has(text) || /^\d*年费自动冲减$/.test(text) || /^年费贷调\(客服\)\d*$/.test(text);
}

function sameFeeDay(a: FeeRow, b: FeeRow): boolean {
  const left = a.transactionDate ?? parseDate(a.dateText ?? '');
  const right = b.transactionDate ?? parseDate(b.dateText ?? '');
  return left != null && right != null && sameDay(left, right);
}

/** 只在当前账单内核对原始扣款。无明细的旧汇总、零元刷免、普通还款都不能证明钱已退回。 */
function waivedCharges(bill: AnnualFeeNoticeBillLike, rows: FeeRow[], charges: FeeRow[], singleCard: boolean): Set<FeeRow> {
  // 合并账单无原尾的交易可能被挂到优先显示卡，不能用展示尾号猜归属。单卡账单可用唯一抬头。
  const tail = (row: FeeRow) => {
    const value = row.sourceCardLast4 ?? (singleCard && row.cardId === bill.cardId ? row.cardLast4 : null);
    return value && /^\d{4}$/.test(value) && (singleCard || value !== '0000') ? value : null;
  };
  const candidates: FeeRow[][] = [];
  for (const credit of rows) {
    if (credit.amount >= 0 || credit.currency !== bill.currency) continue;
    const reversal = credit.bankName === CIB_SERVICE_FEE.bankName
      && credit.description === CIB_SERVICE_FEE.description + '冲正';
    if (!reversal && !isAnnualFeeCredit(credit)) continue;
    const source = tail(credit);
    if (!source) continue;
    const matches = (debit: FeeRow) => {
      if (debit.bankName !== credit.bankName || debit.currency !== credit.currency || debit.amount !== -credit.amount) return false;
      if (reversal && !sameFeeDay(debit, credit)) return false;
      const original = tail(debit);
      // 另一笔无尾同额扣款也可能属于这张卡，它能造成歧义，但不能作为抵扣依据。
      return !original || (original === source && (debit.cardId == null || credit.cardId == null || debit.cardId === credit.cardId));
    };
    // 兴业的泛称冲正也可能退的是同日另一笔服务费，有竞争扣款就保留提醒。
    if (reversal && rows.some(row => row.description === CIB_SERVICE_FEE.description && matches(row))) continue;
    candidates.push(charges.filter(matches));
  }
  // 双向唯一才跳过。相同金额的两笔年费不能共用一次退款，也不能靠交易顺序猜测。
  return new Set(charges.filter(charge => {
    if (!tail(charge)) return false;
    const credits = candidates.filter(list => list.includes(charge));
    return credits.length === 1 && credits[0].length === 1;
  }));
}

/** 仍按旧规则选择未读账单。每次只给出最早一笔，确认后才轮到下一笔。 */
export function nextAnnualFee(
  bills: AnnualFeeNoticeBillLike[],
  cards: AnnualFeeNoticeCardLike[],
  cursor: AnnualFeeNoticeCursor | null,
): { notice: AnnualFeeNotice; after: AnnualFeeNoticeCursor } | null {
  const eligible = bills.filter(bill => isAnnualFeeNoticeUnread(bill, cursor))
    .sort((a, b) => compareAnnualFeeNoticeCursor(annualFeeBillCursor(a), annualFeeBillCursor(b)));
  const cardsById = new Map(cards.map(card => [card.id, card]));
  for (const bill of eligible) {
    const owner = cardsById.get(bill.cardId);
    const rows = (bill.transactions ?? []).map(row => ({ ...row, amount: Number(row.amount) }));
    const charges = rows.filter(isAnnualFeeCharge).sort((a, b) => a.sequence - b.sequence);
    const singleCard = !bill.cards?.some(link => link.cardId !== bill.cardId);
    const waived = waivedCharges(bill, rows, charges, singleCard);
    // 旧账单仅保留账单级年费时沿用原金额；合并账单缺明细不能推定扣了哪张卡。
    if (!charges.length) {
      charges.push({ sequence: 0, dateText: null, description: '年费', cardId: singleCard ? bill.cardId : null,
        cardLast4: null, bankName: owner?.bankName ?? '未识别银行', amount: Number(bill.annualFeeAmount), currency: bill.currency });
    }
    // 重解析会重建交易主键。按原明细顺序和扣费事实生成前缀标识，金额或归属改变时旧确认不能误跳过新扣费。
    let prefix = '';
    const notices = charges.map(charge => {
      const card = charge.cardId != null ? cardsById.get(charge.cardId) : cards.find(c =>
        charge.cardLast4 != null && c.bankName === charge.bankName
        && (c.cardLast4 === charge.cardLast4 || c.displayLast4 === charge.cardLast4));
      prefix = createHash('sha256').update(JSON.stringify([prefix, bill.id, charge.cardId ?? charge.cardLast4,
        charge.dateText, charge.description, charge.currency, charge.amount])).digest('hex');
      return { billId: bill.id, chargeKey: prefix, bankName: card?.bankName ?? charge.bankName,
        cardTail: card ? displayTail(card) : charge.cardLast4, period: bill.period, currency: charge.currency, amount: charge.amount };
    });
    const index = cursor?.billId === bill.id && cursor.chargeKey
      ? notices.findIndex(item => item.chargeKey === cursor.chargeKey) + 1 : 0;
    // 已确认位置按原始扣款序列定位，再跳过减免，避免旧确认失效或重新退回账单汇总。
    const pending = notices.slice(index).filter((_, offset) => !waived.has(charges[index + offset]));
    const notice = pending[0];
    if (notice) {
      const after = annualFeeBillCursor(bill);
      if (pending.length > 1) after.chargeKey = notice.chargeKey;
      return { notice, after };
    }
  }
  return null;
}

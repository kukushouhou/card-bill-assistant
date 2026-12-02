import { createHash } from 'node:crypto';
import { isAnnualFeeCharge } from '../../parsers/_util';

export const ANNUAL_FEE_NOTICE_CURSOR_KEY = 'annualFeeNoticeReadThrough';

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
    cardId: number | null;
    cardLast4: string | null;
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
    const charges = (bill.transactions ?? [])
      .map(row => ({ ...row, amount: Number(row.amount) }))
      .filter(isAnnualFeeCharge)
      .sort((a, b) => a.sequence - b.sequence);
    // 旧账单仅保留账单级年费时沿用原金额；合并账单缺明细不能推定扣了哪张卡。
    if (!charges.length) {
      const singleCard = !bill.cards?.some(link => link.cardId !== bill.cardId);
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
    const notice = notices[index];
    if (notice) {
      const after = annualFeeBillCursor(bill);
      if (index < notices.length - 1) after.chargeKey = notice.chargeKey;
      return { notice, after };
    }
  }
  return null;
}

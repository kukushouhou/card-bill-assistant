import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import http from 'node:http';
import express from 'express';

const prisma = vi.hoisted(() => ({
  card: { findMany: vi.fn() },
  bill: { findMany: vi.fn(), findUnique: vi.fn() },
  customReminder: { findMany: vi.fn() },
  customReminderOccurrence: { findMany: vi.fn() },
  emailAccount: { findMany: vi.fn() },
  appSetting: { findUnique: vi.fn(), updateMany: vi.fn(), createMany: vi.fn() },
  $executeRaw: vi.fn(),
}));

vi.mock('../src/lib/prisma', () => ({ prisma }));
vi.mock('../src/routes/middleware', () => ({
  requireAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
  COOKIE_NAME: 'drc_token',
}));
vi.mock('../src/modules/reminders/reminder.engine', () => ({
  buildBillsByCard: () => new Map(),
  collectUpcoming: () => [],
}));
vi.mock('../src/modules/reminders/custom-occurrences', () => ({
  occurrenceToView: (row: unknown) => row,
}));

import dashboardRouter from '../src/routes/dashboard.routes';
import { ApiError } from '../src/lib/errors';
import {
  type AnnualFeeNotice,
  nextAnnualFee,
  parseAnnualFeeNoticeCursor,
  serializeAnnualFeeNoticeCursor,
} from '../src/modules/bills/annual-fee-notice';

function bill(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    cardId: 1,
    period: '2026-08',
    statementDate: new Date('2026-08-05T00:00:00.000Z'),
    dueDate: new Date('2026-08-25T00:00:00.000Z'),
    amount: 100,
    minAmount: 10,
    paidStatus: 'unpaid',
    paidAmount: null,
    paidAt: null,
    currency: 'CNY',
    annualFeeAmount: 100,
    hasDetails: true,
    source: 'email',
    createdAt: new Date(`2026-08-${String(id).padStart(2, '0')}T01:00:00.000Z`),
    cards: [],
    ...overrides,
  };
}

function card(id: number, bankName: string, tail: string) {
  return {
    id,
    bankName,
    cardLast4: tail,
    displayLast4: tail,
    currency: 'CNY',
    statementDay: 5,
    dueRule: 'offset',
    dueDay: null,
    dueOffsetDays: 20,
    status: 'active',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    businessRole: 'standalone',
    businessPrimaryId: null,
    hidden: false,
    cardNoFullEnc: null,
    expDateEnc: null,
    cvvEnc: null,
  };
}

async function withServer(run: (url: string) => Promise<void>): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use('/api/dashboard', dashboardRouter);
  app.use((error: Error & { status?: number; issues?: unknown }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (error instanceof ApiError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    if ('issues' in error && Array.isArray(error.issues)) {
      res.status(400).json({ error: '参数校验失败' });
      return;
    }
    res.status(error.status ?? 500).json({ error: error.message });
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

describe('首页年费逐笔确认', () => {
  const cards = [card(1, '招商银行', '3096'), card(2, '招商银行', '8855')];
  const charge = (sequence: number, cardId: number, amount: number, description = '信用卡年费') => ({
    sequence, cardId, cardLast4: cards[cardId - 1].cardLast4, bankName: '招商银行', dateText: '08/05', description, amount, currency: 'CNY',
  });
  const merged = bill(2, { annualFeeAmount: 500, cards: [{cardId:2}], transactions: [
    charge(3, 2, 200), charge(1, 1, 300), charge(2, 2, 400, '年费退还'),
  ] });
  let stored: string | null;
  beforeEach(() => {
    vi.clearAllMocks(); stored = null;
    prisma.card.findMany.mockResolvedValue(cards);
    prisma.bill.findMany.mockResolvedValue([merged, bill(3, { cardId: 2, currency: 'USD', annualFeeAmount: 12 })]);
    prisma.customReminder.findMany.mockResolvedValue([]);
    prisma.customReminderOccurrence.findMany.mockResolvedValue([]);
    prisma.emailAccount.findMany.mockResolvedValue([]);
    prisma.appSetting.findUnique.mockImplementation(async () => stored == null ? null : { value: stored });
    prisma.appSetting.createMany.mockImplementation(async ({ data }) => {
      if (stored != null) return {count:0};
      stored = data[0].value; return {count:1};
    });
    prisma.appSetting.updateMany.mockImplementation(async ({ where, data }) => {
      if (stored !== where.value) return {count:0};
      stored = data.value; return {count:1};
    });
  });

  it('原已读游标继续有效，部分还款和已还沿用原口径', () => {
    const old = { createdAt: bill(1).createdAt, billId: 1 };
    const value = serializeAnnualFeeNoticeCursor(old);
    expect(value).toBe('2026-08-01T01:00:00.000Z|00000000000000000001');
    expect(parseAnnualFeeNoticeCursor(value)).toEqual(old);
    expect(parseAnnualFeeNoticeCursor('坏游标')).toBeNull();
    expect(nextAnnualFee([bill(1), bill(2, {paidStatus:'partial'}), bill(3, {paidStatus:'paid'})], cards, old)).toBeNull();
  });

  it('一张合并账单里的两笔扣费分别保留卡号、币种、金额；中途刷新仍只显示未确认的下一笔', () => {
    const first = nextAnnualFee([merged], cards, null)!;
    expect(first.notice).toMatchObject({billId:2, bankName:'招商银行', cardTail:'3096', currency:'CNY', amount:300});
    const at = parseAnnualFeeNoticeCursor(serializeAnnualFeeNoticeCursor(first.after));
    const second = nextAnnualFee([merged], cards, at)!;
    expect(second.notice).toMatchObject({billId:2, cardTail:'8855', amount:200});
    expect(second.notice.chargeKey).not.toBe(first.notice.chargeKey);
    expect(second.after.chargeKey).toBeUndefined();
    expect(nextAnnualFee([merged], cards, second.after)).toBeNull();
  });

  it('同卡同日同额的两条真实扣费也需逐笔确认；不把来源卡尾换成承接卡尾', () => {
    const row = { ...charge(0,1,30), cardId:null, cardLast4:'7777' };
    const source = bill(1, { annualFeeAmount:60, transactions:[row,{...row,sequence:1}] });
    const first = nextAnnualFee([source],cards,null)!;
    const second = nextAnnualFee([source],cards,first.after)!;
    expect(first.notice.cardTail).toBe('7777');
    expect(first.notice.chargeKey).not.toBe(second.notice.chargeKey);
    expect(second.notice.amount).toBe(30);
  });

  it('旧汇总没有交易明细时复用账单金额，合并账单不猜收费卡', () => {
    expect(nextAnnualFee([bill(1)],cards,null)?.notice).toMatchObject({cardTail:'3096',amount:100});
    expect(nextAnnualFee([bill(1,{cards:[{cardId:2}]})],cards,null)?.notice.cardTail).toBeNull();
  });

  describe('同一账单的全额年费减免', () => {
    const cib = [card(1, '兴业银行', '1234')];
    const fee = { ...charge(2, 1, 500, '年费'), bankName: '兴业银行', cardLast4: '1234',
      dateText: '2024-12-25', transactionDate: new Date('2024-12-25T00:00:00+08:00'), sourceCardLast4: null };
    const refund = { ...fee, sequence: 1, amount: -500, description: '符合条件减免年费' };
    const reversal = { ...refund, description: '帐户/卡服务费用冲正' };
    const statement = (...transactions: unknown[]) => bill(1, { period: '2024-12', annualFeeAmount: 500, transactions });

    it('单卡抬头足以归属，减免排在扣款之前或之后都不回退到旧汇总', () => {
      for (const credit of [refund, reversal]) {
        expect(nextAnnualFee([statement(credit, fee)], cib, null)).toBeNull();
        expect(nextAnnualFee([statement(fee, { ...credit, sequence: 3 })], cib, null)).toBeNull();
      }
      expect(nextAnnualFee([statement(fee, refund), bill(2)], cib, null)?.notice.billId).toBe(2);
      expect(nextAnnualFee([statement(refund)], cib, null)?.notice.amount).toBe(500);
    });

    it.each([
      ['民生银行', '年费撤销'], ['民生银行', '调减年费KF'], ['邮储银行', '年费'],
      ['兴业银行', '调减白金卡首年年费'], ['招商银行', '年费调减'], ['招商银行', '服务事件年费调减'],
      ['农业银行', '年费贷调（客服）20250101'], ['建设银行', '202501年费自动冲减'],
      ['北京银行', '兑换已出年费'], ['华夏银行', '积分换年费'], ['中国银行', '积分兑换年费'],
      ['交通银行', '年费返还 年费返还'], ['广发银行', '（返还）年费返还'], ['中信银行', '冲减年费'],
      ['长沙银行', '人工调帐-调减年费'], ['平安银行', '年费撤销'],
    ])('%s 的“%s”确有等额入账，同一账单跨日可抵扣原卡年费', (bankName, description) => {
      const debit = { ...charge(1, 2, 329.90, '附属卡年费'), bankName, sourceCardLast4: '8855' };
      const credit = { ...debit, sequence: 2, description, amount: '-329.90', dateText: '08/13' };
      const combined = bill(2, { annualFeeAmount: 329.90, cards: [{cardId: 2}], transactions: [debit, credit] });
      expect(nextAnnualFee([combined], cards, null)).toBeNull();
    });

    it.each([
      ['同额还款', { ...refund, description: '还款' }],
      ['普通退款', { ...refund, description: '费用返还' }],
      ['活动返现', { ...refund, description: '免年费活动返现' }],
      ['零元刷免', { ...refund, amount: 0, description: '消费6次免年费500元' }],
      ['部分退回', { ...refund, amount: -499.99 }],
      ['不同币种', { ...refund, currency: 'USD' }],
      ['不同原卡', { ...refund, sourceCardLast4: '4321' }],
      ['不同归属', { ...refund, cardId: 2 }],
      ['冲正不同日', { ...reversal, transactionDate: new Date('2024-12-26T00:00:00+08:00') }],
      ['冲正缺日期', { ...reversal, transactionDate: null, dateText: null }],
    ] as const)('%s 时仍提示原扣款', (_, credit) => {
      expect(nextAnnualFee([statement(fee, credit)], cib, null)?.notice.amount).toBe(500);
    });

    it('泛称冲正只认兴业唯一配对，其他银行、存在独立服务费或多个候选时保留提醒', () => {
      const otherBank = [fee, reversal].map(row => ({ ...row, bankName: '北京银行' }));
      expect(nextAnnualFee([statement(...otherBank)], [card(1, '北京银行', '1234')], null)).not.toBeNull();
      const otherFee = { ...fee, sequence: 3, description: '帐户/卡服务费用' };
      expect(nextAnnualFee([statement(fee, reversal, otherFee)], cib, null)).not.toBeNull();
      expect(nextAnnualFee([statement(fee, refund, reversal)], cib, null)).not.toBeNull();
      const duplicate = statement(fee, { ...fee, sequence: 3 }, refund);
      const first = nextAnnualFee([duplicate], cib, null)!;
      expect(nextAnnualFee([duplicate], cib, first.after)?.notice.amount).toBe(500);
    });

    it('一张卡跨期不抵扣，合并账单不靠优先显示卡或相同的展示卡尾抵扣', () => {
      const other = bill(2, { annualFeeAmount: null, transactions: [refund] });
      expect(nextAnnualFee([statement(fee), other], cib, null)?.notice.billId).toBe(1);
      const debit = charge(1, 1, 300);
      const credit = charge(2, 1, -300, '年费退还');
      for (const [a, b] of [[null, null], ['3096', null], ['7777', '8855'], ['0000', '0000']]) {
        const transactions = [{ ...debit, sourceCardLast4: a }, { ...credit, sourceCardLast4: b }];
        expect(nextAnnualFee([{ ...merged, transactions }], cards, null)?.notice.amount).toBe(300);
      }
    });

    it('同额无尾扣款可能属于退款卡，已知是另一张卡时只保留另一笔', () => {
      const debit = { ...charge(1, 2, 300), sourceCardLast4: '8855' };
      const credit = { ...debit, sequence: 3, amount: -300, description: '年 费退还' };
      const unknown = charge(2, 1, 300);
      const ambiguous = { ...merged, transactions: [debit, unknown, credit] };
      const first = nextAnnualFee([ambiguous], cards, null)!;
      expect(first.notice.cardTail).toBe('8855');
      expect(nextAnnualFee([ambiguous], cards, first.after)?.notice.cardTail).toBe('3096');
      const known = { ...merged, transactions: [debit, { ...unknown, sourceCardLast4: '3096' }, credit] };
      expect(nextAnnualFee([known], cards, null)?.notice.cardTail).toBe('3096');
    });

    it('手机卡仅忽略与原卡尾一致的展示后缀，不能用实体主卡覆盖原卡归属', () => {
      const mobile = { ...charge(1, 1, 200), bankName: '工商银行', sourceCardLast4: '4321',
        description: '年费（手机信用卡尾号 4321）' };
      const credit = { ...mobile, sequence: 2, amount: -200, description: '年费退还（手机信用卡尾号 4321）' };
      const bankCards = [card(1, '工商银行', '3096')];
      expect(nextAnnualFee([statement(mobile, credit)], bankCards, null)).toBeNull();
      const other = { ...credit, description: '年费退还（手机信用卡尾号 8765）' };
      expect(nextAnnualFee([statement(mobile, other)], bankCards, null)).not.toBeNull();
      expect(nextAnnualFee([statement(mobile, { ...other, sourceCardLast4: '8765' })], bankCards, null)).not.toBeNull();
    });

    it('补入减免后，旧确认仍能定位，跳过已抵消的首尾两笔，其他扣款的确认标识保持不变', () => {
      const debits = [500, 200, 100, 50].map((amount, index) => ({ ...fee, sequence: index + 1, amount }));
      const original = statement(...debits);
      const first = nextAnnualFee([original], cib, null)!;
      const second = nextAnnualFee([original], cib, first.after)!;
      const third = nextAnnualFee([original], cib, second.after)!;
      const updated = statement(...debits, { ...refund, sequence: 5 }, { ...refund, sequence: 6, amount: -50 });
      expect(nextAnnualFee([updated], cib, null)?.notice).toEqual(second.notice);
      expect(nextAnnualFee([updated], cib, first.after)?.notice).toEqual(second.notice);
      const last = nextAnnualFee([updated], cib, second.after)!;
      expect(last.notice).toEqual(third.notice);
      expect(last.after.chargeKey).toBeUndefined();
      expect(nextAnnualFee([updated], cib, last.after)).toBeNull();
    });

    it('页面打开后出现冲正，旧按钮不能替下一笔确认，刷新与确认都读取冲正及原卡信息', async () => {
      const original = nextAnnualFee([statement(fee)], cib, null)!.notice;
      prisma.card.findMany.mockResolvedValue(cib);
      prisma.bill.findMany.mockResolvedValue([statement(reversal, fee), bill(2)]);
      await withServer(async url => {
        const response = await fetch(url + '/api/dashboard/annual-fee-notice/acknowledge', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ billId: original.billId, chargeKey: original.chargeKey }),
        });
        expect(await response.json()).toEqual({ ok: true, updated: false });
        expect(stored).toBeNull();
        const summary = await fetch(url + '/api/dashboard/summary');
        expect(await summary.json()).toMatchObject({ annualFeeNotice: { billId: 2, amount: 100 } });
      });
      const [[ack], [summary]] = prisma.bill.findMany.mock.calls;
      expect(ack.select.transactions).toEqual(summary.include.transactions);
      expect(ack.select.transactions).toMatchObject({
        where: { OR: [{ AND: [{ description: { contains: '年' } }, { description: { contains: '费' } }] },
          { bankName: '兴业银行', description: { contains: '帐户/卡服务费用' } }] },
        select: { sourceCardLast4: true, transactionDate: true },
      });
    });
  });

  it('显示后账单变为已还时，旧按钮不能替下一张账单确认', async () => {
    const notice = nextAnnualFee([merged], cards, null)!.notice;
    prisma.bill.findMany.mockResolvedValue([{ ...merged, paidStatus: 'paid' }, bill(3)]);
    await withServer(async url => {
      const result = await fetch(url + '/api/dashboard/annual-fee-notice/acknowledge', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ billId: notice.billId, chargeKey: notice.chargeKey }),
      });
      expect(await result.json()).toEqual({ ok: true, updated: false });
    });
    expect(stored).toBeNull();
  });

  it('汇总每次仅返回当前扣费；浏览不推进、过期按钮不能确认下一笔或跨账单确认', async () => {
    await withServer(async url => {
      const read = async () => {
        const response = await fetch(url + '/api/dashboard/summary');
        expect(response.status).toBe(200);
        return ((await response.json()) as { annualFeeNotice: AnnualFeeNotice | null }).annualFeeNotice;
      };
      const confirm = async (item: {billId:number;chargeKey:string}) => (await fetch(url+'/api/dashboard/annual-fee-notice/acknowledge',{
        method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({billId:item.billId,chargeKey:item.chargeKey}),
      })).json() as Promise<{ updated: boolean }>;
      const first = (await read())!;
      expect(await read()).toEqual(first);
      expect(first).toMatchObject({cardTail:'3096',amount:300});
      expect(await confirm({...first,billId:3})).toMatchObject({updated:false});
      const clicks = await Promise.all([confirm(first),confirm(first)]);
      expect(clicks.filter(r=>r.updated)).toHaveLength(1);
      const second = (await read())!;
      expect(second).toMatchObject({billId:2,cardTail:'8855',amount:200});
      expect(await confirm(first)).toMatchObject({updated:false});
      expect(await read()).toEqual(second);
      expect(await confirm(second)).toMatchObject({updated:true});
      const last = (await read())!;
      expect(last).toMatchObject({billId:3,currency:'USD',amount:12});
      await confirm(last);
      expect(await read()).toBeNull();
      expect(parseAnnualFeeNoticeCursor(stored)).toEqual({createdAt:bill(3).createdAt,billId:3});
    });
  });

  it('承接卡已自动隐藏但合并账单关联可见卡时，汇总返回年费提示且可正常确认', async () => {
    const hiddenOwner = { ...card(1, '招商银行', '----'), hidden: true };
    const visiblePeer = card(2, '招商银行', '8855');
    const hiddenOwnerMerged = bill(5, {
      cardId: 1,
      annualFeeAmount: 200,
      cards: [{ cardId: 2, card: visiblePeer }],
      card: hiddenOwner,
      transactions: [charge(1, 2, 200)],
    });
    prisma.card.findMany.mockResolvedValue([visiblePeer]);
    prisma.bill.findMany.mockResolvedValue([hiddenOwnerMerged]);
    await withServer(async url => {
      const sumRes = await fetch(url + '/api/dashboard/summary');
      const sumBody = (await sumRes.json()) as { annualFeeNotice: AnnualFeeNotice | null };
      expect(sumBody.annualFeeNotice).toMatchObject({ billId: 5, cardTail: '8855', amount: 200 });

      const ackRes = await fetch(url + '/api/dashboard/annual-fee-notice/acknowledge', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ billId: 5, chargeKey: sumBody.annualFeeNotice!.chargeKey }),
      });
      expect(await ackRes.json()).toEqual({ ok: true, updated: true });

      const afterRes = await fetch(url + '/api/dashboard/summary');
      const afterBody = (await afterRes.json()) as { annualFeeNotice: AnnualFeeNotice | null };
      expect(afterBody.annualFeeNotice).toBeNull();
    });
  });
});

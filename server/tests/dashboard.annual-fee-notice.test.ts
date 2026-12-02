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

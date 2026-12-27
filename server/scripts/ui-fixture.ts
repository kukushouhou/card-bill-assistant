/** 浏览器验收专用：全部业务事实为合成数据，数据库入口严格替换为内存代理。 */
import path from 'node:path';
import fs from 'node:fs/promises';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const storage = process.env.UI_FIXTURE_STORAGE || path.join(root, '.ui-fixture');
const fixturePort = Number(process.env.UI_FIXTURE_PORT || 4173);
await fs.mkdir(storage, { recursive: true });
process.env.SKIN_STORAGE_DIR = path.join(storage, 'skins');
process.env.JWT_SECRET = 'local-ui-fixture-not-a-real-account';
process.env.NODE_ENV = 'development';
const date = (value: string) => new Date(value + 'T00:00:00+08:00');
const todayText = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
const month = todayText.slice(0, 7);
const prevTotalMonths = Number(todayText.slice(0, 4)) * 12 + (Number(todayText.slice(5, 7)) - 1) - 1;
const period = `${Math.floor(prevTotalMonths / 12)}-${String((prevTotalMonths % 12) + 1).padStart(2, '0')}`;
const cardRows = ['0988', '2233', '6677', '8899', '8855'].map((tail, i) => ({
  id: i + 1, bankName: i < 4 ? '交通银行' : '中信银行', cardLast4: tail, displayLast4: tail,
  holderName: '示例持卡人', nickname: i === 0 ? '日常消费' : null, currency: 'CNY', statementDay: 10,
  dueRule: 'offset', dueDay: null, dueOffsetDays: 25, remindDaysBefore: [3, 1, 0],
  annualFeeDate: null, annualFeeDateManual: false, businessRole: 'standalone', businessPrimaryId: null,
  businessPrimaryCardId: null, businessPrimaryCardLast4: null, billingEditable: true, businessGroupMembers: [],
  source: 'email', status: 'active', hidden: false, hasSecret: i === 0,
  cardNoFullEnc: i === 0 ? Buffer.from('fixture-enc') : null, expDateEnc: i === 0 ? Buffer.from('fixture-enc') : null, cvvEnc: i === 0 ? Buffer.from('fixture-enc') : null,
  groupCardIds: i < 4 ? [1, 2, 3, 4] : [5],
  priority: 0, isPrimary: i === 0 || i === 4, primaryManual: false, isBillOwner: i < 2, createdAt: date('2025-01-01'),
}));
let bills: any[] = [
  { id: 101, cardId: 1, period, amount: 8.8, currency: 'CNY', cards: [] },
  { id: 102, cardId: 2, period, amount: 34.6, currency: 'CNY', cards: [] },
  { id: 103, cardId: 1, period, amount: 12.6, currency: 'USD', cards: [{ cardId: 4 }] },
  { id: 104, cardId: 5, period, amount: 1280, currency: 'CNY', cards: [] },
].map(bill => ({ ...bill, statementDate: date(period + '-10'), dueDate: date(todayText), minAmount: .44, paidStatus: 'unpaid', paidAmount: null, paidAt: null, hasDetails: bill.id !== 102, annualFeeAmount: null, source: 'email' }));
for (let i = 0; i < 8; i++) {
  const historic = i < 4 ? '2026-07' : '2025-12';
  bills.push({ id: 200 + i, cardId: i % 4 + 1, period: historic, statementDate: date(historic + '-10'), dueDate: date(historic + '-28'), amount: (i + 1) * 120.1, minAmount: 1, currency: i === 3 ? 'USD' : 'CNY', paidStatus: 'paid', paidAmount: (i + 1) * 120.1, paidAt: date(historic + '-28'), hasDetails: true, annualFeeAmount: null, source: 'email', cards: [] });
}
const withCard = (bill: any) => ({ createdAt: bill.statementDate, mailLogId: bill.id, ...bill, card: cardRows.find(card => card.id === bill.cardId), cards: bill.cards.map((link: any) => ({ ...link, card: cardRows.find(card => card.id === link.cardId) })) });
let transactions = bills.filter(bill => bill.hasDetails).flatMap(bill => [
  { id: bill.id * 10, billId: bill.id, cardId: bill.cardId, cardLast4: cardRows[bill.cardId - 1].cardLast4, bankName: cardRows[bill.cardId - 1].bankName, dateText: '07/28', transactionDate: date('2026-07-28'), description: '日常消费 · 超市', amount: bill.amount, currency: bill.currency, originalAmount: null, originalCurrency: null, sequence: 1 },
  { id: bill.id * 10 + 1, billId: bill.id, cardId: bill.cardId, cardLast4: cardRows[bill.cardId - 1].cardLast4, bankName: cardRows[bill.cardId - 1].bankName, dateText: null, transactionDate: null, description: '账单调整', amount: -.1, currency: bill.currency, originalAmount: null, originalCurrency: null, sequence: 2 },
]);
transactions.push({ id: 9999, billId: null as any, cardId: 2, cardLast4: '2233', bankName: '交通银行', dateText: null, transactionDate: new Date(todayText + 'T14:26:18+08:00'), description: '未出账消费', amount: 23.5, currency: 'CNY', originalAmount: null, originalCurrency: null, sequence: 1 });
let occurrences: any[] = [
  { id: 1, name: '每月房租', businessType: 'fixed_bill', amount: 2800, status: 'open' },
  { id: 2, name: '电费', businessType: 'dynamic_bill', amount: null, status: 'open' },
  { id: 3, name: '检查订阅续费', businessType: 'general', amount: null, status: 'open' },
  { id: 4, name: '更新家庭清单', businessType: 'general', amount: null, status: 'completed' },
].map(item => ({ ...item, reminderId: item.id, targetDate: date(todayText), availableDate: date(todayText), daysBefore: [0], completedAt: item.status === 'completed' ? date(todayText) : null, suspended: false, note: null, reminder: { enabled: true } }));
// 月末三天沿用产品的倒数日规则，让示例账单和今日待办使用同一目标日期。
const calendarDay = Number(todayText.slice(-2));
const monthEnd = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
const scheduledDay = calendarDay <= 28 ? calendarDay : 31 - (monthEnd - calendarDay);
let reminders = occurrences.map(item => ({ id: item.id, name: item.name, businessType: item.businessType, type: 'monthly', interval: 1, anchorDate: date(todayText), dayOfMonth: scheduledDay, dayOfWeek: null, monthOfYear: null, specificDate: null, daysBefore: [3, 0], fixedAmount: item.amount, enabled: true, note: null, nextDates: [todayText], nextOccurrences: [], openOccurrenceCount: 1 }));
const stored: Record<string, string> = JSON.parse(await fs.readFile(path.join(storage, 'settings.json'), 'utf8').catch(() => '{}'));
if (!('dashboard.cfg.tour' in stored)) {
  stored['dashboard.cfg.tour'] = 'pc_custom,mob_custom,bills,txs,mob_more,cards';
}
const matchesTransaction = (row: typeof transactions[number], where: any): boolean => {
  if (where.AND && !where.AND.every((condition: any) => matchesTransaction(row, condition))) return false;
  if (where.OR && !where.OR.some((condition: any) => matchesTransaction(row, condition))) return false;
  // 此合成样本没有账户共享行，空关联条件仍须参与 AND / OR 筛选。
  if (where.statementMailLogId != null || where.statementMailLog) return false;
  if (where.billId === null && row.billId != null) return false;
  if (typeof where.billId === 'number' && row.billId !== where.billId) return false;
  if (where.billId?.not === null && row.billId == null) return false;
  if (where.cardId === null && row.cardId != null) return false;
  if (where.card?.hidden !== undefined) {
    const c = cardRows.find(card => card.id === row.cardId);
    if (!c || c.hidden !== where.card.hidden) return false;
  }
  if (where.cardId?.in && !where.cardId.in.includes(row.cardId)) return false;
  if (typeof where.cardId === 'number' && row.cardId !== where.cardId) return false;
  if (where.bill) {
    const b = bills.find(bill => bill.id === row.billId);
    if (!b) return false;
    if (typeof where.bill.period === 'string' && b.period !== where.bill.period) return false;
    if (where.bill.period?.gte && b.period < where.bill.period.gte) return false;
    if (where.bill.paidStatus?.not && b.paidStatus === where.bill.paidStatus.not) return false;
    if (where.bill.card?.hidden !== undefined) {
      const owner = cardRows.find(c => c.id === b.cardId);
      if (!owner || owner.hidden !== where.bill.card.hidden) return false;
    }
  }
  if (where.amount?.gt != null && row.amount <= where.amount.gt) return false;
  if (typeof where.currency === 'string' && row.currency !== where.currency) return false;
  if (where.currency?.not && row.currency === where.currency.not) return false;
  if (where.bankName && row.bankName !== where.bankName) return false;
  if (where.description?.contains && !row.description.includes(where.description.contains)) return false;
  if (where.transactionDate?.gte && (!row.transactionDate || row.transactionDate < where.transactionDate.gte)) return false;
  if (where.transactionDate?.lt && (!row.transactionDate || row.transactionDate >= where.transactionDate.lt)) return false;
  return true;
};
const transactionMatch = (where: any = {}) => transactions.filter(row => matchesTransaction(row, where));
const delegates: Record<string, any> = {
  admin: { findUnique: async ({ where }: any) => where.id === 1 ? { id: 1, username: 'admin' } : null },
  card: {
    findMany: async ({ where }: any = {}) =>
      cardRows.filter((c) => {
        if (where?.hidden !== undefined && c.hidden !== where.hidden) return false;
        if (where?.status && c.status !== where.status) return false;
        if (typeof where?.id === 'number' && c.id !== where.id) return false;
        if (Array.isArray(where?.id?.in) && !where.id.in.includes(c.id)) return false;
        if (where?.bankName && c.bankName !== where.bankName) return false;
        return true;
      }),
    findUnique: async ({ where }: any) => cardRows.find(c => c.id === where.id) ?? null,
  },
  bill: { findMany: async ({ where, include, select }: any = {}) => bills
    .filter(b => {
      if (where?.source && b.source !== where.source) return false;
      if (typeof where?.paidStatus === 'string' && b.paidStatus !== where.paidStatus) return false;
      if (where?.paidStatus?.not && b.paidStatus === where.paidStatus.not) return false;
      if (Array.isArray(where?.paidStatus?.notIn) && where.paidStatus.notIn.includes(b.paidStatus)) return false;
      if (Array.isArray(where?.paidStatus?.in) && !where.paidStatus.in.includes(b.paidStatus)) return false;
      if (where?.annualFeeAmount?.gt != null && Number(b.annualFeeAmount ?? 0) <= where.annualFeeAmount.gt) return false;
      if (where?.createdAt?.gte && (b.createdAt ?? b.statementDate) < where.createdAt.gte) return false;
      if (typeof where?.period === 'string' && b.period !== where.period) return false;
      if (Array.isArray(where?.period?.in) && !where.period.in.includes(b.period)) return false;
      if (where?.period?.gte && b.period < where.period.gte) return false;
      if (where?.card?.hidden !== undefined) {
        const owner = cardRows.find(c => c.id === b.cardId);
        if (!owner || owner.hidden !== where.card.hidden) return false;
      }
      if (Array.isArray(where?.OR)) {
        const matchOr = where.OR.some((cond: any) => {
          if (cond.cardId?.in) return cond.cardId.in.includes(b.cardId);
          if (cond.cards?.some?.cardId?.in) return (b.cards ?? []).some((link: any) => cond.cards.some.cardId.in.includes(link.cardId));
          if (cond.card?.hidden !== undefined) {
            const owner = cardRows.find(c => c.id === b.cardId);
            return Boolean(owner && owner.hidden === cond.card.hidden);
          }
          if (cond.cards?.some?.card?.hidden !== undefined) {
            return (b.cards ?? []).some((link: any) => {
              const linked = cardRows.find(c => c.id === link.cardId);
              return Boolean(linked && linked.hidden === cond.cards.some.card.hidden);
            });
          }
          return true;
        });
        if (!matchOr) return false;
      }
      return true;
    })
    .map(b => {
      const detail = include?.transactions ?? select?.transactions;
      return { ...withCard(b), transactions: detail ? transactionMatch({ ...detail.where, billId: b.id }) : undefined };
    }), findUnique: async ({ where }: any) => { const bill = bills.find(bill => bill.id === where.id); return bill ? withCard(bill) : null; } },
  billTransaction: {
    count: async ({ where }: any) => transactionMatch(where).length,
    findMany: async ({ where, orderBy, skip = 0, take = 100 }: any) => {
      const matched = [...transactionMatch(where)];
      if (orderBy) {
        matched.sort((a, b) => {
          const aTime = a.transactionDate ? a.transactionDate.getTime() : -Infinity;
          const bTime = b.transactionDate ? b.transactionDate.getTime() : -Infinity;
          if (aTime !== bTime) return bTime - aTime;
          const aStmt = bills.find((row) => row.id === a.billId)?.statementDate?.getTime() ?? -Infinity;
          const bStmt = bills.find((row) => row.id === b.billId)?.statementDate?.getTime() ?? -Infinity;
          if (aStmt !== bStmt) return bStmt - aStmt;
          if ((a.billId ?? -1) !== (b.billId ?? -1)) return (b.billId ?? -1) - (a.billId ?? -1);
          return (a.sequence ?? 0) - (b.sequence ?? 0);
        });
      }
      return matched.slice(skip, skip + take).map(row => ({
        ...row,
        statementMailLogId: null,
        card: cardRows.find(card => card.id === row.cardId) ?? null,
        bill: bills.find(bill => bill.id === row.billId) ? withCard(bills.find(bill => bill.id === row.billId)) : null,
      }));
    },
  },
  emailAccount: { findMany: async () => accounts },
  mailLog: { findMany: async () => [{ id: 1, status: 'matched', mailDate: date(todayText), bills: [{ id: 101 }], dailyTransactions: [{ id: 9999 }] }] },
  notificationChannel: { count: async () => channels.filter((c: any) => c.enabled !== false).length },
  notifyLog: { count: async () => 2 },
  // 这些示例期次已在内存中生成；盘点已配置提醒时仍返回对应规则。
  customReminder: { findMany: async (query?: { where?: unknown }) => query?.where ? [] : reminders },
  customReminderOccurrence: {
    findMany: async ({ where = {} }: any = {}) =>
      occurrences.filter((item) => {
        if (where.status && item.status !== where.status) return false;
        if (where.suspended !== undefined && item.suspended !== where.suspended) return false;
        if (where.suspended === undefined && item.suspended) return false;
        if (where.reminder?.enabled !== undefined) {
          const parent = reminders.find((r) => r.id === item.reminderId);
          const enabled = parent ? Boolean(parent.enabled) : Boolean(item.reminder?.enabled ?? true);
          if (enabled !== where.reminder.enabled) return false;
        }
        if (typeof where.businessType === 'string' && item.businessType !== where.businessType) return false;
        if (where.businessType?.in && !where.businessType.in.includes(item.businessType)) return false;
        if (where.availableDate?.lte && item.availableDate > where.availableDate.lte) return false;
        if (where.targetDate?.gte && item.targetDate < where.targetDate.gte) return false;
        if (where.targetDate?.lte && item.targetDate > where.targetDate.lte) return false;
        if (where.targetDate?.lt && item.targetDate >= where.targetDate.lt) return false;
        return true;
      }),
  },
  $transaction: async (ops: any) => Array.isArray(ops) ? Promise.all(ops) : ops(delegates),
  appSetting: {
    findMany: async ({ where }: any = {}) => {
      const prefix = where?.key?.startsWith;
      const keyIn = Array.isArray(where?.key?.in) ? where.key.in : null;
      const exactKey = typeof where?.key === 'string' ? where.key : null;
      return Object.entries(stored)
        .filter(([k]) => {
          if (exactKey != null && k !== exactKey) return false;
          if (keyIn && !keyIn.includes(k)) return false;
          if (prefix && !k.startsWith(prefix)) return false;
          return true;
        })
        .map(([key, value]) => ({ key, value }));
    },
    findUnique: async ({ where }: any) => where.key in stored ? { key: where.key, value: stored[where.key] } : null,
    deleteMany: async ({ where }: any) => {
      const keysToDelete: string[] =
        typeof where?.key === 'string'
          ? [where.key]
          : Array.isArray(where?.key?.in)
            ? where.key.in
            : [];
      let count = 0;
      for (const k of keysToDelete) {
        if (k in stored && (where?.value === undefined || stored[k] === where.value)) {
          delete stored[k];
          count++;
        }
      }
      if (count > 0) await fs.writeFile(path.join(storage, 'settings.json'), JSON.stringify(stored));
      return { count };
    },
    upsert: async ({ where, create, update }: any) => {
      stored[where.key] = where.key in stored ? update.value : create.value;
      await fs.writeFile(path.join(storage, 'settings.json'), JSON.stringify(stored));
      return { key: where.key, value: stored[where.key] };
    },
    createMany: async ({ data }: any) => {
      const fresh = data.filter((row: { key: string }) => !(row.key in stored));
      for (const row of fresh) stored[row.key] = row.value;
      await fs.writeFile(path.join(storage, 'settings.json'), JSON.stringify(stored));
      return { count: fresh.length };
    },
    updateMany: async ({ where, data }: any) => {
      if (stored[where.key] !== where.value) return { count: 0 };
      stored[where.key] = data.value;
      await fs.writeFile(path.join(storage, 'settings.json'), JSON.stringify(stored));
      return { count: 1 };
    },
  },
};
// 未声明的数据库调用直接失败，绝不会退回真实数据库。
(globalThis as any).prisma = new Proxy(delegates, { get(target, key: string) { if (!(key in target)) throw new Error('验收桩未定义数据库调用：' + key); return target[key]; } });
const { default: dashboardRouter } = await import('../src/routes/dashboard.routes');
const { default: settingsRouter } = await import('../src/routes/settings.routes');
const { default: agendaRouter } = await import('../src/routes/agenda.routes');
const { default: transactionsRouter } = await import('../src/routes/transactions.routes');
const { default: skinRouter } = await import('../src/routes/skins.routes');
const { activeSkin, skins } = await import('../src/modules/skins/service');
const { loadLedgerData } = await import('../src/modules/bills/ledger-data');
const { summarizeAgenda, billItem, cardBillView } = await import('../src/modules/bills/agenda');
const { listNotificationProviderDefinitions } = await import('../src/notify/registry');
const { monthParts } = await import('../src/lib/dates');
const app = express(); app.use(express.json()); app.use(cookieParser());
let authed = process.env.UI_FIXTURE_FRESH !== '1'; let installed = process.env.UI_FIXTURE_FRESH !== '1'; let upgrade: any = null; let failNext: string | null = null;
const signed = jwt.sign({ sub: '1', username: 'admin' }, process.env.JWT_SECRET, { expiresIn: '7d' });
app.use((req, res, next) => { if (authed) req.cookies.drc_token = signed; if (failNext && req.path === failNext) { failNext = null; res.status(503).json({ error: '请求暂时失败，请重试' }); } else next(); });
app.post('/__fixture', (req, res) => {
  if (req.body.reset) {
    bills = structuredClone(initialData.bills); transactions = structuredClone(initialData.transactions); occurrences = structuredClone(initialData.occurrences); reminders = structuredClone(initialData.reminders); cardRows.splice(0, cardRows.length, ...structuredClone(initialData.cards)); accounts = structuredClone(initialData.accounts); historyByAccount = structuredClone(initialData.historyByAccount); channels = []; channelSequence = 0; notificationSends = [];
    for (const k of Object.keys(stored)) {
      if (k.startsWith('dashboard.cfg.') || k.startsWith('dashboard.fee.') || k === 'annualFeeNoticeReadThrough' || k === 'annualFeeNotice.cursor') delete stored[k];
    }
    stored['dashboard.cfg.tour'] = 'pc_custom,mob_custom,bills,txs,mob_more,cards';
  }
  if (req.body.historyState && typeof req.body.historyState === 'object') {
    const targetId = Number(req.body.historyAccountId || 1);
    historyByAccount[targetId] = { ...emptyHistory(), ...req.body.historyState };
  }
  if ('tourSeen' in req.body) {
    const val = Array.isArray(req.body.tourSeen) ? req.body.tourSeen.join(',') : String(req.body.tourSeen ?? '');
    if (val) stored['dashboard.cfg.tour'] = val;
    else delete stored['dashboard.cfg.tour'];
  }
  // 年费回归样本按需启用，保持其他页面验收的默认数据不变。
  if (req.body.annualFees) {
    for (const [id, amount] of [[101, 0], [102, 20], [103, 12.6], [104, 200]]) {
      bills.find(bill => bill.id === id).annualFeeAmount = amount;
    }
    const source = transactions.find(row => row.billId === 104)!;
    transactions = transactions.filter(row => row.billId !== 104);
    transactions.push(...[
      { description: '信用卡年费', amount: 200 },
      { description: '年费退还', amount: -200 },
      { description: '年费返还', amount: 200 },
      { description: '年费冲正', amount: 200 },
      { description: '年费减免', amount: 200 },
      { description: '年费', amount: 0 },
      { description: '日常消费', amount: 1080 },
    ].map((row, index) => ({ ...source, ...row, id: 1040 + index, sequence: index + 1 })));
  }
  if (req.body.dashboardFeeExample === 'waived') {
    // 同一账单有两笔已退年费和一笔实际扣费。让真实的首页查询、确认和明细路由共同读取。
    const bill = bills.find(row => row.id === 104)!;
    const source = transactions.find(row => row.billId === bill.id)!;
    cardRows[bill.cardId - 1].bankName = '兴业银行';
    bill.annualFeeAmount = 900;
    transactions = transactions.filter(row => row.billId !== bill.id);
    transactions.push(...[
      { description: '符合条件减免年费', amount: -500 },
      { description: '年费', amount: 500 },
      { description: '帐户/卡服务费用冲正', amount: -300 },
      { description: '年费', amount: 300 },
      { description: '年费', amount: 100 },
      { description: '日常消费', amount: bill.amount - 100 },
    ].map((row, index) => ({ ...source, ...row, id: 1040 + index, sequence: index + 1, bankName: '兴业银行',
      dateText: period + '-10', transactionDate: bill.statementDate })));
  }
  if (req.body.dashboardFeeExample === 'single' || req.body.dashboardFeeExample === 'same-bill') {
    const bill = bills.find(row => row.id === 101)!;
    const charges = req.body.dashboardFeeExample === 'single' ? [[1, 100]] : [[1, 100], [2, 200]];
    bill.annualFeeAmount = charges.reduce((sum, [,amount]) => sum + amount, 0);
    bill.amount = 8.8 + bill.annualFeeAmount;
    bill.cards = charges.slice(1).map(([cardId]) => ({ cardId }));
    const source = transactions.find(row => row.billId === bill.id)!;
    for (const [index, [cardId, amount]] of charges.entries()) {
      transactions.push({ ...source, id: 5000 + index, sequence: 10 + index, cardId,
        cardLast4: cardRows[cardId - 1].cardLast4, description: '信用卡年费', amount });
    }
  }
  if ('authed' in req.body) authed = req.body.authed;
  if ('installed' in req.body) installed = req.body.installed;
  if ('upgrade' in req.body) upgrade = req.body.upgrade;
  if ('failNext' in req.body) failNext = req.body.failNext;
  res.json({ ok: true });
});
app.get('/api/app', async (_req, res) => res.json({ name: '守候信用卡小管家', version: APP_VERSION, skin: await activeSkin() }));
app.get('/api/upgrades/latest-result', (_req, res) => res.json(null));
app.get('/api/setup/status', (_req, res) => res.json({ installed, dbOk: true, installedAt: installed ? '2026-01-01' : null, notificationProviders: listNotificationProviderDefinitions() }));
app.post('/api/setup/install', async (req, res) => { installed = true; authed = false; delete stored['dashboard.cfg.tour']; if (req.body.skinId) await delegates.appSetting.upsert({ where: { key: 'appearance.skin' }, create: { value: JSON.stringify({ id: req.body.skinId, version: '1.0.0' }) }, update: { value: JSON.stringify({ id: req.body.skinId, version: '1.0.0' }) } }); res.json({ ok: true }); });
app.get('/api/auth/me', (_req, res) => authed ? res.json({ username: 'admin', pin: { hasPin: true, locked: false, lockedUntil: null } }) : res.status(401).json({ error: '未登录' }));
app.post('/api/auth/login-challenge', (_req, res) => res.json({ required: false }));
app.post('/api/auth/login', (_req, res) => { authed = true; res.json({ ok: true }); });
app.post('/api/auth/logout', (_req, res) => { authed = false; res.json({ ok: true }); });
app.post('/api/auth/pin/verify', (_req, res) => res.json({ ok: true }));
app.post('/api/auth/password', (_req, res) => res.json({ ok: true }));
app.get('/api/upgrades', (_req, res) => res.json(upgrade));
app.use('/api/skins', skinRouter); app.use('/api/agenda', agendaRouter); app.use('/api/transactions', transactionsRouter);
app.get('/api/cards', async (_req, res) => {
  const ledger = (await loadLedgerData()).rows;
  res.json(cardRows.map(card => { const rows = ledger.filter(bill => bill.cardId === card.id && bill.period === period); const row = rows[0]; return { ...card, currentCycle: { period, statementDate: row?.statementDate ?? date(period + '-10'), dueDate: row?.dueDate ?? date(todayText), hasBill: !!row?.id, missing: !row?.id, amount: row?.amount ?? null, minAmount: row?.minAmount ?? null, paidStatus: row?.paidStatus ?? null, currency: 'CNY', billCount: rows.length, unpaidBillCount: rows.filter(bill => bill.paidStatus !== 'paid').length, cardTails: [card.cardLast4] } }; }));
});
app.put('/api/cards/:id', (req, res) => { Object.assign(cardRows.find(card => card.id === Number(req.params.id))!, req.body); res.json({ ok: true }); });
app.post('/api/cards/:id/secret/view', (_req, res) => res.json({ cardNoFull: '4111111111110988', expDate: '12/29', cvv: '123' }));
app.put('/api/bills/:id/paid', (req, res) => {
  const bill = bills.find(bill => bill.id === Number(req.params.id));
  if (!bill) { res.status(404).json({ error: '账单不存在' }); return; }
  const action = req.body.action;
  const rawPaid = req.body.paidAmount != null ? Number(req.body.paidAmount) : null;
  if (action === 'unpaid' || (action === 'partial' && rawPaid === 0)) {
    bill.paidStatus = 'unpaid';
    bill.paidAmount = null;
    bill.paidAt = null;
  } else if (action === 'full' || (action === 'partial' && rawPaid != null && bill.amount != null && rawPaid >= Number(bill.amount))) {
    bill.paidStatus = 'paid';
    bill.paidAmount = bill.amount;
    bill.paidAt = date(todayText);
  } else {
    bill.paidStatus = 'partial';
    bill.paidAmount = rawPaid;
    bill.paidAt = date(todayText);
  }
  res.json({ ok: true });
});
app.post('/api/bills/mark', (req, res) => {
  const card = cardRows.find(c => c.id === Number(req.body?.cardId));
  if (!card || card.hidden) { res.status(404).json({ error: '卡档案不存在' }); return; }
  const mode = req.body?.mode ?? 'none';
  const cur = (req.body?.currency ?? card.currency ?? 'CNY').toUpperCase();
  const nextId = bills.reduce((m, b) => Math.max(m, b.id), 0) + 1;
  const amount = mode === 'none' ? 0 : Number(req.body?.amount ?? 0);
  const rawPaid = Number(req.body?.paidAmount ?? 0);
  const isPartialZero = mode === 'partial' && rawPaid === 0;
  const paidStatus = isPartialZero ? 'unpaid' : mode === 'partial' ? 'partial' : 'paid';
  const paidAmount = isPartialZero ? null : mode === 'partial' ? rawPaid : amount;
  bills.push({ id: nextId, cardId: card.id, period: req.body?.period ?? period, statementDate: date((req.body?.period ?? period) + '-10'), dueDate: date(todayText), amount, minAmount: null, currency: cur, paidStatus, paidAmount, paidAt: paidStatus === 'unpaid' ? null : date(todayText), hasDetails: false, annualFeeAmount: null, source: 'manual', cards: [] });
  res.status(201).json({ id: nextId });
});
app.delete('/api/bills/:id', (req, res) => { const id = Number(req.params.id); bills = bills.filter(bill => bill.id !== id); transactions = transactions.filter(row => row.billId !== id); res.json({ ok: true }); });
app.get('/api/bills/summary', async (_req, res) => { const rows = (await loadLedgerData()).rows; const sum = summarizeAgenda(rows.map(row => billItem(cardBillView(row)))); res.json({ ...sum, totalAmount: 3000, unpaidCount: 5, unpaidTotal: 1323.4, totalsByCurrency: sum.totalsByCurrency.map(item => ({ currency: item.currency, totalAmount: item.amount, unpaidCount: 4, unpaidTotal: item.amount })) }); });
app.get('/api/bills/trend', (req, res) => {
  const m = Math.min(60, Math.max(1, Number(req.query.months) || 6));
  const cur = typeof req.query.currency === 'string' && req.query.currency ? req.query.currency.toUpperCase() : 'CNY';
  const items = Array.from({ length: m }, (_, idx) => {
    const d = monthParts(date(todayText), -(m - 1 - idx));
    const p = `${d.year}-${String(d.month).padStart(2, '0')}`;
    const n = idx + 1;
    return {
      period: p,
      total: cur === 'USD' ? Number((n * 12.6).toFixed(2)) : n * 520 + (n % 2) * 300,
      count: cur === 'USD' ? 1 : n * 3,
    };
  });
  res.json({ months: m, currency: cur, currencies: ['CNY', 'USD'], items });
});
app.get('/api/reminders/custom', (_req, res) => res.json(reminders));
app.post('/api/reminders/custom/preview', (_req, res) => res.json({ dates: [todayText] }));
app.post('/api/reminders/custom', (req, res) => { const created = { ...req.body, id: Date.now(), nextDates: [todayText], nextOccurrences: [], openOccurrenceCount: 0 }; reminders.push(created); res.status(201).json({ id: created.id }); });
app.put('/api/reminders/custom/:id', (req, res) => {
  const id = Number(req.params.id);
  const target = reminders.find(item => item.id === id);
  if (!target) { res.status(404).json({ error: '提醒不存在' }); return; }
  const wasEnabled = Boolean(target.enabled);
  Object.assign(target, req.body);
  const nowEnabled = Boolean(target.enabled);
  for (const occ of occurrences) {
    if (occ.reminderId !== id) continue;
    occ.reminder = { enabled: nowEnabled };
    if (occ.status === 'open') {
      if (req.body.name !== undefined) occ.name = req.body.name;
      if (req.body.note !== undefined) occ.note = req.body.note || null;
      if (wasEnabled && !nowEnabled) occ.suspended = req.body.disableMode === 'suspend_open';
      else if (!wasEnabled && nowEnabled) occ.suspended = false;
    }
  }
  res.json({ ok: true });
});
app.delete('/api/reminders/custom/:id', (req, res) => {
  const id = Number(req.params.id);
  reminders = reminders.filter(item => item.id !== id);
  occurrences = occurrences.filter(item => !(item.reminderId === id && item.status === 'open'));
  res.json({ ok: true });
});
app.post('/api/reminders/occurrences/:id/complete', (req, res) => { const item = occurrences.find(row => row.id === Number(req.params.id)); item.status = 'completed'; item.completedAt = new Date(); res.json({ ok: true }); });
app.put('/api/reminders/occurrences/:id/paid', (req, res) => { const item = occurrences.find(row => row.id === Number(req.params.id)); item.status = req.body.action === 'paid' ? 'paid' : 'open'; item.completedAt = item.status === 'paid' ? date(todayText) : null; if (req.body.amount != null) item.amount = req.body.amount; res.json({ ok: true }); });
app.get('/api/reminders/todos', async (_req, res) => { const rows = (await loadLedgerData()).rows.filter(row => row.paidStatus !== 'paid'); res.json({ items: rows.slice(0, 8).map(row => ({ ...row, recordType: 'card', action: 'card_payment', billId: row.id, hasBill: !!row.id })) }); });
app.get('/api/reminders/upcoming', (_req, res) => res.json({ items: [
  { sourceKey: 'card:1:due', type: 'due', date: todayText, title: '交通银行 · 0988', detail: '还款日', amount: 8.8, minAmount: .44, currency: 'CNY', paid: false, paidStatus: 'unpaid', paidAmount: null, daysLeft: 0, hasBill: true, cardId: 1, billId: 101, period, annualFeeAmount: bills.find(bill => bill.id === 101)?.annualFeeAmount ?? null },
  // 年费预警行：锚点已过而年费账单未出时挂今天持续可见
  { sourceKey: 'card:5:fee', type: 'fee', date: todayText, title: '中信银行（8855）年费即将出账', detail: todayText + ' 收取，计入 ' + month + ' 账单', amount: null, minAmount: null, annualFeeAmount: null, currency: null, paid: null, paidStatus: null, paidAmount: null, daysLeft: 0, hasBill: false, cardId: 5, billId: null, period: month },
] }));
app.post('/api/jobs/reminders/run', (_req, res) => res.json({ pushed: 4, skipped: 1, failed: 0 }));
app.use('/api/dashboard', dashboardRouter);
let accounts = [{ id: 1, email: 'demo@example.test', imapHost: 'imap.example.test', imapPort: 993, tls: true, authUser: 'demo@example.test', enabled: true, lastUid: 1234, lastSyncAt: date(todayText), syncDaysBack: 90, createdAt: date('2025-01-01') }];
const emptyHistory = () => ({ running: false, startedAt: null as any, finishedAt: null as any, total: 0, processed: 0, matched: 0, unmatched: 0, image: 0, errors: 0, error: null as string | null });
let historyByAccount: Record<number, ReturnType<typeof emptyHistory>> = { 1: emptyHistory() };
const getAccountHistory = (id: number) => historyByAccount[id] ?? emptyHistory();
app.get('/api/email/accounts', (_req, res) => res.json(accounts));
app.post('/api/email/accounts/test', (_req, res) => res.json({ ok: true, mailboxCount: 24 }));
app.put('/api/email/accounts/:id', (req, res) => { const target = accounts.find(a => a.id === Number(req.params.id)); if (!target) { res.status(404).json({ error: '邮箱账户不存在' }); return; } Object.assign(target, req.body); res.json({ ok: true }); });
app.post('/api/email/accounts', (req, res) => { const nextId = accounts.reduce((m, a) => Math.max(m, a.id), 0) + 1; const created = { ...req.body, id: nextId, enabled: true, lastUid: 0, lastSyncAt: null, syncDaysBack: 90, createdAt: date(todayText) }; accounts.push(created); historyByAccount[nextId] = emptyHistory(); res.status(201).json({ id: created.id }); });
app.delete('/api/email/accounts/:id', (req, res) => { const id = Number(req.params.id); if (getAccountHistory(id).running) { res.status(409).json({ error: '该邮箱正在同步中，请稍后' }); return; } if (!accounts.some(a => a.id === id)) { res.status(404).json({ error: '邮箱账户不存在' }); return; } accounts = accounts.filter(a => a.id !== id); delete historyByAccount[id]; res.json({ ok: true }); });
app.put('/api/email/accounts/:id/enabled', (req, res) => { const a = accounts.find(item => item.id === Number(req.params.id)); if (!a) { res.status(404).json({ error: '邮箱账户不存在' }); return; } a.enabled = Boolean(req.body.enabled); res.json({ ok: true }); });
app.get('/api/email/accounts/:id/history-sync', (req, res) => res.json(getAccountHistory(Number(req.params.id))));
app.post('/api/email/accounts/:id/history-sync', (req, res) => {
  const id = Number(req.params.id);
  const a = accounts.find(item => item.id === id);
  if (!a) { res.status(404).json({ error: '邮箱账户不存在' }); return; }
  if (!a.enabled) { res.status(400).json({ error: '该邮箱账户已停用' }); return; }
  if (getAccountHistory(id).running) { res.status(409).json({ error: '该邮箱正在同步中，请稍后' }); return; }
  historyByAccount[id] = { ...getAccountHistory(id), running: true, total: 24, processed: 8, matched: 8, startedAt: new Date().toISOString(), finishedAt: null, error: null };
  res.status(202).json(historyByAccount[id]);
});
app.post('/api/email/accounts/:id/resync', (req, res) => {
  const id = Number(req.params.id);
  const a = accounts.find(item => item.id === id);
  if (!a) { res.status(404).json({ error: '邮箱账户不存在' }); return; }
  if (!a.enabled) { res.status(400).json({ error: '该邮箱账户已停用' }); return; }
  if (getAccountHistory(id).running) { res.status(409).json({ error: '该邮箱正在同步中，请稍后' }); return; }
  const scope = req.body?.scope ?? '3m';
  if (!['1m', '3m', 'all'].includes(scope)) { res.status(400).json({ error: '参数格式不正确' }); return; }
  if (scope === 'all') {
    historyByAccount[id] = { ...getAccountHistory(id), running: true, total: 24, processed: 8, matched: 8, startedAt: new Date().toISOString(), finishedAt: null, error: null };
    res.status(202).json({ mode: 'history', scope, history: historyByAccount[id] });
    return;
  }
  a.lastSyncAt = new Date();
  res.json({ mode: 'sync', scope, synced: 4, matched: 4, unmatched: 0, image: 0, errors: 0 });
});
app.post('/api/email/accounts/:id/sync', (req, res) => {
  const id = Number(req.params.id);
  const a = accounts.find(item => item.id === id);
  if (!a) { res.status(404).json({ error: '邮箱账户不存在' }); return; }
  if (!a.enabled) { res.status(400).json({ error: '该邮箱账户已停用' }); return; }
  if (getAccountHistory(id).running) { res.status(409).json({ error: '该邮箱正在同步中，请稍后' }); return; }
  a.lastSyncAt = new Date();
  res.json({ synced: 4, matched: 4, unmatched: 0, image: 0, errors: 0 });
});
app.get('/api/email/logs', (_req, res) => res.json({ total: 1, page: 1, pageSize: 20, items: [{ id: 1, accountId: 1, uid: 1234, fromAddress: 'bank@example.test', subject: '信用卡电子账单', status: 'matched', parserId: 'bcm2026', billIds: [101], mailDate: date(todayText).toISOString(), processedAt: date(todayText).toISOString(), error: null }] }));
app.get('/api/email/parsers', (_req, res) => res.json([{ id: 'bcm2026', name: '交通银行', bankName: '交通银行', priority: 100, senderPatterns: ['bank@example.test'], subjectPatterns: ['信用卡电子账单'], description: '信用卡电子账单', enabled: true }]));
app.post('/api/email/dry-run', (_req, res) => res.json({ results: [{ uid: 1234, subject: '信用卡电子账单', from: 'bank@example.test', date: date(todayText), parserId: 'bcm2026', parsed: true, bills: [{ bankName: '交通银行', cardLast4: '0988', period, amount: 8.8, currency: 'CNY', statementDate: period + '-10', dueDate: todayText }], error: null }] }));
app.get('/api/email/accounts/:id/messages/:uid', (req, res) => res.json({ uid: Number(req.params.uid), subject: '信用卡电子账单', from: 'bank@example.test', date: date(todayText), attachments: [], text: '交通银行电子账单（示例）\n卡尾 0988\n应还金额 8.80 元' }));
let channels: any[] = [];
let channelSequence = 0;
let notificationSends: any[] = [];
app.get('/api/settings', (_req, res) => res.json({ notifications: { providers: listNotificationProviderDefinitions(), channels }, reminderHour: 8, overdueBasis: stored['overdue.basis'] ?? 'all' }));
app.put('/api/settings/overdue-basis', async (req, res) => { await delegates.appSetting.upsert({ where: { key: 'overdue.basis' }, create: { key: 'overdue.basis', value: req.body.basis }, update: { value: req.body.basis } }); res.json({ ok: true, overdueBasis: req.body.basis }); });
app.post('/api/settings/notification-channels', (req, res) => { const channel = { ...req.body, id: ++channelSequence, configured: true }; channels.push(channel); res.status(201).json({ ok: true, channel }); });
app.put('/api/settings/notification-channels/:id', (req, res) => { const channel = channels.find(item => item.id === Number(req.params.id)); if (!channel) { res.status(404).json({ error: '通知渠道不存在' }); return; } Object.assign(channel, req.body); res.json({ ok: true, channel }); });
app.delete('/api/settings/notification-channels/:id', (req, res) => { channels = channels.filter(item => item.id !== Number(req.params.id)); res.json({ ok: true }); });
app.post('/api/settings/notification-channels/test', (req, res) => { notificationSends.push(structuredClone(req.body)); res.json({ ok: true }); });
app.post('/api/settings/notification-channels/:id/test', (req, res) => { const channel = channels.find(item => item.id === Number(req.params.id)); if (!channel) { res.status(404).json({ error: '通知渠道不存在' }); return; } notificationSends.push(structuredClone(channel)); res.json({ ok: true }); });
app.use('/api/settings', settingsRouter);
app.get('/__notification-sends', (_req, res) => res.json(notificationSends));
app.use('/api', (_req, res) => res.status(404).json({ error: '该验收接口未配置' }));
app.use((error: any, _req: any, res: any, _next: any) => { console.error(error.message); res.status(error.status ?? (error.issues ? 400 : 500)).json({ error: error.message }); });
let vite: { close: () => Promise<void> } | undefined;
if (process.env.UI_FIXTURE_STATIC === '1') {
  const dist = process.env.UI_FIXTURE_WEB_DIST || path.join(root, 'web/dist');
  app.use(express.static(dist));
  app.get('/{*page}', (_req, res) => res.sendFile('index.html', { root: dist }));
} else {
  const { createServer } = await import('../../web/node_modules/vite/dist/node/index.js');
  const development = await createServer({ root: path.join(root, 'web'), configFile: path.join(root, 'web/vite.config.ts'), server: { middlewareMode: true }, optimizeDeps: { force: true }, appType: 'spa' });
  vite = development; app.use(development.middlewares);
}
const initialData = structuredClone({ bills, transactions, occurrences, reminders, cards: cardRows, accounts, historyByAccount });
const server = app.listen(fixturePort, '127.0.0.1', () => console.log('UI fixture ready http://127.0.0.1:' + fixturePort));
process.on('SIGINT', async () => { await vite?.close(); server.close(() => process.exit(0)); });
// 暴露导出范本准备能力仅供本地验收脚本，不启动任何业务调度器。
await skins.list();
import { APP_VERSION } from '../src/version';

// 与服务端路由响应对齐的类型定义

export interface PinStatus {
  hasPin: boolean;
  locked: boolean;
  lockedUntil: string | null;
}

export interface AppInfo {
  version?: string;
  name: string;
}

/** 逾期提醒口径：all=未全额还清即逾期（默认）；minimum=未还够最低还款额才算逾期。 */
export type OverdueBasis = 'all' | 'minimum';

export type UpgradeMigrationMode = 'silent' | 'optional' | 'required' | 'notice';

export interface UpgradeMigrationSummary {
  key: string;
  targetVersion: string;
  order: number;
  mode: UpgradeMigrationMode;
  title: string;
  description: string;
  total: number;
  summary: string | null;
}

export interface UpgradeTask {
  key: string;
  mode: Exclude<UpgradeMigrationMode, 'silent'>;
  targetVersion: string;
  order: number;
  title: string;
  description: string;
  executeLabel: string;
  ignoreLabel: string | null;
  ignoreWarning?: string | null;
  status: 'awaiting_decision' | 'approved' | 'ignored' | 'running' | 'completed' | 'failed';
  total: number;
  processed: number;
  succeeded: number;
  unchanged: number;
  failed: number;
  error: string | null;
}

export interface UpgradePlan {
  id: number;
  fromVersion: string | null;
  toVersion: string;
  status: 'awaiting_decision' | 'executing' | 'failed';
  hasRequired: boolean;
  runtimeMode: 'required_wait' | 'optional_wait' | 'executing' | 'failed';
  error: string | null;
  migrations: UpgradeMigrationSummary[];
  tasks: UpgradeTask[];
  mailboxFailures?: Array<Pick<EmailAccount, 'id' | 'email' | 'imapHost' | 'imapPort' | 'tls' | 'authUser'>>;
}

export interface SetupStatus {
  installed: boolean;
  dbOk: boolean;
  installedAt: string | null;
  /** 新版服务端提供；兼容升级期间的旧服务端可缺省。 */
  notificationProviders?: NotificationProviderDefinition[];
}

export interface NotificationProviderField {
  key: string;
  label: string;
  type: 'url' | 'text' | 'password' | 'select' | 'bark-sound';
  placeholder?: string;
  description?: string;
  required: boolean;
  advanced?: boolean;
  options?: Array<{ value: string; label: string }>;
}

export interface NotificationProviderDefinition {
  type: string;
  name: string;
  description: string;
  fields: NotificationProviderField[];
  configMode?: 'fields' | 'custom-http';
}

export interface NotificationChannelInfo {
  id: number;
  configError?: string;
  type: string;
  name: string;
  enabled: boolean;
  configured: true;
  config: Record<string, unknown>;
}

export interface NotificationSettingsInfo {
  providers: NotificationProviderDefinition[];
  channels: NotificationChannelInfo[];
}

export interface MeInfo {
  username: string;
  pin: PinStatus;
}

export interface CardCurrentCycle {
  period: string;
  statementDate: string;
  dueDate: string;
  hasBill: boolean;
  /** 上一期已过出账日且无真实账单（过还款日 30 天后为 false） */
  missing: boolean;
  amount: number | null;
  minAmount: number | null;
  paidStatus: string | null;
  currency: string | null;
  billCount: number;
  unpaidBillCount: number;
  /** 合并账单全部关联卡尾号（含本卡，普通账单仅本卡） */
  cardTails: string[];
}

export interface CardRow {
  id: number;
  bankName: string;
  /** 匹配尾号（邮件账单匹配用，不参与搜索） */
  cardLast4: string;
  /** 展示尾号（卡面与搜索用） */
  displayLast4: string;
  /** 内部优先级：消费金额累加，不向用户展示 */
  priority: number;
  holderName: string | null;
  /** 卡片别名（用户自定义辨识名，如"银联钻石卡"） */
  nickname: string | null;
  currency: string;
  statementDay: number;
  dueRule: 'fixed' | 'offset';
  dueDay: number | null;
  dueOffsetDays: number | null;
  remindDaysBefore: number[];
  /** 年费收取日（YYYY-MM-DD，仅月-日有语义），null=未设置 */
  annualFeeDate: string | null;
  /** true=用户手动设置，自动识别不覆盖 */
  annualFeeDateManual: boolean;
  /** 卡片配色序号（前端色表下标），null=按卡片 id 自动轮换 */
  colorPalette: number | null;
  /** 账单明确的业务身份；standalone 表示普通套卡。 */
  businessRole: 'standalone' | 'primary' | 'secondary' | 'supplementary';
  businessPrimaryCardId: number | null;
  businessPrimaryCardLast4: string | null;
  billingEditable: boolean;
  businessGroupMembers: Array<{
    id: number;
    cardLast4: string;
    role: 'primary' | 'secondary' | 'supplementary';
  }>;
  source: string;
  status: 'active' | 'frozen' | 'closed';
  hasSecret: boolean;
  /** 套卡内全部卡 ID（按出账日与还款规则归组，含本卡；单卡组仅自身） */
  groupCardIds: number[];
  /** 套卡内优先显示卡 */
  isPrimary: boolean;
  /** 用户指定的优先显示卡 */
  primaryManual: boolean;
  /** 本卡是否承接当期账单（标识字段，不参与自动选定） */
  isBillOwner: boolean;
  currentCycle: CardCurrentCycle;
  createdAt: string;
}

export interface CardDetail extends CardRow {
  secretFields: { cardNoFull: boolean; expDate: boolean; cvv: boolean };
  bills: BillRow[];
}

export interface CardInput {
  bankName: string;
  cardLast4?: string;
  holderName?: string | null;
  nickname?: string | null;
  currency?: string;
  statementDay: number;
  dueRule: 'fixed' | 'offset';
  dueDay?: number | null;
  dueOffsetDays?: number | null;
  remindDaysBefore?: number[];
  annualFeeDate?: string | null;
  /** 卡片配色序号；null=自动分配，缺省不改动 */
  colorPalette?: number | null;
  status?: 'active' | 'frozen' | 'closed';
}

/** 账单台账行：真实账单 + 「未取得账单」占位行统一结构 */
export interface BillRow {
  recordType: 'card' | 'custom';
  /** 占位行（未取得账单）无库记录，id 为 null */
  id: number | null;
  cardId: number | null;
  bankName: string | null;
  cardLast4: string | null;
  /** 合并账单全部卡尾（主卡在前）；普通账单/占位行为单尾号 */
  cardTails: string[];
  period: string;
  statementDate: string | null;
  dueDate: string;
  /** null = 未取得账单且未手动标记，显示 - */
  amount: number | null;
  /** 当前待还金额；未取得账单时为 null */
  remainingAmount: number | null;
  minAmount: number | null;
  currency: string;
  /** 三态还款状态：'paid' 已结清 / 'partial' 部分已还 / 'unpaid' 待还；占位行为 null */
  paidStatus: 'paid' | 'partial' | 'unpaid' | null;
  paidAt: string | null;
  /** 已还金额（partial 时有意义；full 时等于应还金额） */
  paidAmount: number | null;
  /** 该期邮件含交易明细 */
  hasDetails: boolean;
  /** 本期年费（正数非退还合计），null=无 */
  annualFeeAmount: number | null;
  /** 'email'=邮件解析 / 'manual'=手动标记 / 'auto-none'=户级账单银行自动生成的无需还款零账单 / 'missing'=未取得占位行 */
  source: 'email' | 'manual' | 'auto-none' | 'missing' | 'custom';
  /** true = 未取得账单占位行（可弹窗标记） */
  missing: boolean;
  /** 已过还款日且未履行最低还款的天数；未逾期为 null */
  daysOverdue: number | null;
  customOccurrenceId: number | null;
  customReminderId: number | null;
  customBusinessType: 'fixed_bill' | 'dynamic_bill' | null;
  customName: string | null;
  note: string | null;
}

/** 单笔交易明细（实时拉取源邮件解析，不入库） */
export interface ParsedTransaction {
  id?: number;
  /** 交易日文本原样（银行原文格式） */
  date?: string | null;
  description: string;
  /** 金额：正=入账（消费/费用），负=冲抵（还款/返还） */
  amount: number;
  currency?: string;
  transactionDate?: string | null;
  originalAmount?: number | null;
  originalCurrency?: string | null;
  /** 合并账单中该笔交易所属卡尾（单卡账单无此字段） */
  cardLast4?: string | null;
}

export interface BillDetails {
  period: string;
  currency: string;
  transactions: ParsedTransaction[];
  annualFeeAmount: number | null;
}

export interface PagedBills {
  total: number;
  page: number;
  pageSize: number;
  items: BillRow[];
}

export type CustomReminderBusinessType = 'general' | 'fixed_bill' | 'dynamic_bill';
export type CustomReminderScheduleType = 'once' | 'daily' | 'weekly' | 'monthly' | 'yearly';

export interface CustomReminderInput {
  name: string;
  businessType: CustomReminderBusinessType;
  type: CustomReminderScheduleType;
  interval: number;
  dayOfWeek: number | null;
  dayOfMonth: number | null;
  monthOfYear: number | null;
  specificDate: string | null;
  daysBefore: number[];
  fixedAmount: number | null;
  note: string | null;
  enabled: boolean;
  disableMode?: 'keep_open' | 'suspend_open';
}

export interface CustomReminder extends CustomReminderInput {
  id: number;
  nextDates: string[];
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

export type DashboardPresetId = 'overview' | 'pay' | 'check' | 'minimal' | 'custom';
export type DashboardTourTipKey = 'pc_custom' | 'mob_custom' | 'bills' | 'txs' | 'mob_more' | 'cards';

export type DashboardModuleId =
  | 'stats'
  | 'cashflow'
  | 'unpaid'
  | 'trend'
  | 'breakdown'
  | 'transactions'
  | 'statements'
  | 'system';

export type DashboardLayoutMode = 'masonry2' | 'masonry3' | 'asymmetric' | 'equal' | 'single';
export type DashboardContainerWidth = 'fluid' | 'centered';
export type DashboardDensity = 'compact' | 'standard' | 'relaxed';
export type DashboardOverduePill = 'light' | 'dot' | 'solid';

export interface DashboardBaseModule {
  visible: boolean;
  span: '1' | 'full';
  slot: 'main' | 'side' | 'full';
}

export interface DashboardStatsModule extends DashboardBaseModule {
  id: 'stats';
  cardStyle: 'hero' | 'clean' | 'tiles';
  digestLayout: 'grid' | 'inline';
  mProgress: boolean;
  mNextDue: boolean;
  mNextStmt: boolean;
  mWeek7: boolean;
  mWeek14: boolean;
  mMinPay: boolean;
  mUnbilled: boolean;
  mMonthPaid: boolean;
  mYtd: boolean;
  mAssets: boolean;
}

export interface DashboardTrendModule extends DashboardBaseModule {
  id: 'trend';
  chartStyle: 'line' | 'bar';
  months: 3 | 6 | 12 | 11;
  currency: string;
  showSummaryStrip: boolean;
  showAvgLine: boolean;
  showMom: boolean;
  showYoy: boolean;
  showCount: boolean;
  showPeakPin: boolean;
}

export interface DashboardUnpaidModule extends DashboardBaseModule {
  id: 'unpaid';
  rowStyle: 'standard' | 'compact' | 'grouped';
  srcCard: boolean;
  srcFixed: boolean;
  srcDynamic: boolean;
  srcReminder: boolean;
  dueWindow: 'all' | '7' | '14' | '30';
  sortBy: 'due' | 'amount';
  limitMode: '5' | '7' | '12' | 'infinite';
  showMinPay: boolean;
  showProgress: boolean;
  showPeriod: boolean;
  showNote: boolean;
  hideMissing: boolean;
}

export interface DashboardCashflowModule extends DashboardBaseModule {
  id: 'cashflow';
  viewStyle: 'weekly' | 'daily' | 'matrix';
  horizon: 14 | 30;
  showMinLine: boolean;
  showPeakAlert: boolean;
  showZeroCount: boolean;
}

export interface DashboardBreakdownModule extends DashboardBaseModule {
  id: 'breakdown';
  chartStyle: 'donut' | 'bars' | 'tiles';
  dimension: 'bank' | 'card';
  scope: 'unpaid' | 'cycle' | '3m' | '6m' | 'ytd';
  topN: 5 | 8 | 99;
  showPct: boolean;
  showCount: boolean;
  showAvgTx: boolean;
}

export interface DashboardTransactionsModule extends DashboardBaseModule {
  id: 'transactions';
  tabMode: 'unbilled' | 'recent' | 'top';
  limit: 4 | 5 | 8;
  showSummaryBar: boolean;
  showOriginalCur: boolean;
  showRefundTag: boolean;
  onlyLarge: boolean;
}

export interface DashboardStatementsModule extends DashboardBaseModule {
  id: 'statements';
  viewStyle: 'list' | 'grid2' | 'timeline';
  sortBy: 'stmt' | 'grace';
  range: 'all' | '7' | '14';
  limit: 4 | 6 | 10;
  showDuePreview: boolean;
  showGraceDays: boolean;
  showUnbilledAmt: boolean;
  showFeeBadge: boolean;
}

export interface DashboardSystemModule extends DashboardBaseModule {
  id: 'system';
  viewStyle: 'grid' | 'compact';
  showCardStruct: boolean;
  showMailHealth: boolean;
  showPushStats: boolean;
  showQuickActions: boolean;
}

export type DashboardModuleConfig =
  | DashboardStatsModule
  | DashboardTrendModule
  | DashboardUnpaidModule
  | DashboardCashflowModule
  | DashboardBreakdownModule
  | DashboardTransactionsModule
  | DashboardStatementsModule
  | DashboardSystemModule;

export interface DashboardDeviceConfig {
  activePreset: DashboardPresetId;
  layoutMode: DashboardLayoutMode;
  containerWidth: DashboardContainerWidth;
  density: DashboardDensity;
  equalCols: 2 | 3;
  overduePill: DashboardOverduePill;
  modules: DashboardModuleConfig[];
}

export interface DashboardConfigBundle {
  desktop: DashboardDeviceConfig;
  mobile: DashboardDeviceConfig;
  seenTips: DashboardTourTipKey[];
}

export interface DashboardInsightTransaction {
  id: number;
  billId: number | null;
  cardId: number | null;
  bankName: string;
  cardLast4: string | null;
  date: string | null;
  transactionDate: string | null;
  period: string;
  description: string;
  amount: number;
  currency: string;
  originalAmount: number | null;
  originalCurrency: string | null;
  unbilled: boolean;
  annualFee: boolean;
}

export interface DashboardStatementExtended {
  key: string;
  date: string;
  dueDate: string;
  graceDays: number;
  bank: string;
  cardIds: number[];
  tails: string[];
  unbilledAmount: number;
  feeMonth: boolean;
  received: boolean;
  mailCount: number;
}

export interface PreAnnualFeeItem {
  cardId: number;
  bankName: string;
  tail: string;
  feeDate: string;
  feeStatement: string;
  feePeriod: string;
  daysUntilFee: number;
  handled: boolean;
}

export interface BreakdownEntry {
  name: string;
  amount: number;
  count: number;
}

export type BreakdownScope = 'unpaid' | 'cycle' | '3m' | '6m' | 'ytd';
export type BreakdownDimension = 'bank' | 'card';

export interface DashboardInsights {
  date: string;
  cycleProgress: {
    overdueBasis: OverdueBasis;
    billedTotalCny: number;
    paidTotalCny: number;
    unpaidTotalCny: number;
    paidPct: number;
    minRemainCny: number;
    knownMinCardCount: number;
    unknownMinCardCount: number;
    foreignUnmetMinCount?: number;
    monthPaidCny: number;
    ytdCny: number;
    settledCount: number;
    partialCount: number;
    unpaidCount: number;
    zeroBillCardCount: number;
  };
  overviewProgress?: {
    billedTotalCny: number;
    paidTotalCny: number;
    paidPct: number;
  };
  allOpenReminders: Array<{
    id: number;
    name: string;
    note: string | null;
    date: string;
    daysDiff: number;
  }>;
  trends: {
    currencies: string[];
    byCurrency: Record<
      string,
      Array<{
        period: string;
        cardAmt: number;
        total: number;
        hasData: boolean;
        count: number;
        yoyPct: number | null;
      }>
    >;
  };
  breakdowns: Record<BreakdownScope, Record<BreakdownDimension, BreakdownEntry[]>>;
  transactions: {
    unbilledNetCny: number;
    unbilledCnyCount?: number;
    unbilledSpendCount: number;
    unbilledRefundCount: number;
    unbilledTotalCount: number;
    unbilledItems: DashboardInsightTransaction[];
    recentItems: DashboardInsightTransaction[];
    topItems: DashboardInsightTransaction[];
  };
  statementsExtended: DashboardStatementExtended[];
  preAnnualFees: PreAnnualFeeItem[];
  systemHealth: {
    cards: {
      total: number;
      active: number;
      frozen: number;
      closed: number;
      groups: number;
      supplementary: number;
      withSecret: number;
    };
    mail: {
      totalAccounts: number;
      enabledAccounts: number;
      lastSyncAt: string | null;
      monthBills: number;
      monthDailyTx: number;
      errorCount: number;
    };
    reminders: {
      fixedCount: number;
      dynamicCount: number;
      generalCount: number;
      channelsEnabled: number;
      pushedToday: number;
    };
  };
}

export interface DashboardWork {
  bills: BillRow[];
  urgentKeys: string[];
  overdueCount: number;
  reminders: { id: number; name: string; note: string | null; date: string }[];
  date: string;
}
export interface DashboardSchedule {
  date: string;
  statements: { date: string; bank: string; mailCount: number; cards: { id: number; tail: string; received: boolean }[] }[];
  fees: { id: number; bank: string; tail: string; date: string; chargeDate: string }[];
}

export interface DashboardSummary {
  date: string;
  cards: { total: number; active: number; withSecret: number };
  /** 全量未还清统计（含逾期上期、占位行、固定/动态账单）；period 仅作日历月份参考，不作为标题 */
  currentPeriod: {
    period: string;
    /** 全量未还清台账行数（含占位行与自定义账单） */
    bills: number;
    /** 全量未还清笔数，按台账行计数 */
    unpaidCount: number;
    /** 全量未还清金额（CNY） */
    unpaidTotal: number;
    /** 占位行 + 自定义账单金额为 null 的笔数 */
    unknownAmountCount: number;
    /** 未还清项中含年费的笔数 */
    annualFeeCount: number;
    /** 未还清项年费合计（CNY） */
    annualFeeTotal: number;
    currency: string;
    totalsByCurrency: Array<{
      currency: string;
      unpaidCount: number;
      unpaidTotal: number;
      annualFeeTotal: number;
    }>;
  };
  /** 已读位置之后的下一笔实际扣费；普通出账和预计年费由 schedule 提供。 */
  annualFeeNotice: AnnualFeeNotice | null;
  upcoming14d: { dueCount: number; statementCount: number; feeCount: number; customCount: number };
  email: { total: number; enabled: number; lastSyncAt: string | null };
  customs: { total: number; enabled: number };
}

/** 金额走势（无数据月份 total=null 断线） */
export interface TrendItem {
  period: string;
  total: number | null;
  count: number;
}

export interface BillsTrend {
  months: number;
  currency: string;
  currencies: string[];
  items: TrendItem[];
}

/** 台账统计（当前筛选范围合计） */
export interface BillsSummary {
  billCount: number;
  totalAmount: number;
  unpaidCount: number;
  unpaidTotal: number;
  unknownAmountCount: number;
  totalsByCurrency: Array<{
    currency: string;
    totalAmount: number;
    unpaidCount: number;
    unpaidTotal: number;
  }>;
}

export interface TransactionRow {
  statementShared?: boolean;
  id: number;
  billId: number | null;
  period: string;
  unbilled: boolean;
  bankName: string;
  cardId: number | null;
  cardLast4: string | null;
  date: string | null;
  transactionDate: string | null;
  description: string;
  amount: number;
  currency: string;
  originalAmount: number | null;
  originalCurrency: string | null;
}

export interface PagedTransactions {
  context?: TransactionContext;
  total: number;
  page: number;
  pageSize: number;
  items: TransactionRow[];
}

export interface TransactionContext {
  billId: number;
  cardId: number;
  cardLast4: string;
  bankName: string;
  period: string;
  currency: string;
  amount: number | null;
  remainingAmount: number | null;
  minAmount: number | null;
  annualFeeAmount: number | null;
  paidAmount: number | null;
  paidStatus: 'paid' | 'partial' | 'unpaid';
  paidAt: string | null;
  dueDate: string;
  statementDate: string | null;
  daysOverdue: number | null;
  mode: 'bill' | 'history';
  cards: Array<{ id: number; cardLast4: string }>;
}

export type AgendaKind = 'credit_bill' | 'fixed_bill' | 'dynamic_bill' | 'general' | 'statement' | 'fee' | 'repayment';
export type AgendaView = 'open' | 'today' | 'upcoming' | 'history';
export interface AgendaItem {
  key: string;
  kind: AgendaKind;
  title: string;
  description: string;
  date: string;
  period: string;
  cardId: number | null;
  cardIds: number[];
  cardTails: string[];
  bankName: string | null;
  occurrenceId: number | null;
  action: 'pay' | 'complete' | 'none';
  completed: boolean;
  daysOverdue: number | null;
  bill: BillRow | null;
  notices: Array<{ type: string; title: string; description: string; date: string }>;
  previewAmount: number | null;
  previewCurrency: string | null;
}
export interface AgendaSummary {
  missingBillCount?: number;
  billCount: number;
  reminderCount: number;
  unknownAmountCount: number;
  totalsByCurrency: Array<{ currency: string; amount: number }>;
}
export interface AgendaGroup extends AgendaSummary {
  period: string;
  count: number;
}
export interface AgendaResult {
  view: AgendaView;
  grouped: boolean;
  total: number;
  recordCount: number;
  page: number;
  pageSize: number;
  summary: AgendaSummary;
  items: AgendaItem[];
  groups: AgendaGroup[];
}

/** 历史拉取进度 */
export interface HistorySyncState {
  running: boolean;
  total: number;
  processed: number;
  matched: number;
  unmatched: number;
  /** 图片账单数（正文无文本、金额在图片里） */
  image: number;
  errors: number;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
}

export type ResyncEmailScope = '1m' | '3m' | 'all';

export type ResyncEmailResponse =
  | ({
      mode: 'sync';
      scope: '1m' | '3m';
    } & SyncSummary)
  | {
      mode: 'history';
      scope: 'all';
      history: HistorySyncState;
    };

export interface EmailAccount {
  id: number;
  email: string;
  imapHost: string;
  imapPort: number;
  tls: boolean;
  authUser: string;
  enabled: boolean;
  lastUid: number;
  lastSyncAt: string | null;
  syncDaysBack: number;
}

export interface MailLogRow {
  id: number;
  accountId: number;
  uid: number;
  fromAddress: string;
  subject: string;
  mailDate: string;
  status: string;
  parserId: string | null;
  billIds: number[];
  error: string | null;
  processedAt: string;
}

export interface PagedMailLogs {
  total: number;
  page: number;
  pageSize: number;
  items: MailLogRow[];
}

export interface ParserInfo {
  id: string;
  bankName: string;
  senderPatterns: string[];
  subjectPatterns: string[];
}

export interface ParsedBillInfo {
  bankName: string;
  cardLast4: string;
  holderName?: string;
  amount: number;
  minAmount?: number;
  currency: string;
  statementDate: string;
  dueDate: string;
  period: string;
}

export interface DryRunResult {
  uid: number;
  from: string;
  subject: string;
  date: string;
  parserId: string | null;
  parsed: boolean;
  bills?: ParsedBillInfo[];
  currentCycleTransactionCount?: number;
  error?: string;
}

export interface MailBody {
  uid: number;
  from: string;
  subject: string;
  date: string;
  text: string | null;
  html: string | null;
  pdfText: string | null;
  attachments: Array<{ filename: string; size: number }>;
}

export interface SyncSummary {
  synced: number;
  matched: number;
  unmatched: number;
  /** 图片账单数（正文无文本、金额在图片里） */
  image: number;
  errors: number;
}

export interface SettingsInfo {
  reminderHour: number;
  overdueBasis: OverdueBasis;
  notifications: NotificationSettingsInfo;
}

export interface StatementRepairResult {
  kind?: 'statement' | 'icbc-foreign' | 'abc-statement' | 'bank-statements';
  version: string; finishedAt: string; lowerBound: string;
  banks: Array<{ bankName: string; billCount: number; mailCount: number }>;
  counts: { correctedBills: number; addedBills: number; addedTransactions: number; correctedTransactions: number;
    removedTransactions: number; restoredRepayments: number; fallbackMinimumBills: number; unavailableMails: number;
    uncertainRepayments?: number; skippedBills?: number };
  incomplete: Array<{ bankName: string; billCount: number; reason: string }>;
  preserved?: Array<{ bankName: string; billCount: number; reason: string }>;
}

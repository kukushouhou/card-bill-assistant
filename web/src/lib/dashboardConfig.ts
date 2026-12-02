import type {
  DashboardConfigBundle,
  DashboardDeviceConfig,
  DashboardModuleConfig,
  DashboardModuleId,
  DashboardPresetId,
  DashboardTourTipKey,
} from '../api/types';

export const DASHBOARD_MODULE_META: Record<
  DashboardModuleId,
  { name: string; defaultEstHeight: number }
> = {
  stats: { name: '核心概览', defaultEstHeight: 225 },
  cashflow: { name: '资金压力', defaultEstHeight: 240 },
  unpaid: { name: '待还与待办', defaultEstHeight: 400 },
  trend: { name: '月度趋势', defaultEstHeight: 270 },
  breakdown: { name: '账单构成', defaultEstHeight: 225 },
  transactions: { name: '近期消费', defaultEstHeight: 270 },
  statements: { name: '出账与免息', defaultEstHeight: 250 },
  system: { name: '卡片与同步', defaultEstHeight: 205 },
};

export const DASHBOARD_PRESETS: ReadonlyArray<{
  id: Exclude<DashboardPresetId, 'custom'>;
  title: string;
  tag: string;
}> = [
  { id: 'overview', title: '全能总览', tag: '8模块' },
  { id: 'pay', title: '还款优先', tag: '主次栏' },
  { id: 'check', title: '用卡对账', tag: '免息流水' },
  { id: 'minimal', title: '极简专注', tag: '精简3项' },
];

type ModulesById = {
  [K in DashboardModuleId]: Extract<DashboardModuleConfig, { id: K }>;
};

export function createBaseModulesClient(mobile = false): ModulesById {
  return {
    stats: {
      id: 'stats',
      visible: true,
      span: '1',
      slot: 'main',
      cardStyle: 'hero',
      digestLayout: 'grid',
      mProgress: true,
      mNextDue: true,
      mNextStmt: !mobile,
      mWeek7: true,
      mWeek14: false,
      mMinPay: true,
      mUnbilled: true,
      mMonthPaid: false,
      mYtd: false,
      mAssets: false,
    },
    cashflow: {
      id: 'cashflow',
      visible: true,
      span: '1',
      slot: 'side',
      viewStyle: 'weekly',
      horizon: 30,
      showMinLine: true,
      showPeakAlert: true,
      showZeroCount: true,
    },
    unpaid: {
      id: 'unpaid',
      visible: true,
      span: '1',
      slot: 'main',
      rowStyle: 'standard',
      srcCard: true,
      srcFixed: true,
      srcDynamic: true,
      srcReminder: true,
      dueWindow: 'all',
      sortBy: 'due',
      limitMode: mobile ? '12' : '7',
      showMinPay: true,
      showProgress: true,
      showPeriod: false,
      showNote: true,
      hideMissing: false,
    },
    trend: {
      id: 'trend',
      visible: true,
      span: '1',
      slot: 'main',
      chartStyle: 'line',
      months: 6,
      currency: 'CNY',
      showSummaryStrip: true,
      showAvgLine: true,
      showMom: true,
      showYoy: true,
      showCount: true,
      showPeakPin: true,
    },
    breakdown: {
      id: 'breakdown',
      visible: true,
      span: '1',
      slot: 'side',
      chartStyle: 'donut',
      dimension: 'bank',
      scope: 'cycle',
      topN: 5,
      showPct: true,
      showCount: true,
      showAvgTx: false,
    },
    transactions: {
      id: 'transactions',
      visible: true,
      span: '1',
      slot: 'main',
      tabMode: 'unbilled',
      limit: mobile ? 4 : 5,
      showSummaryBar: true,
      showOriginalCur: true,
      showRefundTag: true,
      onlyLarge: false,
    },
    statements: {
      id: 'statements',
      visible: true,
      span: '1',
      slot: 'side',
      viewStyle: 'list',
      sortBy: 'stmt',
      range: 'all',
      limit: mobile ? 4 : 6,
      showDuePreview: true,
      showGraceDays: true,
      showUnbilledAmt: true,
      showFeeBadge: true,
    },
    system: {
      id: 'system',
      visible: true,
      span: '1',
      slot: 'side',
      viewStyle: 'grid',
      showCardStruct: true,
      showMailHealth: true,
      showPushStats: true,
      showQuickActions: true,
    },
  };
}

export function buildDeviceConfigFromPresetClient(
  preset: Exclude<DashboardPresetId, 'custom'>,
  mobile = false,
): DashboardDeviceConfig {
  const m = createBaseModulesClient(mobile);

  if (preset === 'pay') {
    m.unpaid = { ...m.unpaid, rowStyle: 'grouped', limitMode: '12', slot: 'main' };
    m.cashflow = { ...m.cashflow, viewStyle: 'daily', slot: 'side' };
    m.statements = { ...m.statements, slot: 'side' };
    m.trend = { ...m.trend, chartStyle: 'line', slot: 'side' };
    m.breakdown = { ...m.breakdown, visible: false, slot: 'side' };
    m.transactions = { ...m.transactions, visible: false, slot: 'main' };
    m.system = { ...m.system, visible: false, slot: 'side' };
    const order: DashboardModuleId[] = [
      'stats',
      'unpaid',
      'cashflow',
      'statements',
      'trend',
      'breakdown',
      'transactions',
      'system',
    ];
    return {
      activePreset: 'pay',
      layoutMode: mobile ? 'single' : 'asymmetric',
      containerWidth: 'fluid',
      density: 'standard',
      equalCols: 2,
      overduePill: 'light',
      modules: order.map((id) => m[id]),
    };
  }

  if (preset === 'check') {
    m.stats = { ...m.stats, cardStyle: 'tiles' };
    m.statements = { ...m.statements, sortBy: 'grace' };
    m.transactions = { ...m.transactions, limit: 8, tabMode: 'unbilled' };
    m.unpaid = { ...m.unpaid, rowStyle: 'compact' };
    m.breakdown = { ...m.breakdown, chartStyle: 'bars', dimension: 'card' };
    m.trend = { ...m.trend, chartStyle: 'bar' };
    m.cashflow = { ...m.cashflow, visible: false };
    const order: DashboardModuleId[] = [
      'stats',
      'statements',
      'transactions',
      'unpaid',
      'breakdown',
      'system',
      'trend',
      'cashflow',
    ];
    return {
      activePreset: 'check',
      layoutMode: mobile ? 'single' : 'masonry2',
      containerWidth: 'fluid',
      density: 'compact',
      equalCols: 2,
      overduePill: 'light',
      modules: order.map((id) => m[id]),
    };
  }

  if (preset === 'minimal') {
    m.stats = {
      ...m.stats,
      cardStyle: 'clean',
      span: 'full',
      mProgress: false,
      mUnbilled: false,
      mMinPay: false,
    };
    m.cashflow = { ...m.cashflow, visible: false };
    m.trend = { ...m.trend, visible: false };
    m.breakdown = { ...m.breakdown, visible: false };
    m.transactions = { ...m.transactions, visible: false };
    m.system = { ...m.system, visible: false };
    const order: DashboardModuleId[] = [
      'stats',
      'unpaid',
      'statements',
      'cashflow',
      'trend',
      'breakdown',
      'transactions',
      'system',
    ];
    return {
      activePreset: 'minimal',
      layoutMode: mobile ? 'single' : 'equal',
      containerWidth: 'centered',
      density: 'relaxed',
      equalCols: 2,
      overduePill: 'light',
      modules: order.map((id) => m[id]),
    };
  }

  const order: DashboardModuleId[] = mobile
    ? ['stats', 'unpaid', 'trend', 'cashflow', 'statements', 'transactions', 'breakdown', 'system']
    : ['stats', 'cashflow', 'unpaid', 'trend', 'breakdown', 'transactions', 'statements', 'system'];
  return {
    activePreset: 'overview',
    layoutMode: mobile ? 'single' : 'masonry2',
    containerWidth: 'fluid',
    density: 'standard',
    equalCols: 2,
    overduePill: 'light',
    modules: order.map((id) => m[id]),
  };
}

export function createDefaultDashboardBundleClient(): DashboardConfigBundle {
  return {
    desktop: buildDeviceConfigFromPresetClient('overview', false),
    mobile: buildDeviceConfigFromPresetClient('overview', true),
    seenTips: [],
  };
}

export interface TourStepDef {
  key: DashboardTourTipKey;
  alsoMarks?: DashboardTourTipKey[];
  targetSelector: string;
  title: string;
  body: string;
}

/**
 * 按日常高频使用顺序生成未提示过的新手引导步骤（已经告诉过的知识点跨端自动跳过）：
 * 1. 自定义首页（双端配置独立）→ 2. 账单中心 → 3. 账单明细（手机端为底部「更多」）→ 4. 卡片管理
 */
export function computeUnseenTourSteps(
  isMobile: boolean,
  seenTips: ReadonlyArray<DashboardTourTipKey>,
): TourStepDef[] {
  const seen = new Set(seenTips);
  const steps: TourStepDef[] = [];

  if (!isMobile) {
    if (!seen.has('pc_custom')) {
      steps.push({
        key: 'pc_custom',
        targetSelector: '[data-tour-id="tour-customize"]',
        title: '自定义电脑端首页',
        body: seen.has('mob_custom')
          ? '电脑端支持多列瀑布流与分栏，与手机端配置独立保存。'
          : '点这里可切换首页模板、排列方式或增删模块。',
      });
    }
    if (!seen.has('bills')) {
      steps.push({
        key: 'bills',
        targetSelector: '[data-tour-id="tour-bills"]',
        title: '账单中心',
        body: '查看各期账单、标记还款，或设置日常账单提醒。',
      });
    }
    if (!seen.has('txs')) {
      steps.push({
        key: 'txs',
        targetSelector: '[data-tour-id="tour-txs"]',
        title: '账单明细',
        body: '按卡片、周期或关键词检索每一笔消费流水。',
      });
    }
    if (!seen.has('cards')) {
      steps.push({
        key: 'cards',
        targetSelector: '[data-tour-id="tour-cards"]',
        title: '卡片管理',
        body: '卡片随账单邮件自动建档归组，可在此补充加密卡号。',
      });
    }
  } else {
    if (!seen.has('mob_custom')) {
      steps.push({
        key: 'mob_custom',
        targetSelector: '[data-tour-id="tour-customize"]',
        title: '手机端独立首页',
        body: seen.has('pc_custom')
          ? '手机端首页独立保存，精简模块不会影响电脑端布局。'
          : '点这里可切换手机端首页模板或增删模块。',
      });
    }
    if (!seen.has('bills')) {
      steps.push({
        key: 'bills',
        targetSelector: '[data-tour-id="tour-bills"]',
        title: '账单中心',
        body: '查看各期账单、标记还款，或设置日常账单提醒。',
      });
    }
    if (!seen.has('mob_more')) {
      steps.push({
        key: 'mob_more',
        alsoMarks: ['txs'],
        targetSelector: '[data-tour-id="tour-more"]',
        title: '更多功能',
        body: '账单明细检索、解析器与系统设置都收在这里。',
      });
    }
    if (!seen.has('cards')) {
      steps.push({
        key: 'cards',
        targetSelector: '[data-tour-id="tour-cards"]',
        title: '卡片管理',
        body: '卡片随账单邮件自动建档归组，可在此补充加密卡号。',
      });
    }
  }

  return steps;
}

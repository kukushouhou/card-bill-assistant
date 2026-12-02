import { z } from 'zod';
import type { PrismaClient } from '../../generated/prisma/client';

export const DASHBOARD_CFG_PREFIX = 'dashboard.cfg.';
export const DASHBOARD_TOUR_SEEN_KEY = `${DASHBOARD_CFG_PREFIX}tour`;

export const dashboardModuleIdSchema = z.enum([
  'stats',
  'cashflow',
  'unpaid',
  'trend',
  'breakdown',
  'transactions',
  'statements',
  'system',
]);
export type DashboardModuleId = z.infer<typeof dashboardModuleIdSchema>;

export const ALL_DASHBOARD_MODULE_IDS: DashboardModuleId[] = [
  'stats',
  'cashflow',
  'unpaid',
  'trend',
  'breakdown',
  'transactions',
  'statements',
  'system',
];

export const dashboardPresetIdSchema = z.enum([
  'overview',
  'pay',
  'check',
  'minimal',
  'custom',
]);
export type DashboardPresetId = z.infer<typeof dashboardPresetIdSchema>;

export const dashboardTourTipSchema = z.enum([
  'pc_custom',
  'mob_custom',
  'bills',
  'txs',
  'mob_more',
  'cards',
]);
export type DashboardTourTipKey = z.infer<typeof dashboardTourTipSchema>;

export const dashboardLayoutModeSchema = z.enum([
  'masonry2',
  'masonry3',
  'asymmetric',
  'equal',
  'single',
]);
export type DashboardLayoutMode = z.infer<typeof dashboardLayoutModeSchema>;

export const dashboardContainerWidthSchema = z.enum(['fluid', 'centered']);
export type DashboardContainerWidth = z.infer<typeof dashboardContainerWidthSchema>;

export const dashboardDensitySchema = z.enum(['compact', 'standard', 'relaxed']);
export type DashboardDensity = z.infer<typeof dashboardDensitySchema>;

export const dashboardOverduePillSchema = z.enum(['light', 'dot', 'solid']);
export type DashboardOverduePill = z.infer<typeof dashboardOverduePillSchema>;

const baseModuleFields = {
  visible: z.boolean(),
  span: z.enum(['1', 'full']),
  slot: z.enum(['main', 'side', 'full']),
};

export const statsModuleSchema = z.object({
  id: z.literal('stats'),
  ...baseModuleFields,
  cardStyle: z.enum(['hero', 'clean', 'tiles']),
  digestLayout: z.enum(['grid', 'inline']),
  mProgress: z.boolean(),
  mNextDue: z.boolean(),
  mNextStmt: z.boolean(),
  mWeek7: z.boolean(),
  mWeek14: z.boolean(),
  mMinPay: z.boolean(),
  mUnbilled: z.boolean(),
  mMonthPaid: z.boolean(),
  mYtd: z.boolean(),
  mAssets: z.boolean(),
});

export const trendModuleSchema = z.object({
  id: z.literal('trend'),
  ...baseModuleFields,
  chartStyle: z.enum(['line', 'bar']),
  months: z.union([z.literal(3), z.literal(6), z.literal(12), z.literal(11)]),
  currency: z.string().trim().min(3).max(8),
  showSummaryStrip: z.boolean(),
  showAvgLine: z.boolean(),
  showMom: z.boolean(),
  showYoy: z.boolean(),
  showCount: z.boolean(),
  showPeakPin: z.boolean(),
});

export const unpaidModuleSchema = z.object({
  id: z.literal('unpaid'),
  ...baseModuleFields,
  rowStyle: z.enum(['standard', 'compact', 'grouped']),
  srcCard: z.boolean(),
  srcFixed: z.boolean(),
  srcDynamic: z.boolean(),
  srcReminder: z.boolean(),
  dueWindow: z.enum(['all', '7', '14', '30']),
  sortBy: z.enum(['due', 'amount']),
  limitMode: z.enum(['5', '7', '12', 'infinite']),
  showMinPay: z.boolean(),
  showProgress: z.boolean(),
  showPeriod: z.boolean(),
  showNote: z.boolean(),
  hideMissing: z.boolean(),
});

export const cashflowModuleSchema = z.object({
  id: z.literal('cashflow'),
  ...baseModuleFields,
  viewStyle: z.enum(['weekly', 'daily', 'matrix']),
  horizon: z.union([z.literal(14), z.literal(30)]),
  showMinLine: z.boolean(),
  showPeakAlert: z.boolean(),
  showZeroCount: z.boolean(),
});

export const breakdownModuleSchema = z.object({
  id: z.literal('breakdown'),
  ...baseModuleFields,
  chartStyle: z.enum(['donut', 'bars', 'tiles']),
  dimension: z.enum(['bank', 'card']),
  scope: z.enum(['unpaid', 'cycle', '3m', '6m', 'ytd']),
  topN: z.union([z.literal(5), z.literal(8), z.literal(99)]),
  showPct: z.boolean(),
  showCount: z.boolean(),
  showAvgTx: z.boolean(),
});

export const transactionsModuleSchema = z.object({
  id: z.literal('transactions'),
  ...baseModuleFields,
  tabMode: z.enum(['unbilled', 'recent', 'top']),
  limit: z.union([z.literal(4), z.literal(5), z.literal(8)]),
  showSummaryBar: z.boolean(),
  showOriginalCur: z.boolean(),
  showRefundTag: z.boolean(),
  onlyLarge: z.boolean(),
});

export const statementsModuleSchema = z.object({
  id: z.literal('statements'),
  ...baseModuleFields,
  viewStyle: z.enum(['list', 'grid2', 'timeline']),
  sortBy: z.enum(['stmt', 'grace']),
  range: z.enum(['all', '7', '14']),
  limit: z.union([z.literal(4), z.literal(6), z.literal(10)]),
  showDuePreview: z.boolean(),
  showGraceDays: z.boolean(),
  showUnbilledAmt: z.boolean(),
  showFeeBadge: z.boolean(),
});

export const systemModuleSchema = z.object({
  id: z.literal('system'),
  ...baseModuleFields,
  viewStyle: z.enum(['grid', 'compact']),
  showCardStruct: z.boolean(),
  showMailHealth: z.boolean(),
  showPushStats: z.boolean(),
  showQuickActions: z.boolean(),
});

export const dashboardModuleSchema = z.discriminatedUnion('id', [
  statsModuleSchema,
  trendModuleSchema,
  unpaidModuleSchema,
  cashflowModuleSchema,
  breakdownModuleSchema,
  transactionsModuleSchema,
  statementsModuleSchema,
  systemModuleSchema,
]);
export type DashboardModuleConfig = z.infer<typeof dashboardModuleSchema>;

function hasCompleteUniqueModules(list: DashboardModuleConfig[]) {
  if (list.length !== ALL_DASHBOARD_MODULE_IDS.length) return false;
  const ids = new Set(list.map((m) => m.id));
  if (ids.size !== ALL_DASHBOARD_MODULE_IDS.length) return false;
  return list.some((m) => m.visible);
}

export const dashboardDeviceConfigSchema = z.object({
  activePreset: dashboardPresetIdSchema,
  layoutMode: dashboardLayoutModeSchema,
  containerWidth: dashboardContainerWidthSchema,
  density: dashboardDensitySchema,
  equalCols: z.union([z.literal(2), z.literal(3)]),
  overduePill: dashboardOverduePillSchema,
  modules: z.array(dashboardModuleSchema).refine(
    hasCompleteUniqueModules,
    '模块配置须包含完整 8 个模块且至少保留 1 个可见模块',
  ),
});
export type DashboardDeviceConfig = z.infer<typeof dashboardDeviceConfigSchema>;

export const dashboardConfigBundleSchema = z.object({
  desktop: dashboardDeviceConfigSchema,
  mobile: dashboardDeviceConfigSchema,
  seenTips: z.array(dashboardTourTipSchema),
});
export type DashboardConfigBundle = z.infer<typeof dashboardConfigBundleSchema>;

export const dashboardConfigPatchSchema = z
  .object({
    desktop: dashboardDeviceConfigSchema.optional(),
    mobile: dashboardDeviceConfigSchema.optional(),
    seenTips: z.array(dashboardTourTipSchema).optional(),
  })
  .refine(
    (v) => v.desktop !== undefined || v.mobile !== undefined || v.seenTips !== undefined,
    '至少提供一项配置变更',
  );
export type DashboardConfigPatch = z.infer<typeof dashboardConfigPatchSchema>;

export type DashboardModulesById = {
  [K in DashboardModuleId]: Extract<DashboardModuleConfig, { id: K }>;
};

export function createBaseModules(mobile = false): DashboardModulesById {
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

export function buildDeviceConfigFromPreset(
  preset: Exclude<DashboardPresetId, 'custom'>,
  mobile = false,
): DashboardDeviceConfig {
  const m = createBaseModules(mobile);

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

export function createDefaultDashboardBundle(): DashboardConfigBundle {
  return {
    desktop: buildDeviceConfigFromPreset('overview', false),
    mobile: buildDeviceConfigFromPreset('overview', true),
    seenTips: [],
  };
}

const BOOL_FIELDS_BY_ID: Record<DashboardModuleId, readonly string[]> = {
  stats: ['visible', 'mProgress', 'mNextDue', 'mNextStmt', 'mWeek7', 'mWeek14', 'mMinPay', 'mUnbilled', 'mMonthPaid', 'mYtd', 'mAssets'],
  trend: ['visible', 'showSummaryStrip', 'showAvgLine', 'showMom', 'showYoy', 'showCount', 'showPeakPin'],
  unpaid: ['visible', 'srcCard', 'srcFixed', 'srcDynamic', 'srcReminder', 'showMinPay', 'showProgress', 'showPeriod', 'showNote', 'hideMissing'],
  cashflow: ['visible', 'showMinLine', 'showPeakAlert', 'showZeroCount'],
  breakdown: ['visible', 'showPct', 'showCount', 'showAvgTx'],
  transactions: ['visible', 'showSummaryBar', 'showOriginalCur', 'showRefundTag', 'onlyLarge'],
  statements: ['visible', 'showDuePreview', 'showGraceDays', 'showUnbilledAmt', 'showFeeBadge'],
  system: ['visible', 'showCardStruct', 'showMailHealth', 'showPushStats', 'showQuickActions'],
};

/** 编码单个模块为短查询串（长度恒 < 110 字节，安全适配 AppSetting.value VARCHAR(191)）。 */
export function encodeModuleRow(mod: DashboardModuleConfig): string {
  const params = new URLSearchParams();
  const bools = BOOL_FIELDS_BY_ID[mod.id]
    .map((key) => ((mod as Record<string, unknown>)[key] ? '1' : '0'))
    .join('');
  params.set('b', bools);
  params.set('sp', mod.span);
  params.set('sl', mod.slot);
  switch (mod.id) {
    case 'stats':
      params.set('cs', mod.cardStyle);
      params.set('dl', mod.digestLayout);
      break;
    case 'trend':
      params.set('cs', mod.chartStyle);
      params.set('mo', String(mod.months));
      params.set('cu', mod.currency);
      break;
    case 'unpaid':
      params.set('rs', mod.rowStyle);
      params.set('dw', mod.dueWindow);
      params.set('sb', mod.sortBy);
      params.set('lm', mod.limitMode);
      break;
    case 'cashflow':
      params.set('vs', mod.viewStyle);
      params.set('hz', String(mod.horizon));
      break;
    case 'breakdown':
      params.set('cs', mod.chartStyle);
      params.set('dm', mod.dimension);
      params.set('sc', mod.scope);
      params.set('tn', String(mod.topN));
      break;
    case 'transactions':
      params.set('tm', mod.tabMode);
      params.set('lm', String(mod.limit));
      break;
    case 'statements':
      params.set('vs', mod.viewStyle);
      params.set('sb', mod.sortBy);
      params.set('rg', mod.range);
      params.set('lm', String(mod.limit));
      break;
    case 'system':
      params.set('vs', mod.viewStyle);
      break;
  }
  return params.toString();
}

export function decodeModuleRow(base: DashboardModuleConfig, raw: string | undefined): DashboardModuleConfig {
  if (!raw) return base;
  try {
    const params = new URLSearchParams(raw);
    const next: Record<string, unknown> = { ...base };
    const rawBits = params.get('b') ?? '';
    // 兼容旧版 5 位 cashflow 布尔串（第 2 位曾为 includeCustomBills）
    const bits = base.id === 'cashflow' && rawBits.length === 5 ? `${rawBits[0]}${rawBits.slice(2)}` : rawBits;
    BOOL_FIELDS_BY_ID[base.id].forEach((field, idx) => {
      if (idx < bits.length) next[field] = bits[idx] === '1';
    });
    if (params.get('sp')) next.span = params.get('sp');
    if (params.get('sl')) next.slot = params.get('sl');
    switch (base.id) {
      case 'stats':
        if (params.get('cs')) next.cardStyle = params.get('cs');
        if (params.get('dl')) next.digestLayout = params.get('dl');
        break;
      case 'trend': {
        const cs = params.get('cs');
        if (cs) next.chartStyle = cs === 'stacked' ? 'bar' : cs;
        if (params.get('mo')) next.months = Number(params.get('mo'));
        if (params.get('cu')) next.currency = params.get('cu');
        break;
      }
      case 'unpaid':
        if (params.get('rs')) next.rowStyle = params.get('rs');
        if (params.get('dw')) next.dueWindow = params.get('dw');
        if (params.get('sb')) next.sortBy = params.get('sb');
        if (params.get('lm')) next.limitMode = params.get('lm');
        break;
      case 'cashflow':
        if (params.get('vs')) next.viewStyle = params.get('vs');
        if (params.get('hz')) next.horizon = Number(params.get('hz'));
        break;
      case 'breakdown': {
        if (params.get('cs')) next.chartStyle = params.get('cs');
        const dm = params.get('dm');
        if (dm === 'type') next.dimension = 'bank';
        else if (dm && ['bank', 'card'].includes(dm)) next.dimension = dm;
        if (params.get('sc')) next.scope = params.get('sc');
        if (params.get('tn')) next.topN = Number(params.get('tn'));
        break;
      }
      case 'transactions':
        if (params.get('tm')) next.tabMode = params.get('tm');
        if (params.get('lm')) next.limit = Number(params.get('lm'));
        break;
      case 'statements':
        if (params.get('vs')) next.viewStyle = params.get('vs');
        if (params.get('sb')) next.sortBy = params.get('sb');
        if (params.get('rg')) next.range = params.get('rg');
        if (params.get('lm')) next.limit = Number(params.get('lm'));
        break;
      case 'system':
        if (params.get('vs')) next.viewStyle = params.get('vs');
        break;
    }
    const parsed = dashboardModuleSchema.safeParse(next);
    return parsed.success ? parsed.data : base;
  } catch {
    return base;
  }
}

function decodeModuleList(
  defaults: DashboardModuleConfig[],
  orderRaw: string | undefined,
  rowMap: Map<string, string>,
  prefix: string,
): DashboardModuleConfig[] {
  const byId = new Map(defaults.map((m) => [m.id, decodeModuleRow(m, rowMap.get(`${prefix}${m.id}`))]));
  const requestedOrder = (orderRaw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s): s is DashboardModuleId => ALL_DASHBOARD_MODULE_IDS.includes(s as DashboardModuleId));
  const ordered: DashboardModuleConfig[] = [];
  const seen = new Set<DashboardModuleId>();
  for (const id of requestedOrder) {
    if (seen.has(id)) continue;
    seen.add(id);
    ordered.push(byId.get(id)!);
  }
  for (const m of defaults) {
    if (!seen.has(m.id)) ordered.push(byId.get(m.id)!);
  }
  if (!ordered.some((m) => m.visible)) {
    ordered[0] = { ...ordered[0]!, visible: true };
  }
  return ordered;
}

function decodeDeviceConfig(
  fallback: DashboardDeviceConfig,
  map: Map<string, string>,
  scopePrefix: 'd.' | 'm.',
): DashboardDeviceConfig {
  const globalRaw = map.get(`${DASHBOARD_CFG_PREFIX}${scopePrefix}global`) ?? map.get(`${DASHBOARD_CFG_PREFIX}global`);
  if (!globalRaw && !map.has(`${DASHBOARD_CFG_PREFIX}${scopePrefix}order`)) {
    return fallback;
  }
  const gp = new URLSearchParams(globalRaw ?? '');
  const pickEnum = <T>(schema: z.ZodType<T>, raw: string | null, def: T): T => {
    if (!raw) return def;
    const res = schema.safeParse(raw);
    return res.success ? res.data : def;
  };
  const rawEqualCols = gp.get('e');
  const parsedEqualCols = rawEqualCols ? Number(rawEqualCols) : NaN;
  const equalCols = parsedEqualCols === 2 || parsedEqualCols === 3 ? parsedEqualCols : fallback.equalCols;
  const candidate: DashboardDeviceConfig = {
    activePreset: pickEnum(dashboardPresetIdSchema, gp.get('p'), fallback.activePreset),
    layoutMode: pickEnum(dashboardLayoutModeSchema, gp.get('l'), fallback.layoutMode),
    containerWidth: pickEnum(dashboardContainerWidthSchema, gp.get('w'), fallback.containerWidth),
    density: pickEnum(dashboardDensitySchema, gp.get('d'), fallback.density),
    equalCols,
    overduePill: pickEnum(dashboardOverduePillSchema, gp.get('o'), fallback.overduePill),
    modules: decodeModuleList(
      fallback.modules,
      map.get(`${DASHBOARD_CFG_PREFIX}${scopePrefix}order`),
      map,
      `${DASHBOARD_CFG_PREFIX}${scopePrefix}`,
    ),
  };
  const parsed = dashboardDeviceConfigSchema.safeParse(candidate);
  return parsed.success ? parsed.data : fallback;
}

export function parseSeenTips(raw: string | undefined): DashboardTourTipKey[] {
  if (!raw) return [];
  const out: DashboardTourTipKey[] = [];
  const set = new Set<DashboardTourTipKey>();
  for (const part of raw.split(',')) {
    const parsed = dashboardTourTipSchema.safeParse(part.trim());
    if (parsed.success && !set.has(parsed.data)) {
      set.add(parsed.data);
      out.push(parsed.data);
    }
  }
  return out;
}

export async function readDashboardConfig(
  db: Pick<PrismaClient, 'appSetting'>,
): Promise<DashboardConfigBundle> {
  const rows = await db.appSetting.findMany({
    where: { key: { startsWith: DASHBOARD_CFG_PREFIX } },
  });
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const defaults = createDefaultDashboardBundle();

  return {
    desktop: decodeDeviceConfig(defaults.desktop, map, 'd.'),
    mobile: decodeDeviceConfig(defaults.mobile, map, 'm.'),
    seenTips: parseSeenTips(map.get(DASHBOARD_TOUR_SEEN_KEY)),
  };
}

export function serializeDeviceConfigRows(
  config: DashboardDeviceConfig,
  scopePrefix: 'd.' | 'm.',
): Array<{ key: string; value: string }> {
  const gp = new URLSearchParams({
    p: config.activePreset,
    l: config.layoutMode,
    w: config.containerWidth,
    d: config.density,
    e: String(config.equalCols),
    o: config.overduePill,
  });
  const entries: Array<{ key: string; value: string }> = [
    { key: `${DASHBOARD_CFG_PREFIX}${scopePrefix}global`, value: gp.toString() },
    { key: `${DASHBOARD_CFG_PREFIX}${scopePrefix}order`, value: config.modules.map((m) => m.id).join(',') },
  ];
  for (const mod of config.modules) {
    entries.push({ key: `${DASHBOARD_CFG_PREFIX}${scopePrefix}${mod.id}`, value: encodeModuleRow(mod) });
  }
  return entries;
}

let configWriteChain: Promise<unknown> = Promise.resolve();

function isRetryableConfigConflict(err: unknown): boolean {
  const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
  return code === 'P2002' || code === 'P2034';
}

export async function writeDashboardConfigPatch(
  db: Pick<PrismaClient, 'appSetting' | '$transaction'>,
  patch: DashboardConfigPatch,
): Promise<DashboardConfigBundle> {
  const validated = dashboardConfigPatchSchema.parse(patch);
  const run = configWriteChain.then(async () => {
    const upserts: Array<{ key: string; value: string }> = [];

    if (validated.desktop) {
      upserts.push(...serializeDeviceConfigRows(validated.desktop, 'd.'));
    }
    if (validated.mobile) {
      upserts.push(...serializeDeviceConfigRows(validated.mobile, 'm.'));
    }

    if (upserts.length > 0) {
      for (let attempt = 0; ; attempt++) {
        try {
          await db.$transaction(
            upserts.map(({ key, value }) =>
              db.appSetting.upsert({
                where: { key },
                create: { key, value },
                update: { value },
              }),
            ),
          );
          break;
        } catch (err) {
          if (!isRetryableConfigConflict(err) || attempt >= 3) throw err;
          await new Promise((r) => setTimeout(r, 15 * (attempt + 1)));
        }
      }
    }

    if (validated.seenTips && validated.seenTips.length > 0) {
      const canCas =
        typeof db.appSetting.createMany === 'function' &&
        typeof db.appSetting.updateMany === 'function';
      if (canCas) {
        for (let attempt = 0; attempt < 6; attempt++) {
          const current = await db.appSetting.findUnique({ where: { key: DASHBOARD_TOUR_SEEN_KEY } });
          const merged = Array.from(new Set([...parseSeenTips(current?.value), ...validated.seenTips])).join(',');
          if (!current) {
            const created = await db.appSetting.createMany({
              data: [{ key: DASHBOARD_TOUR_SEEN_KEY, value: merged }],
              skipDuplicates: true,
            });
            if (created.count === 1) break;
          } else {
            if (current.value === merged) break;
            const updated = await db.appSetting.updateMany({
              where: { key: DASHBOARD_TOUR_SEEN_KEY, value: current.value },
              data: { value: merged },
            });
            if (updated.count === 1) break;
          }
        }
      } else {
        const existingRow = await db.appSetting.findUnique({ where: { key: DASHBOARD_TOUR_SEEN_KEY } });
        const merged = Array.from(new Set([...parseSeenTips(existingRow?.value), ...validated.seenTips]));
        await db.$transaction([
          db.appSetting.upsert({
            where: { key: DASHBOARD_TOUR_SEEN_KEY },
            create: { key: DASHBOARD_TOUR_SEEN_KEY, value: merged.join(',') },
            update: { value: merged.join(',') },
          }),
        ]);
      }
    }

    return readDashboardConfig(db);
  });
  configWriteChain = run.catch(() => undefined);
  return run;
}

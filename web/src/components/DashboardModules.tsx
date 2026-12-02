import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { Alert, Button, Popover, Spin } from 'antd';
import type {
  BillRow,
  BreakdownDimension,
  BreakdownScope,
  DashboardBreakdownModule,
  DashboardCashflowModule,
  DashboardInsights,
  DashboardModuleConfig,
  DashboardModuleId,
  DashboardOverduePill,
  DashboardSchedule,
  DashboardStatementsModule,
  DashboardStatsModule,
  DashboardSummary,
  DashboardSystemModule,
  DashboardTransactionsModule,
  DashboardTrendModule,
  DashboardUnpaidModule,
  DashboardWork,
  TrendItem,
} from '../api/types';
import { currencyPrefix, formatMoney } from '../lib/money';
import { overdueText } from '../lib/overdue';
import { hasMetMinimumPayment, paidAmountOf } from '../lib/billPayment';
import { displayDate, displayPeriod } from '../lib/displayDate';
import BillAnnualFeeTag from './BillAnnualFeeTag';
import TrendChart from './TrendChart';

const DEFAULT_PALETTE = ['#275da8', '#2e8b6e', '#d47a22', '#6c5ce7', '#c24168', '#0984e3', '#636e72'];
const SHANGHAI_YMD_FMT = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });

/** 统一按上海业务时区提取 YYYY-MM-DD，杜绝 UTC ISO 字符串直接截取导致日期早算 1 天。 */
function toShanghaiYmd(value: string | Date): string {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return typeof value === 'string' ? value.slice(0, 10) : '';
  return SHANGHAI_YMD_FMT.format(d);
}
export { toShanghaiYmd };

function handleKeyActivate(e: KeyboardEvent, fn: () => void) {
  if (e.target !== e.currentTarget) return;
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    fn();
  }
}

function handleRowClickIgnoreInnerButtons(e: MouseEvent, fn: () => void) {
  const target = e.target as Node | null;
  if (target && !e.currentTarget.contains(target)) return;
  const el = target instanceof Element ? target : null;
  if (el && el !== e.currentTarget && el.closest('button, a, input, select, [role="button"], .ant-popover')) return;
  fn();
}

function buildDistinctPalette(raw?: string[]): string[] {
  if (!raw || raw.length === 0) return DEFAULT_PALETTE;
  const parseHex = (hex: string): [number, number, number] | null => {
    const m = /^#([0-9a-f]{6})/i.exec(hex.trim());
    if (!m) return null;
    const n = parseInt(m[1]!, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const out: string[] = [];
  for (const c of [...raw, ...DEFAULT_PALETTE]) {
    const rgb = parseHex(c);
    const tooClose =
      rgb != null &&
      out.some((prev) => {
        const p = parseHex(prev);
        if (!p) return prev === c;
        const dist = Math.hypot(rgb[0] - p[0], rgb[1] - p[1], rgb[2] - p[2]);
        return dist < 24;
      });
    if (!tooClose) out.push(c);
    if (out.length >= 7) break;
  }
  return out.length >= 2 ? out : DEFAULT_PALETTE;
}

function fmtCompact(amount: number, currency = 'CNY'): string {
  const abs = Math.abs(amount);
  const code = currency.toUpperCase();
  if (abs >= 10000) {
    const prefix = currencyPrefix(code);
    const sep = /[¥$€£]$/.test(prefix) ? '' : ' ';
    const digits = code === 'JPY' || code === 'KRW' ? 1 : 2;
    return `${amount < 0 ? '-' : ''}${prefix}${sep}${(abs / 10000).toFixed(digits)}万`;
  }
  return formatMoney(amount, code);
}

function shortMd(dateStr: string): string {
  if (!dateStr) return '';
  const ymdStr = toShanghaiYmd(dateStr);
  return ymdStr.length >= 10 ? ymdStr.slice(5, 10) : ymdStr;
}

function diffFromRef(targetDateStr: string, refDateStr: string): number {
  const a = Date.parse(`${toShanghaiYmd(targetDateStr)}T00:00:00Z`);
  const b = Date.parse(`${toShanghaiYmd(refDateStr)}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.round((a - b) / 86_400_000);
}

function dueHintText(
  dueDateStr: string,
  refDateStr: string,
  daysOverdue: number | null,
  metMin = false,
): string {
  if (daysOverdue != null && daysOverdue > 0) {
    return `${overdueText(daysOverdue)} · ${shortMd(dueDateStr)}`;
  }
  const df = diffFromRef(dueDateStr, refDateStr);
  if (df < 0) return `${metMin ? '已还最低' : '已过还款日'} · ${shortMd(dueDateStr)}`;
  if (df === 0) return `今天到期 · ${shortMd(dueDateStr)}`;
  if (df === 1) return `明天到期 · ${shortMd(dueDateStr)}`;
  return `${df} 天后 · ${shortMd(dueDateStr)}`;
}

const ICON_CARD = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
    <rect x="2.5" y="5" width="19" height="14" rx="2.6" />
    <line x1="2.5" y1="9.5" x2="21.5" y2="9.5" />
    <line x1="6.5" y1="14.5" x2="10.5" y2="14.5" />
  </svg>
);

const ICON_BILL = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
    <path d="M6 3h12a2 2 0 0 1 2 2v16l-3-1.8-3 1.8-3-1.8-3 1.8-3-1.8V5a2 2 0 0 1 2-2z" />
    <line x1="9" y1="8.5" x2="15" y2="8.5" />
    <line x1="9" y1="12.5" x2="13" y2="12.5" />
  </svg>
);

const ICON_BELL = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
    <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
    <path d="M13.73 21a2 2 0 0 1-3.46 0" />
  </svg>
);

function TailGroup({ tails }: { tails: string[] }) {
  if (tails.length === 0) return null;
  if (tails.length <= 2) return <span className="dm-tail-inline">{tails.join(' / ')}</span>;
  return (
    <Popover
      trigger="click"
      title={`卡片尾号（${tails.length} 张卡）`}
      content={
        <div
          className="dm-popover-tails"
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          {tails.map((t, idx) => (
            <span key={idx}>{t}</span>
          ))}
        </div>
      }
    >
      <button
        type="button"
        className="dm-tail-dotted"
        aria-label={`查看全部 ${tails.length} 张卡尾号`}
        onClick={(e) => e.stopPropagation()}
      >
        {tails[0]} 等 {tails.length} 张卡
      </button>
    </Popover>
  );
}

export interface ModuleRenderContext {
  isMobile: boolean;
  compactCol: boolean;
  overduePill: DashboardOverduePill;
  palette?: string[];
  summary: DashboardSummary | null;
  statsLoading: boolean;
  statsError: string | null;
  onRetryStats: () => void;
  work: DashboardWork | null;
  workLoading: boolean;
  workError: string | null;
  onRetryWork: () => void;
  schedule: DashboardSchedule | null;
  scheduleLoading: boolean;
  scheduleError: string | null;
  onRetrySchedule: () => void;
  insights: DashboardInsights | null;
  insightsLoading: boolean;
  insightsError: string | null;
  onRetryInsights: () => void;
  trendData?: DashboardInsights['trends'] | null;
  lineTrendItems?: TrendItem[];
  lineTrendCurrency?: string;
  lineTrendLoading?: boolean;
  lineTrendError?: string | null;
  onRetryLineTrend?: () => void;
  onPatchModule: (id: DashboardModuleId, patch: Record<string, unknown>) => void;
  onPayBill: (bill: BillRow) => void;
  onOpenBillDetail: (billId: number) => void;
  onOpenCard: (cardId: number) => void;
  onCompleteReminder: (occurrenceId: number) => Promise<void>;
  onNavigate: (path: string) => void;
}

// ================= 模块 1：核心概览 (stats) =================
function StatsModuleCard({ mod, ctx }: { mod: DashboardStatsModule; ctx: ModuleRenderContext }) {
  const { summary, work, schedule, insights, overduePill, isMobile, compactCol } = ctx;
  if (ctx.statsError && !summary) {
    return (
      <div className="dm-card dm-pad">
        <Alert type="error" showIcon title={ctx.statsError} action={<Button size="small" onClick={ctx.onRetryStats}>重试</Button>} />
      </div>
    );
  }

  const refDate = work?.date ?? insights?.date ?? (summary?.date ? toShanghaiYmd(summary.date) : toShanghaiYmd(new Date()));
  const unpaidCount = summary?.currentPeriod.unpaidCount ?? work?.bills.length ?? 0;
  const unknownCount = summary?.currentPeriod.unknownAmountCount ?? 0;
  const missingCardCount = work ? work.bills.filter((b) => b.recordType === 'card' && b.missing).length : 0;
  const pendingCustomAmtCount = work
    ? work.bills.filter((b) => b.recordType === 'custom' && b.remainingAmount == null).length
    : 0;
  const fallbackUnknownCount = work ? 0 : unknownCount;
  const pendingSummaryLabel = [
    missingCardCount > 0 ? `${missingCardCount} 笔未取得账单` : '',
    pendingCustomAmtCount > 0 ? `${pendingCustomAmtCount} 笔金额待填写` : '',
    fallbackUnknownCount > 0 ? `${fallbackUnknownCount} 笔待确认` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const overdueCount = work ? work.bills.filter((b) => b.daysOverdue != null && b.daysOverdue > 0).length : 0;
  const currencyList = summary?.currentPeriod.totalsByCurrency ?? [];
  const currencyMap = new Map<string, number>();
  for (const item of currencyList) {
    currencyMap.set(item.currency, (currencyMap.get(item.currency) ?? 0) + item.unpaidTotal);
  }
  const cnyTotal = currencyMap.get('CNY') ?? summary?.currentPeriod.unpaidTotal ?? 0;
  const foreignTotals = Array.from(currencyMap.entries())
    .filter(([cur, total]) => cur !== 'CNY' && total > 0)
    .map(([currency, unpaidTotal]) => ({ currency, unpaidTotal }));

  const cp = insights?.cycleProgress;
  const ov = insights?.overviewProgress;
  const hasProgressData = ov != null || cp != null || ((summary != null || work != null) && unpaidCount === 0);
  const rawPaidPct = ov?.paidPct ?? cp?.paidPct ?? (unpaidCount === 0 && (summary != null || work != null) ? 100 : 0);
  const paidTotalCny = ov?.paidTotalCny ?? cp?.paidTotalCny ?? 0;
  const billedTotalCny = ov?.billedTotalCny ?? Math.max(cp?.billedTotalCny ?? 0, paidTotalCny + cnyTotal);
  const paidPct =
    unpaidCount > 0 && rawPaidPct >= 100
      ? billedTotalCny > 0 && paidTotalCny > 0
        ? Math.min(99.9, Math.round((paidTotalCny / billedTotalCny) * 1000) / 10)
        : 0
      : rawPaidPct;

  // 组装用户勾选的指标池（inlineVal 供紧凑单行与分栏磁贴等不含副文案的视图使用，确保外币与异常原因自洽）
  const metrics: Array<{ label: string; val: string; inlineVal?: string; sub: string; urgent?: boolean }> = [];
  if (mod.mNextDue && work) {
    const firstBill = work.bills[0];
    if (firstBill) {
      const df = diffFromRef(firstBill.dueDate, refDate);
      const isOverdue = firstBill.daysOverdue != null && firstBill.daysOverdue > 0;
      const metMin = firstBill.recordType === 'card' && hasMetMinimumPayment(firstBill);
      const tag = isOverdue
        ? overdueText(firstBill.daysOverdue!)
        : df < 0
          ? metMin
            ? '已还最低'
            : '已过还款日'
          : df === 0
            ? '今天'
            : df === 1
              ? '明天'
              : `${df}天后`;
      const who = firstBill.recordType === 'card' ? `${firstBill.bankName ?? ''}` : `${firstBill.customName ?? ''}`;
      metrics.push({
        label: '最近还款',
        val: `${shortMd(firstBill.dueDate)} (${tag})`,
        inlineVal: who ? `${shortMd(firstBill.dueDate)} ${who} (${tag})` : `${shortMd(firstBill.dueDate)} (${tag})`,
        sub: who || '近期账单',
        urgent: isOverdue || df === 0 || (!metMin && df === 1),
      });
    } else {
      metrics.push({ label: '最近还款', val: '暂无待还', sub: '本期账单已结清' });
    }
  }
  if (mod.mNextStmt) {
    const stmtPool = insights?.statementsExtended ?? schedule?.statements ?? [];
    const nextStmt = stmtPool.find((s) => diffFromRef(s.date, refDate) >= 0) ?? stmtPool[0];
    if (nextStmt) {
      const df = diffFromRef(nextStmt.date, refDate);
      const tag = df < 0 ? '待收账单' : df === 0 ? '今天' : df === 1 ? '明天' : `${df}天后`;
      metrics.push({
        label: '下次出账',
        val: `${shortMd(nextStmt.date)} (${tag})`,
        inlineVal: `${shortMd(nextStmt.date)} ${nextStmt.bank} (${tag})`,
        sub: nextStmt.bank,
      });
    }
  }
  if (mod.mWeek7 && work) {
    const w7 = work.bills.filter((b) => diffFromRef(b.dueDate, refDate) <= 7);
    const w7Cny = w7.filter((b) => b.currency === 'CNY');
    const w7Fx = w7.length - w7Cny.length;
    const sum7 = w7Cny.reduce((s, b) => s + (b.remainingAmount ?? 0), 0);
    metrics.push({
      label: '近7天需还',
      val: sum7 === 0 && w7Fx > 0 ? `${w7Fx} 笔外币` : formatMoney(sum7, 'CNY'),
      inlineVal:
        w7Fx > 0
          ? sum7 > 0
            ? `${formatMoney(sum7, 'CNY')} +${w7Fx}笔外币`
            : `${w7Fx} 笔外币待还`
          : formatMoney(sum7, 'CNY'),
      sub: w7Fx > 0 ? `${w7Cny.length} 笔人民币 · 另 ${w7Fx} 笔外币` : `${w7Cny.length} 笔到期`,
      urgent: overdueCount > 0,
    });
  }
  if (mod.mWeek14 && work) {
    const w14 = work.bills.filter((b) => diffFromRef(b.dueDate, refDate) <= 14);
    const w14Cny = w14.filter((b) => b.currency === 'CNY');
    const w14Fx = w14.length - w14Cny.length;
    const sum14 = w14Cny.reduce((s, b) => s + (b.remainingAmount ?? 0), 0);
    metrics.push({
      label: '近14天需还',
      val: sum14 === 0 && w14Fx > 0 ? `${w14Fx} 笔外币` : formatMoney(sum14, 'CNY'),
      inlineVal:
        w14Fx > 0
          ? sum14 > 0
            ? `${formatMoney(sum14, 'CNY')} +${w14Fx}笔外币`
            : `${w14Fx} 笔外币待还`
          : formatMoney(sum14, 'CNY'),
      sub: w14Fx > 0 ? `${w14Cny.length} 笔人民币 · 另 ${w14Fx} 笔外币` : `${w14Cny.length} 笔到期`,
    });
  }
  if (mod.mMinPay && cp) {
    const unknownMin = cp.unknownMinCardCount ?? 0;
    const knownMin = cp.knownMinCardCount ?? 0;
    const foreignUnmet = cp.foreignUnmetMinCount ?? 0;
    if (cp.minRemainCny > 0) {
      metrics.push({
        label: '剩余最低还款',
        val: formatMoney(cp.minRemainCny, 'CNY'),
        inlineVal:
          foreignUnmet > 0
            ? `${formatMoney(cp.minRemainCny, 'CNY')} +${foreignUnmet}外币`
            : formatMoney(cp.minRemainCny, 'CNY'),
        sub:
          foreignUnmet > 0
            ? `另 ${foreignUnmet} 笔外币最低待还`
            : unknownMin > 0
              ? `另 ${unknownMin} 张卡未标最低`
              : '防逾期底线',
        urgent: true,
      });
    } else if (foreignUnmet > 0) {
      metrics.push({
        label: '剩余最低还款',
        val: `${foreignUnmet} 笔外币最低待还`,
        sub: unknownMin > 0 ? `另 ${unknownMin} 张卡未标注最低额` : '人民币账单最低已满足',
        urgent: true,
      });
    } else if (unknownMin > 0) {
      metrics.push({
        label: '剩余最低还款',
        val: knownMin > 0 ? '已知最低已满足' : '未标最低额',
        sub: `${unknownMin} 张卡未标注最低额`,
        urgent: false,
      });
    } else {
      metrics.push({
        label: '剩余最低还款',
        val: '已满足最低',
        sub: '本期无最低缺口',
        urgent: false,
      });
    }
  }
  if (mod.mUnbilled && insights) {
    const totalCnt = insights.transactions.unbilledTotalCount;
    const cnyCnt = insights.transactions.unbilledCnyCount ?? totalCnt;
    const fxCnt = Math.max(0, totalCnt - cnyCnt);
    metrics.push({
      label: '未出账实时消费',
      val: formatMoney(insights.transactions.unbilledNetCny, 'CNY'),
      inlineVal:
        fxCnt > 0
          ? `${formatMoney(insights.transactions.unbilledNetCny, 'CNY')} +${fxCnt}笔外币`
          : formatMoney(insights.transactions.unbilledNetCny, 'CNY'),
      sub: fxCnt > 0 ? `人民币 ${cnyCnt} 笔 · 外币 ${fxCnt} 笔` : `日度流水 ${cnyCnt} 笔`,
    });
  }
  if (mod.mMonthPaid && cp) {
    metrics.push({ label: '本月已还累计', val: formatMoney(cp.monthPaidCny, 'CNY'), sub: '含结清与部分还款' });
  }
  if (mod.mYtd && cp) {
    metrics.push({ label: '本年累计(YTD)', val: fmtCompact(cp.ytdCny, 'CNY'), sub: '当年累计账单' });
  }
  if (mod.mAssets && summary) {
    const errCnt = insights?.systemHealth.mail.errorCount ?? 0;
    metrics.push({
      label: '卡档与邮箱状态',
      val: `启用 ${summary.cards.active}/${summary.cards.total} 张`,
      inlineVal:
        errCnt > 0
          ? `启用 ${summary.cards.active}/${summary.cards.total} · ${errCnt}封异常`
          : `启用 ${summary.cards.active}/${summary.cards.total} 张`,
      sub: errCnt > 0 ? `${errCnt} 封邮件解析异常` : `${summary.email.enabled} 个邮箱启用`,
      urgent: errCnt > 0,
    });
  }

  const gridClass = isMobile || compactCol ? 'dm-digest-grid dm-cols-2' : 'dm-digest-grid dm-cols-3';

  if (mod.cardStyle === 'hero') {
    const odPillClass =
      overduePill === 'dot'
        ? 'dm-hero-pill dm-hero-pill-dot'
        : overduePill === 'solid'
          ? 'dm-hero-pill dm-hero-pill-solid'
          : 'dm-hero-pill dm-hero-pill-light';

    return (
      <Spin spinning={ctx.statsLoading && !summary}>
        <section className="dm-card dm-hero-banner dm-pad" aria-label="核心概览">
          <div className="dm-hero-inner">
            <div className="dm-row-between">
              <span className="dm-hero-label">当前待还</span>
              <button type="button" className="dm-hero-link" onClick={() => ctx.onNavigate('/bills')}>
                查看账单 ›
              </button>
            </div>

            <div className="dm-hero-amounts">
              <strong className={`dashboard-currency-value dm-hero-main-amt${compactCol ? ' is-compact' : ''}`}>
                {formatMoney(cnyTotal, 'CNY')}
              </strong>
              {foreignTotals.map((f) => (
                <span key={f.currency} className="dashboard-currency-value dm-hero-sub-amt">
                  + {formatMoney(f.unpaidTotal, f.currency)}
                </span>
              ))}
            </div>

            <div className="dm-hero-pills">
              <span className="dm-hero-pill">{unpaidCount} 笔待还</span>
              {overdueCount > 0 && (
                <span className={odPillClass}>
                  <i className="dm-pill-dot" aria-hidden="true" />
                  {overdueCount} 笔逾期
                </span>
              )}
              {missingCardCount > 0 && <span className="dm-hero-pill">{missingCardCount} 笔未取得账单</span>}
              {pendingCustomAmtCount > 0 && <span className="dm-hero-pill">{pendingCustomAmtCount} 笔金额待填写</span>}
              {fallbackUnknownCount > 0 && <span className="dm-hero-pill">{fallbackUnknownCount} 笔待确认</span>}
            </div>

            {mod.mProgress && hasProgressData && (
              <div className="dm-hero-progress">
                <div className="dm-row-between dm-hero-progress-meta">
                  <span>本期已还 {fmtCompact(paidTotalCny, 'CNY')}</span>
                  <strong>{paidPct}%</strong>
                </div>
                <div className="dm-hero-track">
                  <div className="dm-hero-fill" style={{ width: `${paidPct}%` }} />
                </div>
              </div>
            )}

            {metrics.length > 0 &&
              (mod.digestLayout === 'grid' ? (
                <div className={`${gridClass} dm-hero-digest`}>
                  {metrics.map((m) => (
                    <div key={m.label} className="dm-hero-tile">
                      <div className="dm-hero-tile-label">{m.label}</div>
                      <div className="dm-hero-tile-val">{m.val}</div>
                      <div className="dm-hero-tile-sub">{m.sub}</div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="dm-hero-inline-digest">
                  {metrics.map((m) => (
                    <span key={m.label}>
                      <em>{m.label}：</em>
                      <strong>{m.inlineVal ?? m.val}</strong>
                    </span>
                  ))}
                </div>
              ))}
          </div>
        </section>
      </Spin>
    );
  }

  const surfaceOverdueClass =
    overduePill === 'solid'
      ? 'dm-tag dm-overdue-solid'
      : overduePill === 'dot'
        ? 'dm-tag dm-tag-danger dm-overdue-dot'
        : 'dm-tag dm-tag-danger';

  if (mod.cardStyle === 'clean') {
    return (
      <Spin spinning={ctx.statsLoading && !summary}>
        <section className="dm-card dm-pad dm-stack" aria-label="核心概览">
          <div className="dm-row-between">
            <div className="dm-inline-tags">
              <span className="dm-sec-label">当前待还</span>
              <span className="dm-tag">{unpaidCount} 笔</span>
              {overdueCount > 0 && (
                <span className={surfaceOverdueClass}>
                  {overduePill === 'dot' && <i className="dm-pill-dot" aria-hidden="true" />}
                  {overdueCount} 笔逾期
                </span>
              )}
              {missingCardCount > 0 && <span className="dm-tag dm-tag-muted">{missingCardCount} 笔未取得账单</span>}
              {pendingCustomAmtCount > 0 && <span className="dm-tag dm-tag-warn">{pendingCustomAmtCount} 笔金额待填</span>}
              {fallbackUnknownCount > 0 && <span className="dm-tag dm-tag-warn">{fallbackUnknownCount} 笔待确认</span>}
            </div>
            <button type="button" className="dm-text-link" onClick={() => ctx.onNavigate('/bills')}>
              全部账单 ›
            </button>
          </div>

          <div className="dm-clean-amounts">
            <strong className="dashboard-currency-value dm-clean-main-amt">{formatMoney(cnyTotal, 'CNY')}</strong>
            {foreignTotals.map((f) => (
              <span key={f.currency} className="dashboard-currency-value dm-clean-sub-amt">
                + {formatMoney(f.unpaidTotal, f.currency)}
              </span>
            ))}
          </div>

          {mod.mProgress && hasProgressData && (
            <div className="dm-progress-block">
              <div className="dm-row-between dm-muted-xs">
                <span>
                  本期已还 {fmtCompact(paidTotalCny)} / 应还 {fmtCompact(billedTotalCny)}
                </span>
                <strong className="dm-primary-txt">{paidPct}%</strong>
              </div>
              <div className="dm-track">
                <div className="dm-fill-primary" style={{ width: `${paidPct}%` }} />
              </div>
            </div>
          )}

          {metrics.length > 0 && (
            <div className={`${gridClass} dm-clean-digest`}>
              {metrics.map((m) => (
                <div key={m.label} className="dm-soft-tile">
                  <div className="dm-muted-xs dm-truncate">{m.label}</div>
                  <div className={`dm-tile-val dm-truncate${m.urgent ? ' dm-danger-txt' : ''}`}>{m.val}</div>
                  <div className="dm-muted-xs dm-truncate">{m.sub}</div>
                </div>
              ))}
            </div>
          )}
        </section>
      </Spin>
    );
  }

  // 分栏磁贴风格 (tiles)
  return (
    <Spin spinning={ctx.statsLoading && !summary}>
      <section className="dm-card dm-pad dm-stack" aria-label="核心概览">
        <div className="dm-row-between">
          <div className="dm-inline-tags">
            <span className="dm-sec-label">核心概览</span>
            {overdueCount > 0 && (
              <span className={surfaceOverdueClass}>
                {overduePill === 'dot' && <i className="dm-pill-dot" aria-hidden="true" />}
                {overdueCount} 笔逾期
              </span>
            )}
            {missingCardCount > 0 && <span className="dm-tag dm-tag-muted">{missingCardCount} 笔未取得账单</span>}
            {pendingCustomAmtCount > 0 && <span className="dm-tag dm-tag-warn">{pendingCustomAmtCount} 笔金额待填</span>}
            {fallbackUnknownCount > 0 && <span className="dm-tag dm-tag-warn">{fallbackUnknownCount} 笔待确认</span>}
          </div>
          <button type="button" className="dm-text-link" onClick={() => ctx.onNavigate('/bills')}>
            全部账单 ›
          </button>
        </div>
        <div className="dm-tiles-top">
          <div
            role="button"
            tabIndex={0}
            className="dm-tile-primary dm-pointer"
            onClick={() => ctx.onNavigate('/bills')}
            onKeyDown={(e) => handleKeyActivate(e, () => ctx.onNavigate('/bills'))}
          >
            <div className="dm-tile-kicker">当前待还 ({unpaidCount}笔)</div>
            <div className="dashboard-currency-value dm-tile-big">{formatMoney(cnyTotal, 'CNY')}</div>
            <div className="dm-muted-xs">
              {foreignTotals.length > 0 ? (
                foreignTotals.map((f, idx) => (
                  <span key={f.currency} className="dashboard-currency-value">
                    {idx > 0 ? ' · ' : ''}
                    {formatMoney(f.unpaidTotal, f.currency)}
                  </span>
                ))
              ) : pendingSummaryLabel ? (
                `人民币汇总 · ${pendingSummaryLabel}`
              ) : (
                '人民币汇总'
              )}
            </div>
          </div>
          <div className="dm-tile-neutral">
            <div className="dm-muted-xs">逾期 / 结清率</div>
            <div className={`dm-tile-big ${overdueCount > 0 ? 'dm-danger-txt' : 'dm-success-txt'}`}>
              {overdueCount > 0 ? `${overdueCount} 逾期` : '0 逾期'}
              {hasProgressData ? ` · ${paidPct}%` : ''}
            </div>
            <div className="dm-muted-xs">
              {hasProgressData ? `已还 ${fmtCompact(paidTotalCny)}` : '正在汇总进度'}
            </div>
          </div>
        </div>
        {metrics.length > 0 && (
          <div className={gridClass}>
            {metrics.map((m) => (
              <div key={m.label} className="dm-outline-tile">
                <div className="dm-muted-xs dm-truncate">{m.label}</div>
                <div className={`dm-tile-val dm-truncate${m.urgent ? ' dm-danger-txt' : ''}`}>{m.val}</div>
                <div className="dm-muted-xs dm-truncate">{m.sub}</div>
              </div>
            ))}
          </div>
        )}
      </section>
    </Spin>
  );
}

// ================= 模块 2：月度账单趋势 (trend) =================
function TrendModuleCard({ mod, ctx }: { mod: DashboardTrendModule; ctx: ModuleRenderContext }) {
  const [selIdx, setSelIdx] = useState<number | null>(null);
  const trendSource = ctx.trendData ?? ctx.insights?.trends;
  const noLineItems = !ctx.lineTrendItems || ctx.lineTrendItems.length === 0;

  const currencies = trendSource?.currencies ?? ['CNY'];
  const cur = trendSource
    ? currencies.includes(mod.currency)
      ? mod.currency
      : currencies[0] ?? 'CNY'
    : mod.currency || 'CNY';
  const rawSeries = useMemo(() => trendSource?.byCurrency[cur] ?? [], [trendSource, cur]);
  const currentYear = (ctx.insights?.date ?? toShanghaiYmd(new Date())).slice(0, 4);

  const series = useMemo(() => {
    const filtered =
      mod.months === 11
        ? rawSeries.filter((item) => item.period.startsWith(currentYear))
        : rawSeries.slice(-mod.months);
    return filtered.map((item) => ({
      ...item,
      displayTotal: item.total,
    }));
  }, [rawSeries, mod.months, currentYear]);

  const matchedLineItems =
    ctx.lineTrendItems &&
    ctx.lineTrendItems.length > 0 &&
    (!ctx.lineTrendCurrency || ctx.lineTrendCurrency === cur)
      ? ctx.lineTrendItems
      : null;

  const fallbackLineItems = useMemo<TrendItem[]>(
    () =>
      series.map((s) => ({
        period: s.period,
        total: s.hasData === false ? null : s.displayTotal,
        count: s.count,
      })),
    [series],
  );

  const lineItems = useMemo<TrendItem[]>(() => {
    if (matchedLineItems) {
      return mod.months === 11
        ? matchedLineItems.filter((item) => item.period.startsWith(currentYear))
        : matchedLineItems.slice(-mod.months);
    }
    // 折线趋势接口正在请求时不先用洞察快照短暂渲染再切换，避免图表画布在首屏重挂
    if (mod.chartStyle === 'line' && ctx.lineTrendLoading && !ctx.lineTrendError) {
      return [];
    }
    return fallbackLineItems;
  }, [matchedLineItems, mod.months, mod.chartStyle, currentYear, ctx.lineTrendLoading, ctx.lineTrendError, fallbackLineItems]);

  if (mod.chartStyle === 'line' && ctx.lineTrendError && noLineItems && !trendSource) {
    return (
      <div className="dm-card dm-pad">
        <Alert
          type="error"
          showIcon
          title={ctx.lineTrendError}
          action={ctx.onRetryLineTrend ? <Button size="small" onClick={ctx.onRetryLineTrend}>重试</Button> : undefined}
        />
      </div>
    );
  }

  if (ctx.insightsError && !trendSource && (noLineItems || mod.chartStyle !== 'line')) {
    return (
      <div className="dm-card dm-pad">
        <Alert type="error" showIcon title={ctx.insightsError} action={<Button size="small" onClick={ctx.onRetryInsights}>重试</Button>} />
      </div>
    );
  }

  // 柱状图口径（来自 insights.trends，按完整 rawSeries 查找上一期确保首根柱子及 YTD 1 月保留环比）
  const validDataSeries = series.filter((item) => item.hasData !== false && item.count > 0);
  const defaultIdx = (() => {
    for (let i = series.length - 1; i >= 0; i--) {
      if (series[i]!.hasData !== false && series[i]!.count > 0) return i;
    }
    return Math.max(0, series.length - 1);
  })();
  const activeIdx = selIdx != null && selIdx < series.length ? selIdx : defaultIdx;
  const active = series[activeIdx];
  const activeRawIdx = active ? rawSeries.findIndex((r) => r.period === active.period) : -1;
  const prevRaw = activeRawIdx > 0 ? rawSeries[activeRawIdx - 1] : null;
  const momPct =
    active && prevRaw && prevRaw.hasData !== false && prevRaw.total > 0
      ? ((active.displayTotal - prevRaw.total) / prevRaw.total) * 100
      : null;

  const sumTotal = validDataSeries.reduce((s, r) => s + r.displayTotal, 0);
  const sumCount = validDataSeries.reduce((s, r) => s + r.count, 0);
  const avgVal = validDataSeries.length > 0 ? sumTotal / validDataSeries.length : 0;
  const maxItem = validDataSeries.reduce<(typeof series)[number] | undefined>(
    (best, r) => (!best || r.displayTotal > best.displayTotal ? r : best),
    validDataSeries[0],
  );
  const minItem = validDataSeries.reduce<(typeof series)[number] | undefined>(
    (best, r) => (!best || r.displayTotal < best.displayTotal ? r : best),
    validDataSeries[0],
  );

  // 折线图口径：顶部读数条、折线画布与底部四格统一消费同一份 lineItems，杜绝读数与画布/汇总不一致
  const fullLineSource = matchedLineItems ?? lineItems;
  const validLineItems = lineItems.filter((i): i is TrendItem & { total: number } => i.total != null);
  const hasAnyLineData = validLineItems.length > 0;
  const lineActive = validLineItems[validLineItems.length - 1];
  const lineFullIdx = lineActive ? fullLineSource.findIndex((r) => r.period === lineActive.period) : -1;
  const linePrev = lineFullIdx > 0 ? fullLineSource[lineFullIdx - 1] : null;
  const lineMomPct =
    lineActive && linePrev && linePrev.total != null && linePrev.total > 0
      ? ((lineActive.total - linePrev.total) / linePrev.total) * 100
      : null;
  const lineYoyPct = lineActive ? (rawSeries.find((r) => r.period === lineActive.period)?.yoyPct ?? null) : null;
  const lineSumTotal = validLineItems.reduce((s, r) => s + r.total, 0);
  const lineSumCount = validLineItems.reduce((s, r) => s + r.count, 0);
  const lineAvgVal = validLineItems.length > 0 ? lineSumTotal / validLineItems.length : 0;
  const lineMaxItem = validLineItems.reduce<(TrendItem & { total: number }) | undefined>(
    (best, r) => (!best || r.total > best.total ? r : best),
    validLineItems[0],
  );
  const lineMinItem = validLineItems.reduce<(TrendItem & { total: number }) | undefined>(
    (best, r) => (!best || r.total < best.total ? r : best),
    validLineItems[0],
  );

  const W = 440;
  const H = 116;
  const padL = 44;
  const padR = 14;
  const padT = 16;
  const padB = 22;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxVal = Math.max(...series.map((s) => s.displayTotal), avgVal, 1) * 1.15;
  const yAt = (v: number) => padT + plotH - (v / maxVal) * plotH;
  const avgY = yAt(avgVal);

  const waitingLineTrend =
    mod.chartStyle === 'line' && Boolean(ctx.lineTrendLoading && !hasAnyLineData && !ctx.lineTrendError);
  const spinning =
    mod.chartStyle === 'line'
      ? waitingLineTrend
      : Boolean(ctx.insightsLoading && !trendSource);

  return (
    <Spin spinning={spinning}>
      <section className="dm-card dm-pad dm-stack" aria-label="月度账单趋势">
        <div className="dm-row-between dm-wrap">
          <div className="dm-inline-tags">
            <h3 className="dm-card-title">月度账单趋势</h3>
            <span className="dm-tag">{mod.months === 11 ? '本年YTD' : `近${(mod.chartStyle === 'line' ? lineItems.length : series.length) || mod.months}月`}</span>
          </div>
          <div className="dm-inline-tags">
            <div className="dm-seg-group">
              <button
                type="button"
                aria-pressed={mod.chartStyle === 'line'}
                className={`dm-seg-btn is-xs${mod.chartStyle === 'line' ? ' is-on' : ''}`}
                onClick={() => ctx.onPatchModule('trend', { chartStyle: 'line' })}
              >
                折线
              </button>
              <button
                type="button"
                aria-pressed={mod.chartStyle === 'bar'}
                className={`dm-seg-btn is-xs${mod.chartStyle === 'bar' ? ' is-on' : ''}`}
                onClick={() => ctx.onPatchModule('trend', { chartStyle: 'bar' })}
              >
                柱状
              </button>
            </div>
            {currencies.length > 1 && (
              <select
                aria-label="趋势币种"
                className="dm-mini-select"
                value={cur}
                onChange={(e) => {
                  setSelIdx(null);
                  ctx.onPatchModule('trend', { currency: e.target.value });
                }}
              >
                {currencies.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        {mod.chartStyle === 'line' && ctx.lineTrendError && !matchedLineItems && (
          <Alert
            type="error"
            showIcon
            title={ctx.lineTrendError}
            action={ctx.onRetryLineTrend ? <Button size="small" onClick={ctx.onRetryLineTrend}>重试</Button> : undefined}
          />
        )}

        {mod.chartStyle === 'line' ? (
          hasAnyLineData ? (
            <>
              {lineActive && (
                <div className="dm-readout-bar">
                  <div className="dm-inline-tags">
                    <span className="dm-muted-xs">{displayPeriod(lineActive.period)}</span>
                    <strong className="dm-readout-amt">{formatMoney(lineActive.total, cur)}</strong>
                    {mod.showCount && <span className="dm-muted-xs">· {lineActive.count} 笔</span>}
                  </div>
                  <div className="dm-inline-tags dm-tabular">
                    {mod.showMom && lineMomPct != null && (
                      <span className={lineMomPct > 0 ? 'dm-danger-txt dm-xs' : 'dm-success-txt dm-xs'}>
                        环比 {lineMomPct > 0 ? '+' : ''}
                        {lineMomPct.toFixed(1)}%
                      </span>
                    )}
                    {mod.showYoy && lineYoyPct != null && (
                      <span className={lineYoyPct > 0 ? 'dm-danger-txt dm-xs' : 'dm-success-txt dm-xs'}>
                        同比 {lineYoyPct > 0 ? '+' : ''}
                        {lineYoyPct.toFixed(1)}%
                      </span>
                    )}
                  </div>
                </div>
              )}

              <TrendChart items={lineItems} currency={cur} height={ctx.isMobile ? 88 : 112} />

              {mod.showSummaryStrip && lineMaxItem && lineMinItem && (
                <div className={`dm-stat-strip ${ctx.compactCol ? 'dm-cols-2' : 'dm-cols-4'}`}>
                  <div className="dm-stat-cell">
                    <span className="dm-muted-xs">区间累计({lineSumCount}笔)</span>
                    <strong className="dm-truncate">{fmtCompact(lineSumTotal, cur)}</strong>
                  </div>
                  <div className="dm-stat-cell">
                    <span className="dm-muted-xs">月均账单</span>
                    <strong className="dm-truncate">{fmtCompact(lineAvgVal, cur)}</strong>
                  </div>
                  <div className="dm-stat-cell">
                    <span className="dm-muted-xs">最高({displayPeriod(lineMaxItem.period)})</span>
                    <strong className="dm-danger-txt dm-truncate">{fmtCompact(lineMaxItem.total, cur)}</strong>
                  </div>
                  <div className="dm-stat-cell">
                    <span className="dm-muted-xs">最低({displayPeriod(lineMinItem.period)})</span>
                    <strong className="dm-success-txt dm-truncate">{fmtCompact(lineMinItem.total, cur)}</strong>
                  </div>
                </div>
              )}
            </>
          ) : waitingLineTrend ? (
            <div style={{ minHeight: ctx.isMobile ? 120 : 168 }} />
          ) : ctx.lineTrendError ? null : (
            <div className="dm-empty">暂无历史月度账单数据</div>
          )
        ) : active && validDataSeries.length > 0 ? (
          <>
            <div className="dm-readout-bar">
              <div className="dm-inline-tags">
                <span className="dm-muted-xs">{displayPeriod(active.period)}</span>
                <strong className="dm-readout-amt">{formatMoney(active.displayTotal, cur)}</strong>
                {mod.showCount && <span className="dm-muted-xs">· {active.count} 笔</span>}
              </div>
              <div className="dm-inline-tags dm-tabular">
                {mod.showMom && momPct != null && (
                  <span className={momPct > 0 ? 'dm-danger-txt dm-xs' : 'dm-success-txt dm-xs'}>
                    环比 {momPct > 0 ? '+' : ''}
                    {momPct.toFixed(1)}%
                  </span>
                )}
                {mod.showYoy && active.yoyPct != null && (
                  <span className={active.yoyPct > 0 ? 'dm-danger-txt dm-xs' : 'dm-success-txt dm-xs'}>
                    同比 {active.yoyPct > 0 ? '+' : ''}
                    {active.yoyPct.toFixed(1)}%
                  </span>
                )}
              </div>
            </div>

            <svg viewBox={`0 0 ${W} ${H}`} className="dm-svg-chart">
              <line x1={padL} y1={padT + plotH} x2={W - padR} y2={padT + plotH} stroke="var(--border)" strokeWidth="1" />
              <text x={padL - 5} y={padT + 4} textAnchor="end" fontSize="9.5" fill="var(--text-secondary)">
                {fmtCompact(maxVal, cur)}
              </text>
              <text x={padL - 5} y={padT + plotH} textAnchor="end" fontSize="9.5" fill="var(--text-secondary)">
                0
              </text>
              {mod.showAvgLine && avgVal > 0 && (
                <line
                  x1={padL}
                  y1={avgY}
                  x2={W - padR}
                  y2={avgY}
                  stroke="var(--primary)"
                  strokeDasharray="4 3"
                  strokeWidth="1"
                  opacity="0.55"
                />
              )}

              {series.map((s, i) => {
                const slotW = plotW / series.length;
                const barW = Math.min(24, Math.max(9, slotW * 0.55));
                const cx = padL + slotW * i + slotW / 2;
                const isSel = i === activeIdx;
                const hTotal = Math.max(s.displayTotal > 0 ? 3 : 1, (s.displayTotal / maxVal) * plotH);
                const yTop = padT + plotH - hTotal;
                const isPeak = mod.showPeakPin && maxItem && s.period === maxItem.period && s.displayTotal > 0 && validDataSeries.length > 2;
                return (
                  <g
                    key={s.period}
                    role="button"
                    tabIndex={0}
                    aria-label={`${displayPeriod(s.period)} ${formatMoney(s.displayTotal, cur)}`}
                    aria-pressed={isSel}
                    className="dm-pointer"
                    onClick={() => setSelIdx(i)}
                    onKeyDown={(e) => handleKeyActivate(e, () => setSelIdx(i))}
                  >
                    <rect x={cx - slotW / 2} y={padT} width={slotW} height={plotH + 18} fill="transparent" />
                    <rect
                      x={cx - barW / 2}
                      y={yTop}
                      width={barW}
                      height={hTotal}
                      rx="3"
                      fill="var(--primary)"
                      opacity={isSel ? 1 : 0.65}
                    />
                    {isPeak && (
                      <text x={cx} y={Math.max(10, yTop - 4)} textAnchor="middle" fontSize="9" fontWeight="600" fill="var(--danger)">
                        峰值
                      </text>
                    )}
                  </g>
                );
              })}

              {series.map((s, i) => {
                const step = series.length > 8 ? 2 : 1;
                if (i % step !== 0 && i !== series.length - 1 && i !== activeIdx) return null;
                const cx = padL + (plotW / series.length) * i + plotW / series.length / 2;
                return (
                  <text
                    key={s.period}
                    x={cx}
                    y={H - 4}
                    textAnchor="middle"
                    fontSize="10"
                    fontWeight={i === activeIdx ? '700' : '400'}
                    fill={i === activeIdx ? 'var(--primary)' : 'var(--text-secondary)'}
                  >
                    {displayPeriod(s.period)}
                  </text>
                );
              })}
            </svg>

            {mod.showSummaryStrip && maxItem && minItem && (
              <div className={`dm-stat-strip ${ctx.compactCol ? 'dm-cols-2' : 'dm-cols-4'}`}>
                <div className="dm-stat-cell">
                  <span className="dm-muted-xs">区间累计({sumCount}笔)</span>
                  <strong className="dm-truncate">{fmtCompact(sumTotal, cur)}</strong>
                </div>
                <div className="dm-stat-cell">
                  <span className="dm-muted-xs">月均账单</span>
                  <strong className="dm-truncate">{fmtCompact(avgVal, cur)}</strong>
                </div>
                <div className="dm-stat-cell">
                  <span className="dm-muted-xs">最高({displayPeriod(maxItem.period)})</span>
                  <strong className="dm-danger-txt dm-truncate">{fmtCompact(maxItem.displayTotal, cur)}</strong>
                </div>
                <div className="dm-stat-cell">
                  <span className="dm-muted-xs">最低({displayPeriod(minItem.period)})</span>
                  <strong className="dm-success-txt dm-truncate">{fmtCompact(minItem.displayTotal, cur)}</strong>
                </div>
              </div>
            )}
          </>
        ) : (
          <div className="dm-empty">暂无历史月度账单数据</div>
        )}
      </section>
    </Spin>
  );
}

// ================= 模块 3：待还与待办 (unpaid) =================
interface UnifiedTodoEntry {
  key: string;
  kind: 'card_bill' | 'fixed_bill' | 'dynamic_bill' | 'general_reminder';
  dueDate: string;
  daysOverdue: number | null;
  bill?: BillRow;
  reminder?: { id: number; name: string; note: string | null; date: string };
}

function UnpaidModuleCard({ mod, ctx }: { mod: DashboardUnpaidModule; ctx: ModuleRenderContext }) {
  const [completingId, setCompletingId] = useState<number | null>(null);
  const completingRef = useRef(false);
  const [expandedAll, setExpandedAll] = useState(false);

  useEffect(() => {
    setExpandedAll(false);
  }, [mod.dueWindow, mod.srcCard, mod.srcFixed, mod.srcDynamic, mod.srcReminder, mod.hideMissing, mod.limitMode]);

  if (ctx.workError && !ctx.work) {
    return (
      <div className="dm-card dm-pad">
        <Alert type="error" showIcon title={ctx.workError} action={<Button size="small" onClick={ctx.onRetryWork}>重试</Button>} />
      </div>
    );
  }

  const work = ctx.work;
  const refDate = work?.date ?? ctx.insights?.date ?? toShanghaiYmd(new Date());
  const reminderSource = ctx.insights?.allOpenReminders ?? work?.reminders ?? [];

  const merged: UnifiedTodoEntry[] = [];
  for (const b of work?.bills ?? []) {
    const dueYmd = toShanghaiYmd(b.dueDate);
    if (b.recordType === 'card') {
      if (!mod.srcCard) continue;
      if (mod.hideMissing && b.missing) continue;
      merged.push({
        key: b.id != null ? `bill:${b.id}` : `missing:${b.cardId}:${b.period}:${b.currency}`,
        kind: 'card_bill',
        dueDate: dueYmd,
        daysOverdue: b.daysOverdue,
        bill: b,
      });
    } else {
      const isFixed = b.customBusinessType === 'fixed_bill';
      if (isFixed && !mod.srcFixed) continue;
      if (!isFixed && !mod.srcDynamic) continue;
      merged.push({
        key: `custom:${b.customOccurrenceId}`,
        kind: isFixed ? 'fixed_bill' : 'dynamic_bill',
        dueDate: dueYmd,
        daysOverdue: b.daysOverdue,
        bill: b,
      });
    }
  }
  if (mod.srcReminder) {
    for (const r of reminderSource) {
      const remYmd = toShanghaiYmd(r.date);
      merged.push({
        key: `rem:${r.id}`,
        kind: 'general_reminder',
        dueDate: remYmd,
        daysOverdue: diffFromRef(remYmd, refDate) < 0 ? Math.abs(diffFromRef(remYmd, refDate)) : null,
        reminder: r,
      });
    }
  }

  const filtered = merged.filter((item) => {
    if (mod.dueWindow === 'all') return true;
    return diffFromRef(item.dueDate, refDate) <= Number(mod.dueWindow);
  });

  if (mod.sortBy === 'amount') {
    filtered.sort((a, b) => {
      const oa = a.daysOverdue != null && a.daysOverdue > 0 ? 1 : 0;
      const ob = b.daysOverdue != null && b.daysOverdue > 0 ? 1 : 0;
      if (oa !== ob) return ob - oa;
      const ra = a.bill?.remainingAmount ?? -1;
      const rb = b.bill?.remainingAmount ?? -1;
      return rb - ra || a.dueDate.localeCompare(b.dueDate) || a.key.localeCompare(b.key);
    });
  } else {
    filtered.sort((a, b) => {
      const oa = a.daysOverdue != null && a.daysOverdue > 0 ? 1 : 0;
      const ob = b.daysOverdue != null && b.daysOverdue > 0 ? 1 : 0;
      if (oa !== ob) return ob - oa;
      return a.dueDate.localeCompare(b.dueDate) || a.key.localeCompare(b.key);
    });
  }

  const limitNum = mod.limitMode === 'infinite' ? filtered.length : Number(mod.limitMode);
  const cap = expandedAll || mod.limitMode === 'infinite' ? filtered.length : limitNum;
  const shown = filtered.slice(0, cap);
  const stackAmount = ctx.isMobile || ctx.compactCol;
  const isCompact = mod.rowStyle === 'compact';
  const rowBaseClass = `dm-todo-row${isCompact ? ' is-compact' : ''}${ctx.isMobile ? ' home-mobile-bill' : ''}`;

  const renderEntryRow = (entry: UnifiedTodoEntry) => {
    const df = diffFromRef(entry.dueDate, refDate);
    const isOverdue = entry.daysOverdue != null && entry.daysOverdue > 0;
    const metMin = entry.kind === 'card_bill' && entry.bill != null && hasMetMinimumPayment(entry.bill);
    const urgent = isOverdue || df === 0;
    const dueTone = isOverdue
      ? 'dm-danger-txt'
      : df < 0 && metMin
        ? 'dm-primary-txt'
        : df <= 2
          ? 'dm-warn-txt'
          : 'dm-muted-txt';

    if (entry.kind === 'general_reminder' && entry.reminder) {
      const r = entry.reminder;
      return (
        <div key={entry.key} className={rowBaseClass}>
          <div className="dm-todo-left">
            {isCompact ? (
              <span className={`dm-dot ${urgent ? 'is-danger' : 'is-primary'}`} />
            ) : (
              <span className={`dm-todo-icon ${urgent ? 'is-urgent' : 'is-calm'}`}>{ICON_BELL}</span>
            )}
            <div className="dm-todo-body">
              <div className="dm-todo-title-clamp">{r.name}</div>
              <div className="dm-todo-sub">
                <span className={`dm-tabular ${dueTone}`}>{dueHintText(entry.dueDate, refDate, entry.daysOverdue)}</span>
                {mod.showNote && r.note && <span className="dm-truncate">· {r.note}</span>}
              </div>
            </div>
          </div>
          <div className="dm-todo-right">
            <Button
              size="small"
              loading={completingId === r.id}
              disabled={completingId != null}
              onClick={async () => {
                if (completingRef.current) return;
                completingRef.current = true;
                setCompletingId(r.id);
                try {
                  await ctx.onCompleteReminder(r.id);
                } finally {
                  completingRef.current = false;
                  setCompletingId(null);
                }
              }}
            >
              完成
            </Button>
          </div>
        </div>
      );
    }

    const b = entry.bill!;
    const paidAmt = paidAmountOf(b);
    const pct = b.amount && b.amount > 0 && paidAmt > 0 ? Math.min(100, Math.round((paidAmt / b.amount) * 100)) : 0;
    const minRemain =
      b.minAmount != null && b.minAmount > 0 ? Math.max(0, Math.round((b.minAmount - paidAmt) * 100) / 100) : 0;
    const icon = entry.kind === 'card_bill' ? ICON_CARD : ICON_BILL;

    const amountNode = b.missing ? (
      <span className="dm-muted-xs">未取得账单</span>
    ) : b.remainingAmount == null ? (
      <span className="dm-warn-txt dm-xs-bold">金额待填写</span>
    ) : (
      <strong className={`dm-todo-amt dm-tabular${urgent ? ' dm-danger-txt' : ''}`}>
        {paidAmt > 0 ? '剩 ' : ''}
        {formatMoney(b.remainingAmount, b.currency)}
      </strong>
    );

    const btnText = b.recordType === 'card' ? '标记已还' : b.remainingAmount == null ? '填金额' : '标记已还';

    return (
      <div key={entry.key} id={`home-${entry.key}`} className={rowBaseClass}>
        <div className="dm-todo-left">
          {isCompact ? (
            <span className={`dm-dot ${urgent ? 'is-danger' : 'is-primary'}`} />
          ) : (
            <span className={`dm-todo-icon ${urgent ? 'is-urgent' : 'is-calm'}`}>{icon}</span>
          )}
          <div className="dm-todo-body">
            {entry.kind === 'card_bill' ? (
              <div className="dm-todo-card-line">
                <button
                  type="button"
                  className="dm-entity-btn dm-truncate"
                  onClick={() => (b.id != null ? ctx.onOpenBillDetail(b.id) : b.cardId != null ? ctx.onOpenCard(b.cardId) : undefined)}
                >
                  {b.bankName}
                </button>
                <TailGroup tails={b.cardTails} />
                {mod.showPeriod && b.period && <span className="dm-tag-muted">{displayPeriod(b.period)}</span>}
                {b.annualFeeAmount != null && b.annualFeeAmount > 0 && (
                  <BillAnnualFeeTag amount={b.annualFeeAmount} currency={b.currency} />
                )}
              </div>
            ) : (
              <div className="dm-todo-card-line">
                <span className="dm-todo-title-clamp">{b.customName}</span>
                {mod.showPeriod && b.period && <span className="dm-tag-muted">{displayPeriod(b.period)}</span>}
              </div>
            )}

            {stackAmount && <div className="dm-todo-mob-amt">{amountNode}</div>}

            <div className="dm-todo-sub">
              <span className={`dm-tabular ${dueTone}`}>{dueHintText(entry.dueDate, refDate, entry.daysOverdue, metMin)}</span>
              {mod.showMinPay && minRemain > 0 && (
                <span className="dm-warn-txt dm-tabular">· 最低剩 {formatMoney(minRemain, b.currency)}</span>
              )}
              {mod.showNote && b.note && <span className="dm-truncate">· {b.note}</span>}
            </div>

            {mod.showProgress && pct > 0 && (
              <div className="dm-mini-progress">
                <div className="dm-mini-track">
                  <div className="dm-mini-fill" style={{ width: `${pct}%` }} />
                </div>
                <span className="dm-muted-xs dm-tabular">已还 {pct}%</span>
              </div>
            )}
          </div>
        </div>

        <div className="dm-todo-right">
          {!stackAmount && <div className="dm-todo-desk-amt">{amountNode}</div>}
          <Button size="small" onClick={() => ctx.onPayBill(b)}>
            {btnText}
          </Button>
        </div>
      </div>
    );
  };

  return (
    <Spin spinning={ctx.workLoading && !work}>
      <section className="dm-card dm-overflow-hidden home-ledger" aria-label="待还与待办">
        <div className="dm-card-head">
          <div className="dm-inline-tags">
            <h3 className="dm-card-title">待还与待办</h3>
            <span className="dm-tag dm-tabular">{filtered.length} 项</span>
          </div>
          <div className="dm-inline-tags">
            <div className="dm-seg-group">
              <button
                type="button"
                aria-pressed={mod.sortBy === 'due'}
                className={`dm-seg-btn is-xs${mod.sortBy === 'due' ? ' is-on' : ''}`}
                onClick={() => ctx.onPatchModule('unpaid', { sortBy: 'due' })}
              >
                按日期
              </button>
              <button
                type="button"
                aria-pressed={mod.sortBy === 'amount'}
                className={`dm-seg-btn is-xs${mod.sortBy === 'amount' ? ' is-on' : ''}`}
                onClick={() => ctx.onPatchModule('unpaid', { sortBy: 'amount' })}
              >
                按金额
              </button>
            </div>
            <button type="button" className="dm-text-link" onClick={() => ctx.onNavigate('/bills')}>
              全部 ›
            </button>
          </div>
        </div>

        {shown.length === 0 ? (
          <div className="dm-empty">当前筛选条件下暂无待还与待办事项</div>
        ) : mod.rowStyle === 'grouped' ? (
          <div>
            {[
              {
                label: '已逾期',
                tone: 'dm-danger-txt',
                items: shown.filter((t) => t.daysOverdue != null && t.daysOverdue > 0),
              },
              {
                label: '今明到期',
                tone: 'dm-warn-txt',
                items: shown.filter((t) => {
                  const d = diffFromRef(t.dueDate, refDate);
                  return (t.daysOverdue == null || t.daysOverdue <= 0) && d >= 0 && d <= 1;
                }),
              },
              {
                label: '7 天内到期',
                tone: 'dm-primary-txt',
                items: shown.filter((t) => {
                  const d = diffFromRef(t.dueDate, refDate);
                  return (t.daysOverdue == null || t.daysOverdue <= 0) && d > 1 && d <= 7;
                }),
              },
              (() => {
                const pastDueItems = shown.filter((t) => {
                  const d = diffFromRef(t.dueDate, refDate);
                  return (t.daysOverdue == null || t.daysOverdue <= 0) && d < 0;
                });
                const allMetRealMin =
                  pastDueItems.length > 0 &&
                  pastDueItems.every(
                    (t) =>
                      t.kind === 'card_bill' &&
                      t.bill != null &&
                      hasMetMinimumPayment(t.bill) &&
                      (t.bill.minAmount ?? 0) > 0,
                  );
                return {
                  label: allMetRealMin ? '已还最低 · 待结清' : '已过还款日 · 待结清',
                  tone: 'dm-primary-txt',
                  items: pastDueItems,
                };
              })(),
              {
                label: '远期待办',
                tone: 'dm-muted-txt',
                items: shown.filter((t) => {
                  const d = diffFromRef(t.dueDate, refDate);
                  return (t.daysOverdue == null || t.daysOverdue <= 0) && d > 7;
                }),
              },
            ]
              .filter((g) => g.items.length > 0)
              .map((g) => (
                <div key={g.label}>
                  <div className={`dm-group-bar ${g.tone}`}>
                    <span>{g.label}</span>
                    <span className="dm-tabular">{g.items.length} 项</span>
                  </div>
                  <div className="dm-divide">{g.items.map(renderEntryRow)}</div>
                </div>
              ))}
          </div>
        ) : (
          <div className="dm-divide">{shown.map(renderEntryRow)}</div>
        )}

        {filtered.length > shown.length ? (
          <div className="dm-card-foot">
            <button type="button" className="dm-text-link" onClick={() => setExpandedAll(true)}>
              展开其余 {filtered.length - shown.length} 项待办 ▾
            </button>
          </div>
        ) : expandedAll && mod.limitMode !== 'infinite' && filtered.length > limitNum ? (
          <div className="dm-card-foot">
            <button type="button" className="dm-text-link" onClick={() => setExpandedAll(false)}>
              收起 ▴
            </button>
          </div>
        ) : null}
      </section>
    </Spin>
  );
}

// ================= 模块 4：还款进度与资金压力 (cashflow) =================
function CashflowModuleCard({ mod, ctx }: { mod: DashboardCashflowModule; ctx: ModuleRenderContext }) {
  const { insights, work } = ctx;

  if (ctx.workError && !work) {
    return (
      <div className="dm-card dm-pad">
        <Alert type="error" showIcon title={ctx.workError} action={<Button size="small" onClick={ctx.onRetryWork}>重试</Button>} />
      </div>
    );
  }
  if (ctx.insightsError && !insights) {
    return (
      <div className="dm-card dm-pad">
        <Alert type="error" showIcon title={ctx.insightsError} action={<Button size="small" onClick={ctx.onRetryInsights}>重试</Button>} />
      </div>
    );
  }

  const refDate = work?.date ?? insights?.date ?? toShanghaiYmd(new Date());
  const cp = insights?.cycleProgress;
  const unknownMin = cp?.unknownMinCardCount ?? 0;
  const knownMin = cp?.knownMinCardCount ?? 0;
  const foreignUnmet = cp?.foreignUnmetMinCount ?? 0;

  const scopedHorizonBills = (work?.bills ?? []).filter((b) => {
    if (b.recordType !== 'card') return false;
    return diffFromRef(b.dueDate, refDate) <= mod.horizon;
  });
  const relevantBills = scopedHorizonBills.filter(
    (b) => b.currency === 'CNY' && b.remainingAmount != null,
  );
  const otherPendingInHorizon = scopedHorizonBills.length - relevantBills.length;

  const byDate = new Map<string, { dateKey: string; label: string; amt: number; count: number; urgent: boolean }>();
  for (const b of relevantBills) {
    const d = toShanghaiYmd(b.dueDate);
    const k = diffFromRef(d, refDate);
    const isUrgent = (b.daysOverdue != null && b.daysOverdue > 0) || (k >= 0 && k <= 1);
    const cur = byDate.get(d) ?? {
      dateKey: d,
      label: shortMd(d),
      amt: 0,
      count: 0,
      urgent: isUrgent,
    };
    cur.amt += b.remainingAmount ?? 0;
    cur.count += 1;
    if (isUrgent) cur.urgent = true;
    byDate.set(d, cur);
  }
  const allDailyBuckets = [...byDate.values()];

  const buckets: Array<{ label: string; amt: number; count: number; urgent: boolean }> = [];
  if (mod.viewStyle === 'weekly') {
    const defs =
      mod.horizon === 14
        ? [
            { label: '逾期+本周', min: -9999, max: 6 },
            { label: '第 2 周', min: 7, max: 14 },
          ]
        : [
            { label: '逾期+本周', min: -9999, max: 6 },
            { label: '第 2 周', min: 7, max: 13 },
            { label: '第 3 周', min: 14, max: 20 },
            { label: '第 4 周+', min: 21, max: mod.horizon },
          ];
    for (const df of defs) {
      if (df.min > mod.horizon) continue;
      const hit = relevantBills.filter((b) => {
        const k = diffFromRef(b.dueDate, refDate);
        return k >= df.min && k <= df.max;
      });
      buckets.push({
        label: df.label,
        amt: hit.reduce((s, b) => s + (b.remainingAmount ?? 0), 0),
        count: hit.length,
        urgent:
          df.min < 0 &&
          hit.some((b) => {
            const k = diffFromRef(b.dueDate, refDate);
            return (b.daysOverdue != null && b.daysOverdue > 0) || (k >= 0 && k <= 1);
          }),
      });
    }
  } else {
    // 波峰日视图：先在全窗口内选出金额最高的 6 个波峰日，再按日期升序展示，杜绝因先截前 6 天漏掉中下旬大额峰值
    [...allDailyBuckets]
      .sort((a, b) => b.amt - a.amt || a.dateKey.localeCompare(b.dateKey))
      .slice(0, 6)
      .sort((a, b) => a.dateKey.localeCompare(b.dateKey))
      .forEach((v) => buckets.push(v));
  }

  const maxBucket = Math.max(...buckets.map((b) => b.amt), 1);
  const peakSource = mod.viewStyle === 'weekly' ? buckets : allDailyBuckets;
  const peakBucket = peakSource.reduce<{ label: string; amt: number } | null>(
    (best, b) => (!best || b.amt > best.amt ? b : best),
    null,
  );

  const fallbackUnpaidBills = (work?.bills ?? []).filter((b) => b.recordType === 'card');
  const paidPct = cp?.paidPct ?? (fallbackUnpaidBills.length === 0 ? 100 : 0);
  const zeroCardCount = cp?.zeroBillCardCount ?? 0;
  const showPeakFooter = Boolean(mod.viewStyle !== 'matrix' && mod.showPeakAlert && peakBucket && peakBucket.amt > 0);
  const showZeroFooter = Boolean(mod.viewStyle !== 'matrix' && mod.showZeroCount && zeroCardCount > 0);

  return (
    <Spin spinning={(ctx.insightsLoading && !insights) || (ctx.workLoading && !work)}>
      <section className="dm-card dm-pad dm-stack" aria-label="还款进度与资金压力">
        <div className="dm-row-between dm-wrap">
          <div className="dm-inline-tags">
            <h3 className="dm-card-title">还款进度与资金压力</h3>
            <span className="dm-tag">{mod.viewStyle === 'matrix' ? '本期状态' : `未来${mod.horizon}天`}</span>
          </div>
          <div className="dm-seg-group">
            <button
              type="button"
              aria-pressed={mod.viewStyle === 'weekly'}
              className={`dm-seg-btn is-xs${mod.viewStyle === 'weekly' ? ' is-on' : ''}`}
              onClick={() => ctx.onPatchModule('cashflow', { viewStyle: 'weekly' })}
            >
              按周
            </button>
            <button
              type="button"
              aria-pressed={mod.viewStyle === 'daily'}
              className={`dm-seg-btn is-xs${mod.viewStyle === 'daily' ? ' is-on' : ''}`}
              onClick={() => ctx.onPatchModule('cashflow', { viewStyle: 'daily' })}
            >
              波峰日
            </button>
            <button
              type="button"
              aria-pressed={mod.viewStyle === 'matrix'}
              className={`dm-seg-btn is-xs${mod.viewStyle === 'matrix' ? ' is-on' : ''}`}
              onClick={() => ctx.onPatchModule('cashflow', { viewStyle: 'matrix' })}
            >
              状态
            </button>
          </div>
        </div>

        <div className="dm-soft-box dm-stack-xs">
          <div className="dm-row-between dm-wrap dm-tabular">
            <span className="dm-xs-bold">
              本期完成率 <strong className="dm-primary-txt">{paidPct}%</strong>
            </span>
            <span className="dm-muted-xs">
              已还 {fmtCompact(cp?.paidTotalCny ?? 0)} / 应还 {fmtCompact(cp?.billedTotalCny ?? 0)}
            </span>
          </div>
          <div className="dm-track-md">
            <div className="dm-fill-success" style={{ width: `${paidPct}%` }} />
          </div>
          {mod.showMinLine && cp && (
            <div className="dm-muted-xs dm-tabular">
              {cp.minRemainCny > 0 ? (
                <span>
                  最低底线：
                  <strong className="dm-warn-txt">
                    尚差 {formatMoney(cp.minRemainCny)} 覆盖人民币最低
                    {foreignUnmet > 0
                      ? `（另 ${foreignUnmet} 笔外币最低待还）`
                      : unknownMin > 0
                        ? `（另 ${unknownMin} 张卡未标最低）`
                        : ''}
                  </strong>
                </span>
              ) : foreignUnmet > 0 ? (
                <span className="dm-warn-txt">
                  人民币账单最低已满足，另有 {foreignUnmet} 笔外币最低还款待处理
                </span>
              ) : unknownMin > 0 ? (
                <span className="dm-muted-txt">
                  {knownMin > 0
                    ? `已知 ${knownMin} 张卡最低还款已满足，另 ${unknownMin} 张卡未标注最低额`
                    : `${unknownMin} 张待还卡暂未标注最低还款额`}
                </span>
              ) : (
                <span className="dm-success-txt">✓ 当前全部账单最低还款均已满足</span>
              )}
            </div>
          )}
        </div>

        {mod.viewStyle === 'matrix' ? (
          <div className={`dm-tabular ${mod.showZeroCount ? 'dm-matrix-4' : 'dm-digest-grid dm-cols-3'}`}>
            <div className="dm-outline-tile">
              <div className="dm-muted-xs">已结清</div>
              <strong className="dm-success-txt dm-lg-num">{cp?.settledCount ?? 0} 笔</strong>
            </div>
            <div className="dm-outline-tile">
              <div className="dm-muted-xs">部分已还</div>
              <strong className="dm-primary-txt dm-lg-num">{cp?.partialCount ?? 0} 笔</strong>
            </div>
            <div className="dm-outline-tile">
              <div className="dm-muted-xs">待还账单</div>
              <strong className="dm-danger-txt dm-lg-num">{cp?.unpaidCount ?? 0} 笔</strong>
            </div>
            {mod.showZeroCount && (
              <div className="dm-outline-tile">
                <div className="dm-muted-xs">无需还款零账单</div>
                <strong className="dm-muted-txt dm-lg-num">{zeroCardCount} 张</strong>
              </div>
            )}
          </div>
        ) : relevantBills.length === 0 || buckets.length === 0 ? (
          <div className="dm-empty">
            {otherPendingInHorizon > 0
              ? `未来 ${mod.horizon} 天内暂无已出金额的人民币账单（另有 ${otherPendingInHorizon} 笔外币或待填账单）`
              : `未来 ${mod.horizon} 天内暂无待还资金压力`}
          </div>
        ) : (
          <div className="dm-stack-xs">
            {buckets.map((b) => {
              const wPct = Math.max(b.amt > 0 ? 5 : 0, Math.round((b.amt / maxBucket) * 100));
              return (
                <div key={b.label} className="dm-bar-row dm-tabular">
                  <span className="dm-bar-label dm-truncate">{b.label}</span>
                  <div className="dm-bar-track">
                    <div
                      className={`dm-bar-fill ${b.urgent ? 'is-danger' : 'is-primary'}`}
                      style={{ width: `${wPct}%` }}
                    />
                  </div>
                  <span className="dm-bar-val">
                    {fmtCompact(b.amt)} <small>({b.count})</small>
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {(showPeakFooter || showZeroFooter) && (
          <div className="dm-foot-note dm-row-between dm-tabular">
            {showPeakFooter ? (
              <span className="dm-truncate">
                资金峰值：<strong>{peakBucket!.label}</strong> 需还{' '}
                <strong className="dm-danger-txt">{fmtCompact(peakBucket!.amt)}</strong>
              </span>
            ) : (
              <span />
            )}
            {showZeroFooter && <span className="dm-nowrap-fixed">另 {zeroCardCount} 张卡零账单</span>}
          </div>
        )}
      </section>
    </Spin>
  );
}

// ================= 模块 5：账单构成 (breakdown) =================
const SCOPE_LABELS: Record<BreakdownScope, string> = {
  unpaid: '当前待还',
  cycle: '本期账单',
  '3m': '近3月',
  '6m': '近6月',
  ytd: '本年YTD',
};

function BreakdownModuleCard({ mod, ctx }: { mod: DashboardBreakdownModule; ctx: ModuleRenderContext }) {
  const { insights } = ctx;
  if (ctx.insightsError && !insights) {
    return (
      <div className="dm-card dm-pad">
        <Alert type="error" showIcon title={ctx.insightsError} action={<Button size="small" onClick={ctx.onRetryInsights}>重试</Button>} />
      </div>
    );
  }

  const palette = buildDistinctPalette(ctx.palette);
  const rawList = insights?.breakdowns?.[mod.scope]?.[mod.dimension] ?? [];

  let rows = rawList;
  if (rawList.length > mod.topN) {
    const head = rawList.slice(0, mod.topN);
    const rest = rawList.slice(mod.topN);
    rows = [
      ...head,
      {
        name: `其他 (${rest.length}项)`,
        amount: rest.reduce((s, r) => s + r.amount, 0),
        count: rest.reduce((s, r) => s + r.count, 0),
      },
    ];
  }
  const total = rows.reduce((s, r) => s + r.amount, 0);
  const withPct = rows.map((r) => ({ ...r, pct: total > 0 ? (r.amount / total) * 100 : 0 }));

  const R = 39;
  const C = 2 * Math.PI * R;
  let accLen = 0;

  return (
    <Spin spinning={ctx.insightsLoading && !insights}>
      <section className="dm-card dm-pad dm-stack" aria-label="账单构成">
        <div className="dm-row-between dm-wrap">
          <div className="dm-inline-tags">
            <h3 className="dm-card-title">账单构成</h3>
            <span className="dm-tag">{SCOPE_LABELS[mod.scope]}</span>
          </div>
          <div className="dm-seg-group">
            {(
              [
                ['bank', '银行'],
                ['card', '单卡'],
              ] as Array<[BreakdownDimension, string]>
            ).map(([dim, label]) => (
              <button
                key={dim}
                type="button"
                aria-pressed={mod.dimension === dim}
                className={`dm-seg-btn is-xs${mod.dimension === dim ? ' is-on' : ''}`}
                onClick={() => ctx.onPatchModule('breakdown', { dimension: dim })}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {withPct.length === 0 || total <= 0 ? (
          <div className="dm-empty">当前口径下暂无可拆解的支出记录</div>
        ) : mod.chartStyle === 'donut' ? (
          <div className={`dm-donut-layout${ctx.isMobile || ctx.compactCol ? ' is-stacked' : ''}`}>
            <svg width="98" height="98" viewBox="0 0 98 98" className="dm-donut-svg">
              <circle cx="49" cy="49" r={R} fill="none" stroke="var(--background)" strokeWidth="13" />
              {withPct.map((r, i) => {
                const len = (r.pct / 100) * C;
                const dash = `${Math.max(0, len - 1.4).toFixed(2)} ${C.toFixed(2)}`;
                const offset = (-accLen).toFixed(2);
                accLen += len;
                return (
                  <circle
                    key={r.name}
                    cx="49"
                    cy="49"
                    r={R}
                    fill="none"
                    stroke={palette[i % palette.length]}
                    strokeWidth="13"
                    strokeDasharray={dash}
                    strokeDashoffset={offset}
                    transform="rotate(-90 49 49)"
                  />
                );
              })}
              <text x="49" y="45" textAnchor="middle" fontSize="9" fill="var(--text-secondary)">
                {SCOPE_LABELS[mod.scope]}
              </text>
              <text x="49" y="58" textAnchor="middle" fontSize="10.5" fontWeight="700" fill="var(--text)">
                {fmtCompact(total)}
              </text>
            </svg>
            <div className="dm-donut-list dm-tabular">
              {withPct.map((r, i) => (
                <div key={r.name} className="dm-donut-row">
                  <div className="dm-donut-name">
                    <i className="dm-swatch" style={{ background: palette[i % palette.length] }} />
                    <span className="dm-truncate">{r.name}</span>
                    {mod.showCount && <small className="dm-muted-xs">({r.count}笔)</small>}
                  </div>
                  <div className="dm-donut-vals">
                    <strong>{fmtCompact(r.amount)}</strong>
                    {mod.showPct && <span className="dm-pct-col">{r.pct.toFixed(1)}%</span>}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : mod.chartStyle === 'bars' ? (
          <div className="dm-stack-xs dm-tabular">
            {withPct.map((r, i) => (
              <div key={r.name} className="dm-share-bar-item">
                <div className="dm-row-between dm-xs">
                  <span className="dm-truncate">
                    {i + 1}. {r.name}
                    {(mod.showCount || mod.showAvgTx) && (
                      <small className="dm-muted-xs">
                        {' '}
                        (
                        {[
                          mod.showCount ? `${r.count}笔` : null,
                          mod.showAvgTx ? `均${fmtCompact(r.amount / Math.max(1, r.count))}` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                        )
                      </small>
                    )}
                  </span>
                  <strong className="dm-nowrap-fixed">
                    {fmtCompact(r.amount)}
                    {mod.showPct && <small className="dm-muted-xs"> ({r.pct.toFixed(1)}%)</small>}
                  </strong>
                </div>
                <div className="dm-track">
                  <div
                    className="dm-share-fill"
                    style={{ width: `${Math.max(3, r.pct)}%`, background: palette[i % palette.length] }}
                  />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="dm-digest-grid dm-cols-2 dm-tabular">
            {withPct.map((r, i) => (
              <div key={r.name} className="dm-soft-tile">
                <div className="dm-row-between">
                  <i className="dm-swatch" style={{ background: palette[i % palette.length] }} />
                  {mod.showPct && <span className="dm-primary-txt dm-xs-bold">{r.pct.toFixed(1)}%</span>}
                </div>
                <div className="dm-xs-bold dm-truncate">{r.name}</div>
                <div className="dm-tile-val dm-truncate">{fmtCompact(r.amount)}</div>
              </div>
            ))}
          </div>
        )}
      </section>
    </Spin>
  );
}

// ================= 模块 6：未出账与近期消费 (transactions) =================
function TransactionsModuleCard({ mod, ctx }: { mod: DashboardTransactionsModule; ctx: ModuleRenderContext }) {
  const { insights } = ctx;
  if (ctx.insightsError && !insights) {
    return (
      <div className="dm-card dm-pad">
        <Alert type="error" showIcon title={ctx.insightsError} action={<Button size="small" onClick={ctx.onRetryInsights}>重试</Button>} />
      </div>
    );
  }

  const txData = insights?.transactions;
  const sourceList =
    mod.tabMode === 'unbilled'
      ? txData?.unbilledItems ?? []
      : mod.tabMode === 'top'
        ? txData?.topItems ?? []
        : txData?.recentItems ?? [];

  const filtered = mod.onlyLarge
    ? sourceList.filter((t) => {
        const curCode = (t.currency || 'CNY').toUpperCase();
        const abs = Math.abs(t.amount);
        if (curCode === 'CNY') return abs >= 500;
        if (curCode === 'JPY' || curCode === 'KRW') return abs >= 10000;
        return abs >= 70;
      })
    : sourceList;
  const shown = filtered.slice(0, mod.limit);
  const fxUnbilledCnt = txData ? Math.max(0, txData.unbilledTotalCount - (txData.unbilledCnyCount ?? txData.unbilledTotalCount)) : 0;

  return (
    <Spin spinning={ctx.insightsLoading && !insights}>
      <section className="dm-card dm-overflow-hidden" aria-label="未出账与近期消费">
        <div className="dm-card-head">
          <div className="dm-inline-tags">
            <h3 className="dm-card-title">未出账与近期消费</h3>
            <span className="dm-tag dm-tabular">{txData?.unbilledTotalCount ?? 0} 笔未出账</span>
          </div>
          <div className="dm-inline-tags">
            <div className="dm-seg-group">
              <button
                type="button"
                aria-pressed={mod.tabMode === 'unbilled'}
                className={`dm-seg-btn is-xs${mod.tabMode === 'unbilled' ? ' is-on' : ''}`}
                onClick={() => ctx.onPatchModule('transactions', { tabMode: 'unbilled' })}
              >
                未出账
              </button>
              <button
                type="button"
                aria-pressed={mod.tabMode === 'recent'}
                className={`dm-seg-btn is-xs${mod.tabMode === 'recent' ? ' is-on' : ''}`}
                onClick={() => ctx.onPatchModule('transactions', { tabMode: 'recent' })}
              >
                最新
              </button>
              <button
                type="button"
                aria-pressed={mod.tabMode === 'top'}
                className={`dm-seg-btn is-xs${mod.tabMode === 'top' ? ' is-on' : ''}`}
                onClick={() => ctx.onPatchModule('transactions', { tabMode: 'top' })}
              >
                大额
              </button>
            </div>
            <button type="button" className="dm-text-link" onClick={() => ctx.onNavigate('/transactions')}>
              明细 ›
            </button>
          </div>
        </div>

        {mod.showSummaryBar && txData && (
          <div className="dm-sub-summary dm-row-between dm-wrap dm-tabular">
            <span>
              未出账人民币净额：<strong className="dm-primary-txt">{formatMoney(txData.unbilledNetCny, 'CNY')}</strong>
              {fxUnbilledCnt > 0 ? <small className="dm-muted-xs">（另含外币 {fxUnbilledCnt} 笔）</small> : null}
            </span>
            <span className="dm-muted-xs">
              支出 {txData.unbilledSpendCount} 笔
              {txData.unbilledRefundCount > 0 ? ` · 入账 ${txData.unbilledRefundCount} 笔` : ''}
            </span>
          </div>
        )}

        {shown.length === 0 ? (
          <div className="dm-empty">暂无符合条件的消费明细</div>
        ) : (
          <div className="dm-divide">
            {shown.map((tx) => {
              const isRefund = tx.amount < 0;
              const dateLabel = tx.transactionDate
                ? displayDate(tx.transactionDate, { time: tx.unbilled })
                : tx.date || '-';
              const openTx = () => (tx.billId != null ? ctx.onOpenBillDetail(tx.billId) : ctx.onNavigate('/transactions'));
              return (
                <div
                  key={tx.id}
                  role="button"
                  tabIndex={0}
                  className="dm-tx-row dm-pointer"
                  onClick={openTx}
                  onKeyDown={(e) => handleKeyActivate(e, openTx)}
                >
                  <div className="dm-tx-left">
                    <div className="dm-tx-title-line">
                      {tx.unbilled && <span className="dm-tag">未出账</span>}
                      {mod.showRefundTag && isRefund && <span className="dm-tag dm-tag-success">入账</span>}
                      {tx.annualFee && <span className="dm-tag">年费</span>}
                      <span className="dm-tx-desc dm-truncate">{tx.description}</span>
                    </div>
                    <div className="dm-muted-xs dm-truncate dm-tabular">
                      {dateLabel} · {tx.bankName} {tx.cardLast4 ?? ''}
                    </div>
                  </div>
                  <div className="dm-tx-right dm-tabular">
                    <strong className={isRefund ? 'dm-success-txt' : ''}>
                      {isRefund ? `+${formatMoney(Math.abs(tx.amount), tx.currency)}` : formatMoney(tx.amount, tx.currency)}
                    </strong>
                    {mod.showOriginalCur &&
                      tx.originalAmount != null &&
                      tx.originalCurrency &&
                      tx.originalCurrency.toUpperCase() !== tx.currency.toUpperCase() && (
                        <div className="dm-muted-xs">
                          原币 {formatMoney(Math.abs(tx.originalAmount), tx.originalCurrency)}
                        </div>
                      )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </Spin>
  );
}

// ================= 模块 7：下次出账与免息期 (statements) =================
function StatementsModuleCard({ mod, ctx }: { mod: DashboardStatementsModule; ctx: ModuleRenderContext }) {
  const { insights, schedule } = ctx;
  const [expandedAll, setExpandedAll] = useState(false);
  const refDate = schedule?.date ?? insights?.date ?? toShanghaiYmd(new Date());

  useEffect(() => {
    setExpandedAll(false);
  }, [mod.range, mod.limit, mod.sortBy]);

  if ((ctx.scheduleError || ctx.insightsError) && !schedule && !insights && !ctx.insightsLoading && !ctx.scheduleLoading) {
    const errText = ctx.insightsError ?? ctx.scheduleError!;
    const onRetry = ctx.insightsError ? ctx.onRetryInsights : ctx.onRetrySchedule;
    return (
      <div className="dm-card dm-pad">
        <Alert type="error" showIcon title={errText} action={<Button size="small" onClick={onRetry}>重试</Button>} />
      </div>
    );
  }

  const baseList =
    insights?.statementsExtended ??
    (schedule?.statements ?? []).flatMap((s) => {
      const visibleCards = diffFromRef(s.date, refDate) < 0 ? s.cards.filter((c) => !c.received) : s.cards;
      if (visibleCards.length === 0) return [];
      return [{
        key: `${s.date}|${s.bank}`,
        date: s.date,
        dueDate: '',
        graceDays: 0,
        bank: s.bank,
        cardIds: visibleCards.map((c) => c.id),
        tails: visibleCards.map((c) => c.tail),
        unbilledAmount: 0,
        feeMonth: false,
        received: visibleCards.every((c) => c.received),
        mailCount: s.mailCount,
      }];
    });

  const ranged = baseList.filter((s) => {
    if (mod.range === 'all') return true;
    const d = diffFromRef(s.date, refDate);
    return d <= Number(mod.range);
  });

  const sorted = [...ranged].sort((a, b) =>
    mod.sortBy === 'grace'
      ? b.graceDays - a.graceDays || a.date.localeCompare(b.date)
      : a.date.localeCompare(b.date) || a.bank.localeCompare(b.bank, 'zh-CN'),
  );

  const shown = expandedAll ? sorted : sorted.slice(0, mod.limit);
  const maxGrace = Math.max(...shown.map((s) => s.graceDays), 0);

  return (
    <Spin spinning={(ctx.insightsLoading || ctx.scheduleLoading) && !schedule && !insights}>
      <section className="dm-card dm-overflow-hidden" aria-label="下次出账与免息期">
        <div className="dm-card-head">
          <div className="dm-inline-tags">
            <h3 className="dm-card-title">下次出账与免息期</h3>
            <span className="dm-tag dm-tabular">{ranged.length} 组</span>
          </div>
          <div className="dm-inline-tags">
            <div className="dm-seg-group">
              <button
                type="button"
                aria-pressed={mod.sortBy === 'stmt'}
                className={`dm-seg-btn is-xs${mod.sortBy === 'stmt' ? ' is-on' : ''}`}
                onClick={() => ctx.onPatchModule('statements', { sortBy: 'stmt' })}
              >
                最近出账
              </button>
              <button
                type="button"
                aria-pressed={mod.sortBy === 'grace'}
                className={`dm-seg-btn is-xs${mod.sortBy === 'grace' ? ' is-on' : ''}`}
                onClick={() => ctx.onPatchModule('statements', { sortBy: 'grace' })}
              >
                最长免息
              </button>
            </div>
            <button type="button" className="dm-text-link" onClick={() => ctx.onNavigate('/cards')}>
              卡片 ›
            </button>
          </div>
        </div>

        {shown.length === 0 ? (
          <div className="dm-empty">近期暂无待出账卡片</div>
        ) : mod.viewStyle === 'grid2' && !ctx.isMobile && !ctx.compactCol ? (
          <div className="dm-pad dm-digest-grid dm-cols-2">
            {shown.map((s) => {
              const df = diffFromRef(s.date, refDate);
              const isBestGrace = mod.showGraceDays && maxGrace > 0 && s.graceDays === maxGrace;
              const openCardGroup = () => (s.cardIds[0] ? ctx.onOpenCard(s.cardIds[0]) : ctx.onNavigate('/cards'));
              return (
                <div
                  key={s.key}
                  className="dm-soft-tile dm-pointer"
                  onClick={(e) => handleRowClickIgnoreInnerButtons(e, openCardGroup)}
                >
                  <div className="dm-row-between">
                    <div className="dm-inline-tags dm-truncate">
                      <button type="button" className="dm-entity-btn dm-truncate" onClick={openCardGroup}>
                        {s.bank}
                      </button>
                      {isBestGrace && <span className="dm-tag dm-tag-success">推荐免息{s.graceDays}天</span>}
                      {mod.showFeeBadge && s.feeMonth && <span className="dm-tag dm-tag-warn">年费月</span>}
                    </div>
                    <span className="dm-primary-txt dm-xs-bold dm-tabular">
                      {df < 0 ? '待收账单' : df === 0 ? '今天' : df === 1 ? '明天' : `${df}天后`}
                    </span>
                  </div>
                  <div className="dm-muted-xs dm-inline-tags dm-tabular">
                    <TailGroup tails={s.tails} />
                    <span>出账 {shortMd(s.date)}</span>
                    {mod.showDuePreview && s.dueDate && <span>还款 {shortMd(s.dueDate)}</span>}
                    {mod.showGraceDays && !isBestGrace && s.graceDays > 0 && <span>免息{s.graceDays}天</span>}
                    {mod.showUnbilledAmt && s.unbilledAmount > 0 && (
                      <span className="dm-primary-txt">未出账 {fmtCompact(s.unbilledAmount)}</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ) : mod.viewStyle === 'timeline' ? (
          <div>
            <div className="dm-pad dm-stack-xs">
              <div className="dm-timeline-rail">
                <div className="dm-timeline-line" />
                {shown.map((s) => {
                  const dayNum = Number(toShanghaiYmd(s.date).slice(8, 10)) || 1;
                  const leftPct = Math.min(96, Math.max(4, ((dayNum - 1) / 30) * 100));
                  return (
                    <span
                      key={s.key}
                      title={`${s.bank} ${shortMd(s.date)} 出账`}
                      className="dm-timeline-dot"
                      style={{ left: `${leftPct}%` }}
                    />
                  );
                })}
              </div>
              <div className="dm-row-between dm-muted-xs dm-tabular">
                <span>1日</span>
                <span>10日</span>
                <span>20日</span>
                <span>月末</span>
              </div>
            </div>
            <div className="dm-divide dm-timeline-list">
              {shown.map((s) => {
                const df = diffFromRef(s.date, refDate);
                const isBestGrace = mod.showGraceDays && maxGrace > 0 && s.graceDays === maxGrace;
                const hasSubDetails =
                  Boolean(mod.showDuePreview && s.dueDate) ||
                  Boolean(mod.showGraceDays && !isBestGrace && s.graceDays > 0) ||
                  Boolean(mod.showUnbilledAmt && s.unbilledAmount > 0);
                const openCardGroup = () => (s.cardIds[0] ? ctx.onOpenCard(s.cardIds[0]) : ctx.onNavigate('/cards'));
                return (
                  <div
                    key={s.key}
                    className="dm-tx-row dm-pointer"
                    onClick={(e) => handleRowClickIgnoreInnerButtons(e, openCardGroup)}
                  >
                    <div className="dm-tx-left">
                      <div className="dm-tx-title-line">
                        <button type="button" className="dm-entity-btn dm-truncate" onClick={openCardGroup}>
                          {s.bank}
                        </button>
                        <TailGroup tails={s.tails} />
                        {isBestGrace && <span className="dm-tag dm-tag-success">推荐免息{s.graceDays}天</span>}
                        {mod.showFeeBadge && s.feeMonth && <span className="dm-tag dm-tag-warn">年费月</span>}
                      </div>
                      {hasSubDetails && (
                        <div className="dm-muted-xs dm-inline-tags dm-tabular">
                          {mod.showDuePreview && s.dueDate && <span>还 {shortMd(s.dueDate)}</span>}
                          {mod.showGraceDays && !isBestGrace && s.graceDays > 0 && <span>免息 {s.graceDays} 天</span>}
                          {mod.showUnbilledAmt && s.unbilledAmount > 0 && (
                            <span className="dm-primary-txt">未出账 {fmtCompact(s.unbilledAmount)}</span>
                          )}
                        </div>
                      )}
                    </div>
                    <div className="dm-tx-right dm-tabular">
                      <strong className={df >= 0 && df <= 2 ? 'dm-primary-txt' : ''}>
                        {df < 0 ? `${shortMd(s.date)} 待收` : `${shortMd(s.date)} 出账`}
                      </strong>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="dm-divide">
            {shown.map((s) => {
              const df = diffFromRef(s.date, refDate);
              const isBestGrace = mod.showGraceDays && maxGrace > 0 && s.graceDays === maxGrace;
              const openCardGroup = () => (s.cardIds[0] ? ctx.onOpenCard(s.cardIds[0]) : ctx.onNavigate('/cards'));
              return (
                <div
                  key={s.key}
                  className="dm-tx-row dm-pointer"
                  onClick={(e) => handleRowClickIgnoreInnerButtons(e, openCardGroup)}
                >
                  <div className="dm-tx-left">
                    <div className="dm-tx-title-line">
                      <button type="button" className="dm-entity-btn dm-truncate" onClick={openCardGroup}>
                        {s.bank}
                      </button>
                      <TailGroup tails={s.tails} />
                      {isBestGrace && <span className="dm-tag dm-tag-success">推荐免息{s.graceDays}天</span>}
                      {mod.showFeeBadge && s.feeMonth && <span className="dm-tag dm-tag-warn">年费月</span>}
                    </div>
                    <div className="dm-muted-xs dm-inline-tags dm-tabular">
                      {mod.showDuePreview && s.dueDate && <span>预计还款 {shortMd(s.dueDate)}</span>}
                      {mod.showGraceDays && !isBestGrace && s.graceDays > 0 && <span>今日刷卡免息 {s.graceDays} 天</span>}
                      {mod.showUnbilledAmt && s.unbilledAmount > 0 && (
                        <span className="dm-primary-txt">已记未出账 {fmtCompact(s.unbilledAmount)}</span>
                      )}
                    </div>
                  </div>
                  <div className="dm-tx-right dm-tabular">
                    <strong className={df >= 0 && df <= 2 ? 'dm-primary-txt' : ''}>
                      {df < 0 ? '待收账单' : df === 0 ? '今天出账' : df === 1 ? '明天出账' : `${df} 天后`}
                    </strong>
                    <div className="dm-muted-xs">{shortMd(s.date)}</div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {sorted.length > shown.length ? (
          <div className="dm-card-foot">
            <button type="button" className="dm-text-link" onClick={() => setExpandedAll(true)}>
              展开其余 {sorted.length - shown.length} 组 ▾
            </button>
          </div>
        ) : expandedAll && sorted.length > mod.limit ? (
          <div className="dm-card-foot">
            <button type="button" className="dm-text-link" onClick={() => setExpandedAll(false)}>
              收起 ▴
            </button>
          </div>
        ) : null}
      </section>
    </Spin>
  );
}

// ================= 模块 8：卡片档案与同步健康 (system) =================
function SystemModuleCard({ mod, ctx }: { mod: DashboardSystemModule; ctx: ModuleRenderContext }) {
  const sh = ctx.insights?.systemHealth;
  const summary = ctx.summary;

  if (ctx.insightsError && !sh) {
    return (
      <div className="dm-card dm-pad">
        <Alert type="error" showIcon title={ctx.insightsError} action={<Button size="small" onClick={ctx.onRetryInsights}>重试</Button>} />
      </div>
    );
  }
  if (ctx.statsError && !sh && !summary) {
    return (
      <div className="dm-card dm-pad">
        <Alert type="error" showIcon title={ctx.statsError} action={<Button size="small" onClick={ctx.onRetryStats}>重试</Button>} />
      </div>
    );
  }

  const errCount = sh?.mail.errorCount ?? 0;
  const lastSync = sh?.mail.lastSyncAt ?? summary?.email.lastSyncAt ?? null;
  const lastSyncText = lastSync ? displayDate(lastSync, { time: true }).replace(/:\d{2}$/, '') : '未同步';

  const hasAnySysCard = mod.showCardStruct || mod.showMailHealth || mod.showPushStats;

  return (
    <Spin spinning={ctx.insightsLoading && !sh}>
      <section className="dm-card dm-pad dm-stack" aria-label="卡片档案与同步健康">
        <div className="dm-row-between">
          <div className="dm-inline-tags">
            <h3 className="dm-card-title">卡片档案与同步健康</h3>
            {errCount > 0 ? (
              <span className="dm-tag dm-tag-danger">{errCount} 封异常</span>
            ) : (
              <span className="dm-tag dm-tag-success">运行正常</span>
            )}
          </div>
          <button type="button" className="dm-text-link" onClick={() => ctx.onNavigate('/email?tab=logs')}>
            日志 ›
          </button>
        </div>

        {hasAnySysCard ? (
          <div className={mod.viewStyle === 'compact' || ctx.isMobile || ctx.compactCol ? 'dm-stack-xs dm-tabular' : 'dm-digest-grid dm-cols-2 dm-sys-grid dm-tabular'}>
            {mod.showCardStruct && (
              <div className="dm-soft-tile">
                <div className="dm-row-between dm-wrap dm-xs-bold">
                  <span>卡片资产</span>
                  <span className="dm-primary-txt">{sh?.cards.active ?? summary?.cards.active ?? 0} 张启用</span>
                </div>
                <div className="dm-muted-xs">
                  归组 {sh?.cards.groups ?? 0} 套 · 附属卡 {sh?.cards.supplementary ?? 0} · 加密存卡号{' '}
                  {sh?.cards.withSecret ?? summary?.cards.withSecret ?? 0}
                </div>
              </div>
            )}

            {mod.showMailHealth && (
              <div className="dm-soft-tile">
                <div className="dm-row-between dm-wrap dm-xs-bold">
                  <span>邮箱同步 ({sh?.mail.enabledAccounts ?? summary?.email.enabled ?? 0}户)</span>
                  <span className={errCount > 0 ? 'dm-danger-txt' : 'dm-success-txt'}>
                    {errCount > 0 ? `${errCount} 封错误` : lastSyncText}
                  </span>
                </div>
                <div className="dm-muted-xs dm-truncate">
                  本月解析账单 {sh?.mail.monthBills ?? 0} 封 · 日度流水 {sh?.mail.monthDailyTx ?? 0} 笔
                </div>
              </div>
            )}

            {mod.showPushStats && (
              <div
                className={`dm-soft-tile${
                  mod.viewStyle === 'grid' && !ctx.isMobile && !ctx.compactCol && mod.showCardStruct && mod.showMailHealth
                    ? ' dm-col-span-2'
                    : ''
                }`}
              >
                <div className="dm-row-between dm-wrap dm-xs-bold">
                  <span>提醒规则与通知推送</span>
                  <span className="dm-muted-xs">今日已推 {sh?.reminders.pushedToday ?? 0} 条</span>
                </div>
                <div className="dm-muted-xs">
                  固定账单 {sh?.reminders.fixedCount ?? 0} · 动态账单 {sh?.reminders.dynamicCount ?? 0} · 常规提醒{' '}
                  {sh?.reminders.generalCount ?? 0}
                </div>
              </div>
            )}
          </div>
        ) : !mod.showQuickActions ? (
          <div className="dm-empty">当前模块细项均已关闭</div>
        ) : null}

        {mod.showQuickActions && (
          <div className="dm-inline-tags">
            <Button size="small" onClick={() => ctx.onNavigate('/email')}>
              邮箱绑定与同步
            </Button>
            <Button size="small" onClick={() => ctx.onNavigate('/cards')}>
              卡片管理
            </Button>
            <Button size="small" onClick={() => ctx.onNavigate('/transactions')}>
              查交易流水
            </Button>
          </div>
        )}
      </section>
    </Spin>
  );
}

export function DashboardModuleView({
  mod,
  ctx,
}: {
  mod: DashboardModuleConfig;
  ctx: ModuleRenderContext;
}) {
  switch (mod.id) {
    case 'stats':
      return <StatsModuleCard mod={mod} ctx={ctx} />;
    case 'trend':
      return <TrendModuleCard mod={mod} ctx={ctx} />;
    case 'unpaid':
      return <UnpaidModuleCard mod={mod} ctx={ctx} />;
    case 'cashflow':
      return <CashflowModuleCard mod={mod} ctx={ctx} />;
    case 'breakdown':
      return <BreakdownModuleCard mod={mod} ctx={ctx} />;
    case 'transactions':
      return <TransactionsModuleCard mod={mod} ctx={ctx} />;
    case 'statements':
      return <StatementsModuleCard mod={mod} ctx={ctx} />;
    case 'system':
      return <SystemModuleCard mod={mod} ctx={ctx} />;
  }
}

// ================= 原地所见即所得模块细粒度设置抽屉 =================
function SegBtn({
  active,
  disabled,
  title,
  label,
  onClick,
}: {
  active: boolean;
  disabled?: boolean;
  title?: string;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-pressed={active}
      title={title}
      className={`dm-seg-btn${active ? ' is-on' : ''}`}
      onClick={onClick}
    >
      {label}
    </button>
  );
}

function OptChip({
  checked,
  label,
  onToggle,
}: {
  checked: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button type="button" aria-pressed={checked} className={`dm-opt-chip${checked ? ' is-on' : ''}`} onClick={onToggle}>
      {checked ? '✓ ' : ''}
      {label}
    </button>
  );
}

export function DashboardModuleOptionsDrawer({
  mod,
  isMobile,
  compactCol = false,
  isBottomFull,
  onPatch,
}: {
  mod: DashboardModuleConfig;
  isMobile: boolean;
  compactCol?: boolean;
  isBottomFull: boolean;
  onPatch: (patch: Record<string, unknown>) => void;
}) {
  const singleColForced = isMobile || compactCol;
  const singleColHint = singleColForced ? '当前栏宽较窄，自动以单列展示' : undefined;
  if (mod.id === 'stats') {
    return (
      <div className="dm-edit-opts">
        <div className="dm-opt-row">
          <span className="dm-opt-label">卡片风格：</span>
          <div className="dm-seg-group">
            <SegBtn active={mod.cardStyle === 'hero'} label="主色看板" onClick={() => onPatch({ cardStyle: 'hero' })} />
            <SegBtn active={mod.cardStyle === 'clean'} label="清爽白卡" onClick={() => onPatch({ cardStyle: 'clean' })} />
            <SegBtn active={mod.cardStyle === 'tiles'} label="分栏磁贴" onClick={() => onPatch({ cardStyle: 'tiles' })} />
          </div>
          {mod.cardStyle === 'hero' && (
            <>
              <span className="dm-opt-label">指标排布：</span>
              <div className="dm-seg-group">
                <SegBtn active={mod.digestLayout === 'grid'} label="网格小卡" onClick={() => onPatch({ digestLayout: 'grid' })} />
                <SegBtn active={mod.digestLayout === 'inline'} label="紧凑单行" onClick={() => onPatch({ digestLayout: 'inline' })} />
              </div>
            </>
          )}
        </div>
        <div className="dm-opt-row">
          <span className="dm-opt-label">附加指标：</span>
          {mod.cardStyle !== 'tiles' && (
            <OptChip checked={mod.mProgress} label="本期进度条" onToggle={() => onPatch({ mProgress: !mod.mProgress })} />
          )}
          <OptChip checked={mod.mNextDue} label="最近还款" onToggle={() => onPatch({ mNextDue: !mod.mNextDue })} />
          <OptChip checked={mod.mNextStmt} label="下次出账" onToggle={() => onPatch({ mNextStmt: !mod.mNextStmt })} />
          <OptChip checked={mod.mWeek7} label="近7天需还" onToggle={() => onPatch({ mWeek7: !mod.mWeek7 })} />
          <OptChip checked={mod.mWeek14} label="近14天需还" onToggle={() => onPatch({ mWeek14: !mod.mWeek14 })} />
          <OptChip checked={mod.mMinPay} label="剩余最低还款" onToggle={() => onPatch({ mMinPay: !mod.mMinPay })} />
          <OptChip checked={mod.mUnbilled} label="未出账实时消费" onToggle={() => onPatch({ mUnbilled: !mod.mUnbilled })} />
          <OptChip checked={mod.mMonthPaid} label="本月已还" onToggle={() => onPatch({ mMonthPaid: !mod.mMonthPaid })} />
          <OptChip checked={mod.mYtd} label="本年累计YTD" onToggle={() => onPatch({ mYtd: !mod.mYtd })} />
          <OptChip checked={mod.mAssets} label="卡档与邮箱" onToggle={() => onPatch({ mAssets: !mod.mAssets })} />
        </div>
      </div>
    );
  }

  if (mod.id === 'trend') {
    return (
      <div className="dm-edit-opts">
        <div className="dm-opt-scope-note">仅统计信用卡账单（不含自定义账单与提醒）</div>
        <div className="dm-opt-row">
          <span className="dm-opt-label">图表形态：</span>
          <div className="dm-seg-group">
            <SegBtn active={mod.chartStyle === 'line'} label="面积折线" onClick={() => onPatch({ chartStyle: 'line' })} />
            <SegBtn active={mod.chartStyle === 'bar'} label="柱状对比" onClick={() => onPatch({ chartStyle: 'bar' })} />
          </div>
          <span className="dm-opt-label">统计跨度：</span>
          <div className="dm-seg-group">
            <SegBtn active={mod.months === 3} label="近3月" onClick={() => onPatch({ months: 3 })} />
            <SegBtn active={mod.months === 6} label="近6月" onClick={() => onPatch({ months: 6 })} />
            <SegBtn active={mod.months === 12} label="近12月" onClick={() => onPatch({ months: 12 })} />
            <SegBtn active={mod.months === 11} label="本年YTD" onClick={() => onPatch({ months: 11 })} />
          </div>
        </div>
        <div className="dm-opt-row">
          <span className="dm-opt-label">统计指标：</span>
          <OptChip checked={mod.showSummaryStrip} label="总额/月均/峰谷四格" onToggle={() => onPatch({ showSummaryStrip: !mod.showSummaryStrip })} />
          {mod.chartStyle !== 'line' && (
            <OptChip checked={mod.showAvgLine} label="月均虚线" onToggle={() => onPatch({ showAvgLine: !mod.showAvgLine })} />
          )}
          <OptChip checked={mod.showMom} label="环比涨跌%" onToggle={() => onPatch({ showMom: !mod.showMom })} />
          <OptChip checked={mod.showYoy} label="同比变化%" onToggle={() => onPatch({ showYoy: !mod.showYoy })} />
          <OptChip checked={mod.showCount} label="账单笔数" onToggle={() => onPatch({ showCount: !mod.showCount })} />
          {mod.chartStyle !== 'line' && (
            <OptChip checked={mod.showPeakPin} label="峰值标注" onToggle={() => onPatch({ showPeakPin: !mod.showPeakPin })} />
          )}
        </div>
      </div>
    );
  }

  if (mod.id === 'unpaid') {
    return (
      <div className="dm-edit-opts">
        <div className="dm-opt-row">
          <span className="dm-opt-label">列表风格：</span>
          <div className="dm-seg-group">
            <SegBtn active={mod.rowStyle === 'standard'} label="图标标准" onClick={() => onPatch({ rowStyle: 'standard' })} />
            <SegBtn active={mod.rowStyle === 'compact'} label="极简紧凑" onClick={() => onPatch({ rowStyle: 'compact' })} />
            <SegBtn active={mod.rowStyle === 'grouped'} label="时间段分组" onClick={() => onPatch({ rowStyle: 'grouped' })} />
          </div>
          <span className="dm-opt-label">范围：</span>
          <div className="dm-seg-group">
            <SegBtn active={mod.dueWindow === 'all'} label="全部" onClick={() => onPatch({ dueWindow: 'all' })} />
            <SegBtn active={mod.dueWindow === '7'} label="7天内" onClick={() => onPatch({ dueWindow: '7' })} />
            <SegBtn active={mod.dueWindow === '14'} label="14天内" onClick={() => onPatch({ dueWindow: '14' })} />
            <SegBtn active={mod.dueWindow === '30'} label="30天内" onClick={() => onPatch({ dueWindow: '30' })} />
          </div>
          <span className="dm-opt-label">显示条数：</span>
          <div className="dm-seg-group">
            <SegBtn active={mod.limitMode === '5'} label="5项" onClick={() => onPatch({ limitMode: '5' })} />
            <SegBtn active={mod.limitMode === '7'} label="7项" onClick={() => onPatch({ limitMode: '7' })} />
            <SegBtn active={mod.limitMode === '12'} label="12项" onClick={() => onPatch({ limitMode: '12' })} />
            <SegBtn
              active={mod.limitMode === 'infinite'}
              disabled={!isBottomFull}
              label="底部无限流"
              onClick={() => onPatch({ limitMode: 'infinite' })}
            />
          </div>
        </div>
        <div className="dm-opt-row">
          <span className="dm-opt-label">来源与细节：</span>
          <OptChip checked={mod.srcCard} label="信用卡" onToggle={() => onPatch({ srcCard: !mod.srcCard })} />
          <OptChip checked={mod.srcFixed} label="固定账单" onToggle={() => onPatch({ srcFixed: !mod.srcFixed })} />
          <OptChip checked={mod.srcDynamic} label="动态账单" onToggle={() => onPatch({ srcDynamic: !mod.srcDynamic })} />
          <OptChip checked={mod.srcReminder} label="常规提醒" onToggle={() => onPatch({ srcReminder: !mod.srcReminder })} />
          <OptChip checked={mod.showMinPay} label="最低还款额" onToggle={() => onPatch({ showMinPay: !mod.showMinPay })} />
          <OptChip checked={mod.showProgress} label="已还进度条" onToggle={() => onPatch({ showProgress: !mod.showProgress })} />
          <OptChip checked={mod.showPeriod} label="账单期次" onToggle={() => onPatch({ showPeriod: !mod.showPeriod })} />
          <OptChip checked={mod.showNote} label="备注摘要" onToggle={() => onPatch({ showNote: !mod.showNote })} />
          <OptChip checked={mod.hideMissing} label="隐藏未取得账单" onToggle={() => onPatch({ hideMissing: !mod.hideMissing })} />
        </div>
      </div>
    );
  }

  if (mod.id === 'cashflow') {
    const isMatrix = mod.viewStyle === 'matrix';
    return (
      <div className="dm-edit-opts">
        <div className="dm-opt-scope-note">仅统计信用卡账单（不含自定义账单与提醒）</div>
        <div className="dm-opt-row">
          <span className="dm-opt-label">压力视图：</span>
          <div className="dm-seg-group">
            <SegBtn active={mod.viewStyle === 'weekly'} label="按周压力柱" onClick={() => onPatch({ viewStyle: 'weekly' })} />
            <SegBtn active={mod.viewStyle === 'daily'} label="到期波峰日" onClick={() => onPatch({ viewStyle: 'daily' })} />
            <SegBtn active={mod.viewStyle === 'matrix'} label="结清四宫格" onClick={() => onPatch({ viewStyle: 'matrix' })} />
          </div>
          <span className="dm-opt-label">窗口：</span>
          <div className="dm-seg-group">
            <SegBtn
              active={mod.horizon === 14}
              disabled={isMatrix}
              title={isMatrix ? '结清四宫格按本期账单统计，不区分未来天数窗口' : undefined}
              label="未来14天"
              onClick={() => onPatch({ horizon: 14 })}
            />
            <SegBtn
              active={mod.horizon === 30}
              disabled={isMatrix}
              title={isMatrix ? '结清四宫格按本期账单统计，不区分未来天数窗口' : undefined}
              label="未来30天"
              onClick={() => onPatch({ horizon: 30 })}
            />
          </div>
        </div>
        <div className="dm-opt-row">
          <OptChip checked={mod.showMinLine} label="最低还款安全线" onToggle={() => onPatch({ showMinLine: !mod.showMinLine })} />
          {!isMatrix && (
            <OptChip checked={mod.showPeakAlert} label="资金波峰提示" onToggle={() => onPatch({ showPeakAlert: !mod.showPeakAlert })} />
          )}
          <OptChip checked={mod.showZeroCount} label="零账单卡数说明" onToggle={() => onPatch({ showZeroCount: !mod.showZeroCount })} />
        </div>
      </div>
    );
  }

  if (mod.id === 'breakdown') {
    return (
      <div className="dm-edit-opts">
        <div className="dm-opt-scope-note">仅统计信用卡账单（不含自定义账单与提醒）</div>
        <div className="dm-opt-row">
          <span className="dm-opt-label">图表风格：</span>
          <div className="dm-seg-group">
            <SegBtn active={mod.chartStyle === 'donut'} label="环形图+榜单" onClick={() => onPatch({ chartStyle: 'donut' })} />
            <SegBtn active={mod.chartStyle === 'bars'} label="横向占比条" onClick={() => onPatch({ chartStyle: 'bars' })} />
            <SegBtn active={mod.chartStyle === 'tiles'} label="比例磁贴" onClick={() => onPatch({ chartStyle: 'tiles' })} />
          </div>
          <span className="dm-opt-label">统计口径：</span>
          <div className="dm-seg-group">
            <SegBtn active={mod.scope === 'unpaid'} label="当前待还" onClick={() => onPatch({ scope: 'unpaid' })} />
            <SegBtn active={mod.scope === 'cycle'} label="本期账单" onClick={() => onPatch({ scope: 'cycle' })} />
            <SegBtn active={mod.scope === '3m'} label="近3月" onClick={() => onPatch({ scope: '3m' })} />
            <SegBtn active={mod.scope === '6m'} label="近6月" onClick={() => onPatch({ scope: '6m' })} />
            <SegBtn active={mod.scope === 'ytd'} label="本年YTD" onClick={() => onPatch({ scope: 'ytd' })} />
          </div>
        </div>
        <div className="dm-opt-row">
          <div className="dm-seg-group">
            <SegBtn active={mod.topN === 5} label="Top 5" onClick={() => onPatch({ topN: 5 })} />
            <SegBtn active={mod.topN === 8} label="Top 8" onClick={() => onPatch({ topN: 8 })} />
            <SegBtn active={mod.topN === 99} label="全部展开" onClick={() => onPatch({ topN: 99 })} />
          </div>
          <OptChip checked={mod.showPct} label="占比%" onToggle={() => onPatch({ showPct: !mod.showPct })} />
          {mod.chartStyle !== 'tiles' && (
            <OptChip checked={mod.showCount} label="笔数" onToggle={() => onPatch({ showCount: !mod.showCount })} />
          )}
          {mod.chartStyle === 'bars' && (
            <OptChip checked={mod.showAvgTx} label="笔均金额" onToggle={() => onPatch({ showAvgTx: !mod.showAvgTx })} />
          )}
        </div>
      </div>
    );
  }

  if (mod.id === 'transactions') {
    return (
      <div className="dm-edit-opts">
        <div className="dm-opt-row">
          <span className="dm-opt-label">条数：</span>
          <div className="dm-seg-group">
            <SegBtn active={mod.limit === 4} label="4笔" onClick={() => onPatch({ limit: 4 })} />
            <SegBtn active={mod.limit === 5} label="5笔" onClick={() => onPatch({ limit: 5 })} />
            <SegBtn active={mod.limit === 8} label="8笔" onClick={() => onPatch({ limit: 8 })} />
          </div>
          <OptChip checked={mod.showSummaryBar} label="未出账汇总栏" onToggle={() => onPatch({ showSummaryBar: !mod.showSummaryBar })} />
          <OptChip checked={mod.showOriginalCur} label="外币原币" onToggle={() => onPatch({ showOriginalCur: !mod.showOriginalCur })} />
          <OptChip checked={mod.showRefundTag} label="入账绿标" onToggle={() => onPatch({ showRefundTag: !mod.showRefundTag })} />
          <OptChip checked={mod.onlyLarge} label="仅看大额(≥¥500)" onToggle={() => onPatch({ onlyLarge: !mod.onlyLarge })} />
        </div>
      </div>
    );
  }

  if (mod.id === 'statements') {
    return (
      <div className="dm-edit-opts">
        <div className="dm-opt-row">
          <span className="dm-opt-label">视图风格：</span>
          <div className="dm-seg-group">
            <SegBtn active={mod.viewStyle === 'list'} label="标准清单" onClick={() => onPatch({ viewStyle: 'list' })} />
            <SegBtn
              active={mod.viewStyle === 'grid2' && !singleColForced}
              disabled={singleColForced}
              title={singleColHint}
              label="双列磁贴"
              onClick={() => onPatch({ viewStyle: 'grid2' })}
            />
            <SegBtn active={mod.viewStyle === 'timeline'} label="月度账期轴" onClick={() => onPatch({ viewStyle: 'timeline' })} />
          </div>
          <span className="dm-opt-label">范围：</span>
          <div className="dm-seg-group">
            <SegBtn active={mod.range === 'all'} label="全部" onClick={() => onPatch({ range: 'all' })} />
            <SegBtn active={mod.range === '7'} label="7天内" onClick={() => onPatch({ range: '7' })} />
            <SegBtn active={mod.range === '14'} label="14天内" onClick={() => onPatch({ range: '14' })} />
          </div>
          <span className="dm-opt-label">条数：</span>
          <div className="dm-seg-group">
            <SegBtn active={mod.limit === 4} label="4组" onClick={() => onPatch({ limit: 4 })} />
            <SegBtn active={mod.limit === 6} label="6组" onClick={() => onPatch({ limit: 6 })} />
            <SegBtn active={mod.limit === 10} label="10组" onClick={() => onPatch({ limit: 10 })} />
          </div>
        </div>
        <div className="dm-opt-row">
          <OptChip checked={mod.showDuePreview} label="预计还款日" onToggle={() => onPatch({ showDuePreview: !mod.showDuePreview })} />
          <OptChip checked={mod.showGraceDays} label="免息期推荐标" onToggle={() => onPatch({ showGraceDays: !mod.showGraceDays })} />
          <OptChip checked={mod.showUnbilledAmt} label="卡内未出账金额" onToggle={() => onPatch({ showUnbilledAmt: !mod.showUnbilledAmt })} />
          <OptChip checked={mod.showFeeBadge} label="年费月标签" onToggle={() => onPatch({ showFeeBadge: !mod.showFeeBadge })} />
        </div>
      </div>
    );
  }

  return (
    <div className="dm-edit-opts">
      <div className="dm-opt-row">
        <div className="dm-seg-group">
          <SegBtn
            active={mod.viewStyle === 'grid' && !singleColForced}
            disabled={singleColForced}
            title={singleColHint}
            label="双栏指标卡"
            onClick={() => onPatch({ viewStyle: 'grid' })}
          />
          <SegBtn
            active={mod.viewStyle === 'compact' || singleColForced}
            label="单列紧凑"
            onClick={() => onPatch({ viewStyle: 'compact' })}
          />
        </div>
        <OptChip checked={mod.showCardStruct} label="卡片结构" onToggle={() => onPatch({ showCardStruct: !mod.showCardStruct })} />
        <OptChip checked={mod.showMailHealth} label="邮箱健康" onToggle={() => onPatch({ showMailHealth: !mod.showMailHealth })} />
        <OptChip checked={mod.showPushStats} label="提醒与推送" onToggle={() => onPatch({ showPushStats: !mod.showPushStats })} />
        <OptChip checked={mod.showQuickActions} label="快捷按钮" onToggle={() => onPatch({ showQuickActions: !mod.showQuickActions })} />
      </div>
    </div>
  );
}

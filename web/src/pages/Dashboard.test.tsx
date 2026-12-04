import { App } from 'antd';
import { useCallback, useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  DashboardConfigBundle,
  DashboardDeviceConfig,
  DashboardInsights,
  DashboardSummary,
  DashboardTourTipKey,
} from '../api/types';
import { buildDeviceConfigFromPresetClient, createDefaultDashboardBundleClient } from '../lib/dashboardConfig';
import { MobileShellContext, type MobilePageHeader } from '../components/MobilePrimitives';
import Dashboard from './Dashboard';

const apiMocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
}));

const responsiveMocks = vi.hoisted(() => ({
  isMobile: false,
}));

const historyGateMocks = vi.hoisted(() => ({
  blocked: false,
  blockedReason: '历史重拉进行中，暂不可写入',
  mayRunRestrictedAction: () => !historyGateMocks.blocked,
}));

vi.mock('../api/client', () => ({
  ApiError: class ApiError extends Error {
    constructor(public status: number, message: string) {
      super(message);
    }
  },
  api: apiMocks,
}));

vi.mock('../responsive', () => ({
  useResponsive: () => ({
    isMobile: responsiveMocks.isMobile,
    mode: responsiveMocks.isMobile ? 'mobile' : 'desktop',
  }),
}));

vi.mock('../historyGate', () => ({
  useHistoryGate: () => historyGateMocks,
}));

vi.mock('../components/MarkPaidModal', () => ({
  default: ({
    target,
    onDone,
  }: {
    target: unknown;
    onClose: () => void;
    onDone: () => void;
  }) =>
    target ? (
      <button type="button" data-testid="mock-mark-paid-done" onClick={onDone}>
        确认模拟还款
      </button>
    ) : null,
}));

vi.mock('../components/TrendChart', () => ({
  default: ({ items, currency }: { items: Array<{ period: string; total: number | null }>; currency?: string }) => (
    <div className="trend-wrap" data-testid="mock-trend-chart">
      {currency}:{items.length}
    </div>
  ),
}));

vi.mock('../components/DashboardCharts', () => ({
  DashboardColumnChart: () => <div data-testid="mock-column-chart" />,
  DashboardDonutChart: () => <div data-testid="mock-donut-chart" />,
}));

async function findDashboardTour() {
  return waitFor(() => {
    const tour = document.querySelector<HTMLElement>('.ant-tour.dashboard-tour');
    expect(tour).not.toBeNull();
    return tour!;
  });
}

vi.mock('../components/MobilePrimitives', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../components/MobilePrimitives')>();
  return {
    ...actual,
    MobilePullToRefresh: ({ children }: { children: unknown }) => children,
  };
});

const summary: DashboardSummary = {
  date: '2026-09-02T00:00:00.000+08:00',
  cards: { total: 4, active: 3, withSecret: 2 },
  currentPeriod: {
    period: '2026-09',
    bills: 3,
    unpaidCount: 3,
    unpaidTotal: 3280.5,
    unknownAmountCount: 1,
    annualFeeCount: 0,
    annualFeeTotal: 0,
    currency: 'CNY',
    totalsByCurrency: [{ currency: 'CNY', unpaidCount: 3, unpaidTotal: 3280.5, annualFeeTotal: 0 }],
  },
  annualFeeNotice: null,
  upcoming14d: { dueCount: 3, statementCount: 1, feeCount: 0, customCount: 0 },
  email: { total: 1, enabled: 1, lastSyncAt: '2026-09-02T08:00:00.000Z' },
  customs: { total: 2, enabled: 2 },
};

const sampleInsights: DashboardInsights = {
  date: '2026-09-02',
  cycleProgress: {
    billedTotalCny: 5280.5,
    paidTotalCny: 2000,
    unpaidTotalCny: 3280.5,
    paidPct: 37.9,
    minRemainCny: 180,
    overdueBasis: 'all',
    knownMinCardCount: 2,
    unknownMinCardCount: 0,
    monthPaidCny: 2000,
    ytdCny: 42600,
    settledCount: 1,
    partialCount: 1,
    unpaidCount: 2,
    zeroBillCardCount: 1,
  },
  allOpenReminders: [{ id: 11, name: '检查订阅续费', note: '核对账单', date: '2026-09-02', daysDiff: 0 }],
  trends: {
    currencies: ['CNY'],
    byCurrency: {
      CNY: [
        { period: '2026-08', cardAmt: 4100, total: 4900, count: 4, yoyPct: 5.2, hasData: true },
        { period: '2026-09', cardAmt: 4480.5, total: 5280.5, count: 4, yoyPct: 8.1, hasData: true },
      ],
    },
  },
  breakdowns: {
    unpaid: { bank: [{ name: '招商银行', amount: 3280.5, count: 2 }], card: [] },
    cycle: { bank: [{ name: '招商银行', amount: 5280.5, count: 3 }], card: [] },
    '3m': { bank: [], card: [] },
    '6m': { bank: [], card: [] },
    ytd: { bank: [], card: [] },
  },
  transactions: {
    unbilledNetCny: 689.5,
    unbilledSpendCount: 2,
    unbilledRefundCount: 0,
    unbilledTotalCount: 2,
    unbilledItems: [
      {
        id: 701,
        billId: null,
        cardId: 1,
        bankName: '招商银行',
        cardLast4: '3096',
        period: '2026-09',
        date: '09-02 12:10',
        transactionDate: '2026-09-02T04:10:00.000Z',
        description: '山姆会员商店采购',
        amount: 689.5,
        currency: 'CNY',
        originalAmount: null,
        originalCurrency: null,
        unbilled: true,
        annualFee: false,
      },
    ],
    recentItems: [],
    topItems: [],
  },
  statementsExtended: [
    {
      key: '2026-09-05|2026-09-25|招商银行',
      date: '2026-09-05',
      dueDate: '2026-09-25',
      graceDays: 23,
      bank: '招商银行',
      cardIds: [1],
      tails: ['3096'],
      unbilledAmount: 689.5,
      feeMonth: false,
      received: false,
      mailCount: 0,
    },
  ],
  preAnnualFees: [],
  systemHealth: {
    cards: { total: 4, active: 3, frozen: 1, closed: 0, groups: 2, supplementary: 0, withSecret: 2 },
    mail: { totalAccounts: 1, enabledAccounts: 1, lastSyncAt: '2026-09-02T08:00:00.000Z', monthBills: 4, monthDailyTx: 9, errorCount: 0 },
    reminders: { fixedCount: 1, dynamicCount: 0, generalCount: 1, channelsEnabled: 1, pushedToday: 1 },
  },
};

const ALL_SEEN: DashboardTourTipKey[] = ['pc_custom', 'mob_custom', 'bills', 'txs', 'mob_more', 'cards'];

function DashboardTestShell() {
  const [header, setHeader] = useState<MobilePageHeader | null>(null);
  const registerHeader = useCallback((next: MobilePageHeader) => {
    setHeader(next);
    return () => setHeader((current) => current?.id === next.id ? null : current);
  }, []);
  return (
        <MobileShellContext.Provider
          value={{
            flow: null,
            registerFlow: () => () => undefined,
            navigateFromFlow: () => undefined,
            registerHeader,
          }}
        >
          {header && <nav data-testid="mobile-page-header" aria-label="手机标题栏">
            <span>{header.leadingText}</span>
            <span>仪表盘</span>
            <button data-tour-id={header.tourId} onClick={header.onAction}>{header.actionLabel}</button>
          </nav>}
          {/* 模拟侧边栏/底栏导航锚点以测试跨端去重引导 */}
          <nav aria-label="测试导航锚点">
            <span data-tour-id="tour-bills">账单中心</span>
            <span data-tour-id="tour-txs">账单明细</span>
            <span data-tour-id="tour-more">更多</span>
            <span data-tour-id="tour-cards">卡片管理</span>
          </nav>
          <Dashboard />
        </MobileShellContext.Provider>
  );
}

function renderDashboardWithNavAnchors() {
  return render(<MemoryRouter><App><DashboardTestShell /></App></MemoryRouter>);
}

describe('多布局模块化仪表盘与跨端独立配置', () => {
  let savedBundle: DashboardConfigBundle;

  beforeEach(() => {
    vi.clearAllMocks();
    responsiveMocks.isMobile = false;
    historyGateMocks.blocked = false;
    savedBundle = {
      ...createDefaultDashboardBundleClient(),
      seenTips: [...ALL_SEEN],
    };
    apiMocks.put.mockResolvedValue({ ok: true });
    apiMocks.post.mockResolvedValue({ ok: true });
    apiMocks.get.mockImplementation(async (path: string) => {
      if (path === '/api/settings/dashboard-config') return savedBundle;
      if (path === '/api/dashboard/summary') return summary;
      if (path === '/api/dashboard/work') {
        return {
          date: '2026-09-02',
          bills: [
            {
              id: 101,
              recordType: 'card',
              cardId: 1,
              bankName: '招商银行',
              cardTails: ['3096'],
              period: '2026-09',
              statementDate: '2026-08-19T16:00:00.000Z',
              // 上海时区 2026-09-02 当天零点序列化为前一日 16:00Z，验证不会被误截为 09-01 已过还款日
              dueDate: '2026-09-01T16:00:00.000Z',
              amount: 1200,
              minAmount: 120,
              paidAmount: 0,
              remainingAmount: 1200,
              currency: 'CNY',
              paidStatus: 'unpaid',
              paidAt: null,
              source: 'mail',
              note: null,
              missing: false,
              daysOverdue: null,
              annualFeeAmount: null,
            },
          ],
          urgentKeys: [],
          overdueCount: 0,
          reminders: [],
        };
      }
      if (path === '/api/dashboard/schedule') return { date: '2026-09-02', statements: [], fees: [] };
      if (path === '/api/dashboard/insights') return sampleInsights;
      if (path.startsWith('/api/bills/trend')) {
        return {
          months: 6,
          currency: 'CNY',
          currencies: ['CNY'],
          items: [
            { period: '2026-08', total: 4900, count: 4 },
            { period: '2026-09', total: 5280.5, count: 4 },
          ],
        };
      }
      throw new Error(path);
    });
  });

  it('完整渲染 8 大模块与折线走势组件，不渲染常驻重播引导按钮', async () => {
    renderDashboardWithNavAnchors();
    expect(await screen.findByText('当前待还')).toBeTruthy();
    expect(await screen.findByRole('region', { name: '还款进度与资金压力' })).toBeTruthy();
    expect(screen.getByRole('region', { name: '账单构成' })).toBeTruthy();
    expect(screen.getByRole('region', { name: '未出账与近期消费' })).toBeTruthy();
    expect(screen.getByRole('region', { name: '下次出账与免息期' })).toBeTruthy();
    expect(screen.getByRole('region', { name: '卡片档案与同步健康' })).toBeTruthy();
    expect(screen.getByTestId('mock-trend-chart').textContent).toBe('CNY:2');
    const trendRegion = screen.getByRole('region', { name: '月度账单趋势' });
    await waitFor(() => expect((within(trendRegion).getByRole('radio', { name: '折线' }) as HTMLInputElement).checked).toBe(true));
    expect((within(trendRegion).getByRole('radio', { name: '柱状' }) as HTMLInputElement).checked).toBe(false);
    expect(trendRegion.textContent).toContain('9月');
    expect(trendRegion.textContent).toContain('最高(9月)');
    expect(trendRegion.textContent).toContain('最低(8月)');
    expect(trendRegion.textContent).not.toContain('2026-09');
    expect(trendRegion.textContent).not.toContain('08月');
    expect(screen.getAllByText('今天到期 · 09-02')).toHaveLength(2);
    expect(screen.queryByText(/已过还款日 · 09-01/)).toBeNull();
    expect(screen.queryByText(/新手引导|重新引导/)).toBeNull();
  });

  it('切换预设模板后若手动修改模块或排列，自动变为自定义并仅保存当前端配置', async () => {
    renderDashboardWithNavAnchors();
    await screen.findByText('当前待还');

    fireEvent.click(screen.getByRole('button', { name: /自定义/ }));
    const presetGroup = screen.getByRole('radiogroup', { name: '首页模板' });

    // 选择「还款优先」模板
    fireEvent.click(within(presetGroup).getByRole('radio', { name: /还款优先/ }));
    expect(within(presetGroup).queryByText('自定义')).toBeNull();

    // 手动将排列改为「三列瀑布」后，预设自动转为「自定义」
    fireEvent.click(screen.getByRole('radio', { name: '三列瀑布' }));
    expect(within(presetGroup).getByText('自定义')).toBeTruthy();

    const customPanel = screen.getByRole('region', { name: '首页模板与布局设置' });
    fireEvent.click(within(customPanel).getByRole('button', { name: /完\s*成/ }));

    await waitFor(() => expect(apiMocks.put).toHaveBeenCalled());
    const lastPut = apiMocks.put.mock.calls[apiMocks.put.mock.calls.length - 1];
    expect(lastPut?.[0]).toBe('/api/settings/dashboard-config');
    const payload = lastPut?.[1] as { desktop?: DashboardDeviceConfig; mobile?: DashboardDeviceConfig };
    expect(payload.desktop?.activePreset).toBe('custom');
    expect(payload.desktop?.layoutMode).toBe('masonry3');
    expect(payload.mobile).toBeUndefined();
  });

  it('手机日期和自定义进入标题栏，标题栏动作能进入并结束定制', async () => {
    responsiveMocks.isMobile = true;
    renderDashboardWithNavAnchors();
    await screen.findByText('当前待还');
    const header = await screen.findByRole('navigation', { name: '手机标题栏' });
    expect(within(header).getByText(/^\d{2}-\d{2}$/)).toBeTruthy();
    expect(document.querySelector('.dm-mob-topbar')).toBeNull();
    fireEvent.click(within(header).getByRole('button', { name: '自定义' }));
    expect(await screen.findByRole('region', { name: '首页模板与布局设置' })).toBeTruthy();
    fireEvent.click(within(header).getByRole('button', { name: '完成' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: '首页模板与布局设置' })).toBeNull());
    expect(within(header).getByRole('button', { name: '自定义' })).toBeTruthy();
  });

  it('首次进入电脑端按高频顺序引导 4 步；完成后首次进入手机端仅去重提示 2 步', async () => {
    savedBundle.seenTips = [];
    const { unmount } = renderDashboardWithNavAnchors();

    const tour = await findDashboardTour();
    expect(within(tour).getByTestId('dashboard-tour-step').textContent).toBe('1 / 4');
    expect(within(tour).getByText('自定义电脑端首页')).toBeTruthy();

    fireEvent.click(within(tour).getByRole('button', { name: '下一步' }));
    expect(within(tour).getByTestId('dashboard-tour-step').textContent).toBe('2 / 4');
    expect(within(tour).getByText('账单中心')).toBeTruthy();

    fireEvent.click(within(tour).getByRole('button', { name: '下一步' }));
    expect(within(tour).getByTestId('dashboard-tour-step').textContent).toBe('3 / 4');
    expect(within(tour).getByText('账单明细')).toBeTruthy();

    fireEvent.click(within(tour).getByRole('button', { name: '下一步' }));
    expect(within(tour).getByTestId('dashboard-tour-step').textContent).toBe('4 / 4');
    expect(within(tour).getByText('卡片管理')).toBeTruthy();

    fireEvent.click(within(tour).getByRole('button', { name: /完\s*成/ }));
    await waitFor(() => expect(document.querySelector('.ant-tour.dashboard-tour')).toBeNull());
    unmount();

    // 模拟电脑端已完成引导，首次在手机端打开：仅提示「手机端独立首页」与「更多功能」共 2 步
    responsiveMocks.isMobile = true;
    savedBundle.seenTips = ['pc_custom', 'bills', 'txs', 'cards'];
    renderDashboardWithNavAnchors();

    const mobTour = await findDashboardTour();
    expect(within(mobTour).getByTestId('dashboard-tour-step').textContent).toBe('1 / 2');
    expect(within(mobTour).getByText('手机端独立首页')).toBeTruthy();
    expect(mobTour.textContent).toContain('不会影响电脑端布局');

    fireEvent.click(within(mobTour).getByRole('button', { name: '下一步' }));
    expect(within(mobTour).getByTestId('dashboard-tour-step').textContent).toBe('2 / 2');
    expect(within(mobTour).getByText('更多功能')).toBeTruthy();
  });

  it('标记已还后刷新统计与待办，但不重拉月度折线走势接口', async () => {
    renderDashboardWithNavAnchors();
    const unpaidRegion = await screen.findByRole('region', { name: '待还与待办' });
    await within(unpaidRegion).findByText('招商银行');
    const trendCallsBefore = apiMocks.get.mock.calls.filter((c) => String(c[0]).startsWith('/api/bills/trend')).length;
    expect(trendCallsBefore).toBe(1);

    fireEvent.click(within(unpaidRegion).getByRole('button', { name: /标记已还/ }));
    fireEvent.click(await screen.findByTestId('mock-mark-paid-done'));

    await waitFor(() => {
      const summaryCalls = apiMocks.get.mock.calls.filter((c) => c[0] === '/api/dashboard/summary').length;
      expect(summaryCalls).toBeGreaterThanOrEqual(2);
    });
    const trendCallsAfter = apiMocks.get.mock.calls.filter((c) => String(c[0]).startsWith('/api/bills/trend')).length;
    expect(trendCallsAfter).toBe(1);
  });

  it('洞察接口失败时展示明确报错与重试按钮，且待还账单缺最低额时不误报均已满足', async () => {
    const baseGet = apiMocks.get.getMockImplementation()!;
    let failInsights = true;
    apiMocks.get.mockImplementation(async (path: string) => {
      if (path === '/api/dashboard/insights') {
        if (failInsights) throw new Error('洞察加载超时');
        return {
          ...sampleInsights,
          cycleProgress: {
            ...sampleInsights.cycleProgress,
            minRemainCny: 0,
            knownMinCardCount: 1,
            unknownMinCardCount: 2,
          },
        };
      }
      return baseGet(path);
    });

    renderDashboardWithNavAnchors();
    const alerts = await screen.findAllByText('洞察加载超时');
    expect(alerts.length).toBeGreaterThan(0);

    failInsights = false;
    fireEvent.click(screen.getAllByRole('button', { name: /重\s*试/ })[0]!);
    expect((await screen.findAllByText(/2 张卡未标注最低额/)).length).toBeGreaterThan(0);
    expect(screen.queryByText(/全部账单最低还款均已满足/)).toBeNull();
  });

  it('定制态仅剩 1 个可见模块时自动禁用其关闭开关', async () => {
    savedBundle.desktop.modules = savedBundle.desktop.modules.map((m) => ({
      ...m,
      visible: m.id === 'stats',
    }));
    renderDashboardWithNavAnchors();
    await screen.findByText('当前待还');

    fireEvent.click(screen.getByRole('button', { name: /自定义/ }));
    const lastSwitch = screen.getByRole('switch', { name: '显示核心概览' }) as HTMLButtonElement;
    expect(lastSwitch.disabled).toBe(true);
  });

  it.each([false, true])('已产生年费横幅正常呈现并支持确认（手机 %s）', async (mobile) => {
    responsiveMocks.isMobile = mobile;
    const baseGet = apiMocks.get.getMockImplementation()!;
    apiMocks.get.mockImplementation(async (path: string) => {
      const data = await baseGet(path);
      if (path === '/api/dashboard/summary') {
        return {
          ...data,
          annualFeeNotice: {
            billId: 101,
            chargeKey: 'a'.repeat(64),
            bankName: '交通银行',
            cardTail: '0988',
            period: '2026-08',
            currency: 'CNY',
            amount: 100,
          },
        };
      }
      return data;
    });

    renderDashboardWithNavAnchors();
    const banner = await screen.findByRole('status', { name: '已产生年费' });
    expect(banner.textContent).toContain('交通银行');
    fireEvent.click(screen.getByRole('button', { name: '确认这笔年费' }));
    await waitFor(() =>
      expect(apiMocks.post).toHaveBeenCalledWith('/api/dashboard/annual-fee-notice/acknowledge', {
        billId: 101,
        chargeKey: 'a'.repeat(64),
      }),
    );
  });

  it('月度账单趋势切换币种与统计跨度时立即重拉对应接口，不把人民币数据套上外币符号', async () => {
    const baseGet = apiMocks.get.getMockImplementation()!;
    apiMocks.get.mockImplementation(async (path: string) => {
      if (path === '/api/dashboard/insights') {
        const d = await baseGet(path);
        return {
          ...d,
          trends: {
            currencies: ['CNY', 'USD'],
            byCurrency: {
              ...d.trends.byCurrency,
              USD: [{ period: '2026-09', cardAmt: 12.6, total: 12.6, hasData: true, count: 1, yoyPct: null }],
            },
          },
        };
      }
      if (path.startsWith('/api/bills/trend')) {
        const u = new URL('http://local' + path);
        const m = Number(u.searchParams.get('months') || '6');
        const c = u.searchParams.get('currency') || 'CNY';
        return {
          months: m,
          currency: c,
          currencies: ['CNY', 'USD'],
          items: Array.from({ length: m }, (_, idx) => ({
            period: `2026-${String((idx % 12) + 1).padStart(2, '0')}`,
            total: c === 'USD' ? 12.6 : 5280.5,
            count: 1,
          })),
        };
      }
      return baseGet(path);
    });

    renderDashboardWithNavAnchors();
    await waitFor(() => expect(screen.getByTestId('mock-trend-chart').textContent).toBe('CNY:6'));

    fireEvent.change(screen.getByLabelText('趋势币种'), { target: { value: 'USD' } });
    await waitFor(() => expect(screen.getByTestId('mock-trend-chart').textContent).toBe('USD:6'));
    expect(apiMocks.get).toHaveBeenCalledWith('/api/bills/trend?months=6&currency=USD');
  });

  it('折线趋势接口报错时不因洞察存在而吞没错误，正常展示错误提示与重试按钮', async () => {
    const baseGet = apiMocks.get.getMockImplementation()!;
    let failTrend = true;
    apiMocks.get.mockImplementation(async (path: string) => {
      if (path.startsWith('/api/bills/trend') && failTrend) {
        throw new Error('趋势服务瞬断');
      }
      return baseGet(path);
    });

    renderDashboardWithNavAnchors();
    const trendRegion = await screen.findByRole('region', { name: '月度账单趋势' });
    expect(await within(trendRegion).findByText('趋势服务瞬断')).toBeTruthy();
    failTrend = false;
    fireEvent.click(within(trendRegion).getByRole('button', { name: /重\s*试/ }));
    await waitFor(() => expect(within(trendRegion).queryByText('趋势服务瞬断')).toBeNull());
  });

  it.each([-6, 0])('年费当天及已过年费日不再预提醒，刷新失败保留概览与待办：剩余 %s 天', async (daysUntilFee) => {
    const baseGet = apiMocks.get.getMockImplementation()!;
    let failRefresh = false;
    apiMocks.get.mockImplementation(async (path: string) => {
      if (failRefresh && (path === '/api/dashboard/summary' || path === '/api/dashboard/work')) {
        throw new Error('刷新瞬时波动');
      }
      const data = await baseGet(path);
      if (path === '/api/dashboard/insights') {
        return {
          ...data,
          preAnnualFees: [
            {
              cardId: 1,
              bankName: '招商银行',
              tail: '3096',
              feeDate: '2026-09-25',
              feeStatement: '2026-10-20',
              feePeriod: '2026-10',
              daysUntilFee,
              handled: false,
            },
          ],
        };
      }
      return data;
    });

    renderDashboardWithNavAnchors();
    // 确认核心概览与待办已正常渲染
    expect(await screen.findByText('当前待还')).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('region', { name: '下次出账与免息期' })).toBeTruthy());
    expect(screen.queryByRole('status', { name: '年费日提醒' })).toBeNull();
    expect(screen.queryByText(/已过年费日/)).toBeNull();
    const todoRegion = screen.getByRole('region', { name: '待还与待办' });
    expect(within(todoRegion).getByText('招商银行')).toBeTruthy();

    // 触发刷新失败后，已有概览与待办列表仍然保留，不被清空替换为错误占位框
    failRefresh = true;
    fireEvent.click(screen.getByRole('button', { name: /刷\s*新/ }));
    await waitFor(() =>
      expect(apiMocks.get.mock.calls.filter((c) => c[0] === '/api/dashboard/summary').length).toBeGreaterThanOrEqual(2),
    );
    expect(screen.getByText('当前待还')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: '待还与待办' })).getByText('招商银行')).toBeTruthy();
  });

  it('仅未来年费日保留预提醒，当天及过期项不计入待核对数量，实际年费仍提示', async () => {
    const baseGet = apiMocks.get.getMockImplementation()!;
    apiMocks.get.mockImplementation(async (path: string) => {
      const data = await baseGet(path);
      if (path === '/api/dashboard/summary') {
        return { ...data, annualFeeNotice: { billId: 101, chargeKey: 'a'.repeat(64), bankName: '农业银行',
          cardTail: '5097', period: '2026-09', currency: 'CNY', amount: 200 } };
      }
      if (path === '/api/dashboard/insights') {
        return { ...data, preAnnualFees: [-1, 0, 1, 2].map((daysUntilFee, index) => ({
          cardId: index + 1, bankName: '测试银行', tail: ['1111', '2222', '3333', '4444'][index],
          feeDate: `2026-09-0${index + 1}`, feeStatement: '2026-09-20', feePeriod: '2026-09',
          daysUntilFee, handled: false,
        })) };
      }
      return data;
    });

    renderDashboardWithNavAnchors();
    const banner = await screen.findByRole('status', { name: '年费日提醒' });
    expect(banner.textContent).toContain('明天（09-03）');
    expect(banner.textContent).toContain('3333');
    expect(banner.textContent).toContain('另有 1 张卡待核对');
    expect(banner.textContent).not.toContain('1111');
    expect(banner.textContent).not.toContain('2222');
    expect((await screen.findByRole('status', { name: '已产生年费' })).textContent).toContain('200.00');
  });

  it('非默认视图分支（分栏磁贴外币展示、波峰日跨 6 天后大额峰值、主次分栏底部通栏顺序）均准确渲染', async () => {
    // 配置：主次分栏 + 核心概览用 tiles + 现金流用 daily 波峰日 + 待办置底设为通栏
    const customDesk = buildDeviceConfigFromPresetClient('pay', false);
    customDesk.activePreset = 'custom';
    customDesk.layoutMode = 'asymmetric';
    const baseUnpaid = customDesk.modules.find((m) => m.id === 'unpaid');
    if (!baseUnpaid || baseUnpaid.id !== 'unpaid') throw new Error('missing unpaid module');
    customDesk.modules = [
      ...customDesk.modules
        .filter((m) => m.id !== 'unpaid')
        .map((m) => {
          if (m.id === 'stats') return { ...m, visible: true, slot: 'main' as const, cardStyle: 'tiles' as const, mWeek7: true };
          if (m.id === 'cashflow') return { ...m, visible: true, slot: 'side' as const, viewStyle: 'daily' as const, horizon: 30 as const };
          return m;
        }),
      {
        ...baseUnpaid,
        visible: true,
        slot: 'full' as const,
        limitMode: 'infinite' as const,
      },
    ];
    savedBundle.desktop = customDesk;

    const baseGet = apiMocks.get.getMockImplementation()!;
    apiMocks.get.mockImplementation(async (path: string) => {
      if (path === '/api/dashboard/work') {
        // 构造前 6 个还款日小额账单 + 第 7 个还款日（09-20）¥28,000 大额波峰 + 1 笔近 7 天 USD 外币账单
        const smallDays = ['09-02', '09-03', '09-04', '09-05', '09-06', '09-07'];
        return {
          date: '2026-09-02',
          bills: [
            ...smallDays.map((md, idx) => ({
              id: 300 + idx,
              recordType: 'card',
              cardId: 1,
              bankName: '招商银行',
              cardTails: ['3096'],
              period: '2026-09',
              statementDate: '2026-08-20T00:00:00+08:00',
              dueDate: `2026-${md}T00:00:00+08:00`,
              amount: 50,
              minAmount: 10,
              paidAmount: 0,
              remainingAmount: 50,
              currency: 'CNY',
              paidStatus: 'unpaid',
              paidAt: null,
              source: 'mail',
              note: null,
              missing: false,
              daysOverdue: null,
              annualFeeAmount: null,
            })),
            {
              id: 399,
              recordType: 'card',
              cardId: 2,
              bankName: '中信银行',
              cardTails: ['8855'],
              period: '2026-09',
              statementDate: '2026-08-25T00:00:00+08:00',
              dueDate: '2026-09-20T00:00:00+08:00',
              amount: 28000,
              minAmount: 2800,
              paidAmount: 0,
              remainingAmount: 28000,
              currency: 'CNY',
              paidStatus: 'unpaid',
              paidAt: null,
              source: 'mail',
              note: null,
              missing: false,
              daysOverdue: null,
              annualFeeAmount: null,
            },
            {
              id: 400,
              recordType: 'card',
              cardId: 3,
              bankName: '交通银行',
              cardTails: ['0988'],
              period: '2026-09',
              statementDate: '2026-08-20T00:00:00+08:00',
              dueDate: '2026-09-03T00:00:00+08:00',
              amount: 120,
              minAmount: 12,
              paidAmount: 0,
              remainingAmount: 120,
              currency: 'USD',
              paidStatus: 'unpaid',
              paidAt: null,
              source: 'mail',
              note: null,
              missing: false,
              daysOverdue: null,
              annualFeeAmount: null,
            },
          ],
          urgentKeys: [],
          overdueCount: 0,
          reminders: [],
        };
      }
      return baseGet(path);
    });

    renderDashboardWithNavAnchors();

    // 1) tiles 磁贴近7天需还分层体现人民币与外币笔数，不挤在同一行也不丢副文案
    await waitFor(() => {
      expect(screen.getByRole('region', { name: '核心概览' }).textContent).toContain('另 1 笔外币');
    });

    // 2) 波峰日视图准确捕获第 7 个日期（09-20）的 2.80万峰值，不被前 6 天截断
    await waitFor(() => {
      const cashflowText = screen.getByRole('region', { name: '还款进度与资金压力' }).textContent;
      expect(cashflowText).toContain('09-20');
      expect(cashflowText).toContain('¥2.80万');
    });

    // 3) 主次分栏下置底的通栏待办模块位于核心概览之后，不被强行置顶
    const statsRegion = screen.getByRole('region', { name: '核心概览' });
    const unpaidRegion = screen.getByRole('region', { name: '待还与待办' });
    expect(Boolean(statsRegion.compareDocumentPosition(unpaidRegion) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);

    // 4) 在「还款优先」主次分栏下点击「通栏」+「下移待还与待办」，可跨主次分栏移至最底并解锁「底部无限流」
    fireEvent.click(screen.getByRole('button', { name: /自定义/ }));
    fireEvent.click(within(screen.getByRole('radiogroup', { name: '首页模板' })).getByRole('radio', { name: /还款优先/ }));
    const liveUnpaidCard = () => screen.getByRole('region', { name: '待还与待办' }).closest('.dm-edit-shell') as HTMLElement;
    fireEvent.click(within(liveUnpaidCard()).getByRole('radio', { name: '通栏' }));
    fireEvent.click(within(liveUnpaidCard()).getByRole('button', { name: '下移待还与待办' }));
    fireEvent.click(within(liveUnpaidCard()).getByRole('button', { name: /设置/ }));
    const infBtn = within(liveUnpaidCard()).getByRole('radio', { name: '底部无限流' }) as HTMLButtonElement;
    expect(infBtn.disabled).toBe(false);
  });

  it('趋势与洞察同时报错后恢复时不触发 Hooks 顺序异常，且统计模块设置抽屉标明仅统计信用卡账单', async () => {
    const baseGet = apiMocks.get.getMockImplementation()!;
    let failBoth = true;
    apiMocks.get.mockImplementation(async (path: string) => {
      if (failBoth && (path.startsWith('/api/bills/trend') || path === '/api/dashboard/insights')) {
        throw new Error('统计服务暂不可用');
      }
      return baseGet(path);
    });

    renderDashboardWithNavAnchors();
    expect((await screen.findAllByText('统计服务暂不可用')).length).toBeGreaterThan(0);

    // 点击重试从提前错误返回分支恢复到正常图表分支，验证 Hooks 数量完全恒定不抛错
    failBoth = false;
    for (const btn of screen.getAllByRole('button', { name: /重\s*试/ })) {
      fireEvent.click(btn);
    }
    await waitFor(() => expect(screen.getByTestId('mock-trend-chart').textContent).toBe('CNY:2'));

    // 打开定制态，核对三大统计模块的「设置 ▾」均标明「仅统计信用卡账单（不含自定义账单与提醒）」
    fireEvent.click(screen.getByRole('button', { name: /自定义/ }));
    for (const regionName of ['还款进度与资金压力', '月度账单趋势', '账单构成']) {
      const shell = screen.getByRole('region', { name: regionName }).closest('.dm-edit-shell') as HTMLElement;
      fireEvent.click(within(shell).getByRole('button', { name: /设置/ }));
      expect(within(shell).getByText('仅统计信用卡账单（不含自定义账单与提醒）')).toBeTruthy();
    }
  });

  it('核心概览进度条按全账单口径（含自定义账单）展示，信用卡已结清但仍有未还生活账单时不误显 100%', async () => {
    const customDesktop = buildDeviceConfigFromPresetClient('overview', false);
    customDesktop.activePreset = 'custom';
    customDesktop.modules = customDesktop.modules.map((m) =>
      m.id === 'stats' ? { ...m, cardStyle: 'clean' as const, mProgress: true } : m,
    );
    savedBundle.desktop = customDesktop;

    const baseGet = apiMocks.get.getMockImplementation()!;
    apiMocks.get.mockImplementation(async (path: string) => {
      const data = await baseGet(path);
      if (path === '/api/dashboard/summary') {
        return {
          ...data,
          currentPeriod: {
            ...data.currentPeriod,
            unpaidCount: 1,
            unpaidTotal: 2800,
            totalsByCurrency: [{ currency: 'CNY', unpaidCount: 1, unpaidTotal: 2800, annualFeeTotal: 0 }],
          },
        };
      }
      if (path === '/api/dashboard/insights') {
        return {
          ...data,
          cycleProgress: {
            ...data.cycleProgress,
            billedTotalCny: 1200,
            paidTotalCny: 1200,
            unpaidTotalCny: 0,
            paidPct: 100,
            settledCount: 1,
            partialCount: 0,
            unpaidCount: 0,
          },
          overviewProgress: {
            billedTotalCny: 4000,
            paidTotalCny: 1200,
            paidPct: 30,
          },
        };
      }
      return data;
    });

    renderDashboardWithNavAnchors();
    await waitFor(() => {
      const statsText = screen.getByRole('region', { name: '核心概览' }).textContent ?? '';
      expect(statsText).toContain('¥2,800.00');
      expect(statsText).toContain('¥4,000.00');
      expect(statsText).toContain('30%');
      expect(statsText).not.toContain('100%');
    });
  });

  it('核心概览区分未取得账单与金额待填写，且待办完成按钮连续双击只提交一次', async () => {
    const baseGet = apiMocks.get.getMockImplementation()!;
    apiMocks.get.mockImplementation(async (path: string) => {
      const data = await baseGet(path);
      if (path === '/api/dashboard/work') {
        return {
          ...data,
          bills: [
            ...data.bills,
            {
              id: null,
              recordType: 'card',
              cardId: 3,
              bankName: '交通银行',
              cardLast4: '6677',
              cardTails: ['6677'],
              period: '2026-09',
              statementDate: '2026-08-10T00:00:00+08:00',
              dueDate: '2026-09-05T00:00:00+08:00',
              amount: null,
              minAmount: null,
              paidAmount: null,
              remainingAmount: null,
              currency: 'CNY',
              paidStatus: null,
              paidAt: null,
              source: 'missing',
              note: null,
              missing: true,
              daysOverdue: null,
              annualFeeAmount: null,
            },
            {
              id: null,
              recordType: 'custom',
              customOccurrenceId: 88,
              customReminderId: 88,
              customBusinessType: 'dynamic_bill',
              customName: '电费',
              cardId: null,
              bankName: null,
              cardLast4: null,
              cardTails: [],
              period: '2026-09',
              statementDate: null,
              dueDate: '2026-09-05T00:00:00+08:00',
              amount: null,
              minAmount: null,
              paidAmount: null,
              remainingAmount: null,
              currency: 'CNY',
              paidStatus: 'unpaid',
              paidAt: null,
              source: 'custom',
              note: null,
              missing: false,
              daysOverdue: null,
              annualFeeAmount: null,
            },
          ],
          reminders: [{ id: 501, name: '检查订阅续费', note: null, date: '2026-09-02', daysDiff: 0 }],
        };
      }
      if (path === '/api/dashboard/insights') {
        return {
          ...data,
          allOpenReminders: [{ id: 501, name: '检查订阅续费', note: null, date: '2026-09-02', daysDiff: 0 }],
        };
      }
      return data;
    });

    let resolveComplete!: () => void;
    apiMocks.post.mockImplementation((path: string) => {
      if (path === '/api/reminders/occurrences/501/complete') {
        return new Promise<Record<string, unknown>>((resolve) => {
          resolveComplete = () => resolve({ ok: true });
        });
      }
      return Promise.resolve({ ok: true });
    });

    renderDashboardWithNavAnchors();
    await waitFor(() => {
      const statsText = screen.getByRole('region', { name: '核心概览' }).textContent ?? '';
      expect(statsText).toContain('1 笔未取得账单');
      expect(statsText).toContain('1 笔金额待填写');
    });

    const completeBtn = within(screen.getByRole('region', { name: '待还与待办' })).getByRole('button', { name: /完\s*成/ });
    fireEvent.click(completeBtn);
    fireEvent.click(completeBtn);
    expect(apiMocks.post.mock.calls.filter((c) => c[0] === '/api/reminders/occurrences/501/complete')).toHaveLength(1);
    resolveComplete();
  });

  it('多卡尾气泡点击不穿透触发整行跳转，且柱状图刷新后切回折线图自动补拉最新趋势', async () => {
    const baseGet = apiMocks.get.getMockImplementation()!;
    apiMocks.get.mockImplementation(async (path: string) => {
      const data = await baseGet(path);
      if (path === '/api/dashboard/insights') {
        return {
          ...data,
          statementsExtended: [
            {
              key: '2026-09-10|2026-10-05|交通银行',
              date: '2026-09-10',
              dueDate: '2026-10-05',
              graceDays: 25,
              bank: '交通银行',
              cardIds: [1, 2, 3, 4],
              tails: ['0988', '2233', '6677', '8899'],
              unbilledAmount: 120,
              feeMonth: false,
              received: false,
              mailCount: 0,
            },
          ],
        };
      }
      return data;
    });

    renderDashboardWithNavAnchors();
    const stmtRegion = await screen.findByRole('region', { name: '下次出账与免息期' });
    const tailBtn = await within(stmtRegion).findByRole('button', { name: '查看全部 4 张卡尾号' });
    expect(tailBtn.closest('[role="button"]')).toBeNull();

    fireEvent.click(tailBtn);
    const tailChip = await screen.findByText('6677');
    fireEvent.click(tailChip);
    // 仍停留在首页，未因气泡合成事件冒泡离开 Dashboard
    expect(screen.getByRole('region', { name: '下次出账与免息期' })).toBeTruthy();

    // 切到柱状图后点击首页刷新，再切回折线图时应自动重拉折线趋势接口
    const trendRegion = screen.getByRole('region', { name: '月度账单趋势' });
    const initialLineCalls = apiMocks.get.mock.calls.filter((c) => String(c[0]).startsWith('/api/bills/trend')).length;
    fireEvent.click(within(trendRegion).getByRole('radio', { name: '柱状' }));
    fireEvent.click(screen.getByRole('button', { name: /刷\s*新/ }));
    await waitFor(() =>
      expect(apiMocks.get.mock.calls.filter((c) => c[0] === '/api/dashboard/insights').length).toBeGreaterThanOrEqual(2),
    );
    expect(apiMocks.get.mock.calls.filter((c) => String(c[0]).startsWith('/api/bills/trend')).length).toBe(initialLineCalls);

    fireEvent.click(within(trendRegion).getByRole('radio', { name: '折线' }));
    await waitFor(() =>
      expect(apiMocks.get.mock.calls.filter((c) => String(c[0]).startsWith('/api/bills/trend')).length).toBe(initialLineCalls + 1),
    );
  });
});

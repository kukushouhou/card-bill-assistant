import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { App, Button, Space } from 'antd';
import {
  ExclamationCircleFilled,
  ReloadOutlined,
  SettingOutlined,
  SyncOutlined,
} from '../skins/icons';
import { api, ApiError } from '../api/client';
import type {
  AnnualFeeNotice,
  BillsTrend,
  DashboardConfigBundle,
  DashboardDeviceConfig,
  DashboardInsights,
  DashboardLayoutMode,
  DashboardModuleConfig,
  DashboardModuleId,
  DashboardPresetId,
  DashboardSchedule,
  DashboardSummary,
  DashboardTourTipKey,
  DashboardTrendModule,
  DashboardWork,
  PreAnnualFeeItem,
  TrendItem,
} from '../api/types';
import { useDataChanged } from '../lib/dataChanged';
import {
  buildDeviceConfigFromPresetClient,
  createDefaultDashboardBundleClient,
  DASHBOARD_MODULE_META,
  DASHBOARD_PRESETS,
} from '../lib/dashboardConfig';
import { Page } from '../components/Layout';
import BusinessFlow from '../components/BusinessFlow';
import MarkPaidModal, { type MarkPaidTarget } from '../components/MarkPaidModal';
import {
  DashboardModuleOptionsDrawer,
  DashboardModuleView,
  toShanghaiYmd,
  type ModuleRenderContext,
} from '../components/DashboardModules';
import { DashboardTour } from '../components/DashboardTour';
import { paymentTarget, useBillNavigation } from '../lib/billNavigation';
import { displayPeriod } from '../lib/displayDate';
import { useResponsive } from '../responsive';
import { MobilePullToRefresh, useCoalescedRefresh, useMobileFlowNavigation } from '../components/MobilePrimitives';
import { formatMoney } from '../lib/money';
import { useHistoryGate } from '../historyGate';
import { SkinAssetsContext } from '../skins/SkinAssets';
import './dashboard.css';

function errMsg(e: unknown): string {
  return e instanceof ApiError || e instanceof Error ? e.message : '加载失败';
}

const LAYOUT_OPTIONS: Array<{ value: DashboardLayoutMode; label: string }> = [
  { value: 'masonry2', label: '双列瀑布' },
  { value: 'masonry3', label: '三列瀑布' },
  { value: 'asymmetric', label: '主次分栏' },
  { value: 'equal', label: '同行等高' },
  { value: 'single', label: '单列通栏' },
];

function PresetThumbSvg({ presetId, isMobile }: { presetId: DashboardPresetId; isMobile: boolean }) {
  if (isMobile) {
    if (presetId === 'minimal') {
      return (
        <svg width="36" height="26" viewBox="0 0 36 26" className="dm-preset-svg" aria-hidden="true">
          <rect x="4" y="2" width="28" height="7" rx="1.8" className="is-accent" />
          <rect x="4" y="11" width="28" height="7" rx="1.8" className="is-fill" />
          <rect x="4" y="20" width="28" height="4" rx="1.5" className="is-muted" />
        </svg>
      );
    }
    if (presetId === 'pay') {
      return (
        <svg width="36" height="26" viewBox="0 0 36 26" className="dm-preset-svg" aria-hidden="true">
          <rect x="4" y="2" width="28" height="6" rx="1.6" className="is-accent" />
          <rect x="4" y="10" width="28" height="8" rx="1.6" className="is-fill" />
          <rect x="4" y="20" width="13" height="4" rx="1.4" className="is-muted" />
          <rect x="19" y="20" width="13" height="4" rx="1.4" className="is-muted" />
        </svg>
      );
    }
    if (presetId === 'check') {
      return (
        <svg width="36" height="26" viewBox="0 0 36 26" className="dm-preset-svg" aria-hidden="true">
          <rect x="4" y="2" width="28" height="5" rx="1.5" className="is-muted" />
          <rect x="4" y="9" width="13" height="7" rx="1.6" className="is-accent" />
          <rect x="19" y="9" width="13" height="7" rx="1.6" className="is-fill" />
          <rect x="4" y="18" width="28" height="6" rx="1.6" className="is-fill" />
        </svg>
      );
    }
    return (
      <svg width="36" height="26" viewBox="0 0 36 26" className="dm-preset-svg" aria-hidden="true">
        <rect x="4" y="2" width="28" height="6" rx="1.6" className="is-accent" />
        <rect x="4" y="10" width="28" height="5" rx="1.5" className="is-fill" />
        <rect x="4" y="17" width="13" height="7" rx="1.5" className="is-muted" />
        <rect x="19" y="17" width="13" height="7" rx="1.5" className="is-muted" />
      </svg>
    );
  }

  if (presetId === 'pay') {
    return (
      <svg width="44" height="28" viewBox="0 0 44 28" className="dm-preset-svg" aria-hidden="true">
        <rect x="2" y="2" width="40" height="6" rx="1.6" className="is-accent" />
        <rect x="2" y="10" width="25" height="16" rx="1.8" className="is-fill" />
        <rect x="29" y="10" width="13" height="7" rx="1.6" className="is-muted" />
        <rect x="29" y="19" width="13" height="7" rx="1.6" className="is-muted" />
      </svg>
    );
  }
  if (presetId === 'check') {
    return (
      <svg width="44" height="28" viewBox="0 0 44 28" className="dm-preset-svg" aria-hidden="true">
        <rect x="2" y="2" width="19" height="8" rx="1.6" className="is-muted" />
        <rect x="23" y="2" width="19" height="12" rx="1.6" className="is-accent" />
        <rect x="2" y="12" width="19" height="14" rx="1.6" className="is-fill" />
        <rect x="23" y="16" width="19" height="10" rx="1.6" className="is-muted" />
      </svg>
    );
  }
  if (presetId === 'minimal') {
    return (
      <svg width="44" height="28" viewBox="0 0 44 28" className="dm-preset-svg" aria-hidden="true">
        <rect x="6" y="2" width="32" height="7" rx="1.6" className="is-accent" />
        <rect x="6" y="11" width="32" height="9" rx="1.6" className="is-fill" />
        <rect x="6" y="22" width="32" height="4" rx="1.4" className="is-muted" />
      </svg>
    );
  }
  if (presetId === 'custom') {
    return (
      <svg width="44" height="28" viewBox="0 0 44 28" className="dm-preset-svg" aria-hidden="true">
        <rect x="2" y="2" width="19" height="11" rx="1.6" className="is-accent" />
        <rect x="23" y="2" width="19" height="7" rx="1.6" className="is-fill" />
        <rect x="23" y="11" width="19" height="15" rx="1.6" className="is-muted" />
        <rect x="2" y="15" width="19" height="11" rx="1.6" className="is-fill" />
      </svg>
    );
  }
  return (
    <svg width="44" height="28" viewBox="0 0 44 28" className="dm-preset-svg" aria-hidden="true">
      <rect x="2" y="2" width="19" height="9" rx="1.6" className="is-accent" />
      <rect x="23" y="2" width="19" height="7" rx="1.6" className="is-fill" />
      <rect x="2" y="13" width="19" height="13" rx="1.6" className="is-fill" />
      <rect x="23" y="11" width="19" height="8" rx="1.6" className="is-muted" />
      <rect x="23" y="21" width="19" height="5" rx="1.4" className="is-muted" />
    </svg>
  );
}

function LayoutMiniSvg({ mode }: { mode: DashboardLayoutMode }) {
  switch (mode) {
    case 'masonry2':
      return (
        <svg width="13" height="12" viewBox="0 0 13 12" className="dm-layout-ico" aria-hidden="true">
          <rect x="1" y="1" width="5" height="5" rx="1" />
          <rect x="7" y="1" width="5" height="3.5" rx="1" />
          <rect x="1" y="7" width="5" height="4" rx="1" />
          <rect x="7" y="5.5" width="5" height="5.5" rx="1" />
        </svg>
      );
    case 'masonry3':
      return (
        <svg width="13" height="12" viewBox="0 0 13 12" className="dm-layout-ico" aria-hidden="true">
          <rect x="0.5" y="1" width="3.3" height="5" rx="0.8" />
          <rect x="4.8" y="1" width="3.3" height="3.5" rx="0.8" />
          <rect x="9.1" y="1" width="3.3" height="6" rx="0.8" />
          <rect x="0.5" y="7" width="3.3" height="4" rx="0.8" />
          <rect x="4.8" y="5.5" width="3.3" height="5.5" rx="0.8" />
          <rect x="9.1" y="8" width="3.3" height="3" rx="0.8" />
        </svg>
      );
    case 'asymmetric':
      return (
        <svg width="13" height="12" viewBox="0 0 13 12" className="dm-layout-ico" aria-hidden="true">
          <rect x="1" y="1" width="6.8" height="10" rx="1" />
          <rect x="8.8" y="1" width="3.2" height="4.5" rx="0.9" />
          <rect x="8.8" y="6.5" width="3.2" height="4.5" rx="0.9" />
        </svg>
      );
    case 'equal':
      return (
        <svg width="13" height="12" viewBox="0 0 13 12" className="dm-layout-ico" aria-hidden="true">
          <rect x="1" y="1" width="5" height="4.5" rx="1" />
          <rect x="7" y="1" width="5" height="4.5" rx="1" />
          <rect x="1" y="6.5" width="5" height="4.5" rx="1" />
          <rect x="7" y="6.5" width="5" height="4.5" rx="1" />
        </svg>
      );
    case 'single':
      return (
        <svg width="13" height="12" viewBox="0 0 13 12" className="dm-layout-ico" aria-hidden="true">
          <rect x="1" y="1" width="11" height="3" rx="0.9" />
          <rect x="1" y="5" width="11" height="3" rx="0.9" />
          <rect x="1" y="9" width="11" height="2" rx="0.9" />
        </svg>
      );
  }
}

function normalizeDeviceInfiniteLimit(cfg: DashboardDeviceConfig, isMobile: boolean): DashboardDeviceConfig {
  const visible = cfg.modules.filter((m) => m.visible);
  const lastVis = visible[visible.length - 1];
  return {
    ...cfg,
    modules: cfg.modules.map((m) => {
      if (m.id !== 'unpaid' || m.limitMode !== 'infinite') return m;
      const isLast = lastVis?.id === 'unpaid';
      const isFullWidth =
        isMobile ||
        cfg.layoutMode === 'single' ||
        (cfg.layoutMode === 'asymmetric' ? m.slot === 'full' : m.span === 'full');
      if (isLast && isFullWidth) return m;
      return { ...m, limitMode: isMobile ? '12' : '7' };
    }),
  };
}

function AnnualFeeNoticeBanner({
  notice,
  acknowledging,
  onView,
  onAcknowledge,
}: {
  notice: AnnualFeeNotice;
  acknowledging: boolean;
  onView: () => void;
  onAcknowledge: () => void;
}) {
  return (
    <section className="dm-card dm-notice-banner annual-fee-notice" role="status" aria-label="已产生年费">
      <div className="dm-notice-left">
        <span className="dm-notice-icon annual-fee-notice-icon" aria-hidden="true">
          <ExclamationCircleFilled />
        </span>
        <div className="dm-notice-body">
          <div className="dm-notice-title-row">
            <strong>已产生年费 · {notice.bankName}</strong>
            <span>{notice.cardTail ? `尾号 ${notice.cardTail}` : '卡尾未提供'}</span>
            <strong className="annual-fee-notice-amount dm-tabular">{formatMoney(notice.amount, notice.currency)}</strong>
          </div>
          <div className="dm-muted-xs">{displayPeriod(notice.period)}账单已入账年费</div>
        </div>
      </div>
      <Space size={8} className="dm-notice-actions">
        <Button size="small" onClick={onView}>
          查看明细
        </Button>
        <Button size="small" type="primary" loading={acknowledging} onClick={onAcknowledge}>
          确认这笔年费
        </Button>
      </Space>
    </section>
  );
}

function PreAnnualFeeBanner({
  items,
  busyCardId,
  onOpenCard,
  onHandleSingle,
  onOpenModal,
}: {
  items: PreAnnualFeeItem[];
  busyCardId: number | null;
  onOpenCard: (cardId: number) => void;
  onHandleSingle: (item: PreAnnualFeeItem) => void;
  onOpenModal: () => void;
}) {
  const unhandled = items.filter((item) => !item.handled);
  if (unhandled.length === 0) return null;
  const first = unhandled[0]!;
  const urgent = first.daysUntilFee <= 3;
  const whenText =
    first.daysUntilFee < 0
      ? '已过年费日'
      : first.daysUntilFee === 0
        ? '今天'
        : first.daysUntilFee === 1
          ? '明天'
          : `${first.daysUntilFee} 天后`;

  return (
    <section className="dm-card dm-notice-banner" role="status" aria-label="年费日提醒">
      <div className="dm-notice-left">
        <span className={`dm-notice-icon ${urgent ? 'is-urgent' : 'is-calm'}`} aria-hidden="true">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="4" width="18" height="17" rx="3" />
            <line x1="8" y1="2.5" x2="8" y2="6" />
            <line x1="16" y1="2.5" x2="16" y2="6" />
            <line x1="3" y1="9.5" x2="21" y2="9.5" />
            <line x1="12" y1="13" x2="12" y2="15.8" />
            <circle cx="12" cy="18.2" r="0.85" fill="currentColor" stroke="none" />
          </svg>
        </span>
        <div className="dm-notice-body">
          <div className="dm-notice-title-row">
            <strong className={urgent ? 'dm-danger-txt dm-tabular' : 'dm-primary-txt dm-tabular'}>
              {whenText}（{first.feeDate.slice(5)}）
            </strong>
            <strong>
              {first.bankName} {first.tail}
            </strong>
          </div>
          <div className="dm-muted-xs">
            年费日提醒 · 预计 {first.feeStatement.slice(5)} 随账单出账
            {unhandled.length > 1 ? `（另有 ${unhandled.length - 1} 张卡待核对）` : ''}
          </div>
        </div>
      </div>
      <div className="dm-notice-actions">
        {unhandled.length === 1 ? (
          <Space size={8}>
            <Button size="small" onClick={() => onOpenCard(first.cardId)}>
              查看卡片
            </Button>
            <Button
              size="small"
              loading={busyCardId === first.cardId}
              onClick={() => onHandleSingle(first)}
            >
              已处理
            </Button>
          </Space>
        ) : (
          <button type="button" className="dm-text-link" onClick={onOpenModal}>
            逐张处理 ({unhandled.length} 张) ›
          </button>
        )}
      </div>
    </section>
  );
}

interface PendingConfigPatch {
  desktop?: DashboardDeviceConfig;
  mobile?: DashboardDeviceConfig;
  seenTips?: DashboardTourTipKey[];
}

export default function Dashboard() {
  const navigate = useNavigate();
  const navigateFromFlow = useMobileFlowNavigation();
  const location = useLocation();
  const openBill = useBillNavigation(() => reloadPaid());
  const { message } = App.useApp();
  const { isMobile } = useResponsive();
  const { blocked, blockedReason, mayRunRestrictedAction } = useHistoryGate();
  const appearance = useContext(SkinAssetsContext);
  const skinPalette = appearance?.skin.manifest.variants[appearance.variant]?.tokens.chartColors;

  const [bundle, setBundle] = useState<DashboardConfigBundle>(() => createDefaultDashboardBundleClient());
  const bundleRef = useRef<DashboardConfigBundle>(bundle);
  bundleRef.current = bundle;
  const configEditSeqRef = useRef(0);
  const [configLoaded, setConfigLoaded] = useState(false);
  const configLoadedRef = useRef(false);
  const [customizing, setCustomizing] = useState<boolean>(
    () => Boolean((location.state as { openCustomize?: boolean } | null)?.openCustomize),
  );
  useEffect(() => {
    if ((location.state as { openCustomize?: boolean } | null)?.openCustomize) {
      navigate('.', { replace: true, state: null });
    }
  }, [location.state, navigate]);

  const [openDrawers, setOpenDrawers] = useState<Record<string, boolean>>({ stats: true });
  const [savingConfig, setSavingConfig] = useState(false);

  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [work, setWork] = useState<DashboardWork | null>(null);
  const [schedule, setSchedule] = useState<DashboardSchedule | null>(null);
  const [insights, setInsights] = useState<DashboardInsights | null>(null);
  const [trendData, setTrendData] = useState<DashboardInsights['trends'] | null>(null);
  const [lineTrendState, setLineTrendState] = useState<{ currency: string; months: number; items: TrendItem[] }>({
    currency: 'CNY',
    months: 6,
    items: [],
  });
  const lineTrendReqIdRef = useRef(0);

  const [statsLoading, setStatsLoading] = useState(false);
  const [workLoading, setWorkLoading] = useState(false);
  const [scheduleLoading, setScheduleLoading] = useState(false);
  const [insightsLoading, setInsightsLoading] = useState(false);
  const [lineTrendLoading, setLineTrendLoading] = useState(false);

  const [statsError, setStatsError] = useState<string | null>(null);
  const [workError, setWorkError] = useState<string | null>(null);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [insightsError, setInsightsError] = useState<string | null>(null);
  const [lineTrendError, setLineTrendError] = useState<string | null>(null);

  const [markTarget, setMarkTarget] = useState<MarkPaidTarget | null>(null);
  const [annualFeeAcknowledging, setAnnualFeeAcknowledging] = useState(false);
  const [preFeeModalOpen, setPreFeeModalOpen] = useState(false);
  const [busyFeeCardId, setBusyFeeCardId] = useState<number | null>(null);
  const busyFeeRef = useRef(false);
  const [dragModuleId, setDragModuleId] = useState<DashboardModuleId | null>(null);

  // 容器宽度带滞回防抖，消除临界滚动条抖动
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [widthBand, setWidthBand] = useState<'narrow' | 'medium' | 'wide'>('wide');

  const confirmingFee = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const pendingPatchRef = useRef<PendingConfigPatch>({});
  const inFlightSavesRef = useRef(0);
  const deviceSaveChainRef = useRef<Promise<void>>(Promise.resolve());
  const dragAllowedModRef = useRef<DashboardModuleId | null>(null);

  const flushSavePatch = useCallback(
    async (patch: PendingConfigPatch, silent = false) => {
      if (!patch.desktop && !patch.mobile && !patch.seenTips) return;
      inFlightSavesRef.current += 1;
      setSavingConfig(true);
      const next = deviceSaveChainRef.current.then(async () => {
        try {
          await api.put('/api/settings/dashboard-config', patch);
        } catch (error) {
          if (!silent) {
            message.error(`首页设置保存失败：${errMsg(error)}`);
          }
        } finally {
          inFlightSavesRef.current = Math.max(0, inFlightSavesRef.current - 1);
          setSavingConfig(inFlightSavesRef.current > 0);
        }
      });
      deviceSaveChainRef.current = next.catch(() => undefined);
      await next;
    },
    [message],
  );

  const scheduleDeviceSave = useCallback(
    (key: 'desktop' | 'mobile', nextDev: DashboardDeviceConfig) => {
      pendingPatchRef.current = { ...pendingPatchRef.current, [key]: nextDev };
      if (saveTimerRef.current != null) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        const patch = pendingPatchRef.current;
        pendingPatchRef.current = {};
        void flushSavePatch(patch);
      }, 240);
    },
    [flushSavePatch],
  );

  useEffect(() => {
    return () => {
      if (saveTimerRef.current != null) {
        window.clearTimeout(saveTimerRef.current);
        const patch = pendingPatchRef.current;
        pendingPatchRef.current = {};
        void flushSavePatch(patch, true);
      }
    };
  }, [flushSavePatch]);

  const seenSaveChainRef = useRef<Promise<void>>(Promise.resolve());
  const pendingSeenSetRef = useRef<Set<DashboardTourTipKey>>(new Set());
  const seenTipsRef = useRef<DashboardTourTipKey[]>([]);

  const loadConfig = useCallback(async () => {
    const seqAtStart = configEditSeqRef.current;
    try {
      const res = await api.get<Partial<DashboardConfigBundle>>('/api/settings/dashboard-config');
      if (res && res.desktop && res.mobile) {
        const loadedTips = Array.isArray(res.seenTips) ? res.seenTips : [];
        for (const k of loadedTips) pendingSeenSetRef.current.add(k);
        const mergedSeen = Array.from(pendingSeenSetRef.current);
        seenTipsRef.current = mergedSeen;
        const canApplyDevices =
          !configLoadedRef.current ||
          (configEditSeqRef.current === seqAtStart && saveTimerRef.current == null && inFlightSavesRef.current === 0);
        setBundle((prev) => {
          const next = canApplyDevices
            ? {
                desktop: normalizeDeviceInfiniteLimit(res.desktop!, false),
                mobile: normalizeDeviceInfiniteLimit(res.mobile!, true),
                seenTips: mergedSeen,
              }
            : { ...prev, seenTips: mergedSeen };
          bundleRef.current = next;
          return next;
        });
      }
      configLoadedRef.current = true;
      setConfigLoaded(true);
    } catch {
      /* 配置请求瞬时失败时不置 configLoaded，避免对老用户误弹新手引导或用空模板覆盖存档 */
    }
  }, []);

  const refreshConfig = useCoalescedRefresh(loadConfig);

  const mutateDeviceConfig = useCallback(
    (updater: (prev: DashboardDeviceConfig) => DashboardDeviceConfig, markCustom = true) => {
      if (!configLoadedRef.current) {
        message.warning('首页配置尚未就绪，正在重新加载');
        void refreshConfig().catch(() => undefined);
        return;
      }
      configEditSeqRef.current += 1;
      const key = isMobile ? 'mobile' : 'desktop';
      const updated = updater(bundleRef.current[key]);
      const normalized = normalizeDeviceInfiniteLimit(
        markCustom ? { ...updated, activePreset: 'custom' } : updated,
        isMobile,
      );
      const nextBundle = { ...bundleRef.current, [key]: normalized };
      bundleRef.current = nextBundle;
      setBundle(nextBundle);
      scheduleDeviceSave(key, normalized);
    },
    [isMobile, message, refreshConfig, scheduleDeviceSave],
  );

  const handleSelectPreset = useCallback(
    (presetId: Exclude<DashboardPresetId, 'custom'>) => {
      const nextDev = buildDeviceConfigFromPresetClient(presetId, isMobile);
      mutateDeviceConfig(() => nextDev, false);
    },
    [isMobile, mutateDeviceConfig],
  );

  const handleMarkTourSeen = useCallback(
    (keys: DashboardTourTipKey[]) => {
      if (keys.length === 0) return;
      const set = new Set<DashboardTourTipKey>(seenTipsRef.current);
      let changed = false;
      for (const k of keys) {
        if (!set.has(k)) {
          set.add(k);
          changed = true;
        }
        pendingSeenSetRef.current.add(k);
      }
      if (!changed) return;
      const merged = Array.from(set);
      seenTipsRef.current = merged;
      seenSaveChainRef.current = seenSaveChainRef.current.then(async () => {
        const snapshot = Array.from(pendingSeenSetRef.current);
        if (snapshot.length === 0) return;
        await flushSavePatch({ seenTips: snapshot }, true);
      });
      setBundle((prev) => ({ ...prev, seenTips: merged }));
    },
    [flushSavePatch],
  );

  const loadStats = useCallback(async () => {
    setStatsLoading(true);
    setStatsError(null);
    try {
      setSummary(await api.get<DashboardSummary>('/api/dashboard/summary'));
    } catch (error) {
      setStatsError(errMsg(error));
      throw error;
    } finally {
      setStatsLoading(false);
    }
  }, []);

  const loadWork = useCallback(async () => {
    setWorkLoading(true);
    setWorkError(null);
    try {
      setWork(await api.get<DashboardWork>('/api/dashboard/work'));
    } catch (error) {
      setWorkError(errMsg(error));
      throw error;
    } finally {
      setWorkLoading(false);
    }
  }, []);

  const loadSchedule = useCallback(async () => {
    setScheduleLoading(true);
    setScheduleError(null);
    try {
      setSchedule(await api.get<DashboardSchedule>('/api/dashboard/schedule'));
    } catch (error) {
      setScheduleError(errMsg(error));
      throw error;
    } finally {
      setScheduleLoading(false);
    }
  }, []);

  const fetchInsights = useCallback(async (syncTrend: boolean) => {
    setInsightsLoading(true);
    setInsightsError(null);
    try {
      const next = await api.get<DashboardInsights>('/api/dashboard/insights');
      setInsights(next);
      if (syncTrend) setTrendData(next.trends);
    } catch (error) {
      setInsightsError(errMsg(error));
      throw error;
    } finally {
      setInsightsLoading(false);
    }
  }, []);

  const loadInsights = useCallback(() => fetchInsights(true), [fetchInsights]);
  const loadInsightsKeepTrend = useCallback(() => fetchInsights(false), [fetchInsights]);

  const deviceConfig = isMobile ? bundle.mobile : bundle.desktop;
  const modules = deviceConfig.modules;
  const trendMod = modules.find((m): m is DashboardTrendModule => m.id === 'trend');
  const trendMonthsParam = trendMod?.months === 11 ? 12 : (trendMod?.months ?? 6);
  const trendCurrencyParam = trendMod?.currency ?? 'CNY';
  const isLineTrendActive = Boolean(trendMod?.visible && trendMod.chartStyle === 'line');
  const lineTrendStaleRef = useRef(false);

  const loadLineTrend = useCallback(async () => {
    lineTrendStaleRef.current = false;
    const reqId = ++lineTrendReqIdRef.current;
    setLineTrendLoading(true);
    setLineTrendError(null);
    try {
      const data = await api.get<BillsTrend | TrendItem[]>(
        `/api/bills/trend?months=${trendMonthsParam}&currency=${encodeURIComponent(trendCurrencyParam)}`,
      );
      if (reqId !== lineTrendReqIdRef.current) return;
      const items = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : [];
      const resolvedCurrency =
        !Array.isArray(data) && typeof data?.currency === 'string' && data.currency
          ? data.currency
          : trendCurrencyParam;
      setLineTrendState({ currency: resolvedCurrency, months: trendMonthsParam, items });
    } catch (error) {
      if (reqId === lineTrendReqIdRef.current) setLineTrendError(errMsg(error));
      throw error;
    } finally {
      if (reqId === lineTrendReqIdRef.current) setLineTrendLoading(false);
    }
  }, [trendCurrencyParam, trendMonthsParam]);

  const refreshStats = useCoalescedRefresh(loadStats);
  const refreshWork = useCoalescedRefresh(loadWork);
  const refreshSchedule = useCoalescedRefresh(loadSchedule);
  const refreshInsights = useCoalescedRefresh(loadInsights);
  const refreshInsightsKeepTrend = useCoalescedRefresh(loadInsightsKeepTrend);

  useEffect(() => {
    void refreshConfig().catch(() => undefined);
    void refreshStats().catch(() => undefined);
    void refreshWork().catch(() => undefined);
    void refreshSchedule().catch(() => undefined);
    void refreshInsights().catch(() => undefined);
  }, [refreshConfig, refreshStats, refreshWork, refreshSchedule, refreshInsights]);

  useEffect(() => {
    void loadLineTrend().catch(() => undefined);
  }, [loadLineTrend]);

  useEffect(() => {
    if (isLineTrendActive && lineTrendStaleRef.current) {
      void loadLineTrend().catch(() => undefined);
    }
  }, [isLineTrendActive, loadLineTrend]);

  // 标记已还刷新统计、待办、日程和当期洞察，走势数据快照不重拉（遵循 AGENTS.md）
  const reloadPaid = useCallback(() => {
    void Promise.allSettled([
      refreshStats({ freshAfterInFlight: true }),
      refreshWork({ freshAfterInFlight: true }),
      refreshSchedule({ freshAfterInFlight: true }),
      refreshInsightsKeepTrend({ freshAfterInFlight: true }),
    ]).then((results) => {
      if (results.slice(0, 3).some((r) => r.status === 'rejected')) {
        message.warning('还款已保存，部分数据刷新失败，请在对应模块重试');
      }
    });
  }, [message, refreshInsightsKeepTrend, refreshSchedule, refreshStats, refreshWork]);

  useDataChanged(() => {
    if (inFlightSavesRef.current === 0 && saveTimerRef.current == null) {
      void refreshConfig({ freshAfterInFlight: true });
    }
    void Promise.allSettled([
      refreshStats({ freshAfterInFlight: true }),
      refreshWork({ freshAfterInFlight: true }),
      refreshSchedule({ freshAfterInFlight: true }),
      refreshInsights({ freshAfterInFlight: true }),
      loadLineTrend(),
    ]);
  });

  // 监测画布宽度（带 32px 滞回区间防滚动条震荡）
  useLayoutEffect(() => {
    const root = containerRef.current;
    if (!root || typeof ResizeObserver === 'undefined') return;

    const measure = () => {
      const w = root.clientWidth;
      if (w > 0) {
        setWidthBand((prev) => {
          if (prev === 'narrow') {
            if (w >= 996) return 'wide';
            if (w >= 676) return 'medium';
            return 'narrow';
          }
          if (prev === 'medium') {
            if (w < 644) return 'narrow';
            if (w >= 996) return 'wide';
            return 'medium';
          }
          if (w < 644) return 'narrow';
          if (w < 964) return 'medium';
          return 'wide';
        });
      }
    };

    measure();
    const ro = new ResizeObserver(() => measure());
    ro.observe(root);
    return () => ro.disconnect();
  }, [isMobile]);

  const acknowledgeAnnualFeeNotice = async (notice: AnnualFeeNotice) => {
    if (!mayRunRestrictedAction()) {
      message.warning(blockedReason);
      return;
    }
    if (confirmingFee.current) return;
    confirmingFee.current = true;
    setAnnualFeeAcknowledging(true);
    try {
      await api.post('/api/dashboard/annual-fee-notice/acknowledge', {
        billId: notice.billId,
        chargeKey: notice.chargeKey,
      });
      await refreshStats({ freshAfterInFlight: true }).catch(() => undefined);
    } catch (error) {
      message.error(`年费提醒处理失败：${errMsg(error)}`);
    } finally {
      confirmingFee.current = false;
      setAnnualFeeAcknowledging(false);
    }
  };

  const togglePreAnnualFeeHandled = async (item: PreAnnualFeeItem, nextHandled: boolean) => {
    if (busyFeeRef.current) return;
    if (!mayRunRestrictedAction()) {
      message.warning(blockedReason);
      return;
    }
    busyFeeRef.current = true;
    setBusyFeeCardId(item.cardId);
    try {
      await api.post('/api/dashboard/pre-annual-fee/handle', {
        cardId: item.cardId,
        feePeriod: item.feePeriod,
        handled: nextHandled,
      });
      await refreshInsights({ freshAfterInFlight: true }).catch(() => undefined);
      if (nextHandled && !preFeeModalOpen) {
        const toastKey = `prefee-${item.cardId}-${item.feePeriod}`;
        message.success({
          key: toastKey,
          content: (
            <span>
              已标记 {item.bankName}（{item.tail}）年费已核对{' '}
              <button
                type="button"
                className="dm-toast-undo"
                onClick={() => {
                  if (busyFeeRef.current) return;
                  message.destroy(toastKey);
                  void togglePreAnnualFeeHandled(item, false);
                }}
              >
                撤销
              </button>
            </span>
          ),
        });
      } else {
        message.success(nextHandled ? `已标记 ${item.bankName}（${item.tail}）年费已核对` : '已恢复待核对状态');
      }
    } catch (error) {
      message.error(errMsg(error));
    } finally {
      busyFeeRef.current = false;
      setBusyFeeCardId(null);
    }
  };

  const completingReminderRef = useRef(false);
  const completeReminder = async (occurrenceId: number) => {
    if (completingReminderRef.current) return;
    if (!mayRunRestrictedAction()) {
      message.warning(blockedReason);
      return;
    }
    completingReminderRef.current = true;
    try {
      await api.post(`/api/reminders/occurrences/${occurrenceId}/complete`);
      const settled = await Promise.allSettled([
        refreshWork({ freshAfterInFlight: true }),
        refreshSchedule({ freshAfterInFlight: true }),
        refreshInsights({ freshAfterInFlight: true }),
      ]);
      if (settled.some((r) => r.status === 'rejected')) {
        message.warning('已完成，部分面板刷新失败，可点击重试');
      } else {
        message.success('已完成');
      }
    } catch (error) {
      message.error(errMsg(error));
    } finally {
      completingReminderRef.current = false;
    }
  };

  const refreshAll = async () => {
    const configTask =
      inFlightSavesRef.current === 0 && saveTimerRef.current == null
        ? refreshConfig({ freshAfterInFlight: true })
        : Promise.resolve();
    const shouldRefreshLine = Boolean(trendMod?.visible && trendMod.chartStyle === 'line');
    if (!shouldRefreshLine) {
      lineTrendStaleRef.current = true;
      setLineTrendError(null);
    }
    const results = await Promise.allSettled([
      configTask,
      refreshStats({ freshAfterInFlight: true }),
      refreshWork({ freshAfterInFlight: true }),
      refreshSchedule({ freshAfterInFlight: true }),
      refreshInsights({ freshAfterInFlight: true }),
      ...(shouldRefreshLine ? [loadLineTrend()] : []),
    ]);
    const dataResults = results.slice(1);
    if (dataResults.some((r) => r.status === 'rejected')) {
      message.warning('部分数据刷新失败，请在对应模块重试');
      if (dataResults.every((r) => r.status === 'rejected')) {
        throw new Error('数据刷新失败');
      }
    }
  };

  const visibleModules = modules.filter((m) => m.visible);
  const hiddenModules = modules.filter((m) => !m.visible);

  // 根据视口实际宽度自适应有效列数与布局方式
  let effectiveLayout: DashboardLayoutMode = deviceConfig.layoutMode;
  if (isMobile || widthBand === 'narrow') {
    effectiveLayout = 'single';
  } else if (effectiveLayout === 'masonry3' && widthBand !== 'wide') {
    effectiveLayout = 'masonry2';
  }

  const patchModule = useCallback(
    (id: DashboardModuleId, patch: Record<string, unknown>) => {
      mutateDeviceConfig((prev) => ({
        ...prev,
        modules: prev.modules.map((m) => (m.id === id ? ({ ...m, ...patch } as DashboardModuleConfig) : m)),
      }));
    },
    [mutateDeviceConfig],
  );

  // 主次分栏下：通栏模块可在全列表内跨主次分栏段上移/下移至顶或底；主栏/次栏模块在各自栏内互换
  const getPeerModules = useCallback(
    (mod: DashboardModuleConfig, list: DashboardModuleConfig[]) => {
      const vis = list.filter((m) => m.visible);
      if (effectiveLayout === 'asymmetric' && mod.slot !== 'full') {
        const normSlot = mod.slot === 'main' ? 'main' : 'side';
        return vis.filter((m) => m.slot !== 'full' && (m.slot === 'main' ? 'main' : 'side') === normSlot);
      }
      return vis;
    },
    [effectiveLayout],
  );

  const moveModule = (id: DashboardModuleId, delta: -1 | 1) => {
    mutateDeviceConfig((prev) => {
      const arr = [...prev.modules];
      const current = arr.find((m) => m.id === id);
      if (!current) return prev;

      if (effectiveLayout === 'asymmetric' && current.slot === 'full') {
        const vis = arr.filter((m) => m.visible);
        const visIdx = vis.findIndex((m) => m.id === id);
        if (visIdx < 0) return prev;
        if (delta === 1) {
          if (visIdx >= vis.length - 1) return prev;
          let end = visIdx + 1;
          if (vis[end]!.slot !== 'full') {
            while (end + 1 < vis.length && vis[end + 1]!.slot !== 'full') end += 1;
          }
          const anchorId = vis[end]!.id;
          const fromIdx = arr.findIndex((m) => m.id === id);
          const [moved] = arr.splice(fromIdx, 1);
          const anchorIdx = arr.findIndex((m) => m.id === anchorId);
          arr.splice(anchorIdx + 1, 0, moved!);
          return { ...prev, modules: arr };
        }
        if (visIdx <= 0) return prev;
        let start = visIdx - 1;
        if (vis[start]!.slot !== 'full') {
          while (start - 1 >= 0 && vis[start - 1]!.slot !== 'full') start -= 1;
        }
        const anchorId = vis[start]!.id;
        const fromIdx = arr.findIndex((m) => m.id === id);
        const [moved] = arr.splice(fromIdx, 1);
        const anchorIdx = arr.findIndex((m) => m.id === anchorId);
        arr.splice(anchorIdx, 0, moved!);
        return { ...prev, modules: arr };
      }

      const peers = getPeerModules(current, arr);
      const peerIdx = peers.findIndex((m) => m.id === id);
      const targetPeer = peers[peerIdx + delta];
      if (peerIdx < 0 || !targetPeer) return prev;
      const idxA = arr.findIndex((m) => m.id === id);
      const idxB = arr.findIndex((m) => m.id === targetPeer.id);
      if (idxA < 0 || idxB < 0) return prev;
      [arr[idxA], arr[idxB]] = [arr[idxB]!, arr[idxA]!];
      return { ...prev, modules: arr };
    });
  };

  const reorderDropModule = (fromId: DashboardModuleId, toId: DashboardModuleId) => {
    if (fromId === toId) return;
    mutateDeviceConfig((prev) => {
      const arr = [...prev.modules];
      const fromIdx = arr.findIndex((m) => m.id === fromId);
      const toIdx = arr.findIndex((m) => m.id === toId);
      if (fromIdx < 0 || toIdx < 0) return prev;
      const targetSlot = arr[toIdx]!.slot;
      const [moved] = arr.splice(fromIdx, 1);
      const nextMoved =
        effectiveLayout === 'asymmetric' ? ({ ...moved!, slot: targetSlot } as DashboardModuleConfig) : moved!;
      arr.splice(toIdx, 0, nextMoved);
      return { ...prev, modules: arr };
    });
  };

  const finishCustomizing = () => {
    if (saveTimerRef.current != null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      const patch = pendingPatchRef.current;
      pendingPatchRef.current = {};
      void flushSavePatch(patch);
    }
    setCustomizing(false);
  };

  const gapPx = deviceConfig.density === 'compact' ? 10 : deviceConfig.density === 'relaxed' ? 18 : 13;
  const lastVisId = visibleModules[visibleModules.length - 1]?.id ?? null;

  const makeRenderCtx = (compactCol: boolean): ModuleRenderContext => ({
    isMobile,
    compactCol,
    overduePill: deviceConfig.overduePill,
    palette: skinPalette,
    summary,
    statsLoading,
    statsError,
    onRetryStats: () => void refreshStats(),
    work,
    workLoading,
    workError,
    onRetryWork: () => void refreshWork(),
    schedule,
    scheduleLoading,
    scheduleError,
    onRetrySchedule: () => void refreshSchedule(),
    insights,
    insightsLoading,
    insightsError,
    onRetryInsights: () => void refreshInsights(),
    trendData,
    lineTrendItems:
      (lineTrendState.currency === trendCurrencyParam ||
        Boolean(insights?.trends.currencies && !insights.trends.currencies.includes(trendCurrencyParam))) &&
      lineTrendState.months === trendMonthsParam
        ? lineTrendState.items
        : undefined,
    lineTrendCurrency: lineTrendState.currency,
    lineTrendLoading:
      lineTrendLoading ||
      (!lineTrendError &&
        !(
          (lineTrendState.currency === trendCurrencyParam ||
            Boolean(insights?.trends.currencies && !insights.trends.currencies.includes(trendCurrencyParam))) &&
          lineTrendState.months === trendMonthsParam
        )),
    lineTrendError,
    onRetryLineTrend: () => void loadLineTrend().catch(() => undefined),
    onPatchModule: patchModule,
    onPayBill: (bill) => {
      if (mayRunRestrictedAction()) setMarkTarget(paymentTarget(bill));
      else message.warning(blockedReason);
    },
    onOpenBillDetail: (billId) => openBill(billId),
    onOpenCard: (cardId) => navigate('/cards', { state: { mobileCardId: cardId } }),
    onCompleteReminder: completeReminder,
    onNavigate: (path) => {
      if (path === '/transactions') {
        const originState = {
          ...(typeof location.state === 'object' && location.state != null ? location.state : {}),
          sourceScrollTop: document.getElementById('root')?.scrollTop || window.scrollY,
        };
        window.history.replaceState({ ...window.history.state, usr: originState }, '');
        navigate('/transactions', {
          state: { billSource: { path: '/', state: originState, popHistory: true } },
        });
        return;
      }
      if (path === '/email?tab=logs') {
        navigate('/email', { state: { emailTab: 'logs' } });
        return;
      }
      navigate(path);
    },
  });

  const renderModuleCell = (mod: DashboardModuleConfig, compactCol: boolean) => {
    const isBottomFull =
      mod.id === lastVisId &&
      (isMobile ||
        deviceConfig.layoutMode === 'single' ||
        (deviceConfig.layoutMode === 'asymmetric' ? mod.slot === 'full' : mod.span === 'full'));
    const ctx = makeRenderCtx(compactCol);

    if (!customizing) {
      return (
        <div
          key={mod.id}
          data-mod-measure={mod.id}
          className={`dm-mod-cell${effectiveLayout === 'equal' ? ' is-equal' : ''}`}
        >
          <DashboardModuleView mod={mod} ctx={ctx} />
        </div>
      );
    }

    const peers = getPeerModules(mod, modules);
    const peerIdx = peers.findIndex((m) => m.id === mod.id);
    const lockLastVisible = mod.visible && visibleModules.length <= 1;
    const drawerOpen = Boolean(openDrawers[mod.id]);
    const isHeroPadded = mod.id === 'stats' && mod.cardStyle === 'hero';

    return (
      <div
        key={mod.id}
        data-mod-measure={mod.id}
        draggable={!isMobile}
        onPointerDownCapture={(e) => {
          const target = e.target as HTMLElement | null;
          if (target?.closest('.dm-edit-head') && !target.closest('button, select, input, a')) {
            dragAllowedModRef.current = mod.id;
          } else {
            dragAllowedModRef.current = null;
          }
        }}
        onDragStart={(e) => {
          if (dragAllowedModRef.current !== mod.id) {
            e.preventDefault();
            return;
          }
          setDragModuleId(mod.id);
        }}
        onDragEnd={() => {
          dragAllowedModRef.current = null;
          setDragModuleId(null);
        }}
        onDragOver={(e) => {
          if (dragModuleId && dragModuleId !== mod.id) e.preventDefault();
        }}
        onDrop={(e) => {
          e.preventDefault();
          if (dragModuleId) reorderDropModule(dragModuleId, mod.id);
          setDragModuleId(null);
        }}
        className={`dm-edit-shell${effectiveLayout === 'equal' ? ' is-equal' : ''}`}
      >
        <div className="dm-edit-head">
          <div className="dm-edit-head-left">
            {!isMobile && (
              <span className="dm-drag-handle" title="拖拽排序">
                ⋮⋮
              </span>
            )}
            <button
              type="button"
              role="switch"
              aria-checked={mod.visible}
              aria-label={`显示${DASHBOARD_MODULE_META[mod.id].name}`}
              disabled={lockLastVisible}
              title={lockLastVisible ? '至少保留 1 个模块' : undefined}
              className={`dm-switch${mod.visible ? ' is-on' : ''}`}
              onClick={() => patchModule(mod.id, { visible: !mod.visible })}
            />
            <strong className="dm-edit-mod-name">{DASHBOARD_MODULE_META[mod.id].name}</strong>
          </div>

          <div className="dm-edit-head-right">
            <button
              type="button"
              className="dm-mini-btn"
              onClick={() => setOpenDrawers((prev) => ({ ...prev, [mod.id]: !prev[mod.id] }))}
            >
              {drawerOpen ? '收起 ▴' : '设置 ▾'}
            </button>

            {!isMobile && effectiveLayout !== 'single' && (
              effectiveLayout === 'asymmetric' ? (
                <div className="dm-seg-group">
                  <button
                    type="button"
                    aria-pressed={mod.slot === 'main'}
                    className={`dm-seg-btn is-xs${mod.slot === 'main' ? ' is-on' : ''}`}
                    onClick={() => patchModule(mod.id, { slot: 'main' })}
                  >
                    主栏
                  </button>
                  <button
                    type="button"
                    aria-pressed={mod.slot === 'side'}
                    className={`dm-seg-btn is-xs${mod.slot === 'side' ? ' is-on' : ''}`}
                    onClick={() => patchModule(mod.id, { slot: 'side' })}
                  >
                    辅栏
                  </button>
                  <button
                    type="button"
                    aria-pressed={mod.slot === 'full'}
                    className={`dm-seg-btn is-xs${mod.slot === 'full' ? ' is-on' : ''}`}
                    onClick={() => patchModule(mod.id, { slot: 'full' })}
                  >
                    通栏
                  </button>
                </div>
              ) : (
                <div className="dm-seg-group">
                  <button
                    type="button"
                    aria-pressed={mod.span === '1'}
                    className={`dm-seg-btn is-xs${mod.span === '1' ? ' is-on' : ''}`}
                    onClick={() => patchModule(mod.id, { span: '1' })}
                  >
                    单列
                  </button>
                  <button
                    type="button"
                    aria-pressed={mod.span === 'full'}
                    className={`dm-seg-btn is-xs${mod.span === 'full' ? ' is-on' : ''}`}
                    onClick={() => patchModule(mod.id, { span: 'full' })}
                  >
                    通栏
                  </button>
                </div>
              )
            )}

            <button
              type="button"
              aria-label={`上移${DASHBOARD_MODULE_META[mod.id].name}`}
              disabled={peerIdx <= 0}
              className="dm-icon-btn"
              onClick={() => moveModule(mod.id, -1)}
            >
              ↑
            </button>
            <button
              type="button"
              aria-label={`下移${DASHBOARD_MODULE_META[mod.id].name}`}
              disabled={peerIdx < 0 || peerIdx >= peers.length - 1}
              className="dm-icon-btn"
              onClick={() => moveModule(mod.id, 1)}
            >
              ↓
            </button>
          </div>
        </div>

        {drawerOpen && (
          <DashboardModuleOptionsDrawer
            mod={mod}
            isMobile={isMobile}
            compactCol={compactCol}
            isBottomFull={isBottomFull}
            onPatch={(patch) => patchModule(mod.id, patch)}
          />
        )}

        <div className={`dm-edit-live-body${isHeroPadded ? ' is-hero-padded' : ''}`}>
          <DashboardModuleView mod={mod} ctx={ctx} />
        </div>
      </div>
    );
  };

  // ================= 5 种页面排列引擎渲染 =================
  const renderLayoutBody = () => {
    if (effectiveLayout === 'single') {
      return (
        <div className="dm-v-stack" style={{ gap: gapPx }}>
          {visibleModules.map((m) => renderModuleCell(m, false))}
        </div>
      );
    }

    if (effectiveLayout === 'masonry2' || effectiveLayout === 'masonry3') {
      const colCount = effectiveLayout === 'masonry3' ? 3 : 2;
      const compactCol = colCount === 3;
      const segments: Array<
        { type: 'full'; item: DashboardModuleConfig } | { type: 'cols'; items: DashboardModuleConfig[] }
      > = [];
      let pool: DashboardModuleConfig[] = [];
      for (const m of visibleModules) {
        if (m.span === 'full') {
          if (pool.length > 0) {
            segments.push({ type: 'cols', items: pool });
            pool = [];
          }
          segments.push({ type: 'full', item: m });
        } else {
          pool.push(m);
        }
      }
      if (pool.length > 0) segments.push({ type: 'cols', items: pool });

      return (
        <div className="dm-v-stack" style={{ gap: gapPx }}>
          {segments.map((seg, sIdx) => {
            if (seg.type === 'full') {
              return <div key={`full-${seg.item.id}`}>{renderModuleCell(seg.item, false)}</div>;
            }
            const cols: DashboardModuleConfig[][] = Array.from({ length: colCount }, () => []);
            const heights: number[] = Array.from({ length: colCount }, () => 0);
            for (const m of seg.items) {
              let minCol = 0;
              for (let c = 1; c < colCount; c++) {
                if (heights[c]! < heights[minCol]!) minCol = c;
              }
              cols[minCol]!.push(m);
              const h =
                m.id === 'stats'
                  ? m.cardStyle === 'hero' && m.digestLayout === 'inline'
                    ? 145
                    : m.cardStyle === 'clean'
                      ? 175
                      : 225
                  : m.id === 'cashflow'
                    ? m.viewStyle === 'matrix'
                      ? 215
                      : 240
                    : m.id === 'unpaid'
                      ? m.limitMode === 'infinite'
                        ? 560
                        : m.limitMode === '12'
                          ? 460
                          : m.limitMode === '5'
                            ? 320
                            : 400
                      : m.id === 'trend'
                        ? m.showSummaryStrip
                          ? 270
                          : 215
                        : m.id === 'transactions'
                          ? 140 + m.limit * 26
                          : m.id === 'statements'
                            ? 135 + m.limit * 24
                            : DASHBOARD_MODULE_META[m.id].defaultEstHeight;
              heights[minCol] = heights[minCol]! + h + gapPx;
            }
            return (
              <div
                key={`cols-${sIdx}`}
                className="dm-masonry-cols"
                style={{ gridTemplateColumns: `repeat(${colCount}, minmax(0, 1fr))`, gap: gapPx }}
              >
                {cols.map((colItems, cIdx) => (
                  <div key={cIdx} className="dm-v-stack" style={{ gap: gapPx }}>
                    {colItems.map((m) => renderModuleCell(m, compactCol))}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      );
    }

    if (effectiveLayout === 'asymmetric') {
      // 按模块实际排列顺序围绕 slot === 'full' 分段，保证顶部通栏在顶、底部通栏（如待办底部无限流）在底
      const segments: Array<
        { type: 'full'; item: DashboardModuleConfig } | { type: 'split'; items: DashboardModuleConfig[] }
      > = [];
      let pool: DashboardModuleConfig[] = [];
      for (const m of visibleModules) {
        if (m.slot === 'full') {
          if (pool.length > 0) {
            segments.push({ type: 'split', items: pool });
            pool = [];
          }
          segments.push({ type: 'full', item: m });
        } else {
          pool.push(m);
        }
      }
      if (pool.length > 0) segments.push({ type: 'split', items: pool });

      return (
        <div className="dm-v-stack" style={{ gap: gapPx }}>
          {segments.map((seg, sIdx) => {
            if (seg.type === 'full') {
              return <div key={`asym-full-${seg.item.id}`}>{renderModuleCell(seg.item, false)}</div>;
            }
            const mainList = seg.items.filter((m) => m.slot === 'main');
            const sideList = seg.items.filter((m) => m.slot !== 'main');
            if (mainList.length > 0 && sideList.length > 0) {
              return (
                <div key={`asym-split-${sIdx}`} className="dm-asymmetric-cols" style={{ gap: gapPx }}>
                  <div className="dm-v-stack" style={{ gap: gapPx }}>
                    {mainList.map((m) => renderModuleCell(m, false))}
                  </div>
                  <div className="dm-v-stack" style={{ gap: gapPx }}>
                    {sideList.map((m) => renderModuleCell(m, true))}
                  </div>
                </div>
              );
            }
            const singleSide = mainList.length > 0 ? mainList : sideList;
            return (
              <div key={`asym-single-${sIdx}`} className="dm-v-stack" style={{ gap: gapPx }}>
                {singleSide.map((m) => renderModuleCell(m, false))}
              </div>
            );
          })}
        </div>
      );
    }

    // 同行等高对齐网格 (equal)
    const eqCols = deviceConfig.equalCols === 3 && widthBand === 'wide' ? 3 : 2;
    return (
      <div
        className="dm-equal-grid"
        style={{ gridTemplateColumns: `repeat(${eqCols}, minmax(0, 1fr))`, gap: gapPx }}
      >
        {visibleModules.map((m) => (
          <div
            key={m.id}
            className="dm-equal-wrap"
            style={m.span === 'full' ? { gridColumn: '1 / -1' } : undefined}
          >
            {renderModuleCell(m, eqCols === 3)}
          </div>
        ))}
      </div>
    );
  };

  // ================= 视觉缩略图模板与排列控制栏 =================
  const globalCustomizePanel = customizing && (
    <section className="dm-card dm-global-custom-bar" aria-label="首页模板与布局设置">
      <div className="dm-row-between dm-wrap">
        <div className="dm-inline-tags">
          <strong className="dm-primary-txt">{isMobile ? '手机端首页定制' : '电脑端首页定制'}</strong>
          <span className="dm-tag">{isMobile ? '与电脑端独立' : '与手机端独立'}</span>
          {savingConfig && <span className="dm-muted-xs">保存中…</span>}
        </div>
        <Button size="small" type="primary" onClick={finishCustomizing}>
          完成
        </Button>
      </div>

      <div className={`dm-preset-grid${isMobile ? ' is-mobile' : ''}`} role="radiogroup" aria-label="首页模板">
        {DASHBOARD_PRESETS.map((preset, idx) => {
          const active = deviceConfig.activePreset === preset.id;
          const tabStop = active || (deviceConfig.activePreset === 'custom' && idx === 0);
          return (
            <button
              key={preset.id}
              type="button"
              role="radio"
              aria-checked={active}
              tabIndex={tabStop ? 0 : -1}
              className={`dm-preset-card${active ? ' is-active' : ''}`}
              onClick={() => handleSelectPreset(preset.id)}
              onKeyDown={(e) => {
                let nextIdx = -1;
                if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                  nextIdx = (idx + 1) % DASHBOARD_PRESETS.length;
                } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                  nextIdx = (idx - 1 + DASHBOARD_PRESETS.length) % DASHBOARD_PRESETS.length;
                }
                if (nextIdx >= 0) {
                  e.preventDefault();
                  const nextPreset = DASHBOARD_PRESETS[nextIdx]!;
                  handleSelectPreset(nextPreset.id);
                  const radios = e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('button[role="radio"]');
                  radios?.[nextIdx]?.focus();
                }
              }}
            >
              <PresetThumbSvg presetId={preset.id} isMobile={isMobile} />
              <div className="dm-preset-meta">
                <strong>{preset.title}</strong>
                <span>{preset.tag}</span>
              </div>
            </button>
          );
        })}
        {deviceConfig.activePreset === 'custom' && (
          <div
            role="status"
            aria-label={`当前为自定义布局，已启用 ${visibleModules.length}/8 模块`}
            className="dm-preset-card is-active is-custom-badge"
          >
            <PresetThumbSvg presetId="custom" isMobile={isMobile} />
            <div className="dm-preset-meta">
              <strong>自定义</strong>
              <span>{visibleModules.length}/8 模块</span>
            </div>
          </div>
        )}
      </div>

      <div className="dm-global-custom-rows">
        {!isMobile && (
          <>
            <div className="dm-opt-row">
              <span className="dm-opt-label">排列：</span>
              <div className="dm-seg-group">
                {LAYOUT_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={deviceConfig.layoutMode === opt.value}
                    className={`dm-seg-btn dm-seg-icon-btn${deviceConfig.layoutMode === opt.value ? ' is-on' : ''}`}
                    onClick={() => mutateDeviceConfig((prev) => ({ ...prev, layoutMode: opt.value }))}
                  >
                    <LayoutMiniSvg mode={opt.value} />
                    {opt.label}
                  </button>
                ))}
              </div>
              {deviceConfig.layoutMode === 'equal' && (
                <div className="dm-seg-group">
                  <button
                    type="button"
                    aria-pressed={deviceConfig.equalCols === 2}
                    className={`dm-seg-btn${deviceConfig.equalCols === 2 ? ' is-on' : ''}`}
                    onClick={() => mutateDeviceConfig((prev) => ({ ...prev, equalCols: 2 }))}
                  >
                    2列
                  </button>
                  <button
                    type="button"
                    aria-pressed={deviceConfig.equalCols === 3}
                    className={`dm-seg-btn${deviceConfig.equalCols === 3 ? ' is-on' : ''}`}
                    onClick={() => mutateDeviceConfig((prev) => ({ ...prev, equalCols: 3 }))}
                  >
                    3列
                  </button>
                </div>
              )}
            </div>

            <div className="dm-opt-row">
              <span className="dm-opt-label">宽度：</span>
              <div className="dm-seg-group">
                <button
                  type="button"
                  aria-pressed={deviceConfig.containerWidth === 'fluid'}
                  className={`dm-seg-btn${deviceConfig.containerWidth === 'fluid' ? ' is-on' : ''}`}
                  onClick={() => mutateDeviceConfig((prev) => ({ ...prev, containerWidth: 'fluid' }))}
                >
                  全宽
                </button>
                <button
                  type="button"
                  aria-pressed={deviceConfig.containerWidth === 'centered'}
                  className={`dm-seg-btn${deviceConfig.containerWidth === 'centered' ? ' is-on' : ''}`}
                  onClick={() => mutateDeviceConfig((prev) => ({ ...prev, containerWidth: 'centered' }))}
                >
                  居中
                </button>
              </div>

              <span className="dm-opt-label">间距：</span>
              <div className="dm-seg-group">
                <button
                  type="button"
                  aria-pressed={deviceConfig.density === 'compact'}
                  className={`dm-seg-btn${deviceConfig.density === 'compact' ? ' is-on' : ''}`}
                  onClick={() => mutateDeviceConfig((prev) => ({ ...prev, density: 'compact' }))}
                >
                  紧凑
                </button>
                <button
                  type="button"
                  aria-pressed={deviceConfig.density === 'standard'}
                  className={`dm-seg-btn${deviceConfig.density === 'standard' ? ' is-on' : ''}`}
                  onClick={() => mutateDeviceConfig((prev) => ({ ...prev, density: 'standard' }))}
                >
                  标准
                </button>
                <button
                  type="button"
                  aria-pressed={deviceConfig.density === 'relaxed'}
                  className={`dm-seg-btn${deviceConfig.density === 'relaxed' ? ' is-on' : ''}`}
                  onClick={() => mutateDeviceConfig((prev) => ({ ...prev, density: 'relaxed' }))}
                >
                  宽松
                </button>
              </div>

              <span className="dm-opt-label">逾期标：</span>
              <div className="dm-seg-group">
                <button
                  type="button"
                  aria-pressed={deviceConfig.overduePill === 'light'}
                  className={`dm-seg-btn${deviceConfig.overduePill === 'light' ? ' is-on' : ''}`}
                  onClick={() => mutateDeviceConfig((prev) => ({ ...prev, overduePill: 'light' }))}
                >
                  白底红字
                </button>
                <button
                  type="button"
                  aria-pressed={deviceConfig.overduePill === 'dot'}
                  className={`dm-seg-btn${deviceConfig.overduePill === 'dot' ? ' is-on' : ''}`}
                  onClick={() => mutateDeviceConfig((prev) => ({ ...prev, overduePill: 'dot' }))}
                >
                  红点
                </button>
                <button
                  type="button"
                  aria-pressed={deviceConfig.overduePill === 'solid'}
                  className={`dm-seg-btn${deviceConfig.overduePill === 'solid' ? ' is-on' : ''}`}
                  onClick={() => mutateDeviceConfig((prev) => ({ ...prev, overduePill: 'solid' }))}
                >
                  红底
                </button>
              </div>
            </div>
          </>
        )}

        {isMobile && (
          <div className="dm-opt-row">
            <span className="dm-opt-label">间距：</span>
            <div className="dm-seg-group">
              <button
                type="button"
                aria-pressed={deviceConfig.density === 'compact'}
                className={`dm-seg-btn${deviceConfig.density === 'compact' ? ' is-on' : ''}`}
                onClick={() => mutateDeviceConfig((prev) => ({ ...prev, density: 'compact' }))}
              >
                紧凑
              </button>
              <button
                type="button"
                aria-pressed={deviceConfig.density === 'standard'}
                className={`dm-seg-btn${deviceConfig.density === 'standard' ? ' is-on' : ''}`}
                onClick={() => mutateDeviceConfig((prev) => ({ ...prev, density: 'standard' }))}
              >
                标准
              </button>
              <button
                type="button"
                aria-pressed={deviceConfig.density === 'relaxed'}
                className={`dm-seg-btn${deviceConfig.density === 'relaxed' ? ' is-on' : ''}`}
                onClick={() => mutateDeviceConfig((prev) => ({ ...prev, density: 'relaxed' }))}
              >
                宽松
              </button>
            </div>
            <span className="dm-opt-label">逾期标：</span>
            <div className="dm-seg-group">
              <button
                type="button"
                aria-pressed={deviceConfig.overduePill === 'light'}
                className={`dm-seg-btn${deviceConfig.overduePill === 'light' ? ' is-on' : ''}`}
                onClick={() => mutateDeviceConfig((prev) => ({ ...prev, overduePill: 'light' }))}
              >
                白底红字
              </button>
              <button
                type="button"
                aria-pressed={deviceConfig.overduePill === 'dot'}
                className={`dm-seg-btn${deviceConfig.overduePill === 'dot' ? ' is-on' : ''}`}
                onClick={() => mutateDeviceConfig((prev) => ({ ...prev, overduePill: 'dot' }))}
              >
                红点
              </button>
              <button
                type="button"
                aria-pressed={deviceConfig.overduePill === 'solid'}
                className={`dm-seg-btn${deviceConfig.overduePill === 'solid' ? ' is-on' : ''}`}
                onClick={() => mutateDeviceConfig((prev) => ({ ...prev, overduePill: 'solid' }))}
              >
                红底
              </button>
            </div>
          </div>
        )}

        {hiddenModules.length > 0 && (
          <div className="dm-opt-row" aria-label="已隐藏模块">
            <span className="dm-opt-label">添加模块：</span>
            {hiddenModules.map((hm) => (
              <button
                key={hm.id}
                type="button"
                aria-label={`开启${DASHBOARD_MODULE_META[hm.id].name}`}
                className="dm-restore-pill"
                onClick={() => {
                  setOpenDrawers((prev) => ({ ...prev, [hm.id]: true }));
                  patchModule(hm.id, { visible: true });
                }}
              >
                + {DASHBOARD_MODULE_META[hm.id].name}
              </button>
            ))}
          </div>
        )}
      </div>
    </section>
  );

  const feeNotice = summary?.annualFeeNotice ?? null;
  const preFees = insights?.preAnnualFees ?? [];
  const unhandledPreFees = preFees.filter((f) => !f.handled);
  const handledPreFees = preFees.filter((f) => f.handled);

  const moreOpen = isMobile && Boolean((location.state as { mobileMore?: boolean } | null)?.mobileMore);

  const mainContent = (
    <div
      ref={containerRef}
      className={`dm-canvas density-${deviceConfig.density}${!isMobile && deviceConfig.containerWidth === 'centered' ? ' is-centered' : ''}`}
      style={{ gap: gapPx }}
    >
      {isMobile && (
        <div className="dm-mob-topbar">
          <span className="dm-muted-xs dm-tabular">{toShanghaiYmd(new Date()).slice(5, 10)}</span>
          <button
            type="button"
            data-tour-id="tour-customize"
            className="dm-mob-custom-trigger"
            onClick={() => (customizing ? finishCustomizing() : setCustomizing(true))}
          >
            {customizing ? '✓ 完成' : '自定义'}
          </button>
        </div>
      )}

      {globalCustomizePanel}

      {feeNotice && (
        <AnnualFeeNoticeBanner
          notice={feeNotice}
          acknowledging={annualFeeAcknowledging}
          onAcknowledge={() => void acknowledgeAnnualFeeNotice(feeNotice)}
          onView={() => openBill(feeNotice.billId)}
        />
      )}

      {preFees.length > 0 && (
        <PreAnnualFeeBanner
          items={preFees}
          busyCardId={busyFeeCardId}
          onOpenCard={(cardId) => navigate('/cards', { state: { mobileCardId: cardId } })}
          onHandleSingle={(item) => void togglePreAnnualFeeHandled(item, true)}
          onOpenModal={() => setPreFeeModalOpen(true)}
        />
      )}

      {renderLayoutBody()}
    </div>
  );

  return (
    <>
      <Page
        title="仪表盘"
        className={isMobile ? 'dashboard-page mobile-dashboard' : 'dashboard-page'}
        extra={
          <Space wrap>
            <Button
              data-tour-id="tour-customize"
              type={customizing ? 'primary' : 'default'}
              icon={<SettingOutlined />}
              onClick={() => (customizing ? finishCustomizing() : setCustomizing(true))}
            >
              {customizing ? '完成' : '自定义'}
            </Button>
            <Button icon={<SyncOutlined />} onClick={() => navigate('/email')}>
              同步邮件
            </Button>
            <Button
              icon={<ReloadOutlined />}
              loading={statsLoading || workLoading || scheduleLoading || insightsLoading}
              onClick={() => void refreshAll()}
            >
              刷新
            </Button>
          </Space>
        }
      >
        {isMobile ? (
          <MobilePullToRefresh onRefresh={refreshAll}>{mainContent}</MobilePullToRefresh>
        ) : (
          mainContent
        )}
      </Page>

      <DashboardTour
        isMobile={isMobile}
        seenTips={bundle.seenTips}
        enabled={configLoaded && !customizing && !blocked && !moreOpen && !preFeeModalOpen && !(isMobile && markTarget)}
        onMarkSeen={handleMarkTourSeen}
      />

      <MarkPaidModal target={markTarget} onClose={() => setMarkTarget(null)} onDone={reloadPaid} />

      {preFeeModalOpen && (
        <BusinessFlow
          title={`待核对年费日卡片（${unhandledPreFees.length} 张）`}
          width={640}
          onClose={() => setPreFeeModalOpen(false)}
          footer={
            <Button type="primary" block={isMobile} onClick={() => setPreFeeModalOpen(false)}>
              关闭
            </Button>
          }
        >
          {unhandledPreFees.length === 0 ? (
            <div className="dm-empty">当前待核对卡片已全部处理</div>
          ) : (
            <div className="dm-divide">
              {unhandledPreFees.map((item) => (
                <div key={item.cardId} className="dm-tx-row">
                  <div className="dm-tx-left">
                    <div className="dm-tx-title-line">
                      <strong>
                        {item.bankName} {item.tail}
                      </strong>
                      <span className="dm-tag dm-tabular">{item.feeDate}</span>
                    </div>
                    <div className="dm-muted-xs">预计 {item.feeStatement} 随账单出账</div>
                  </div>
                  <Space size={6}>
                    <Button
                      size="small"
                      onClick={() => {
                        navigateFromFlow('/cards', { state: { mobileCardId: item.cardId } });
                      }}
                    >
                      看卡
                    </Button>
                    <Button
                      size="small"
                      type="primary"
                      loading={busyFeeCardId === item.cardId}
                      onClick={() => void togglePreAnnualFeeHandled(item, true)}
                    >
                      已处理
                    </Button>
                  </Space>
                </div>
              ))}
            </div>
          )}

          {handledPreFees.length > 0 && (
            <details className="dm-handled-details">
              <summary className="dm-muted-xs dm-pointer">本周期已标记处理（{handledPreFees.length} 张）</summary>
              <div className="dm-divide">
                {handledPreFees.map((item) => (
                  <div key={item.cardId} className="dm-tx-row">
                    <span className="dm-muted-xs">
                      {item.bankName} {item.tail} · {item.feeDate}
                    </span>
                    <Button
                      size="small"
                      loading={busyFeeCardId === item.cardId}
                      onClick={() => void togglePreAnnualFeeHandled(item, false)}
                    >
                      撤销
                    </Button>
                  </div>
                ))}
              </div>
            </details>
          )}
        </BusinessFlow>
      )}
    </>
  );
}

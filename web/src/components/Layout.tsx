import { NavigationGuard } from '../lib/draftGuard';
import { ColorModeSwitch, SkinDecorations } from '../skins/SkinProvider';
import { FontSizeControl } from '../skins/FontSizeSettings';
import { useSourceReturn } from '../lib/billNavigation';
import { BillDetailsProvider } from './BillDetailsProvider';
import { useSourceScroll } from '../lib/useSourceScroll';
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useNavigate, useLocation, Outlet } from 'react-router';
import { Menu, Typography, Button, App } from 'antd';
import { NavBar, TabBar } from 'antd-mobile';
import {
  DashboardOutlined,
  CreditCardOutlined,
  FileTextOutlined,
  ProfileOutlined,
  MailOutlined,
  ExperimentOutlined,
  SettingOutlined,
  LogoutOutlined,
  AppstoreOutlined,
  LoadingOutlined,
  LeftOutlined,
} from '../skins/icons';
import { api } from '../api/client';
import { useAppName, useAppVersion } from '../appName';
import { displayDate } from '../lib/displayDate';
import { useResponsive } from '../responsive';
import { useHistoryGate } from '../historyGate';
import UpgradePrompt from './UpgradePrompt';
import {
  MobileShellContext,
  type MobileFlowMeta,
  type MobileFlowNavigationOptions,
  type MobilePageHeader,
} from './MobilePrimitives';

export const APP_MENU = [
  { key: '/', icon: <DashboardOutlined />, label: '仪表盘', mobileLabel: '首页' },
  { key: '/cards', icon: <CreditCardOutlined />, label: '卡片管理', mobileLabel: '卡片' },
  { key: '/bills', icon: <FileTextOutlined />, label: '账单中心', mobileLabel: '账单' },
  { key: '/transactions', icon: <ProfileOutlined />, label: '账单明细', mobileLabel: '明细' },
  { key: '/email', icon: <MailOutlined />, label: '邮箱绑定', mobileLabel: '邮箱' },
  { key: '/parsers', icon: <ExperimentOutlined />, label: '解析器中心', mobileLabel: '解析器' },
  { key: '/settings', icon: <SettingOutlined />, label: '系统设置', mobileLabel: '设置' },
];

/** AntD Menu 会把未知字段透传到 DOM；桌面菜单只传其支持的字段。 */
const MENU_TOUR_IDS: Record<string, string> = { '/cards': 'tour-cards', '/bills': 'tour-bills', '/transactions': 'tour-txs' };
const DESKTOP_MENU_ITEMS = APP_MENU.map(({ key, icon, label }) => ({ key, icon, label: MENU_TOUR_IDS[key] ? <span data-tour-id={MENU_TOUR_IDS[key]}>{label}</span> : label }));

const MOBILE_MAIN_KEYS = new Set(['/', '/cards', '/bills']);
const MOBILE_FLOW_HISTORY_KEY = '__mobileFlow';

interface FlowReturnOrigin {
  pathname: string;
  location: string;
  scrollTop: number;
  navigationEpoch: number;
}

interface PendingFlowNavigation {
  to: string;
  options?: MobileFlowNavigationOptions;
}

function currentHistoryState(): Record<string, unknown> {
  const state: unknown = window.history.state;
  return state != null && typeof state === 'object' ? { ...(state as Record<string, unknown>) } : {};
}

function routeKey(pathname: string) {
  const first = '/' + (pathname.split('/')[1] ?? '');
  return first === '/' ? '/' : first;
}

function routeTitle(pathname: string) {
  const key = routeKey(pathname);
  return APP_MENU.find((item) => item.key === key)?.label ?? '守候';
}

export default function Layout({ onLogout }: { onLogout: () => void }) {
  const navigate = useNavigate();
  const location = useLocation();
  const returnToSource = useSourceReturn();
  useSourceScroll();
  const { message } = App.useApp();
  const appName = useAppName();
  const appVersion = useAppVersion();
  const { isMobile } = useResponsive();
  const historyGate = useHistoryGate();
  const [flow, setFlow] = useState<MobileFlowMeta | null>(null);
  const [pageHeader, setPageHeader] = useState<MobilePageHeader | null>(null);
  const registerHeader = useCallback((header: MobilePageHeader) => {
    setPageHeader(header);
    return () => setPageHeader((current) => current?.id === header.id ? null : current);
  }, []);
  const flowRegistry = useRef(new Map<string, MobileFlowMeta>());
  const navigationIdentity = `${location.key}|${location.pathname}|${location.search}`;
  const navigationIdentityRef = useRef(navigationIdentity);
  const navigationEpoch = useRef(0);
  if (navigationIdentityRef.current !== navigationIdentity) {
    navigationIdentityRef.current = navigationIdentity;
    navigationEpoch.current += 1;
  }
  const flowReturnOrigin = useRef<FlowReturnOrigin | null>(null);
  const pendingInteractionOrigin = useRef<{ location: string; scrollTop: number; at: number } | null>(null);
  const flowRestoreFrame = useRef<number | null>(null);
  const flowRestoreTimers = useRef<number[]>([]);
  const pendingFlowNavigation = useRef<PendingFlowNavigation | null>(null);
  const pendingFlowNavigationGuardTimer = useRef<number | null>(null);
  const flowRef = useRef<MobileFlowMeta | null>(flow);
  const isMobileRef = useRef(isMobile);
  const flowHistoryMarker = useRef(
    `mobile-flow-slot:${Date.now().toString(36)}:${Math.random().toString(36).slice(2)}`,
  );
  const historyReady = useRef(false);
  const historySlotActive = useRef(false);
  const historyReleaseInProgress = useRef(false);
  const historyReleaseTimer = useRef<number | null>(null);
  const historyReleaseFallbackTimer = useRef<number | null>(null);
  const historyRecoveryTimer = useRef<number | null>(null);
  const staleHistoryRecoveryInProgress = useRef(false);
  const staleHistoryTraversalStarted = useRef(false);
  const staleHistoryRecoveryFallbackTimer = useRef<number | null>(null);
  const [outletReady, setOutletReady] = useState(
    () => !Object.prototype.hasOwnProperty.call(currentHistoryState(), MOBILE_FLOW_HISTORY_KEY),
  );
  flowRef.current = flow;
  isMobileRef.current = isMobile;

  const cancelFlowOriginRestore = useCallback(() => {
    if (flowRestoreFrame.current != null) window.cancelAnimationFrame(flowRestoreFrame.current);
    flowRestoreTimers.current.forEach((timer) => window.clearTimeout(timer));
    flowRestoreFrame.current = null;
    flowRestoreTimers.current = [];
  }, []);

  const restoreFlowOrigin = useCallback(() => {
    const origin = flowReturnOrigin.current;
    if (!origin) return;
    const matchesOrigin = () => (
      navigationEpoch.current === origin.navigationEpoch
      && window.location.pathname === origin.pathname
      && `${window.location.pathname}${window.location.search}` === origin.location
    );
    if (!matchesOrigin()) {
      flowReturnOrigin.current = null;
      return;
    }

    cancelFlowOriginRestore();

    const restore = () => {
      // 每次真正写入前都复核路径与导航代次；旧路由留下的 rAF/timeout 永远不能写新页。
      if (!matchesOrigin()) {
        if (flowReturnOrigin.current === origin) flowReturnOrigin.current = null;
        return;
      }
      if (flowReturnOrigin.current !== origin || flowRegistry.current.size > 0) return;
      const root = document.getElementById('root');
      if (root) root.scrollTop = origin.scrollTop;
    };
    flowRestoreFrame.current = window.requestAnimationFrame(() => {
      flowRestoreFrame.current = null;
      restore();
    });
    flowRestoreTimers.current = [
      window.setTimeout(restore, 60),
      window.setTimeout(() => {
        restore();
        if (
          flowReturnOrigin.current === origin
          && flowRegistry.current.size === 0
          && !historyReleaseInProgress.current
          && !historySlotActive.current
        ) {
          flowReturnOrigin.current = null;
        }
        flowRestoreTimers.current = [];
      }, 280),
    ];
  }, [cancelFlowOriginRestore]);

  const finishPendingFlowNavigation = useCallback((replaceCurrent = false) => {
    const pending = pendingFlowNavigation.current;
    if (!pending) return false;
    pendingFlowNavigation.current = null;
    if (pendingFlowNavigationGuardTimer.current != null) {
      window.clearTimeout(pendingFlowNavigationGuardTimer.current);
      pendingFlowNavigationGuardTimer.current = null;
    }
    cancelFlowOriginRestore();
    flowReturnOrigin.current = null;
    pendingInteractionOrigin.current = null;
    navigate(pending.to, {
      ...pending.options,
      replace: replaceCurrent || pending.options?.replace,
    });
    return true;
  }, [cancelFlowOriginRestore, navigate]);

  const ensureFlowHistorySlot = useCallback(() => {
    if (!historyReady.current || !isMobileRef.current || !flowRef.current) return;
    const state = currentHistoryState();
    const marker = flowHistoryMarker.current;
    if (state[MOBILE_FLOW_HISTORY_KEY] === marker) {
      historySlotActive.current = true;
      return;
    }

    const next = { ...state, [MOBILE_FLOW_HISTORY_KEY]: marker };
    if (Object.prototype.hasOwnProperty.call(state, MOBILE_FLOW_HISTORY_KEY)) {
      // HMR/异常中断留下的旧 marker 也只占用这一个槽位。
      window.history.replaceState(next, '', window.location.href);
    } else {
      window.history.pushState(next, '', window.location.href);
    }
    historySlotActive.current = true;
  }, []);

  const scheduleHistoryRecovery = useCallback(() => {
    if (historyRecoveryTimer.current != null) return;
    historyRecoveryTimer.current = window.setTimeout(() => {
      historyRecoveryTimer.current = null;
      ensureFlowHistorySlot();
    }, 0);
  }, [ensureFlowHistorySlot]);

  const releaseFlowHistorySlot = useCallback(() => {
    const state = currentHistoryState();
    if (state[MOBILE_FLOW_HISTORY_KEY] !== flowHistoryMarker.current) {
      historySlotActive.current = false;
      if (!finishPendingFlowNavigation()) restoreFlowOrigin();
      return;
    }

    historyReleaseInProgress.current = true;
    historySlotActive.current = false;
    window.history.back();

    // pushState 正常一定有前一项；仍保留降级收口，避免浏览器拒绝 back 后留下 marker。
    historyReleaseFallbackTimer.current = window.setTimeout(() => {
      historyReleaseFallbackTimer.current = null;
      if (!historyReleaseInProgress.current) return;
      historyReleaseInProgress.current = false;
      const stalledState = currentHistoryState();
      if (stalledState[MOBILE_FLOW_HISTORY_KEY] === flowHistoryMarker.current) {
        const next = { ...stalledState };
        delete next[MOBILE_FLOW_HISTORY_KEY];
        window.history.replaceState(next, '', window.location.href);
      }
      // back 被浏览器拒绝时当前项仍是 marker：用 replace 导航覆盖它，不能再留下同页空槽。
      if (!finishPendingFlowNavigation(true)) {
        restoreFlowOrigin();
        ensureFlowHistorySlot();
      }
    }, 1000);
  }, [ensureFlowHistorySlot, finishPendingFlowNavigation, restoreFlowOrigin]);

  const finishStaleHistoryRecovery = useCallback(() => {
    staleHistoryRecoveryInProgress.current = false;
    if (staleHistoryRecoveryFallbackTimer.current != null) {
      window.clearTimeout(staleHistoryRecoveryFallbackTimer.current);
      staleHistoryRecoveryFallbackTimer.current = null;
    }

    const state = currentHistoryState();
    const next = { ...state };
    delete next[MOBILE_FLOW_HISTORY_KEY];

    const historyUserState = next.usr;
    const restoredState = historyUserState && typeof historyUserState === 'object'
      ? { ...(historyUserState as Record<string, unknown>) }
      : {};
    delete restoredState.mobileMore;
    delete restoredState.showHistoryProgress;
    next.usr = restoredState;
    window.history.replaceState(next, '', window.location.href);

    // popstate 已先通知 React Router；replace 导航让路由上下文同步到清理后的临时状态。
    navigate(`${window.location.pathname}${window.location.search}${window.location.hash}`, {
      replace: true,
      state: restoredState,
    });
    historySlotActive.current = false;
    historyReady.current = true;
    setOutletReady(true);
  }, [navigate]);

  // 硬刷新会生成新会话 marker：退回 marker 前的同页条目，避免首次返回空走一步。
  useLayoutEffect(() => {
    const state = currentHistoryState();
    const marker = flowHistoryMarker.current;
    const staleMarker = (
      Object.prototype.hasOwnProperty.call(state, MOBILE_FLOW_HISTORY_KEY)
      && state[MOBILE_FLOW_HISTORY_KEY] !== marker
    );
    if (staleMarker) {
      historySlotActive.current = false;
      if (!staleHistoryRecoveryInProgress.current) {
        staleHistoryRecoveryInProgress.current = true;
        // StrictMode 会重新执行挂载 effect；一次刷新只能退回一个临时条目。
        if (!staleHistoryTraversalStarted.current) {
          staleHistoryTraversalStarted.current = true;
          window.history.back();
        }
        // marker 一定由 pushState 产生并有前项；保留降级仅防浏览器拒绝历史遍历。
        staleHistoryRecoveryFallbackTimer.current = window.setTimeout(() => {
          if (staleHistoryRecoveryInProgress.current) finishStaleHistoryRecovery();
        }, 1000);
      }
    } else {
      historySlotActive.current = state[MOBILE_FLOW_HISTORY_KEY] === marker;
      historyReady.current = true;
      setOutletReady(true);
    }

    return () => {
      historyReady.current = false;
      if (historyReleaseTimer.current != null) window.clearTimeout(historyReleaseTimer.current);
      if (historyReleaseFallbackTimer.current != null) window.clearTimeout(historyReleaseFallbackTimer.current);
      if (historyRecoveryTimer.current != null) window.clearTimeout(historyRecoveryTimer.current);
      if (staleHistoryRecoveryFallbackTimer.current != null) {
        window.clearTimeout(staleHistoryRecoveryFallbackTimer.current);
      }
      if (pendingFlowNavigationGuardTimer.current != null) {
        window.clearTimeout(pendingFlowNavigationGuardTimer.current);
      }
      cancelFlowOriginRestore();
      historyReleaseTimer.current = null;
      historyReleaseFallbackTimer.current = null;
      historyRecoveryTimer.current = null;
      staleHistoryRecoveryFallbackTimer.current = null;
      staleHistoryRecoveryInProgress.current = false;
      pendingFlowNavigationGuardTimer.current = null;
      pendingFlowNavigation.current = null;
      flowReturnOrigin.current = null;
    };
  }, [cancelFlowOriginRestore, finishStaleHistoryRecovery]);

  // 任一真实路由切换都会作废旧页面的滚动恢复，即使随后又很快回到相同 pathname。
  useLayoutEffect(() => {
    const origin = flowReturnOrigin.current;
    if (origin && navigationEpoch.current !== origin.navigationEpoch) {
      cancelFlowOriginRestore();
      flowReturnOrigin.current = null;
    }
    const pending = pendingInteractionOrigin.current;
    if (pending && pending.location !== `${location.pathname}${location.search}`) {
      pendingInteractionOrigin.current = null;
    }
  }, [cancelFlowOriginRestore, location.pathname, location.search, navigationIdentity]);

  // 手机端由 #root 承担滚动；切换顶层路由必须回到页首，才能立即使用下拉刷新。
  useLayoutEffect(() => {
    if (!isMobile) return;
    const scrollRoot = document.getElementById('root');
    if (scrollRoot) scrollRoot.scrollTop = 0;
  }, [isMobile, location.pathname]);

  useEffect(() => {
    const captureInteractionOrigin = (event: PointerEvent | KeyboardEvent) => {
      if (!isMobileRef.current || flowRef.current || flowRegistry.current.size > 0) return;
      if (event instanceof KeyboardEvent && event.key !== 'Enter' && event.key !== ' ') return;
      pendingInteractionOrigin.current = {
        location: `${window.location.pathname}${window.location.search}`,
        scrollTop: document.getElementById('root')?.scrollTop ?? 0,
        at: Date.now(),
      };
    };
    document.addEventListener('pointerdown', captureInteractionOrigin, true);
    document.addEventListener('keydown', captureInteractionOrigin, true);
    return () => {
      document.removeEventListener('pointerdown', captureInteractionOrigin, true);
      document.removeEventListener('keydown', captureInteractionOrigin, true);
    };
  }, []);

  useEffect(() => {
    const handlePopState = () => {
      if (staleHistoryRecoveryInProgress.current) {
        finishStaleHistoryRecovery();
        return;
      }
      if (historyReleaseInProgress.current) {
        historyReleaseInProgress.current = false;
        if (historyReleaseFallbackTimer.current != null) {
          window.clearTimeout(historyReleaseFallbackTimer.current);
          historyReleaseFallbackTimer.current = null;
        }
        if (!finishPendingFlowNavigation()) {
          restoreFlowOrigin();
          if (isMobileRef.current && flowRef.current) scheduleHistoryRecovery();
        }
        return;
      }
      if (!historySlotActive.current) return;

      historySlotActive.current = false;
      const activeFlow = isMobileRef.current ? flowRef.current : null;
      if (!activeFlow) return;
      try {
        activeFlow.onBack();
      } finally {
        // onBack 若被脏表单/提交锁拒绝，流程仍在时只恢复同一个槽位。
        scheduleHistoryRecovery();
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [finishPendingFlowNavigation, finishStaleHistoryRecovery, restoreFlowOrigin, scheduleHistoryRecovery]);

  useLayoutEffect(() => {
    if (!historyReady.current) return;
    const hasActiveFlow = isMobile && flow != null;
    if (hasActiveFlow) {
      if (historyReleaseTimer.current != null) {
        window.clearTimeout(historyReleaseTimer.current);
        historyReleaseTimer.current = null;
      }
      if (!historyReleaseInProgress.current && historyRecoveryTimer.current == null) {
        ensureFlowHistorySlot();
      }
      return;
    }

    if (historyRecoveryTimer.current != null) {
      window.clearTimeout(historyRecoveryTimer.current);
      historyRecoveryTimer.current = null;
    }
    if (historyReleaseTimer.current != null || historyReleaseInProgress.current) return;
    const state = currentHistoryState();
    if (
      historySlotActive.current
      && state[MOBILE_FLOW_HISTORY_KEY] === flowHistoryMarker.current
    ) {
      // 容纳同一次 React 提交中 A 卸载、B 挂载；只有最终确实无流程才退栈。
      historyReleaseTimer.current = window.setTimeout(() => {
        historyReleaseTimer.current = null;
        if (isMobileRef.current && flowRef.current) {
          ensureFlowHistorySlot();
          return;
        }
        releaseFlowHistorySlot();
      }, 0);
    } else {
      historySlotActive.current = false;
      if (!finishPendingFlowNavigation()) restoreFlowOrigin();
    }
  }, [ensureFlowHistorySlot, finishPendingFlowNavigation, flow, isMobile, releaseFlowHistorySlot, restoreFlowOrigin]);

  const registerFlow = useCallback((next: MobileFlowMeta) => {
    if (flowReturnOrigin.current == null) {
      const pending = pendingInteractionOrigin.current;
      const canUsePending = (
        pending != null
        && pending.location === next.returnLocation
        && Date.now() - pending.at < 1500
      );
      flowReturnOrigin.current = {
        pathname: next.returnPathname,
        location: canUsePending ? pending.location : next.returnLocation,
        scrollTop: canUsePending ? pending.scrollTop : next.returnScrollTop,
        navigationEpoch: navigationEpoch.current,
      };
      pendingInteractionOrigin.current = null;
    }
    flowRegistry.current.set(next.id, next);
    setFlow(next);
    let registered = true;
    return () => {
      if (!registered) return;
      registered = false;
      if (flowRegistry.current.get(next.id) !== next) return;
      flowRegistry.current.delete(next.id);
      setFlow((current) => {
        if (current?.id !== next.id) return current;
        const remaining = Array.from(flowRegistry.current.values());
        return remaining.at(-1) ?? null;
      });
    };
  }, []);

  const navigateFromFlow = useCallback((to: string, options?: MobileFlowNavigationOptions) => {
    const activeFlow = isMobileRef.current ? flowRef.current : null;
    if (!activeFlow) {
      navigate(to, options);
      return;
    }

    const request = { to, options };
    pendingFlowNavigation.current = request;
    activeFlow.onBack();

    if (pendingFlowNavigationGuardTimer.current != null) {
      window.clearTimeout(pendingFlowNavigationGuardTimer.current);
    }
    // onBack 可以因未保存表单被拒绝；流程仍在时撤销待跳转，避免未来关闭时意外离页。
    pendingFlowNavigationGuardTimer.current = window.setTimeout(() => {
      pendingFlowNavigationGuardTimer.current = null;
      if (pendingFlowNavigation.current === request && flowRef.current) {
        pendingFlowNavigation.current = null;
      }
    }, 0);
  }, [navigate]);

  const mobileShellValue = useMemo(
    () => ({ flow, registerFlow, navigateFromFlow, registerHeader }),
    [flow, navigateFromFlow, registerFlow, registerHeader],
  );

  const logout = async () => {
    await api.post('/api/auth/logout').catch(() => undefined);
    message.info('已退出登录');
    onLogout();
  };

  const selected = routeKey(location.pathname);
  const rawLocationState = location.state as {
    mobileMore?: boolean;
    showHistoryProgress?: boolean;
    billSource?: { path?: string; state?: { mobileMore?: boolean } };
    [key: string]: unknown;
  } | null;
  // 叠层互斥优先级：UpgradePrompt > 全屏业务流 (flow) > 手机「更多」页 (moreOpen) > 首页引导
  // 仅在桌面视口清理残留的 mobileMore，禁止在手机 flow 激活时调用 navigate(replace) 破坏 __mobileFlow 历史槽位
  const moreOpen = isMobile && !flow && Boolean(rawLocationState?.mobileMore);

  useLayoutEffect(() => {
    if (!isMobile || !moreOpen) return;
    const scrollRoot = document.getElementById('root');
    if (scrollRoot) scrollRoot.scrollTop = 0;
  }, [isMobile, moreOpen]);

  useEffect(() => {
    if (!isMobile && rawLocationState?.mobileMore) {
      const rest = { ...rawLocationState };
      delete rest.mobileMore;
      navigate(`${location.pathname}${location.search}`, {
        replace: true,
        state: Object.keys(rest).length > 0 ? rest : null,
      });
    }
  }, [isMobile, location.pathname, location.search, navigate, rawLocationState]);

  useEffect(() => {
    if (moreOpen) void historyGate.scan().catch(() => undefined);
  }, [moreOpen, historyGate.scan]);

  const syncStatus = useMemo(() => {
    const accounts = historyGate.accounts;
    const countSuffix = accounts.length > 1 ? `（共 ${accounts.length} 个邮箱）` : '';
    if (historyGate.phase === 'running' || historyGate.phase === 'starting' || historyGate.runningTasks.length > 0) {
      return { tone: 'running' as const, text: `正在同步账单邮件…${countSuffix}` };
    }
    if (historyGate.phase === 'unknown' && accounts.length === 0) {
      return { tone: 'muted' as const, text: '正在读取同步状态…' };
    }
    if (accounts.length === 0) {
      return { tone: 'muted' as const, text: '暂未绑定账单邮箱' };
    }
    let latestMs = -1;
    let latestIso: string | null = null;
    for (const acc of accounts) {
      if (!acc.lastSyncAt) continue;
      const ms = Date.parse(acc.lastSyncAt);
      if (!Number.isNaN(ms) && ms > latestMs) {
        latestMs = ms;
        latestIso = acc.lastSyncAt;
      }
    }
    if (!latestIso) {
      return { tone: 'muted' as const, text: `上次同步：暂未同步${countSuffix}` };
    }
    const formatted = displayDate(latestIso, { time: true }).replace(/:\d{2}$/, '');
    return { tone: 'synced' as const, text: `上次同步 ${formatted}${countSuffix}` };
  }, [historyGate.accounts, historyGate.phase, historyGate.runningTasks.length]);
  const mobileActive = (() => {
    if (moreOpen) return 'more';
    if (selected === '/transactions') {
      if (rawLocationState?.billSource?.state?.mobileMore) return 'more';
      const srcPath = rawLocationState?.billSource?.path;
      if (srcPath) {
        const srcKey = routeKey(srcPath.split('?')[0] || '/');
        return MOBILE_MAIN_KEYS.has(srcKey) ? srcKey : 'more';
      }
      return new URLSearchParams(location.search).has('billId') ? '/bills' : 'more';
    }
    return MOBILE_MAIN_KEYS.has(selected) ? selected : 'more';
  })();

  const openMore = () => {
    const liveUsr = (() => {
      const usr = currentHistoryState().usr;
      return usr != null && typeof usr === 'object' ? (usr as Record<string, unknown>) : null;
    })();
    if (moreOpen && Boolean(liveUsr?.mobileMore)) return;
    navigate(`${window.location.pathname}${window.location.search}`, {
      state: { ...(liveUsr ?? {}), mobileMore: true },
    });
  };

  const goTopLevel = (key: string) => {
    if (key === 'more') {
      openMore();
      return;
    }
    navigate(key);
  };

  const openHistoryProgress = () => {
    navigate('/email', { state: { showHistoryProgress: true } });
  };

  const visiblePageHeader = !flow && !moreOpen && pageHeader?.pathname === location.pathname ? pageHeader : null;

  return (
    <MobileShellContext.Provider value={mobileShellValue}>
      <NavigationGuard />
      <UpgradePrompt />
      <div className={`app-shell ${isMobile ? 'app-shell-mobile' : 'app-shell-desktop'}`}><SkinDecorations slot="background" />
        {isMobile ? (
          <header className="mobile-app-header" data-skin-slot="header"><SkinDecorations slot="header" />
            <NavBar
              left={visiblePageHeader && <span className="mobile-header-date">{visiblePageHeader.leadingText}</span>}
              right={visiblePageHeader && (
                <Button type="text" size="small" className="mobile-header-action"
                  data-tour-id={visiblePageHeader.tourId} onClick={visiblePageHeader.onAction}>
                  {visiblePageHeader.actionLabel}
                </Button>
              )}
              backIcon={false}
              back={flow || (!moreOpen && selected === '/transactions')
                ? <Button type="text" className="mobile-nav-back-button" icon={<LeftOutlined />} aria-label="返回" />
                : null}
              onBack={flow?.onBack ?? returnToSource}
            >
              <Typography.Text strong ellipsis>
                {flow?.title ?? (moreOpen ? '更多' : routeTitle(location.pathname))}
              </Typography.Text>
            </NavBar>
          </header>
        ) : (
          <header className="desktop-app-header" data-skin-slot="header">
            <SkinDecorations slot="header" />
            <div className="desktop-app-brand"><span className="desktop-brand-mark" aria-hidden="true"><CreditCardOutlined /></span><Typography.Title level={4} data-skin-slot="brand">{appName}{appVersion && <span className="app-version-suffix">v{appVersion}</span>}</Typography.Title></div>
            <div className="desktop-header-actions">{(historyGate.blocked || historyGate.focusedTask) && <Button onClick={openHistoryProgress}>历史拉取进度</Button>}<ColorModeSwitch /><Button icon={<LogoutOutlined />} type="text" onClick={logout}>
              退出登录
            </Button></div>
          </header>
        )}

        <div className="app-shell-main-row">
          {!isMobile && (
            <aside className="desktop-app-sider" data-skin-slot="sidebar"><SkinDecorations slot="sidebar" />
              <Menu
                mode="inline"
                items={DESKTOP_MENU_ITEMS}
                selectedKeys={[selected]}
                onClick={({ key }) => navigate(key)}
              />
            </aside>
          )}

          <main className="app-shell-content" data-skin-slot="content"><SkinDecorations slot="content" />
            {isMobile && !flow && (historyGate.blocked || historyGate.focusedTask) && (
              <button type="button" className="mobile-history-task-bar" onClick={openHistoryProgress}>
                <span>
                  {(historyGate.phase === 'running' || historyGate.phase === 'starting') && (
                    <><LoadingOutlined spin />{' '}</>
                  )}
                  {historyGate.phase === 'unknown'
                    ? '正在确认历史拉取状态'
                    : historyGate.phase === 'idle' && historyGate.focusedTask && !historyGate.focusedTask.state.running
                      ? historyGate.focusedTask.state.error
                        ? '历史拉取已中断'
                        : '历史拉取已完成'
                      : '历史拉取进行中'}
                </span>
                <span>查看进度</span>
              </button>
            )}

            <div className={moreOpen ? 'route-outlet route-outlet-hidden' : 'route-outlet'}>
              <BillDetailsProvider>{outletReady && <Outlet />}</BillDetailsProvider>
            </div>

            {moreOpen && (
              <section className="mobile-more-page" aria-label="更多功能">
                <div className="mobile-more-brand">
                  <span className="mobile-more-brand-mark" aria-hidden="true">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.95" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="2.5" y="5" width="19" height="14" rx="2.8" />
                      <line x1="2.5" y1="9.5" x2="21.5" y2="9.5" />
                      <line x1="6.5" y1="14.5" x2="10.5" y2="14.5" />
                    </svg>
                  </span>
                  <div className="mobile-more-brand-main">
                    <Typography.Title level={4} data-skin-slot="brand">
                      {appName}
                      {appVersion && <span className="app-version-suffix">v{appVersion}</span>}
                    </Typography.Title>
                    <div className="mobile-more-brand-sub">
                      <span className={`mobile-more-sync-dot is-${syncStatus.tone}`} aria-hidden="true" />
                      <span>{syncStatus.text}</span>
                    </div>
                  </div>
                </div>

                <div className="mobile-more-appearance-card">
                  <span className="mobile-more-row-title">外观模式</span>
                  <div className="mobile-more-appearance">
                    <ColorModeSwitch />
                  </div>
                  <FontSizeControl device="mobile" />
                </div>

                <div className="mobile-more-menu-card">
                  <button
                    type="button"
                    className="mobile-more-item"
                    onClick={() => {
                      const prevSourcePath = (location.state as { billSource?: { path?: string } } | null)?.billSource?.path;
                      const returnPath = selected === '/transactions'
                        ? (prevSourcePath && !prevSourcePath.startsWith('/transactions') ? prevSourcePath : '/')
                        : location.pathname + location.search;
                      navigate('/transactions', {
                        state: {
                          billSource: {
                            path: returnPath,
                            state: { mobileMore: true },
                            popHistory: true,
                          },
                        },
                      });
                    }}
                  >
                    <span className="mobile-more-ico is-blue" aria-hidden="true">
                      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2" />
                        <rect x="9" y="3" width="6" height="4" rx="1" />
                        <line x1="9" y1="12" x2="15" y2="12" />
                        <line x1="9" y1="16" x2="13" y2="16" />
                      </svg>
                    </span>
                    <span className="mobile-more-item-body">
                      <span className="mobile-more-item-title">账单明细</span>
                      <span className="mobile-more-item-sub" aria-hidden="true">按卡片、周期检索消费与入账流水</span>
                    </span>
                    <span className="mobile-more-chevron" aria-hidden="true">›</span>
                  </button>

                  <button
                    type="button"
                    className="mobile-more-item"
                    onClick={() => navigate('/email')}
                  >
                    <span className="mobile-more-ico is-green" aria-hidden="true">
                      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                        <rect x="3" y="5" width="18" height="14" rx="2.2" />
                        <polyline points="3 7 12 13 21 7" />
                      </svg>
                    </span>
                    <span className="mobile-more-item-body">
                      <span className="mobile-more-item-title">邮箱绑定</span>
                      <span className="mobile-more-item-sub" aria-hidden="true">账单邮箱接入、手动同步与日志</span>
                    </span>
                    <span className="mobile-more-chevron" aria-hidden="true">›</span>
                  </button>

                  <button
                    type="button"
                    className="mobile-more-item"
                    onClick={() => navigate('/parsers')}
                  >
                    <span className="mobile-more-ico is-purple" aria-hidden="true">
                      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M9 3h6" />
                        <path d="M10 3v5.4L5.2 17a2 2 0 0 0 1.7 3h10.2a2 2 0 0 0 1.7-3L14 8.4V3" />
                        <line x1="7.5" y1="14" x2="16.5" y2="14" />
                      </svg>
                    </span>
                    <span className="mobile-more-item-body">
                      <span className="mobile-more-item-title">解析器中心</span>
                      <span className="mobile-more-item-sub" aria-hidden="true">银行邮件规则与在线试解析</span>
                    </span>
                    <span className="mobile-more-chevron" aria-hidden="true">›</span>
                  </button>

                  <button
                    type="button"
                    className="mobile-more-item"
                    onClick={() => navigate('/settings')}
                  >
                    <span className="mobile-more-ico is-amber" aria-hidden="true">
                      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                        <circle cx="12" cy="12" r="3" />
                        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
                      </svg>
                    </span>
                    <span className="mobile-more-item-body">
                      <span className="mobile-more-item-title">系统设置</span>
                      <span className="mobile-more-item-sub" aria-hidden="true">推送通知、安全密码、PIN 与主题皮肤</span>
                    </span>
                    <span className="mobile-more-chevron" aria-hidden="true">›</span>
                  </button>
                </div>

                <button
                  type="button"
                  className="mobile-more-logout-btn"
                  onClick={() => void logout()}
                >
                  退出登录
                </button>
              </section>
            )}
          </main>
        </div>

        {isMobile && !flow && (
          <nav className="mobile-bottom-nav" aria-label="主导航" data-skin-slot="footer"><SkinDecorations slot="footer" />
            <TabBar activeKey={mobileActive} onChange={goTopLevel} safeArea>
              {APP_MENU.filter((item) => MOBILE_MAIN_KEYS.has(item.key)).map((item) => (
                <TabBar.Item
                  key={item.key}
                  icon={item.icon}
                  title={(
                    <button
                      type="button"
                      className="mobile-tab-action"
                      data-tour-id={MENU_TOUR_IDS[item.key]}
                      aria-current={mobileActive === item.key ? 'page' : undefined}
                      onClick={(event) => {
                        event.stopPropagation();
                        goTopLevel(item.key);
                      }}
                    >
                      {item.mobileLabel}
                    </button>
                  )}
                />
              ))}
              <TabBar.Item
                key="more"
                icon={<AppstoreOutlined />}
                title={(
                  <button
                    type="button"
                    className="mobile-tab-action"
                    data-tour-id="tour-more"
                    aria-current={mobileActive === 'more' ? 'page' : undefined}
                    onClick={(event) => {
                      event.stopPropagation();
                      goTopLevel('more');
                    }}
                  >
                    更多
                  </button>
                )}
              />
            </TabBar>
          </nav>
        )}
      </div>
    </MobileShellContext.Provider>
  );
}

export function Page({
  title,
  extra,
  mobileExtra,
  mobileHeader,
  children,
  className,
}: {
  title: string;
  extra?: ReactNode;
  mobileExtra?: ReactNode;
  mobileHeader?: Omit<MobilePageHeader, 'id' | 'pathname'>;
  children: ReactNode;
  className?: string;
}) {
  const { isMobile } = useResponsive();
  const { pathname } = useLocation();
  const headerId = useId();
  const registerHeader = useContext(MobileShellContext)?.registerHeader;
  const actionRef = useRef(mobileHeader?.onAction);
  actionRef.current = mobileHeader?.onAction;
  const onHeaderAction = useCallback(() => actionRef.current?.(), []);
  const hasHeader = mobileHeader != null;
  const leadingText = mobileHeader?.leadingText ?? '';
  const actionLabel = mobileHeader?.actionLabel ?? '';
  const tourId = mobileHeader?.tourId;
  // 标题栏复用壳层 NavBar；只同步文案变化，动作始终调用页面当前回调。
  useLayoutEffect(() => {
    if (!isMobile || !hasHeader || !registerHeader) return;
    return registerHeader({ id: headerId, pathname, leadingText, actionLabel, tourId, onAction: onHeaderAction });
  }, [isMobile, hasHeader, registerHeader, headerId, pathname, leadingText, actionLabel, tourId, onHeaderAction]);
  return (
    <div className={`page ${isMobile ? 'page-mobile' : 'page-desktop'} ${className ?? ''}`.trim()}>
      {!isMobile && (
        <div className="page-heading">
          <Typography.Title level={5}>{title}</Typography.Title>
          {extra}
        </div>
      )}
      {isMobile && mobileExtra && <div className="mobile-page-actions">{mobileExtra}</div>}
      {children}
    </div>
  );
}

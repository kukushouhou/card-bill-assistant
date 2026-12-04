import AppRouter from './components/AppRouter';
import {
  Component,
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useState,
  type ComponentType,
  type ErrorInfo,
  type LazyExoticComponent,
  type ReactNode,
} from 'react';
import { Navigate, Route, Routes } from 'react-router';
import { Alert, Button, Result, Space, Spin } from 'antd';
import { ReloadOutlined, SyncOutlined } from './skins/icons';
import { api, ApiError } from './api/client';
import type { AppInfo, SetupStatus } from './api/types';
import { AppNameContext, AppVersionContext, DEFAULT_APP_NAME } from './appName';
import Setup from './pages/Setup';
import Login from './pages/Login';
import Layout from './components/Layout';
import { ResponsiveProvider } from './responsive';
import { HistoryGateProvider } from './historyGate';

type LazyPageLoader = () => Promise<{ default: ComponentType }>;

const loadDashboard: LazyPageLoader = () => import('./pages/Dashboard');
const loadCards: LazyPageLoader = () => import('./pages/Cards');
const loadBills: LazyPageLoader = () => import('./pages/Bills');
const loadTransactions: LazyPageLoader = () => import('./pages/Transactions');
const loadEmail: LazyPageLoader = () => import('./pages/Email');
const loadParserCenter: LazyPageLoader = () => import('./pages/ParserCenter');
const loadSettings: LazyPageLoader = () => import('./pages/Settings');

// 路由切换发生在 React transition 内时，新页面可能先挂起再重试。
// lazy 类型必须跨未提交的重试保持同一引用，否则每次重试都会创建新 Promise 并永久停留在旧页面。
const lazyPageCache = new WeakMap<
  LazyPageLoader,
  Map<number, LazyExoticComponent<ComponentType>>
>();

function getLazyPage(loader: LazyPageLoader, retryKey: number) {
  let versions = lazyPageCache.get(loader);
  if (!versions) {
    versions = new Map();
    lazyPageCache.set(loader, versions);
  }
  let PageComponent = versions.get(retryKey);
  if (!PageComponent) {
    PageComponent = lazy(loader);
    versions.set(retryKey, PageComponent);
  }
  return PageComponent;
}

class PageErrorBoundary extends Component<
  { children: ReactNode; onRetry: () => void },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error('页面加载失败') };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('页面渲染失败', error, info);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <Result
        status="error"
        title="页面暂时无法加载"
        subTitle="网络波动或资源更新可能导致本次加载失败，请重试。"
        extra={(
          <Space wrap>
            <Button
              type="primary"
              icon={<SyncOutlined />}
              style={{ minHeight: 44 }}
              onClick={this.props.onRetry}
            >
              重试
            </Button>
            <Button
              icon={<ReloadOutlined />}
              style={{ minHeight: 44 }}
              onClick={() => window.location.reload()}
            >
              刷新页面
            </Button>
          </Space>
        )}
      />
    );
  }
}

function DeferredPage({ loader }: { loader: LazyPageLoader }) {
  const [retryKey, setRetryKey] = useState(0);
  const PageComponent = useMemo(() => getLazyPage(loader, retryKey), [loader, retryKey]);
  return (
    <PageErrorBoundary key={retryKey} onRetry={() => setRetryKey((key) => key + 1)}>
      <Suspense
        fallback={(
          <div style={{ display: 'grid', minHeight: 180, placeItems: 'center' }}>
            <Spin size="large" />
          </div>
        )}
      >
        <PageComponent />
      </Suspense>
    </PageErrorBoundary>
  );
}

/**
 * 启动状态机：
 * loading → GET /api/setup/status
 *   ├─ installed: true  → 走登录态判断（GET /api/auth/me）
 *   └─ installed: false → 渲染安装向导（全屏，不进 Layout）
 * 应用名从 GET /api/app 加载（APP_NAME 环境变量可自定义）
 */
type Phase = 'loading' | 'setup' | 'ready';

export default function App() {
  const [phase, setPhase] = useState<Phase>('loading');
  const [authed, setAuthed] = useState(false);
  const [appName, setAppName] = useState(DEFAULT_APP_NAME);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [startupError, setStartupError] = useState<string | null>(null);
  const [startupAttempt, setStartupAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setStartupError(null);
    api
      .get<AppInfo>('/api/app')
      .then((info) => {
        if (!active) return;
        // 接口返回空名/异常数据时回退默认名
        const name = typeof info?.name === 'string' && info.name.trim() ? info.name : DEFAULT_APP_NAME;
        setAppName(name);
        setAppVersion(typeof info.version === 'string' && /^\d+\.\d+\.\d+$/.test(info.version) ? info.version : null);
        document.title = name;
      })
      .catch(() => {/* 网络错误等：保持默认名 */});

    api
      .get<SetupStatus>('/api/setup/status')
      .then(async (s) => {
        if (!active) return;
        if (s.dbOk !== true) throw new ApiError(503, '暂时无法读取数据库状态，请稍后重试');
        if (s.installed === false) {
          setPhase('setup');
          return;
        }
        if (s.installed !== true) throw new ApiError(502, '暂时无法确认系统状态，请稍后重试');
        let authenticated = false;
        try {
          await api.get('/api/auth/me');
          authenticated = true;
        } catch {
          authenticated = false;
        }
        if (!active) return;
        setAuthed(authenticated);
        setPhase('ready');
      })
      .catch(error => {
        if (active) setStartupError(error instanceof ApiError ? error.message : '暂时无法连接服务，请稍后重试');
      });
    return () => { active = false; };
  }, [startupAttempt]);

  const content = (() => {
    if (phase === 'loading') {
      return (
        <div style={{ display: 'flex', height: '100vh', alignItems: 'center', justifyContent: 'center' }}>
          {startupError ? <Alert type="warning" showIcon title="连接暂未就绪" description={startupError}
            style={{ width: 'min(480px, calc(100% - 32px))' }}
            action={<Button onClick={() => { setStartupError(null); setStartupAttempt(value => value + 1); }}>重试</Button>} /> : <Spin size="large" description="加载中…">
            <div style={{ width: 120 }} />
          </Spin>}
        </div>
      );
    }

    if (phase === 'setup') {
      // 安装完成后进入正常流程（未登录 → 登录页）
      return <Setup onDone={() => { setAuthed(false); setPhase('ready'); }} />;
    }

    return (
      <AppRouter>
        <Routes>
          <Route
            path="/login"
            element={authed ? <Navigate to="/" replace /> : <Login onSuccess={() => setAuthed(true)} />}
          />
          <Route
            path="/"
            element={
              authed ? (
                <HistoryGateProvider>
                  <Layout onLogout={() => setAuthed(false)} />
                </HistoryGateProvider>
              ) : (
                <Navigate to="/login" replace />
              )
            }
          >
            <Route index element={<DeferredPage loader={loadDashboard} />} />
            <Route path="cards" element={<DeferredPage loader={loadCards} />} />
            <Route path="bills" element={<DeferredPage loader={loadBills} />} />
            <Route path="transactions" element={<DeferredPage loader={loadTransactions} />} />
            <Route path="reminders" element={<Navigate to="/bills?view=today" replace />} />
            <Route path="email" element={<DeferredPage loader={loadEmail} />} />
            <Route path="parsers" element={<DeferredPage loader={loadParserCenter} />} />
            <Route path="settings" element={<DeferredPage loader={loadSettings} />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </AppRouter>
    );
  })();

  return (
    <AppNameContext.Provider value={appName}>
    <AppVersionContext.Provider value={appVersion}>
      <ResponsiveProvider>{content}</ResponsiveProvider>
    </AppVersionContext.Provider>
    </AppNameContext.Provider>
  );
}

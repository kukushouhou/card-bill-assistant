import { useViewState } from '../lib/viewState';
import { displayDate } from '../lib/displayDate';
import AccountForm, { type AccountFormValues, type AccountFormDraft } from '../components/EmailAccountForm';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import {
  Alert,
  App,
  Button,
  Card,
  Checkbox,
  Empty,
  Modal,
  Popconfirm,
  Progress,
  Select,
  Space,
  Spin,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import { CloudDownloadOutlined, HistoryOutlined, PlusOutlined, ReloadOutlined } from '../skins/icons';
import { Virtuoso } from 'react-virtuoso';
import { api, ApiError } from '../api/client';
import type { EmailAccount, HistorySyncState, MailLogRow, PagedMailLogs, ResyncEmailResponse, ResyncEmailScope, SyncSummary } from '../api/types';
import BusinessFlow from '../components/BusinessFlow';
import { Page } from '../components/Layout';
import InfoFields from '../components/InfoFields';
import SettingSwitch from '../components/SettingSwitch';
import { useResponsive, useResetOnModeChange } from '../responsive';
import { useHistoryGate } from '../historyGate';
import {
  InlineConfirm,
  MobileFlow,
  MobilePullToRefresh,
  useCoalescedRefresh,
} from '../components/MobilePrimitives';
import './email.css';

export default function Email() {
  const { message } = App.useApp();
  const { isMobile } = useResponsive();
  const location = useLocation();
  const navigate = useNavigate();
  const historyGate = useHistoryGate();
  const accounts = historyGate.accounts;
  const [activeTab, setActiveTab] = useViewState('email:tab', 'accounts');
  const [editing, setEditing] = useState<EmailAccount | null | undefined>(undefined);
  const [accountDraft, setAccountDraft] = useState<AccountFormDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState<number | null>(null);
  const [resyncing, setResyncing] = useState<number | null>(null);
  const [removing, setRemoving] = useState<number | null>(null);
  const [toggling, setToggling] = useState<number | null>(null);
  const [logs, setLogs] = useState<PagedMailLogs>({ total: 0, page: 1, pageSize: 20, items: [] });
  const [logFilter, setLogFilter] = useViewState<{ accountId?: number; status?: string }>('email:log-filter', {});
  const [syncResult, setSyncResult] = useState<{ accountId: number; summary: SyncSummary } | null>(null);
  const accountsScroll = useRef(0);
  // 默认隐藏未匹配（营销/通知类邮件），勾选后才显示
  const [showUnmatched, setShowUnmatched] = useState(false);
  const [logPage, setLogPage] = useViewState('email:log-page', 1);
  const [logLoading, setLogLoading] = useState(false);
  const [logLoadingMore, setLogLoadingMore] = useState(false);
  const [logLoadFailure, setLogLoadFailure] = useState<{ page: number; message: string } | null>(null);
  const [mobileScrollParent, setMobileScrollParent] = useState<HTMLElement | null>(null);
  const [historyView, setHistoryView] = useState(false);
  const [pendingHistoryAccount, setPendingHistoryAccount] = useState<EmailAccount | null>(null);
  const [resyncTarget, setResyncTarget] = useState<EmailAccount | null>(null);
  const [resyncScope, setResyncScope] = useState<ResyncEmailScope>('3m');
  const [firstBindPrompt, setFirstBindPrompt] = useState<EmailAccount | null>(null);
  const [mobileConfirm, setMobileConfirm] = useState<{
    kind: 'remove';
    account: EmailAccount;
  } | null>(null);
  const accountBusyRef = useRef(false);
  const syncBusyRef = useRef(new Set<number>());
  const resyncBusyRef = useRef(new Set<number>());
  const removeBusyRef = useRef(new Set<number>());
  const toggleBusyRef = useRef(new Set<number>());
  const logRequestsRef = useRef(new Map<string, Promise<void>>());
  const logReplaceRequestRef = useRef<string | null>(null);
  const logAppendRequestRef = useRef<string | null>(null);
  const logScopeVersionRef = useRef(0);
  const logGenerationRef = useRef(0);
  const mobileLoadMoreRequestedRef = useRef(false);
  const completedHistoryRef = useRef<string | null>(null);

  useResetOnModeChange(() => {
    setMobileConfirm(null);
    setLogPage(1);
    setLogs({ total: 0, page: 1, pageSize: 20, items: [] });
    setLogLoadFailure(null);
    mobileLoadMoreRequestedRef.current = false;
    logScopeVersionRef.current += 1;
    logGenerationRef.current += 1;
  });

  useEffect(() => {
    setMobileScrollParent(isMobile ? document.getElementById('root') : null);
  }, [isMobile]);

  const loadAccounts = useCallback(async () => {
    await historyGate.scan({ freshAfterInFlight: true });
  }, [historyGate.scan]);

  const logQueryKey = `${logFilter.accountId ?? ''}:${logFilter.status ?? ''}:${showUnmatched ? 1 : 0}`;
  const latestLogQueryRef = useRef(logQueryKey);
  const previousLogQueryRef = useRef(logQueryKey);
  useLayoutEffect(() => {
    latestLogQueryRef.current = logQueryKey;
    if (previousLogQueryRef.current === logQueryKey) return;
    previousLogQueryRef.current = logQueryKey;
    logScopeVersionRef.current += 1;
    logGenerationRef.current += 1;
    mobileLoadMoreRequestedRef.current = false;
    setLogLoadFailure(null);
    setLogs({ total: 0, page: 1, pageSize: 20, items: [] });
  }, [logQueryKey]);

  const loadLogsPage = useCallback((requestedPage: number, append: boolean) => {
    const requestedQuery = logQueryKey;
    const requestedScopeVersion = logScopeVersionRef.current;
    const requestKey = `${requestedQuery}:${requestedScopeVersion}:${requestedPage}:${append ? 'append' : 'replace'}`;
    const existing = logRequestsRef.current.get(requestKey);
    if (existing) return existing;

    const generation = append ? logGenerationRef.current : ++logGenerationRef.current;
    if (append) {
      logAppendRequestRef.current = requestKey;
      setLogLoadingMore(true);
    } else {
      logReplaceRequestRef.current = requestKey;
      setLogLoading(true);
    }
    setLogLoadFailure((current) => (current?.page === requestedPage ? null : current));

    const pending = (async () => {
      try {
        const q = new URLSearchParams({ page: String(requestedPage), pageSize: '20' });
        if (logFilter.accountId) q.set('accountId', String(logFilter.accountId));
        if (logFilter.status) q.set('status', logFilter.status);
        else if (showUnmatched) q.set('includeUnmatched', '1');
        const nextLogs = await api.get<PagedMailLogs>(`/api/email/logs?${q}`);
        // 筛选、刷新或显示模式变化后，旧范围的迟到响应不得污染新列表。
        if (
          latestLogQueryRef.current !== requestedQuery
          || logScopeVersionRef.current !== requestedScopeVersion
          || logGenerationRef.current !== generation
        ) return;
        setLogs((current) => {
          if (!append) return nextLogs;
          const seen = new Set(current.items.map((item) => item.id));
          const appendedItems = nextLogs.items.filter((item) => !seen.has(item.id));
          return {
            ...nextLogs,
            items: [...current.items, ...appendedItems],
          };
        });
      } catch (error) {
        if (
          latestLogQueryRef.current === requestedQuery
          && logScopeVersionRef.current === requestedScopeVersion
          && logGenerationRef.current === generation
        ) {
          setLogLoadFailure({
            page: requestedPage,
            message: error instanceof ApiError ? error.message : '同步日志加载失败',
          });
        }
        throw error;
      } finally {
        logRequestsRef.current.delete(requestKey);
        if (append && logAppendRequestRef.current === requestKey) {
          logAppendRequestRef.current = null;
          mobileLoadMoreRequestedRef.current = false;
          setLogLoadingMore(false);
        }
        if (!append && logReplaceRequestRef.current === requestKey) {
          logReplaceRequestRef.current = null;
          setLogLoading(false);
        }
      }
    })();
    logRequestsRef.current.set(requestKey, pending);
    return pending;
  }, [logFilter.accountId, logFilter.status, logQueryKey, showUnmatched]);

  const refreshAccounts = useCoalescedRefresh(loadAccounts);
  const refreshLogs = useCallback(async (options?: { freshAfterInFlight?: boolean }) => {
    const requestedPage = isMobile ? 1 : logPage;
    if (isMobile) {
      setLogPage(1);
      mobileLoadMoreRequestedRef.current = false;
    }
    const requestKey = `${logQueryKey}:${logScopeVersionRef.current}:${requestedPage}:replace`;
    const current = logRequestsRef.current.get(requestKey);
    if (current && options?.freshAfterInFlight) {
      await current.catch(() => undefined);
    }
    return loadLogsPage(requestedPage, false);
  }, [isMobile, loadLogsPage, logPage, logQueryKey]);

  useEffect(() => {
    void refreshAccounts().catch(() => undefined);
  }, [refreshAccounts]);
  useEffect(() => {
    void loadLogsPage(logPage, isMobile && logPage > 1).catch(() => undefined);
  }, [isMobile, loadLogsPage, logPage]);

  useEffect(() => {
    const state = (location.state ?? {}) as { showHistoryProgress?: boolean; emailTab?: 'accounts' | 'logs' };
    if (!state.showHistoryProgress && !state.emailTab) return;
    if (state.showHistoryProgress) {
      setEditing(undefined);
      setAccountDraft(null);
      setResyncTarget(null);
      setFirstBindPrompt(null);
      setMobileConfirm(null);
      setHistoryView(true);
    }
    if (state.emailTab === 'logs' || state.emailTab === 'accounts') {
      setActiveTab(state.emailTab);
    }
    const nextState = { ...state };
    delete nextState.showHistoryProgress;
    delete nextState.emailTab;
    navigate(`${location.pathname}${location.search}${location.hash}`, {
      replace: true,
      state: nextState,
    });
  }, [location.hash, location.pathname, location.search, location.state, navigate, setActiveTab]);

  useEffect(() => {
    if (historyGate.focusedTask && !historyGate.focusedTask.state.running) {
      const completionKey = [
        historyGate.focusedTask.account.id,
        historyGate.focusedTask.state.finishedAt ?? '',
        historyGate.focusedTask.state.processed,
      ].join(':');
      if (completedHistoryRef.current === completionKey) return;
      completedHistoryRef.current = completionKey;
      void refreshLogs({ freshAfterInFlight: true }).catch(() => undefined);
    }
  }, [historyGate.focusedTask, refreshLogs]);

  const guardRestricted = () => {
    if (historyGate.mayRunRestrictedAction()) return true;
    message.warning(historyGate.blockedReason);
    return false;
  };

  const submitAccount = async (values: AccountFormValues, test: boolean) => {
    if (accountBusyRef.current || !guardRestricted()) return;
    accountBusyRef.current = true;
    setSaving(true);
    const stage: 'testing' | 'saving' = test ? 'testing' : 'saving';
    try {
      if (test) {
        const r = await api.post<{ mailboxCount: number }>('/api/email/accounts/test', values);
        message.success(`连接成功，收件箱共 ${r.mailboxCount} 封邮件`);
        return;
      }
      if (editing) {
        const { authPassword, ...rest } = values;
        await api.put(`/api/email/accounts/${editing.id}`, authPassword ? values : rest);
        message.success('已保存');
        setEditing(undefined);
        setAccountDraft(null);
        await refreshAccounts({ freshAfterInFlight: true }).catch(() => undefined);
      } else {
        const created = await api.post<{ id: number }>('/api/email/accounts', values);
        await refreshAccounts({ freshAfterInFlight: true }).catch(() => undefined);
        message.success('邮箱已绑定');
        setEditing(undefined);
        setAccountDraft(null);
        setFirstBindPrompt({
          id: created.id,
          email: values.email,
          imapHost: values.imapHost,
          imapPort: values.imapPort,
          tls: values.tls,
          authUser: values.authUser,
          enabled: true,
          lastUid: 0,
          lastSyncAt: null,
          syncDaysBack: 90,
        });
      }
    } catch (err) {
      message.error(err instanceof ApiError ? err.message : stage === 'testing' ? '连接失败' : '保存失败');
    } finally {
      accountBusyRef.current = false;
      setSaving(false);
    }
  };

  const sync = async (id: number) => {
    if (syncBusyRef.current.has(id) || !guardRestricted()) return;
    syncBusyRef.current.add(id);
    setSyncing(id);
    try {
      const s = await api.post<SyncSummary>(`/api/email/accounts/${id}/sync`);
      message.success('同步完成');
      setSyncResult({ accountId: id, summary: s });
      await Promise.allSettled([
        refreshAccounts({ freshAfterInFlight: true }),
        refreshLogs({ freshAfterInFlight: true }),
      ]);
    } catch (err) {
      message.error(err instanceof ApiError ? err.message : '同步失败');
    } finally {
      syncBusyRef.current.delete(id);
      setSyncing((current) => (current === id ? null : current));
    }
  };

  const resync = async (account: EmailAccount, scope: ResyncEmailScope) => {
    const id = account.id;
    if (resyncBusyRef.current.has(id) || !guardRestricted()) return;
    if (scope === 'all') {
      setResyncTarget(null);
      setPendingHistoryAccount(account);
      setHistoryView(true);
      try {
        await historyGate.startHistory(account, { resyncAll: true });
      } catch (err) {
        setHistoryView(false);
        message.error(err instanceof ApiError ? err.message : '启动全量重新同步失败');
      } finally {
        setPendingHistoryAccount(null);
      }
      return;
    }
    resyncBusyRef.current.add(id);
    setResyncing(id);
    try {
      const s = await api.post<ResyncEmailResponse>(`/api/email/accounts/${id}/resync`, { scope });
      setResyncTarget(null);
      if (s.mode === 'sync') {
        message.success('重新同步完成');
        setSyncResult({ accountId: id, summary: s });
      }
      await Promise.allSettled([
        refreshAccounts({ freshAfterInFlight: true }),
        refreshLogs({ freshAfterInFlight: true }),
      ]);
    } catch (err) {
      message.error(err instanceof ApiError ? err.message : '重新同步失败');
    } finally {
      resyncBusyRef.current.delete(id);
      setResyncing((current) => (current === id ? null : current));
    }
  };

  const startHistory = async (account: EmailAccount) => {
    if (!guardRestricted()) return;
    setPendingHistoryAccount(account);
    setHistoryView(true);
    try {
      await historyGate.startHistory(account);
    } catch (err) {
      setHistoryView(false);
      message.error(err instanceof ApiError ? err.message : '启动历史拉取失败');
    } finally {
      setPendingHistoryAccount(null);
    }
  };

  const toggleEnabled = async (account: EmailAccount, enabled: boolean) => {
    if (toggleBusyRef.current.has(account.id) || !guardRestricted()) return;
    toggleBusyRef.current.add(account.id);
    setToggling(account.id);
    try {
      await api.put(`/api/email/accounts/${account.id}/enabled`, { enabled });
      await refreshAccounts({ freshAfterInFlight: true }).catch(() => undefined);
    } catch (err) {
      message.error(err instanceof ApiError ? err.message : '操作失败');
    } finally {
      toggleBusyRef.current.delete(account.id);
      setToggling((current) => (current === account.id ? null : current));
    }
  };

  const remove = async (id: number) => {
    if (removeBusyRef.current.has(id) || !guardRestricted()) return;
    removeBusyRef.current.add(id);
    setRemoving(id);
    try {
      await api.delete(`/api/email/accounts/${id}`);
      message.success('已解绑');
      await Promise.allSettled([
        refreshAccounts({ freshAfterInFlight: true }),
        refreshLogs({ freshAfterInFlight: true }),
      ]);
    } catch (err) {
      message.error(err instanceof ApiError ? err.message : '删除失败');
    } finally {
      removeBusyRef.current.delete(id);
      setRemoving((current) => (current === id ? null : current));
    }
  };

  const refreshPage = async () => {
    const results = await Promise.allSettled([refreshAccounts(), refreshLogs()]);
    if (results.some((result) => result.status === 'rejected')) {
      message.warning('部分数据刷新失败');
      throw new Error('部分数据刷新失败');
    }
  };

  const showLogs = (accountId: number) => {
    accountsScroll.current = document.getElementById('root')?.scrollTop || window.scrollY;
    setLogFilter({ accountId }); setLogPage(1); setActiveTab('logs');
  };
  const returnAccounts = () => {
    setActiveTab('accounts');
    requestAnimationFrame(() => { if (isMobile) document.getElementById('root')?.scrollTo(0, accountsScroll.current); else window.scrollTo(0, accountsScroll.current); });
  };
  const syncFeedback = activeTab === 'accounts' && syncResult ? <Alert className="email-sync-feedback" type="success" showIcon title={'同步完成 · ' + (accounts.find(account => account.id === syncResult.accountId)?.email ?? '邮箱')} description={<InfoFields label="同步结果" items={[
    { label: '新增', value: syncResult.summary.synced },
    { label: '匹配账单', value: syncResult.summary.matched },
    { label: '未匹配', value: syncResult.summary.unmatched },
    ...(syncResult.summary.image > 0 ? [{ label: '图片账单', value: syncResult.summary.image }] : []),
    ...(syncResult.summary.errors > 0 ? [{ label: '解析失败', tone: 'danger' as const, value: syncResult.summary.errors }] : []),
  ]} />} action={<Button onClick={() => showLogs(syncResult.accountId)}>查看日志</Button>} style={{ marginBottom: 16 }} /> : activeTab === 'logs' && logFilter.accountId ? <Button onClick={returnAccounts} style={{ marginBottom: 16 }}>返回邮箱账户</Button> : null;

  const progressTask = historyGate.focusedTask?.state.running
    ? historyGate.focusedTask
    : historyGate.runningTasks[0] ?? historyGate.focusedTask ?? null;
  const historyState: HistorySyncState | null = progressTask?.state ?? null;
  const historyAccount = progressTask?.account ?? pendingHistoryAccount;
  const hasDisplayableHistory =
    historyAccount != null ||
    historyState != null ||
    historyGate.phase === 'starting' ||
    historyGate.phase === 'unknown' ||
    historyGate.progressUnavailable;

  useEffect(() => {
    if (historyView && !hasDisplayableHistory) {
      setHistoryView(false);
    }
  }, [hasDisplayableHistory, historyView]);

  const closeHistoryProgress = () => {
    setHistoryView(false);
    if (!historyState?.running) historyGate.dismissFocusedTask();
  };

  const openEditor = (account: EmailAccount | null) => {
    if (!guardRestricted()) return;
    setAccountDraft(null);
    setEditing(account);
  };

  const closeEditor = () => {
    setAccountDraft(null);
    setEditing(undefined);
  };

  const STATUS_TAG: Record<string, { color: string; text: string }> = {
    matched: { color: 'green', text: '已入账' },
    unmatched: { color: 'default', text: '未匹配' },
    image: { color: 'purple', text: '图片账单' },
    error: { color: 'red', text: '解析失败' },
  };

  const historyProgressContent = historyGate.phase === 'unknown' ? (
    <Alert
      type="warning"
      showIcon
      title="正在确认历史拉取状态"
      description="状态确认完成前，邮箱变更和 IMAP 操作保持禁用。"
      action={<Button onClick={() => void historyGate.scan().catch(() => undefined)}>重试查询</Button>}
    />
  ) : historyGate.progressUnavailable ? (
    <Alert
      type="warning"
      showIcon
      title="先前的任务进度当前不可用"
      description="可查看邮箱账户和同步日志确认已有结果。"
    />
  ) : historyGate.phase === 'starting' ? (
    <div className="mobile-section-loading">
      <Spin description="正在启动历史拉取…"><div style={{ width: 180, height: 60 }} /></Spin>
    </div>
  ) : historyState ? (
    <div className="email-history-progress">
      <div className="email-progress-heading">
        <div><span>处理进度</span><strong>{(historyState.total > 0 ? historyState.processed / historyState.total * 100 : 0).toFixed(1)}%</strong></div>
        <span className="email-progress-count">已处理 <strong>{historyState.processed}</strong> / {historyState.total} 封</span>
      </div>
      <Progress
        percent={historyState.total > 0 ? (historyState.processed / historyState.total) * 100 : 0}
        status={
          historyState.running
            ? 'active'
            : historyState.error
              ? 'exception'
              : historyState.finishedAt || historyState.total > 0
                ? 'success'
                : 'normal'
        }
        showInfo={false}
      />
      <InfoFields label="拉取结果" items={[
        { label: '匹配账单', value: <span className="info-field-unit"><strong>{historyState.matched}</strong><span>封</span></span> },
        { label: '未匹配', value: <span className="info-field-unit"><strong>{historyState.unmatched}</strong><span>封</span></span> },
        ...(historyState.image > 0 ? [{ label: '图片账单', value: <span className="info-field-unit"><strong>{historyState.image}</strong><span>封</span></span> }] : []),
        ...(historyState.errors > 0 ? [{ label: '解析失败', tone: 'danger' as const, value: <span className="info-field-unit"><strong>{historyState.errors}</strong><span>封</span></span> }] : []),
      ]} />
      {historyGate.runningTasks.length > 1 && (
        <Alert
          type="info"
          showIcon
          title={`当前共有 ${historyGate.runningTasks.length} 个历史任务`}
          description={historyGate.runningTasks
            .map((item) => `${item.account.email}：${item.state.processed}/${item.state.total}`)
            .join('；')}
          style={{ marginBottom: 12 }}
        />
      )}
      {historyState.running && (
        <Alert type="info" showIcon title="任务将在后台继续，可离开此页面后从任务条返回查看。" />
      )}
      {historyState.error && (
        <Alert title="历史拉取中断" description={historyState.error} type="error" showIcon />
      )}
    </div>
  ) : (
    <Empty description="当前没有活动的历史拉取任务" image={Empty.PRESENTED_IMAGE_SIMPLE} />
  );

  const openResyncDialog = (account: EmailAccount) => {
    if (!guardRestricted()) return;
    setResyncScope('3m');
    setResyncTarget(account);
  };

  const pullHistoryFromEditor = (account: EmailAccount) => {
    if (!guardRestricted()) return;
    setAccountDraft(null);
    setEditing(undefined);
    void startHistory(account);
  };

  const resyncOptions: Array<{ value: ResyncEmailScope; title: string; desc: string }> = [
    {
      value: '1m',
      title: '最近 1 个月',
      desc: '重新读取并解析近 30 天内的账单与日度消费邮件',
    },
    {
      value: '3m',
      title: '最近 3 个月',
      desc: '重新读取并解析近 90 天内的账单邮件（默认推荐）',
    },
    {
      value: 'all',
      title: '全部邮件',
      desc: '后台全量扫描并重新解析收件箱内全部邮件',
    },
  ];

  const resyncDialogNode = resyncTarget && (
    <BusinessFlow
      title={`重新同步 - ${resyncTarget.email}`}
      width={620}
      onClose={() => {
        if (resyncing !== resyncTarget.id) setResyncTarget(null);
      }}
      footer={
        isMobile ? (
          <div className="mobile-flow-action-row">
            <Button block disabled={resyncing === resyncTarget.id} onClick={() => setResyncTarget(null)}>
              取消
            </Button>
            <Button
              block
              type="primary"
              loading={resyncing === resyncTarget.id}
              onClick={() => void resync(resyncTarget, resyncScope)}
            >
              开始重新同步
            </Button>
          </div>
        ) : (
          <Space>
            <Button disabled={resyncing === resyncTarget.id} onClick={() => setResyncTarget(null)}>
              取消
            </Button>
            <Button
              type="primary"
              loading={resyncing === resyncTarget.id}
              onClick={() => void resync(resyncTarget, resyncScope)}
            >
              开始重新同步
            </Button>
          </Space>
        )
      }
    >
      <div className="email-resync-scope-grid" role="radiogroup" aria-label="重新同步时间范围">
        {resyncOptions.map((opt, idx) => {
          const selected = resyncScope === opt.value;
          const isBusy = resyncing === resyncTarget.id;
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              disabled={isBusy}
              className={`email-resync-scope-card${selected ? ' is-selected' : ''}`}
              onClick={() => {
                if (!isBusy) setResyncScope(opt.value);
              }}
              onKeyDown={(e) => {
                if (isBusy) return;
                let nextIdx = -1;
                if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                  nextIdx = (idx + 1) % resyncOptions.length;
                } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                  nextIdx = (idx - 1 + resyncOptions.length) % resyncOptions.length;
                }
                if (nextIdx >= 0) {
                  e.preventDefault();
                  const nextOpt = resyncOptions[nextIdx]!;
                  setResyncScope(nextOpt.value);
                  const radios = e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
                  radios?.[nextIdx]?.focus();
                }
              }}
            >
              <span className="email-resync-scope-title">
                <span>{opt.title}</span>
                {selected && <span style={{ color: 'var(--primary)' }}>✓</span>}
              </span>
              <span className="email-resync-scope-desc">{opt.desc}</span>
            </button>
          );
        })}
      </div>
      <p className="email-resync-note">
        原地重新解析并更新已有同步记录与账单，不会删除历史同步日志。
      </p>
    </BusinessFlow>
  );

  const firstBindDialogNode = firstBindPrompt && (
    <BusinessFlow
      title="是否拉取历史账单邮件？"
      width={520}
      onClose={() => setFirstBindPrompt(null)}
      footer={
        isMobile ? (
          <div className="mobile-flow-action-row">
            <Button block onClick={() => setFirstBindPrompt(null)}>暂不拉取</Button>
            <Button
              block
              type="primary"
              disabled={historyGate.blocked}
              onClick={() => {
                if (!guardRestricted()) return;
                const target = firstBindPrompt;
                setFirstBindPrompt(null);
                void startHistory(target);
              }}
            >
              立即拉取全部历史
            </Button>
          </div>
        ) : (
          <Space>
            <Button onClick={() => setFirstBindPrompt(null)}>暂不拉取</Button>
            <Button
              type="primary"
              disabled={historyGate.blocked}
              onClick={() => {
                if (!guardRestricted()) return;
                const target = firstBindPrompt;
                setFirstBindPrompt(null);
                void startHistory(target);
              }}
            >
              立即拉取全部历史
            </Button>
          </Space>
        )
      }
    >
      <Typography.Paragraph style={{ marginBottom: 8 }}>
        邮箱 <Typography.Text strong>{firstBindPrompt.email}</Typography.Text> 已成功绑定。
      </Typography.Paragraph>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
        是否立即在后台扫描收件箱内的全部历史账单邮件并自动建卡入账？任务支持后台运行与实时进度查看；若选择暂不拉取，后续也可在「编辑」中随时补拉完整历史邮件。
      </Typography.Paragraph>
    </BusinessFlow>
  );

  if (isMobile && editing !== undefined) {
    return (
      <AccountForm
        initial={editing}
        onOk={submitAccount}
        onCancel={closeEditor}
        confirmLoading={saving}
        disabled={historyGate.blocked}
        accountEnabled={editing?.enabled ?? true}
        onPullHistory={editing ? () => pullHistoryFromEditor(editing) : undefined}
        draft={accountDraft}
        onDraftChange={setAccountDraft}
      />
    );
  }

  if (isMobile && mobileConfirm) {
    const { account } = mobileConfirm;
    return (
      <MobileFlow title="确认操作" onBack={() => setMobileConfirm(null)}>
        <InlineConfirm
          title={`解绑 ${account.email}？`}
          description="解绑会删除该邮箱账户与全部同步日志，不会删除卡片和账单；依赖该账户或日志的历史交易明细将无法再实时读取。此操作不可恢复。"
          confirmText="解绑邮箱"
          danger
          loading={removing === account.id}
          onCancel={() => setMobileConfirm(null)}
          onConfirm={() => {
            setMobileConfirm(null);
            void remove(account.id);
          }}
        />
      </MobileFlow>
    );
  }

  if (isMobile && historyView) {
    return (
      <MobileFlow
        title="历史拉取进度"
        onBack={closeHistoryProgress}
        footer={<Button block onClick={closeHistoryProgress}>返回邮箱绑定</Button>}
      >
        <MobilePullToRefresh onRefresh={refreshPage}>
          {historyAccount && <Typography.Title level={5}>{historyAccount.email}</Typography.Title>}
          {historyProgressContent}
        </MobilePullToRefresh>
      </MobileFlow>
    );
  }

  if (isMobile) {
    const accountList = (
      <div className="mobile-email-list">
        {historyGate.blocked && (
          <Alert
            type="warning"
            showIcon
            title={historyGate.blockedReason}
            description="账户与日志仍可查看，邮箱变更、同步和其他 IMAP 操作暂不可用。"
            action={<Button onClick={() => setHistoryView(true)}>查看进度</Button>}
          />
        )}
        {accounts.length === 0 ? (
          <Empty description="尚未绑定邮箱，绑定后可自动同步信用卡账单" image={Empty.PRESENTED_IMAGE_SIMPLE} />
        ) : (
          accounts.map((account) => (
            <Card key={account.id} className="mobile-entity-card" size="small">
              <div className="mobile-entity-heading">
                <div>
                  <Typography.Text strong>{account.email}</Typography.Text>
                  <Typography.Text type="secondary">
                    {account.imapHost}:{account.imapPort}{account.tls ? ' · SSL' : ''}
                  </Typography.Text>
                </div>
                <SettingSwitch
                  className="mobile-email-switch"
                  checked={account.enabled}
                  aria-label={`${account.email} 邮箱同步${account.enabled ? '已启用' : '已停用'}`}
                  loading={toggling === account.id}
                  disabled={historyGate.blocked || toggling === account.id}
                  onChange={(enabled) => void toggleEnabled(account, enabled)}
                />
              </div>
              <InfoFields plain className="email-account-facts" items={[{ label: '上次同步', value: account.lastSyncAt ? displayDate(account.lastSyncAt, { time: true }) : '从未' }]} />
              <div className="mobile-action-grid">
                <Button
                  type="primary"
                  ghost
                  loading={syncing === account.id}
                  disabled={!account.enabled || historyGate.blocked || syncing === account.id || resyncing === account.id}
                  onClick={() => void sync(account.id)}
                >
                  同步
                </Button>
                <Button
                  disabled={!account.enabled || historyGate.blocked || syncing === account.id || resyncing === account.id}
                  loading={resyncing === account.id}
                  onClick={() => openResyncDialog(account)}
                >
                  重新同步
                </Button>
                <Button
                  disabled={historyGate.blocked}
                  onClick={() => {
                    openEditor(account);
                  }}
                >
                  编辑
                </Button>
                <Button
                  className="mobile-email-account-unbind"
                  danger
                  loading={removing === account.id}
                  disabled={historyGate.blocked || removing === account.id || syncing === account.id || resyncing === account.id}
                  onClick={() => setMobileConfirm({ kind: 'remove', account })}
                >
                  解绑
                </Button>
              </div>
            </Card>
          ))
        )}
      </div>
    );

    const logList = (
      <div className="mobile-email-logs">
        <div className="mobile-filter-stack">
          <Select
            allowClear
            placeholder="全部账户"
            value={logFilter.accountId}
            onChange={(value) => {
              setLogPage(1);
              mobileLoadMoreRequestedRef.current = false;
              setLogFilter((filter) => ({ ...filter, accountId: value }));
            }}
            options={accounts.map((account) => ({ value: account.id, label: account.email }))}
          />
          <Select
            allowClear
            placeholder="全部状态"
            value={logFilter.status}
            onChange={(value) => {
              setLogPage(1);
              mobileLoadMoreRequestedRef.current = false;
              setLogFilter((filter) => ({ ...filter, status: value }));
            }}
            options={Object.entries(STATUS_TAG).map(([value, item]) => ({ value, label: item.text }))}
          />
          <Checkbox
            checked={showUnmatched}
            onChange={(event) => {
              setLogPage(1);
              mobileLoadMoreRequestedRef.current = false;
              setShowUnmatched(event.target.checked);
            }}
          >
            显示未匹配
          </Checkbox>
        </div>
        {logLoadFailure?.page === 1 && (
          <Alert
            type="error"
            showIcon
            title="同步日志加载失败"
            description={logLoadFailure.message}
            action={(
              <Button
                size="small"
                onClick={() => void loadLogsPage(1, false).catch(() => undefined)}
              >
                重试
              </Button>
            )}
          />
        )}
        {logLoading && logs.items.length === 0 ? (
          <div className="mobile-section-loading"><Spin /></div>
        ) : logs.items.length === 0 ? (
          logLoadFailure?.page === 1
            ? null
            : <Empty description="暂无同步日志" image={Empty.PRESENTED_IMAGE_SIMPLE} />
        ) : !mobileScrollParent ? (
          <div className="mobile-section-loading" aria-label="正在准备同步日志列表"><Spin size="small" /></div>
        ) : (
          <Virtuoso
            aria-label="同步日志列表"
            customScrollParent={mobileScrollParent}
            data={logs.items}
            increaseViewportBy={{ top: 320, bottom: 640 }}
            computeItemKey={(_, log) => log.id}
            endReached={() => {
              if (
                mobileLoadMoreRequestedRef.current
                || logLoadingMore
                || logLoadFailure
                || logs.items.length >= logs.total
              ) return;
              mobileLoadMoreRequestedRef.current = true;
              setLogPage(logs.page + 1);
            }}
            itemContent={(_, log) => (
              <div style={{ paddingBottom: 12 }}>
                <Card className="mobile-entity-card" size="small">
                  <div className="mobile-entity-heading">
                    <Typography.Text strong>{log.subject || '（无主题）'}</Typography.Text>
                    <Tag color={STATUS_TAG[log.status]?.color}>{STATUS_TAG[log.status]?.text ?? log.status}</Tag>
                  </div>
                  <Typography.Text type="secondary">{log.fromAddress}</Typography.Text>
                  <Typography.Text type="secondary">{displayDate(log.mailDate, { time: true })}</Typography.Text>
                  <Typography.Text>解析器：{log.parserId || '-'}</Typography.Text>
                  {log.error && <Typography.Text type="danger">{log.error}</Typography.Text>}
                </Card>
              </div>
            )}
            components={{
              Footer: () => (
                <div style={{ padding: '2px 0 14px', textAlign: 'center' }}>
                  {logLoadFailure && logLoadFailure.page > 1 ? (
                    <Button
                      onClick={() => {
                        mobileLoadMoreRequestedRef.current = true;
                        void loadLogsPage(logLoadFailure.page, true).catch(() => undefined);
                      }}
                    >
                      加载失败，点击重试
                    </Button>
                  ) : logLoadingMore ? (
                    <Space size={8}><Spin size="small" /><Typography.Text type="secondary">正在加载更多</Typography.Text></Space>
                  ) : logs.items.length < logs.total ? (
                    <Typography.Text type="secondary">继续上滑自动加载</Typography.Text>
                  ) : (
                    <Typography.Text type="secondary">共 {logs.total} 条 · 已全部加载</Typography.Text>
                  )}
                </div>
              ),
            }}
          />
        )}
      </div>
    );

    return (
      <>
        <Page title="邮箱绑定">
          <MobilePullToRefresh onRefresh={refreshPage}>
            <div className="mobile-page-actions">
            <Button
              type="primary"
              icon={<PlusOutlined />}
              disabled={historyGate.blocked}
              onClick={() => {
                openEditor(null);
              }}
            >
              绑定邮箱
            </Button>
            </div>
            {syncFeedback}
            <Tabs
              activeKey={activeTab}
              onChange={(key) => {
                if (key === 'logs' && activeTab !== 'logs' && logPage > 1) {
                  logScopeVersionRef.current += 1;
                  logGenerationRef.current += 1;
                  mobileLoadMoreRequestedRef.current = false;
                  setLogLoadFailure(null);
                  setLogs({ total: 0, page: 1, pageSize: 20, items: [] });
                  setLogPage(1);
                }
                setActiveTab(key);
              }}
              items={[
                { key: 'accounts', label: '邮箱账户', children: accountList },
                { key: 'logs', label: '同步日志', children: logList },
              ]}
            />
          </MobilePullToRefresh>
        </Page>
        {resyncDialogNode}
        {firstBindDialogNode}
      </>
    );
  }

  return (
    <Page
      title="邮箱绑定"
      extra={
        <Space>
          <Button icon={<ReloadOutlined />} onClick={() => void refreshPage()}>
            刷新
          </Button>
          <Button
            type="primary"
            icon={<PlusOutlined />}
            disabled={historyGate.blocked}
            onClick={() => {
              openEditor(null);
            }}
          >
            绑定邮箱
          </Button>
        </Space>
      }
    >
      {historyGate.blocked && (
        <Alert
          type="warning"
          showIcon
          title={historyGate.blockedReason}
          description="邮箱变更、同步和其他用户触发的 IMAP 操作暂不可用；账户、日志和任务状态仍可查看。"
          style={{ marginBottom: 12 }}
        />
      )}
      {syncFeedback}
      <Tabs
        activeKey={activeTab}
        onChange={setActiveTab}
        items={[
          {
            key: 'accounts',
            label: '邮箱账户',
            children: (
              <Table<EmailAccount>
                className="email-account-table"
                tableLayout="fixed"
                rowKey="id"
                dataSource={accounts}
                pagination={false}
                locale={{ emptyText: '尚未绑定邮箱，绑定后可自动同步信用卡账单' }}
                columns={[
                  { title: '邮箱', dataIndex: 'email', render: (value, r) => <div className="email-account-identity"><span>{value}</span><span className="email-account-host">{r.imapHost}:{r.imapPort}{r.tls ? ' (SSL)' : ''}</span></div> },
                  { title: 'IMAP', key: 'imap', width: 200, responsive: ['xl'], render: (_, r) => `${r.imapHost}:${r.imapPort}${r.tls ? ' (SSL)' : ''}` },
                  {
                    title: '上次同步',
                    dataIndex: 'lastSyncAt',
                    width: 140,
                    render: (v) => (v ? displayDate(v, { time: true }) : '从未'),
                  },
                  {
                    title: '启用',
                    dataIndex: 'enabled',
                    width: 80,
                    render: (v, r) => (
                      <SettingSwitch
                        checked={v}
                        aria-label={`${r.email} 邮箱同步${v ? '已启用' : '已停用'}`}
                        loading={toggling === r.id}
                        disabled={historyGate.blocked || toggling === r.id}
                        onChange={(e) => void toggleEnabled(r, e)}
                      />
                    ),
                  },
                  {
                    title: '操作',
                    key: 'op',
                    width: 325,
                    render: (_, r) => (
                      <Space size={6} wrap>
                        <Button
                          size="small"
                          type="primary"
                          ghost
                          icon={<CloudDownloadOutlined />}
                          loading={syncing === r.id}
                          disabled={!r.enabled || historyGate.blocked || syncing === r.id || resyncing === r.id}
                          onClick={() => void sync(r.id)}
                        >
                          同步
                        </Button>
                        <Button
                          size="small"
                          icon={<HistoryOutlined />}
                          loading={resyncing === r.id}
                          disabled={!r.enabled || historyGate.blocked || syncing === r.id || resyncing === r.id}
                          onClick={() => openResyncDialog(r)}
                        >
                          重新同步
                        </Button>
                        <Button
                          size="small"
                          disabled={historyGate.blocked}
                          onClick={() => {
                            openEditor(r);
                          }}
                        >
                          编辑
                        </Button>
                        <Popconfirm
                          title={`解绑 ${r.email}？`}
                          description="解绑会删除该邮箱账户与全部同步日志，不会删除卡片和账单；依赖该账户或日志的历史交易明细将无法再实时读取。"
                          onConfirm={() => void remove(r.id)}
                        >
                          <Button
                            size="small"
                            danger
                            loading={removing === r.id}
                            disabled={historyGate.blocked || removing === r.id || syncing === r.id || resyncing === r.id}
                          >
                            解绑
                          </Button>
                        </Popconfirm>
                      </Space>
                    ),
                  },
                ]}
              />
            ),
          },
          {
            key: 'logs',
            label: '同步日志',
            children: (
              <>
                <Space style={{ marginBottom: 12 }} wrap>
                  <Select
                    allowClear
                    placeholder="全部账户"
                    style={{ width: 220 }}
                    value={logFilter.accountId}
                    onChange={(v) => {
                      setLogPage(1);
                      setLogFilter((f) => ({ ...f, accountId: v }));
                    }}
                    options={accounts.map((a) => ({ value: a.id, label: a.email }))}
                  />
                  <Select
                    allowClear
                    placeholder="全部状态"
                    style={{ width: 140 }}
                    value={logFilter.status}
                    onChange={(v) => {
                      setLogPage(1);
                      setLogFilter((f) => ({ ...f, status: v }));
                    }}
                    options={Object.entries(STATUS_TAG).map(([value, v]) => ({ value, label: v.text }))}
                  />
                  <Checkbox
                    checked={showUnmatched}
                    onChange={(e) => {
                      setLogPage(1);
                      setShowUnmatched(e.target.checked);
                    }}
                  >
                    显示未匹配
                  </Checkbox>
                </Space>
                <Table<MailLogRow>
                  tableLayout="fixed"
                  scroll={{ x: 1000 }}
                  rowKey="id"
                  loading={logLoading}
                  dataSource={logs.items}
                  size="small"
                  pagination={{
                    current: logs.page,
                    pageSize: logs.pageSize,
                    total: logs.total,
                    onChange: setLogPage,
                    showTotal: (t) => `共 ${t} 条`,
                  }}
                  columns={[
                    {
                      title: '时间',
                      dataIndex: 'mailDate',
                      width: 150,
                      render: (v) => displayDate(v, { time: true }),
                    },
                    { title: '发件人', dataIndex: 'fromAddress', width: 200, ellipsis: true },
                    { title: '主题', dataIndex: 'subject', ellipsis: true },
                    {
                      title: '状态',
                      dataIndex: 'status',
                      width: 90,
                      render: (v) => <Tag color={STATUS_TAG[v]?.color}>{STATUS_TAG[v]?.text ?? v}</Tag>,
                    },
                    { title: '解析器', dataIndex: 'parserId', width: 90, render: (v) => v || '-' },
                    {
                      title: '错误',
                      dataIndex: 'error',
                      width: 200,
                      ellipsis: true,
                      render: (v) => (v ? <Typography.Text type="danger">{v}</Typography.Text> : '-'),
                    },
                  ]}
                />
              </>
            ),
          },
        ]}
      />

      {editing !== undefined && (
        <AccountForm
          initial={editing}
          onOk={submitAccount}
          onCancel={closeEditor}
          confirmLoading={saving}
          disabled={historyGate.blocked}
          accountEnabled={editing?.enabled ?? true}
          onPullHistory={editing ? () => pullHistoryFromEditor(editing) : undefined}
          draft={accountDraft}
          onDraftChange={setAccountDraft}
        />
      )}

      {resyncDialogNode}
      {firstBindDialogNode}

      {historyView && (historyAccount != null || historyGate.phase === 'unknown' || historyGate.progressUnavailable) && (
        <Modal
          title={historyAccount ? `历史拉取 - ${historyAccount.email}` : '历史拉取进度'}
          open={
            historyState != null ||
            historyGate.phase === 'starting' ||
            historyGate.phase === 'unknown' ||
            historyGate.progressUnavailable
          }
          onCancel={closeHistoryProgress}
          footer={<Button onClick={closeHistoryProgress}>返回邮箱绑定</Button>}
          closable
          mask={{ closable: false }}
        >
          {historyProgressContent}
        </Modal>
      )}
    </Page>
  );
}

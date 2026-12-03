import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { DashboardTourTipKey } from '../api/types';
import { computeUnseenTourSteps, type TourStepDef } from '../lib/dashboardConfig';

export interface DashboardTourProps {
  isMobile: boolean;
  seenTips: DashboardTourTipKey[];
  enabled: boolean;
  onMarkSeen: (keys: DashboardTourTipKey[]) => void;
}

interface CutoutRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

function hasBlockingDialog(): boolean {
  if (typeof document === 'undefined') return false;
  if (document.documentElement.dataset.upgradeActive === '1') return true;
  if (document.querySelector('.mobile-more-page')) return true;
  const dialogs = document.querySelectorAll(
    '[role="dialog"], .ant-modal-wrap, .ant-drawer-open, .adm-popup, .adm-center-popup, .adm-mask, .mobile-flow-screen',
  );
  for (const node of Array.from(dialogs)) {
    if ((node as HTMLElement).dataset?.dashboardTour === 'true') continue;
    const el = node as HTMLElement;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    if (el.classList.contains('ant-modal-wrap') && !el.querySelector('.ant-modal')) continue;
    return true;
  }
  return false;
}

function isVisibleElement(el: HTMLElement): boolean {
  if (el.closest('.route-outlet-hidden')) return false;
  const style = window.getComputedStyle(el);
  return style.display !== 'none' && style.visibility !== 'hidden';
}

function resolveTargetElement(selector: string): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const candidates = Array.from(document.querySelectorAll<HTMLElement>(selector)).filter((el) => {
    if (el.closest('.route-outlet-hidden')) return false;
    const style = window.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden';
  });
  if (candidates.length === 0) return null;
  const visible = candidates.find((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });
  const raw = visible ?? candidates[0];
  const menuItem = raw.closest<HTMLElement>('.ant-menu-item');
  if (menuItem) return menuItem;
  const tabItem = raw.closest<HTMLElement>('.adm-tab-bar-item, .mobile-tab-item');
  if (tabItem) return tabItem;
  if (raw.classList.contains('mobile-tab-action') && raw.parentElement?.parentElement) {
    return raw.parentElement.parentElement;
  }
  return raw;
}

function collectStepKeys(steps: ReadonlyArray<TourStepDef>): DashboardTourTipKey[] {
  const set = new Set<DashboardTourTipKey>();
  for (const s of steps) {
    set.add(s.key);
    if (s.alsoMarks) {
      for (const extra of s.alsoMarks) set.add(extra);
    }
  }
  return Array.from(set);
}

export function DashboardTour({ isMobile, seenTips, enabled, onMarkSeen }: DashboardTourProps) {
  const [dialogBlocked, setDialogBlocked] = useState<boolean>(() => hasBlockingDialog());
  const [sessionSteps, setSessionSteps] = useState<TourStepDef[] | null>(null);
  const [stepIdx, setStepIdx] = useState(0);
  const [rect, setRect] = useState<CutoutRect | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const [popSize, setPopSize] = useState<{ width: number; height: number }>({ width: 280, height: 132 });
  const lastDeviceRef = useRef<boolean>(isMobile);

  const restoreFocusAfterTour = useCallback(() => {
    if (typeof document === 'undefined') return;
    const candidate = prevFocusRef.current;
    prevFocusRef.current = null;
    window.requestAnimationFrame(() => {
      if (hasBlockingDialog()) return;
      if (candidate && candidate.isConnected && isVisibleElement(candidate)) {
        candidate.focus({ preventScroll: true });
        return;
      }
      const fallbackBtn = resolveTargetElement('[data-tour-id="tour-customize"]');
      fallbackBtn?.focus({ preventScroll: true });
    });
  }, []);

  const unseenSteps = useMemo(() => computeUnseenTourSteps(isMobile, seenTips), [isMobile, seenTips]);
  const hasCandidateSteps = unseenSteps.length > 0 || (sessionSteps != null && sessionSteps.length > 0);

  useEffect(() => {
    if (typeof document === 'undefined' || !enabled || !hasCandidateSteps) return;
    const check = () => setDialogBlocked(hasBlockingDialog());
    check();
    const obs = new MutationObserver(check);
    obs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-upgrade-active'],
    });
    obs.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'class'],
    });
    return () => obs.disconnect();
  }, [enabled, hasCandidateSteps]);

  const canShow = enabled && !dialogBlocked;

  useEffect(() => {
    if (lastDeviceRef.current !== isMobile) {
      lastDeviceRef.current = isMobile;
      setSessionSteps(null);
      setStepIdx(0);
    }
  }, [isMobile]);

  useEffect(() => {
    if (!canShow) {
      if (sessionSteps !== null) {
        setSessionSteps(null);
        setStepIdx(0);
      }
      return;
    }
    if (sessionSteps === null && unseenSteps.length > 0) {
      if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
        prevFocusRef.current = document.activeElement;
      }
      setSessionSteps(unseenSteps);
      setStepIdx(0);
    }
  }, [canShow, sessionSteps, unseenSteps]);

  const currentStep = sessionSteps && stepIdx < sessionSteps.length ? sessionSteps[stepIdx] : null;

  const updateMeasure = useCallback(() => {
    if (!currentStep) {
      setRect(null);
      return;
    }
    const target = resolveTargetElement(currentStep.targetSelector);
    if (!target) {
      setRect(null);
      return;
    }
    const r = target.getBoundingClientRect();
    const pad = 5;
    const nextRect = {
      top: Math.max(2, r.top - pad),
      left: Math.max(2, r.left - pad),
      width: Math.max(28, r.width + pad * 2),
      height: Math.max(24, r.height + pad * 2),
    };
    setRect((prev) =>
      prev && prev.top === nextRect.top && prev.left === nextRect.left
        && prev.width === nextRect.width && prev.height === nextRect.height
        ? prev
        : nextRect,
    );
    if (popRef.current) {
      const pr = popRef.current.getBoundingClientRect();
      if (pr.width > 0 && pr.height > 0) {
        setPopSize((prev) =>
          prev.width === pr.width && prev.height === pr.height
            ? prev
            : { width: pr.width, height: pr.height },
        );
      }
    }
  }, [currentStep]);

  // 仅在步骤切换时做一次性定位滚动（避让手机吸顶顶栏与底栏），持续测量时不抢夺用户滚动手势
  useLayoutEffect(() => {
    if (!currentStep) {
      setRect(null);
      return;
    }
    const target = resolveTargetElement(currentStep.targetSelector);
    if (target && window.innerHeight > 0 && typeof target.scrollIntoView === 'function') {
      const r = target.getBoundingClientRect();
      const topSafe = isMobile ? 56 : 12;
      const bottomSafe = isMobile ? 72 : 12;
      if (r.width > 0 && r.height > 0 && (r.top < topSafe || r.bottom > window.innerHeight - bottomSafe)) {
        target.scrollIntoView({ block: 'center', inline: 'nearest' });
      }
    }
    // 数据加载、滚动条和皮肤切换都可能只移动目标而不改变其尺寸。
    // 引导显示期间逐帧测量实际位置，仅在几何变化时更新；结束后停止跟踪。
    let raf: number;
    const trackPosition = () => {
      updateMeasure();
      raf = window.requestAnimationFrame(trackPosition);
    };
    trackPosition();
    return () => {
      window.cancelAnimationFrame(raf);
    };
  }, [currentStep, isMobile, updateMeasure]);

  const hasRect = rect !== null;
  useLayoutEffect(() => {
    if (!hasRect || !popRef.current) return;
    const pr = popRef.current.getBoundingClientRect();
    if (pr.width > 0 && pr.height > 0) {
      setPopSize((prev) =>
        Math.abs(prev.width - pr.width) > 1 || Math.abs(prev.height - pr.height) > 1
          ? { width: pr.width, height: pr.height }
          : prev,
      );
    }
  }, [currentStep, hasRect]);

  useEffect(() => {
    if (!canShow || !sessionSteps || !currentStep || !hasRect) return;
    if (popRef.current && typeof document !== 'undefined' && !popRef.current.contains(document.activeElement)) {
      popRef.current.focus({ preventScroll: true });
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (hasBlockingDialog()) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onMarkSeen(collectStepKeys(sessionSteps));
        setSessionSteps(null);
        setStepIdx(0);
        restoreFocusAfterTour();
        return;
      }
      if (e.key === 'Tab' && popRef.current) {
        const focusables = Array.from(
          popRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'),
        ).filter(isVisibleElement);
        if (focusables.length === 0) return;
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (!active || !popRef.current.contains(active) || active === first || active === popRef.current) {
            e.preventDefault();
            last.focus({ preventScroll: true });
          }
        } else if (!active || !popRef.current.contains(active) || active === last) {
          e.preventDefault();
          first.focus({ preventScroll: true });
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canShow, currentStep, hasRect, onMarkSeen, restoreFocusAfterTour, sessionSteps]);

  // 用户直接点击高亮目标（例如第一步直接点击「自定义首页」）时，记录当前步已读
  useEffect(() => {
    if (!currentStep || !canShow) return;
    const target = resolveTargetElement(currentStep.targetSelector);
    if (!target) return;
    const onTargetClick = () => {
      onMarkSeen(collectStepKeys([currentStep]));
    };
    target.addEventListener('click', onTargetClick, { capture: true });
    return () => target.removeEventListener('click', onTargetClick, { capture: true });
  }, [currentStep, canShow, onMarkSeen]);

  if (!canShow || !sessionSteps || !currentStep || !rect) return null;

  const total = sessionSteps.length;
  const isLast = stepIdx >= total - 1;

  const handleNext = () => {
    onMarkSeen(collectStepKeys([currentStep]));
    if (isLast) {
      onMarkSeen(collectStepKeys(sessionSteps));
      setSessionSteps(null);
      setStepIdx(0);
      restoreFocusAfterTour();
      return;
    }
    setStepIdx((prev) => prev + 1);
  };

  const handlePrev = () => {
    setStepIdx((prev) => Math.max(0, prev - 1));
  };

  const handleSkip = () => {
    onMarkSeen(collectStepKeys(sessionSteps));
    setSessionSteps(null);
    setStepIdx(0);
    restoreFocusAfterTour();
  };

  const vw = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 800;
  const popW = Math.min(288, Math.max(236, vw - 24));
  const popH = popSize.height || 132;
  const centerX = rect.left + rect.width / 2;
  const centerY = rect.top + rect.height / 2;

  let placement: 'right' | 'top' | 'bottom' = 'bottom';
  if (!isMobile && rect.left + rect.width < 280 && vw > 700) {
    placement = 'right';
  } else if (rect.top > vh * 0.62) {
    placement = 'top';
  }

  let popLeft = 12;
  let popTop = 12;
  let arrowOffset = 24;

  if (placement === 'right') {
    popLeft = Math.min(vw - popW - 12, rect.left + rect.width + 14);
    popTop = Math.max(12, Math.min(vh - popH - 12, centerY - 36));
    arrowOffset = Math.max(16, Math.min(popH - 20, centerY - popTop));
  } else if (placement === 'top') {
    popLeft = Math.max(12, Math.min(vw - popW - 12, centerX - popW / 2));
    popTop = Math.max(12, rect.top - popH - 14);
    arrowOffset = Math.max(18, Math.min(popW - 18, centerX - popLeft));
  } else {
    popLeft = Math.max(12, Math.min(vw - popW - 12, centerX - popW / 2));
    popTop = Math.min(vh - popH - 12, rect.top + rect.height + 14);
    arrowOffset = Math.max(18, Math.min(popW - 18, centerX - popLeft));
  }

  const rightEdge = Math.min(vw, rect.left + rect.width);
  const bottomEdge = Math.min(vh, rect.top + rect.height);

  return createPortal(
    <div className="dtour-root" data-testid="dashboard-tour">
      {/* 四向遮罩：留空聚光目标，允许用户直接看清或点击高亮入口 */}
      <div
        className="dtour-mask"
        style={{ top: 0, left: 0, width: '100vw', height: Math.max(0, rect.top) }}
      />
      <div
        className="dtour-mask"
        style={{ top: rect.top, left: 0, width: Math.max(0, rect.left), height: rect.height }}
      />
      <div
        className="dtour-mask"
        style={{ top: rect.top, left: rightEdge, width: Math.max(0, vw - rightEdge), height: rect.height }}
      />
      <div
        className="dtour-mask"
        style={{ top: bottomEdge, left: 0, width: '100vw', height: Math.max(0, vh - bottomEdge) }}
      />

      <div
        className="dtour-ring"
        style={{
          top: rect.top,
          left: rect.left,
          width: rect.width,
          height: rect.height,
        }}
      />

      <div
        ref={popRef}
        role="dialog"
        tabIndex={-1}
        aria-label={currentStep.title}
        data-dashboard-tour="true"
        data-placement={placement}
        className={`dtour-pop is-${placement}`}
        style={{
          top: popTop,
          left: popLeft,
          width: popW,
        }}
      >
        <span
          className={`dtour-arrow is-${placement}`}
          style={
            placement === 'right'
              ? { top: arrowOffset }
              : { left: arrowOffset }
          }
        />
        <div className="dtour-head">
          <strong className="dtour-title">{currentStep.title}</strong>
          <span className="dtour-step" data-testid="dashboard-tour-step">
            {stepIdx + 1} / {total}
          </span>
        </div>
        <p className="dtour-body">{currentStep.body}</p>
        <div className="dtour-foot">
          <button type="button" className="dtour-skip" onClick={handleSkip}>
            跳过
          </button>
          <div className="dtour-actions">
            {stepIdx > 0 && (
              <button type="button" className="dtour-prev" onClick={handlePrev}>
                上一步
              </button>
            )}
            <button type="button" className="dtour-next" onClick={handleNext}>
              {isLast ? '完成' : '下一步'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

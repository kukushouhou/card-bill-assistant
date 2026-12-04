import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Tour } from 'antd';
import type { DashboardTourTipKey } from '../api/types';
import { computeUnseenTourSteps, type TourStepDef } from '../lib/dashboardConfig';
import { SkinAssetsContext } from '../skins/SkinAssets';

export interface DashboardTourProps {
  isMobile: boolean;
  seenTips: DashboardTourTipKey[];
  enabled: boolean;
  onMarkSeen: (keys: DashboardTourTipKey[]) => void;
}

function hasBlockingDialog(): boolean {
  if (typeof document === 'undefined') return false;
  if (document.documentElement.dataset.upgradeActive === '1') return true;
  if (document.querySelector('.mobile-more-page')) return true;
  const dialogs = document.querySelectorAll(
    '[role="dialog"], .ant-modal-wrap, .ant-drawer-open, .adm-popup, .adm-center-popup, .adm-mask, .mobile-flow-screen',
  );
  for (const node of Array.from(dialogs)) {
    if (node.closest('.dashboard-tour')) continue;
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
  const candidates = Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(isVisibleElement);
  if (!candidates.length) return null;
  const raw = candidates.find((el) => {
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }) ?? candidates[0]!;
  return raw.closest<HTMLElement>('.ant-menu-item, .adm-tab-bar-item, .mobile-tab-item') ?? raw;
}

function collectStepKeys(steps: ReadonlyArray<TourStepDef>): DashboardTourTipKey[] {
  return Array.from(new Set(steps.flatMap((step) => [step.key, ...(step.alsoMarks ?? [])])));
}

/** 只承接业务步骤与已读记录；高亮、遮罩、箭头、定位和键盘翻页交给标准 Tour。 */
export function DashboardTour({ isMobile, seenTips, enabled, onMarkSeen }: DashboardTourProps) {
  const appearance = useContext(SkinAssetsContext);
  const [dialogBlocked, setDialogBlocked] = useState(hasBlockingDialog);
  const [sessionSteps, setSessionSteps] = useState<TourStepDef[] | null>(null);
  const [stepIdx, setStepIdx] = useState(0);
  const [viewportRevision, setViewportRevision] = useState(0);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const lastDeviceRef = useRef(isMobile);
  const unseenSteps = useMemo(() => computeUnseenTourSteps(isMobile, seenTips), [isMobile, seenTips]);
  const hasCandidateSteps = unseenSteps.length > 0 || Boolean(sessionSteps?.length);
  const canShow = enabled && !dialogBlocked;

  useEffect(() => {
    if (!canShow || !hasCandidateSteps) return;
    let frame = 0;
    // 响应式布局会在 resize 后提交；提交完成后让标准 Tour 重新取得目标，不维护自有坐标。
    const onResize = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setViewportRevision((revision) => revision + 1));
    };
    const onAnimationEnd = (event: AnimationEvent) => {
      if (event.target instanceof Element && event.target.matches('.page-mobile')) onResize();
    };
    window.addEventListener('resize', onResize);
    document.addEventListener('animationend', onAnimationEnd, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('animationend', onAnimationEnd, true);
    };
  }, [canShow, hasCandidateSteps]);

  useEffect(() => {
    if (!enabled || !hasCandidateSteps) return;
    const check = () => setDialogBlocked(hasBlockingDialog());
    check();
    const observer = new MutationObserver(check);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-upgrade-active'] });
    observer.observe(document.body, {
      childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'],
    });
    return () => observer.disconnect();
  }, [enabled, hasCandidateSteps]);

  useEffect(() => {
    if (lastDeviceRef.current !== isMobile) {
      lastDeviceRef.current = isMobile;
      setSessionSteps(null);
      setStepIdx(0);
    }
  }, [isMobile]);

  useEffect(() => {
    if (!canShow) {
      setSessionSteps(null);
      setStepIdx(0);
    } else if (sessionSteps === null && unseenSteps.length > 0) {
      if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
        prevFocusRef.current = document.activeElement;
      }
      setSessionSteps(unseenSteps);
      setStepIdx(0);
    }
  }, [canShow, sessionSteps, unseenSteps]);

  const currentStep = sessionSteps?.[stepIdx];

  const restoreFocus = useCallback(() => {
    const previous = prevFocusRef.current;
    prevFocusRef.current = null;
    requestAnimationFrame(() => {
      if (hasBlockingDialog()) return;
      const target = previous?.isConnected && isVisibleElement(previous)
        ? previous
        : resolveTargetElement('[data-tour-id="tour-customize"]');
      target?.focus({ preventScroll: true });
    });
  }, []);

  useEffect(() => {
    if (!canShow || !currentStep) return;
    const target = resolveTargetElement(currentStep.targetSelector);
    const onClick = () => onMarkSeen(collectStepKeys([currentStep]));
    target?.addEventListener('click', onClick, { capture: true });
    return () => target?.removeEventListener('click', onClick, { capture: true });
  }, [canShow, currentStep, onMarkSeen]);

  if (!canShow || !sessionSteps?.length || !currentStep) return null;

  const close = () => {
    onMarkSeen(collectStepKeys(sessionSteps));
    setSessionSteps(null);
    setStepIdx(0);
    restoreFocus();
  };

  return (
    <Tour
      key={`${isMobile}:${appearance?.skin.manifest.id}:${appearance?.variant}:${viewportRevision}`}
      open
      current={stepIdx}
      rootClassName="dashboard-tour"
      zIndex={990}
      gap={{ offset: 5, radius: 10 }}
      arrow={{ pointAtCenter: true }}
      mask={{ color: 'rgba(10, 16, 26, 0.48)' }}
      onClose={close}
      onChange={(next) => {
        if (next > stepIdx) onMarkSeen(collectStepKeys([currentStep]));
        setStepIdx(next);
      }}
      indicatorsRender={() => null}
      actionsRender={(actions) => <><Button type="text" size="small" onClick={close}>跳过</Button>{actions}</>}
      steps={sessionSteps.map((step, index) => ({
        target: resolveTargetElement(step.targetSelector),
        title: (
          <div className="dashboard-tour-title">
            <span>{step.title}</span>
            <span data-testid="dashboard-tour-step">{index + 1} / {sessionSteps.length}</span>
          </div>
        ),
        description: step.body,
        placement: isMobile ? (step.key === 'mob_custom' ? 'bottom' : 'top') : (step.key === 'pc_custom' ? 'bottom' : 'right'),
        style: { width: 320, maxWidth: 'calc(100vw - 24px)' },
        scrollIntoViewOptions: { block: 'center', inline: 'nearest' },
        nextButtonProps: { children: index === sessionSteps.length - 1 ? '完成' : '下一步' },
        prevButtonProps: { children: '上一步' },
      }))}
    />
  );
}

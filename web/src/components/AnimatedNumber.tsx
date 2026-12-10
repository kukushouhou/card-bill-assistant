import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';
import NumberFlow, { NumberFlowGroup, useIsSupported, type Format } from '@number-flow/react';
import {
  compactMoneyParts,
  currencyDisplayPrefix,
  currencyFractionDigits,
  formatMoney,
} from '../lib/money';
import './animated-number.css';

export { NumberFlowGroup };

function joinClassName(...parts: Array<string | undefined>): string | undefined {
  const merged = parts.filter(Boolean).join(' ');
  return merged || undefined;
}

function subscribeReducedMotion(onStoreChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => undefined;
  }
  const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
  mq.addEventListener?.('change', onStoreChange);
  return () => mq.removeEventListener?.('change', onStoreChange);
}

function getReducedMotionSnapshot(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return Boolean(window.matchMedia('(prefers-reduced-motion: reduce)')?.matches);
}

/** 安全检测当前运行环境是否支持滚轮动画且用户未开启减少动态效果。 */
export function useSafeCanAnimate(): boolean {
  const isSupported = useIsSupported();
  const prefersReduced = useSyncExternalStore(
    subscribeReducedMotion,
    getReducedMotionSnapshot,
    () => false,
  );
  return isSupported && !prefersReduced;
}

export interface AnimatedNumberProps {
  value: number;
  minFractionDigits?: number;
  maxFractionDigits?: number;
  useGrouping?: boolean;
  prefix?: string;
  suffix?: string;
  className?: string;
  ariaHidden?: boolean;
}

/**
 * 统一动态数值底层封装：
 * 1. 支持真实浏览器逐位滚轮翻牌，字号完全继承父容器主题变量；
 * 2. 在减少动态效果、不支持 Web Animations 的环境、测试环境或跨文档 iframe 预览中自动回退纯文本。
 */
export function AnimatedNumber({
  value,
  minFractionDigits = 0,
  maxFractionDigits = minFractionDigits,
  useGrouping = true,
  prefix,
  suffix,
  className,
  ariaHidden,
}: AnimatedNumberProps) {
  const canAnimate = useSafeCanAnimate();
  const [crossDocument, setCrossDocument] = useState(false);

  const checkHostDocument = useCallback((node: HTMLElement | null) => {
    if (!node || !node.ownerDocument) return;
    if (typeof document !== 'undefined' && node.ownerDocument !== document) {
      setCrossDocument(true);
    }
  }, []);

  const format = useMemo<Format>(
    () => ({
      useGrouping,
      minimumFractionDigits: minFractionDigits,
      maximumFractionDigits: Math.max(minFractionDigits, maxFractionDigits),
    }),
    [useGrouping, minFractionDigits, maxFractionDigits],
  );

  const fallbackText = useMemo(() => {
    const numText = new Intl.NumberFormat('zh-CN', format).format(value);
    return `${prefix ?? ''}${numText}${suffix ?? ''}`;
  }, [value, format, prefix, suffix]);

  const hasCustomElement =
    typeof customElements !== 'undefined' && Boolean(customElements.get('number-flow-react'));

  if (!canAnimate || crossDocument || !hasCustomElement || !Number.isFinite(value)) {
    return (
      <span
        ref={checkHostDocument}
        className={joinClassName('animated-number-static', className)}
        aria-hidden={ariaHidden || undefined}
      >
        {fallbackText}
      </span>
    );
  }

  return (
    <NumberFlow
      ref={checkHostDocument}
      value={value}
      locales="zh-CN"
      format={format}
      prefix={prefix}
      suffix={suffix}
      className={joinClassName('animated-number-flow', className)}
      aria-hidden={ariaHidden || undefined}
    />
  );
}

export interface AnimatedMoneyProps {
  amount: number;
  currency?: string;
  /** 附加在币种符号前的前缀，例如 "+ "、"剩 " 或 "+" */
  prefix?: string;
  suffix?: string;
  /** 是否省略币种符号仅渲染格式化后的金额数字（如 AmountSummary 独立展示币种符号时） */
  hideCurrencySymbol?: boolean;
  className?: string;
  ariaHidden?: boolean;
}

/** 标准账单金额动态展示，格式与 formatMoney 完全一致。 */
export function AnimatedMoney({
  amount,
  currency = 'CNY',
  prefix = '',
  suffix,
  hideCurrencySymbol = false,
  className,
  ariaHidden,
}: AnimatedMoneyProps) {
  const code = currency.toUpperCase();
  const digits = currencyFractionDigits(code);
  const symbolPrefix = hideCurrencySymbol ? '' : currencyDisplayPrefix(code);
  const fullPrefix = `${prefix}${symbolPrefix}`;

  // 确保无动画回退文本与 formatMoney 精确一致
  if (hideCurrencySymbol || suffix) {
    return (
      <AnimatedNumber
        value={amount}
        minFractionDigits={digits}
        maxFractionDigits={digits}
        useGrouping
        prefix={fullPrefix || undefined}
        suffix={suffix}
        className={className}
        ariaHidden={ariaHidden}
      />
    );
  }

  return (
    <AnimatedNumber
      value={amount}
      minFractionDigits={digits}
      maxFractionDigits={digits}
      useGrouping
      prefix={fullPrefix || formatMoney(0, code).slice(0, 1)}
      className={className}
      ariaHidden={ariaHidden}
    />
  );
}

export interface AnimatedCompactMoneyProps {
  amount: number;
  currency?: string;
  prefix?: string;
  className?: string;
}

/** 紧凑金额动态展示（满 1 万自动折算为“万”并保留对应小数位，未满 1 万同标准金额）。 */
export function AnimatedCompactMoney({
  amount,
  currency = 'CNY',
  prefix = '',
  className,
}: AnimatedCompactMoneyProps) {
  const parts = compactMoneyParts(amount, currency);
  return (
    <AnimatedNumber
      value={parts.value}
      minFractionDigits={parts.fractionDigits}
      maxFractionDigits={parts.fractionDigits}
      useGrouping
      prefix={`${prefix}${parts.prefix}`}
      suffix={parts.suffix || undefined}
      className={className}
    />
  );
}

export interface AnimatedCountProps {
  value: number;
  prefix?: string;
  suffix?: string;
  minFractionDigits?: number;
  maxFractionDigits?: number;
  useGrouping?: boolean;
  className?: string;
}

/** 账单笔数、百分比、卡片张数等统计数值动态展示（默认不加千分位，与原计数文本一致）。 */
export function AnimatedCount({
  value,
  prefix,
  suffix,
  minFractionDigits = 0,
  maxFractionDigits = minFractionDigits,
  useGrouping = false,
  className,
}: AnimatedCountProps) {
  return (
    <AnimatedNumber
      value={value}
      minFractionDigits={minFractionDigits}
      maxFractionDigits={maxFractionDigits}
      useGrouping={useGrouping}
      prefix={prefix}
      suffix={suffix}
      className={className}
    />
  );
}

export default AnimatedMoney;

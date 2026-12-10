import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { formatCompactMoney, formatMoney } from '../lib/money';
import { ResponsiveProvider } from '../responsive';
import { SkinAssetsContext } from '../skins/SkinAssets';
import type { SkinDescriptor } from '../skins/types';
import AmountSummary from './AmountSummary';
import AnimatedMoney, { AnimatedCompactMoney, AnimatedCount } from './AnimatedNumber';
import TransactionBillSummary from './TransactionBillSummary';

const motionMock = vi.hoisted(() => ({
  supported: false,
}));

vi.mock('@number-flow/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@number-flow/react')>();
  return {
    ...actual,
    useIsSupported: () => motionMock.supported,
  };
});

class MockNumberFlowElement extends HTMLElement {
  willUpdate = vi.fn();
  didUpdate = vi.fn();
}

beforeEach(() => {
  motionMock.supported = false;
  if (typeof customElements !== 'undefined' && !customElements.get('number-flow-react')) {
    customElements.define('number-flow-react', MockNumberFlowElement);
  }
});

describe('动态账单金额与统计数字组件', () => {
  it('多币种、零小数币种、正负号及万级紧凑金额与静态格式化口径完全一致', () => {
    const cases: Array<[number, string]> = [
      [0, 'CNY'],
      [3280.5, 'CNY'],
      [-158.2, 'CNY'],
      [1284956.78, 'CNY'],
      [14.6, 'USD'],
      [89305.4, 'HKD'],
      [358900, 'JPY'],
      [50000, 'KRW'],
      [99.5, 'CHF'],
    ];

    for (const [amount, currency] of cases) {
      const { unmount, container } = render(<AnimatedMoney amount={amount} currency={currency} />);
      expect(container.textContent).toBe(formatMoney(amount, currency));
      unmount();
    }

    const compactCases: Array<[number, string, string]> = [
      [9850.5, 'CNY', '¥9,850.50'],
      [12500, 'CNY', '¥1.25万'],
      [-24600, 'CNY', '-¥2.46万'],
      [25000, 'JPY', 'JPY 2.5万'],
      [18000, 'USD', 'USD $1.80万'],
    ];

    for (const [amount, currency, expected] of compactCases) {
      expect(formatCompactMoney(amount, currency)).toBe(expected);
      const { unmount, container } = render(<AnimatedCompactMoney amount={amount} currency={currency} />);
      expect(container.textContent).toBe(expected);
      unmount();
    }
  });

  it('动画可用时挂载 number-flow-react 元素，并在同一记录金额变动时复用实例原地跳动', () => {
    motionMock.supported = true;

    const { container, rerender } = render(
      <div>
        <AnimatedMoney amount={3280.5} currency="CNY" />
        <AnimatedCount value={3} suffix=" 笔待还" />
      </div>,
    );

    const flowNodes = container.querySelectorAll('number-flow-react');
    expect(flowNodes.length).toBe(2);
    const firstMoneyEl = flowNodes[0];

    rerender(
      <div>
        <AnimatedMoney amount={1280.0} currency="CNY" />
        <AnimatedCount value={2} suffix=" 笔待还" />
      </div>,
    );

    const updatedNodes = container.querySelectorAll('number-flow-react');
    expect(updatedNodes[0]).toBe(firstMoneyEl);
    expect((firstMoneyEl as unknown as MockNumberFlowElement).willUpdate).toHaveBeenCalledTimes(1);
    expect((firstMoneyEl as unknown as MockNumberFlowElement).didUpdate).toHaveBeenCalledTimes(1);
  });

  it('在 SkinAssetsContext 全站皮肤上下文中正常挂载 number-flow-react，而在跨文档 iframe Portal 中自动回退纯文本', () => {
    motionMock.supported = true;
    const dummySkin = { id: 'modern' } as unknown as SkinDescriptor;

    const { container: mainContainer, unmount } = render(
      <SkinAssetsContext.Provider value={{ skin: dummySkin, variant: 'desktop-light' }}>
        <AnimatedMoney amount={1280} currency="CNY" />
      </SkinAssetsContext.Provider>,
    );
    expect(mainContainer.querySelectorAll('number-flow-react').length).toBe(1);
    unmount();

    const iframeDoc = document.implementation.createHTMLDocument('skin-preview-iframe');
    const portalHost = iframeDoc.createElement('div');
    iframeDoc.body.appendChild(portalHost);

    render(<AnimatedMoney amount={1280} currency="CNY" />, { container: portalHost });
    expect(portalHost.querySelector('number-flow-react')).toBeNull();
    expect(portalHost.textContent).toBe('¥1,280.00');
  });

  it('AmountSummary 与 TransactionBillSummary 跨层联动更新金额与计数', () => {
    const { rerender } = render(
      <ResponsiveProvider>
        <AmountSummary
          title="待还合计"
          amounts={[
            { currency: 'CNY', amount: 3280.5 },
            { currency: 'USD', amount: 12.6 },
          ]}
          metrics={[{ count: 3, label: '笔账单' }]}
          notices={[{ count: 1, label: '未取得账单' }]}
        />
        <TransactionBillSummary
          bill={{
            billId: 10,
            cardId: 1,
            bankName: '招商银行',
            cardLast4: '3096',
            cards: [{ id: 1, cardLast4: '3096' }],
            period: '2026-12',
            statementDate: '2026-12-05',
            dueDate: '2026-12-23',
            currency: 'CNY',
            amount: 2000,
            minAmount: 200,
            paidStatus: 'partial',
            paidAmount: 500,
            paidAt: null,
            remainingAmount: 1500,
            daysOverdue: null,
            annualFeeAmount: 300,
            mode: 'bill',
          }}
        />
      </ResponsiveProvider>,
    );

    expect(screen.getByText('¥3,280.50')).toBeTruthy();
    expect(screen.getByText('USD $12.60')).toBeTruthy();
    expect(screen.getByText('¥1,500.00')).toBeTruthy();

    rerender(
      <ResponsiveProvider>
        <AmountSummary
          title="待还合计"
          amounts={[{ currency: 'CNY', amount: 1780.5 }]}
          metrics={[{ count: 2, label: '笔账单' }]}
        />
        <TransactionBillSummary
          bill={{
            billId: 10,
            cardId: 1,
            bankName: '招商银行',
            cardLast4: '3096',
            cards: [{ id: 1, cardLast4: '3096' }],
            period: '2026-12',
            statementDate: '2026-12-05',
            dueDate: '2026-12-23',
            currency: 'CNY',
            amount: 2000,
            minAmount: 200,
            paidStatus: 'partial',
            paidAmount: 1200,
            paidAt: null,
            remainingAmount: 800,
            daysOverdue: null,
            annualFeeAmount: 300,
            mode: 'bill',
          }}
        />
      </ResponsiveProvider>,
    );

    expect(screen.getByText('¥1,780.50')).toBeTruthy();
    expect(screen.getByText('¥800.00')).toBeTruthy();
  });
});

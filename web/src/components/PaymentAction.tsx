import { Button, type ButtonProps } from 'antd';
import type { MarkPaidTarget } from './MarkPaidModal';
import { retryPayment, usePaymentOperation } from '../lib/paymentOperations';
import './payment-feedback.css';

/** 只接管本笔账单的动作；失败重试沿用已确认的还款金额。 */
export default function PaymentAction({ target, children, onClick, ...props }: Omit<ButtonProps, 'onClick' | 'target'> & {
  target: MarkPaidTarget;
  onClick: () => void;
}) {
  const operation = usePaymentOperation(target);
  const pending = operation?.status === 'pending';
  return <span className="payment-action" aria-busy={pending}>
    <Button {...props} type={pending ? 'text' : props.type} loading={pending}
      aria-label={pending ? '正在标记' : props['aria-label']}
      disabled={pending || props.disabled}
      onClick={() => operation?.status === 'error' ? retryPayment(target) : onClick()}>
      {pending ? '正在标记' : operation?.status === 'error' ? '重试' : children}
    </Button>
    {operation?.status === 'error' && <span className="payment-feedback-error" role="alert" title={operation.error}>
      {operation.marked ? '已标记，账单更新失败' : '标记失败，请重试'}
    </span>}
  </span>;
}

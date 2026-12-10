import { useEffect, useMemo, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import { Alert, Button, Card, DatePicker, Empty, Input, Segmented, Select, Space, Spin, Table, Tag, Typography } from 'antd';
import { FilterOutlined } from '../skins/icons';
import { Popup } from 'antd-mobile';
import dayjs, { type Dayjs } from 'dayjs';
import { useResource } from '../lib/useResource';
import { useDataChanged } from '../lib/dataChanged';
import { displayDate, displayPeriod } from '../lib/displayDate';
import type { CardRow, PagedTransactions, TransactionRow } from '../api/types';
import { Page } from '../components/Layout';
import AnimatedMoney, { AnimatedCount } from '../components/AnimatedNumber';
import { useResponsive } from '../responsive';
import TransactionBillSummary from '../components/TransactionBillSummary';
import MarkPaidModal, { type MarkPaidTarget } from '../components/MarkPaidModal';
import PaymentAction from '../components/PaymentAction';
import { usePaymentOperation, type PaymentRefresh } from '../lib/paymentOperations';
import './transactions.css';

const { RangePicker } = DatePicker;

function transactionDate(row: TransactionRow): string {
  if (row.transactionDate) {
    return displayDate(row.transactionDate, { time: row.unbilled });
  }
  return row.date?.trim() || '-';
}

function transactionDirection(amount: number) {
  if (amount > 0) return <Tag color="red">支出</Tag>;
  if (amount < 0) return <Tag color="green">入账</Tag>;
  return <Tag>无金额</Tag>;
}

/** 沿用原明细的识别规则：只标记实际收取，排除退还、冲正和减免。 */
function isAnnualFeeTransaction(row: TransactionRow): boolean {
  return row.amount > 0 && /年费/.test(row.description) && !/退|返|冲|免|减/.test(row.description);
}

function transactionDescription(row: TransactionRow) {
  return <>{row.statementShared && <Tag>账户共享明细</Tag>}{isAnnualFeeTransaction(row) && <Tag className="annual-fee-tag">年费</Tag>}{row.description}</>;
}

function hasUsefulOriginalAmount(row: TransactionRow): boolean {
  if (row.originalAmount == null || !row.originalCurrency) return false;
  return row.originalCurrency.toUpperCase() !== row.currency.toUpperCase()
    || Math.abs(row.originalAmount) !== Math.abs(row.amount);
}

function transactionAmount(row: TransactionRow) {
  const isRefund = row.amount < 0;
  return (
    <div className="transaction-amount">
      <Typography.Text type={row.amount > 0 ? 'danger' : isRefund ? 'success' : undefined} strong>
        <AnimatedMoney amount={isRefund ? Math.abs(row.amount) : row.amount} currency={row.currency} prefix={isRefund ? '+' : ''} />
      </Typography.Text>
      {hasUsefulOriginalAmount(row) && (
        <Typography.Text type="secondary" className="transaction-original-amount">
          原币 <AnimatedMoney amount={Math.abs(row.originalAmount!)} currency={row.originalCurrency!} />
        </Typography.Text>
      )}
    </div>
  );
}

export default function Transactions() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  return <Page title="账单明细"><TransactionsContent params={params}
    onParamsChange={next => setParams(next, { replace: true, state: location.state })}
    sourceCardId={location.state?.billSource?.cardId} /></Page>;
}

interface TransactionsContentProps {
  params: URLSearchParams;
  onParamsChange: (params: URLSearchParams) => void;
  sourceCardId?: number;
  onPaid?: PaymentRefresh;
  onPaymentActiveChange?: (active: boolean) => void;
}

/** 独立页面与桌面弹窗共用查询、概况、筛选、分页及还款状态。 */
export function TransactionsContent({ params, onParamsChange, sourceCardId, onPaid, onPaymentActiveChange }: TransactionsContentProps) {
  const { isMobile } = useResponsive();
  const [markTarget, setMarkTarget] = useState<MarkPaidTarget | null>(null);
  const [paymentSaved, setPaymentSaved] = useState(false);
  useEffect(() => {
    onPaymentActiveChange?.(markTarget !== null);
    return () => onPaymentActiveChange?.(false);
  }, [markTarget, onPaymentActiveChange]);
  const replaceParams = (values: Record<string, string>) => {
    setPaymentSaved(false);
    setKeyword('');
    onParamsChange(new URLSearchParams(values));
  };
  const update = (values: Record<string, string | undefined>) => {
    const next = new URLSearchParams(params);
    next.delete('page');
    Object.entries(values).forEach(([key, value]) => value ? next.set(key, value) : next.delete(key));
    onParamsChange(next);
  };
  const bank = params.get('bank') ?? undefined;
  const cardId = params.get('cardId') ? Number(params.get('cardId')) : undefined;
  const dateFrom = params.get('dateFrom');
  const dateTo = params.get('dateTo');
  const dates = useMemo<[Dayjs | null, Dayjs | null] | null>(() => dateFrom || dateTo ? [dateFrom ? dayjs(dateFrom) : null, dateTo ? dayjs(dateTo) : null] : null, [dateFrom, dateTo]);
  const setBank = (value?: string) => update({ bank: value, cardId: undefined });
  const setCardId = (value?: number) => update({ cardId: value ? String(value) : undefined });
  const setDates = (value: [Dayjs | null, Dayjs | null] | null) => update({ dateFrom: value?.[0]?.format('YYYY-MM-DD'), dateTo: value?.[1]?.format('YYYY-MM-DD') });
  const setQuery = (value: string) => update({ q: value });
  const page = Number(params.get('page') ?? 1);
  const setPage = (value: number | ((page: number) => number)) => update({ page: String(typeof value === 'function' ? value(page) : value) });
  const [keyword, setKeyword] = useState(params.get('q') ?? '');
  const [filterOpen, setFilterOpen] = useState(false);
  const [draftBank, setDraftBank] = useState<string>();
  const [draftCardId, setDraftCardId] = useState<number>();
  const [draftDates, setDraftDates] = useState<[Dayjs | null, Dayjs | null] | null>(null);
  const resource = useResource<PagedTransactions>('/api/transactions?' + params.toString());
  const data = resource.data ?? { total: 0, page: 1, pageSize: 20, items: [] };
  const { loading, error } = resource;
  const cardsResource = useResource<CardRow[]>('/api/cards');

  // 升级迁移等全局流程改写业务数据后，挂载中的明细页重新加载。
  useDataChanged(async () => {
    const results = await Promise.all([resource.refresh(), cardsResource.refresh()]);
    return results.every(Boolean);
  });
  const cards = cardsResource.data ?? [];
  const billId = params.get('billId') ?? params.get('scopeBillId');
  const history = params.has('scopeBillId');
  const context = data.context;
  const contextTarget: MarkPaidTarget | null = context && !history ? {
    billId: context.billId, cardId: context.cardId, bankName: context.bankName,
    cardLast4: context.cardLast4, period: context.period, currency: context.currency, amount: context.amount,
    minAmount: context.minAmount, paidStatus: context.paidStatus, paidAmount: context.paidAmount,
    annualFeeAmount: context.annualFeeAmount,
  } : null;
  const paymentOperation = usePaymentOperation(contextTarget);
  const scopedIds = context?.cards.map(card => card.id);
  const noRecords = params.has('q') || params.has('period') || params.has('dateFrom') || params.has('cardId') ? '没有符合筛选条件的明细' : billId && !history ? '该账单暂无明细' : '暂无账单明细';
  const banks = useMemo(() => [...new Set(cards.map((card) => card.bankName))].sort(), [cards]);
  const cardOptions = useMemo(
    () => cards
      .filter((card) => (!bank || card.bankName === bank) && (!billId || scopedIds?.includes(card.id)))
      .map((card) => ({ value: card.id, label: `${card.bankName}（${card.displayLast4}）` })),
    [bank, cards, billId, scopedIds],
  );
  const draftCardOptions = useMemo(
    () => cards
      .filter((card) => (!draftBank || card.bankName === draftBank) && (!billId || scopedIds?.includes(card.id)))
      .map((card) => ({ value: card.id, label: `${card.bankName}（${card.displayLast4}）` })),
    [cards, draftBank, billId, scopedIds],
  );
  const activeCard = useMemo(() => cards.find((card) => card.id === cardId), [cardId, cards]);
  const cardHistory = !billId && cardId != null && sourceCardId === cardId;
  const activeFilterCount = Number(Boolean(bank)) + Number(Boolean(cardId)) + Number(Boolean(dates?.[0] || dates?.[1]));

  const resetPage = () => {};
  const openFilters = () => {
    setDraftBank(bank);
    setDraftCardId(cardId);
    setDraftDates(dates);
    setFilterOpen(true);
  };
  const clearStructuredFilters = () => {
    update({ bank: undefined, cardId: undefined, dateFrom: undefined, dateTo: undefined });
  };
  const desktopFilters = (
    <div className="transaction-filters">
      <Select allowClear placeholder="全部银行" value={bank} options={banks.map((value) => ({ value, label: value }))}
        onChange={(value) => { setBank(value); }} />
      <Select allowClear showSearch optionFilterProp="label" placeholder="全部卡片" value={cardId} options={cardOptions}
        onChange={(value) => { setCardId(value); resetPage(); }} />
      <RangePicker value={dates} onChange={(value) => { setDates(value); resetPage(); }} />
      <Input.Search placeholder="搜索交易描述" value={keyword} allowClear
        onChange={(event) => {
          setKeyword(event.target.value);
          if (!event.target.value) { setQuery(''); resetPage(); }
        }}
        onSearch={(value) => { setQuery(value.trim()); resetPage(); }} />
    </div>
  );
  const mobileFilters = (
    <>
      <div className="transaction-mobile-toolbar">
        <Input.Search
          placeholder="搜索交易描述"
          value={keyword}
          allowClear
          onChange={(event) => {
            setKeyword(event.target.value);
            if (!event.target.value) { setQuery(''); resetPage(); }
          }}
          onSearch={(value) => { setQuery(value.trim()); resetPage(); }}
        />
        <Button icon={<FilterOutlined />} onClick={openFilters}>
          {activeFilterCount > 0 ? <>筛选 <AnimatedCount value={activeFilterCount} /></> : '筛选'}
        </Button>
      </div>
      {activeFilterCount > 0 && (
        <div className="transaction-active-filters" aria-label="已启用筛选条件">
          {bank && <Tag closable onClose={() => { setBank(undefined); resetPage(); }}>{bank}</Tag>}
          {activeCard && (
            <Tag closable onClose={() => { setCardId(undefined); resetPage(); }}>
              卡尾 {activeCard.displayLast4}
            </Tag>
          )}
          {(dates?.[0] || dates?.[1]) && (
            <Tag closable onClose={() => { setDates(null); resetPage(); }}>
              {dates?.[0]?.format('MM-DD') ?? '不限'} 至 {dates?.[1]?.format('MM-DD') ?? '不限'}
            </Tag>
          )}
          <Button type="link" size="small" onClick={clearStructuredFilters}>清除</Button>
        </div>
      )}
      <Popup
        visible={filterOpen}
        position="bottom"
        destroyOnClose
        closeOnMaskClick
        closeOnSwipe
        onClose={() => setFilterOpen(false)}
        bodyClassName="transaction-filter-sheet"
      >
        <section role="dialog" aria-modal="true" aria-labelledby="transaction-filter-title">
          <div className="transaction-filter-sheet-handle" aria-hidden="true" />
          <div className="transaction-filter-sheet-header">
            <Typography.Title id="transaction-filter-title" level={4}>筛选明细</Typography.Title>
            <Button
              type="link"
              onClick={() => {
                setDraftBank(undefined);
                setDraftCardId(undefined);
                setDraftDates(null);
              }}
            >
              清空
            </Button>
          </div>
          <div className="transaction-filter-sheet-fields">
            <label>
              <span>银行</span>
              <Select
                allowClear
                placeholder="全部银行"
                value={draftBank}
                options={banks.map((value) => ({ value, label: value }))}
                onChange={(value) => { setDraftBank(value); setDraftCardId(undefined); }}
              />
            </label>
            <label>
              <span>卡片</span>
              <Select
                allowClear
                showSearch
                optionFilterProp="label"
                placeholder="全部卡片"
                value={draftCardId}
                options={draftCardOptions}
                onChange={setDraftCardId}
              />
            </label>
            <label>
              <span>交易日期</span>
              <RangePicker value={draftDates} onChange={setDraftDates} />
            </label>
          </div>
          <div className="transaction-filter-sheet-actions">
            <Button onClick={() => setFilterOpen(false)}>取消</Button>
            <Button
              type="primary"
              onClick={() => {
                update({ bank: draftBank, cardId: draftCardId ? String(draftCardId) : undefined, dateFrom: draftDates?.[0]?.format('YYYY-MM-DD'), dateTo: draftDates?.[1]?.format('YYYY-MM-DD') });
                setFilterOpen(false);
              }}
            >
              查看结果
            </Button>
          </div>
        </section>
      </Popup>
    </>
  );

  return (
    <div className="transaction-content">
      {cardHistory && <section className="transaction-context" data-skin-slot="summary">
        <div className="transaction-context-heading"><div><h3>{activeCard ? activeCard.bankName + ' · 历史明细' : '卡片历史明细'}</h3>{activeCard && <span>卡尾 {activeCard.displayLast4}</span>}</div></div>
        <div className="transaction-context-controls"><Button onClick={() => replaceParams({})}>查看全部明细</Button></div>
      </section>}
      {billId && <section className="transaction-context" data-skin-slot="summary">
        <div className="transaction-context-heading">
          <div><h3>{context ? context.bankName + ' · ' + (history ? '历史明细' : displayPeriod(context.period)) : '账单明细'}</h3>{context && <span>卡尾 {context.cards.map(card => card.cardLast4).join(' / ')}</span>}</div>
          <div className="transaction-context-actions">
            {contextTarget && <PaymentAction target={contextTarget}
              type={contextTarget.paidStatus === 'paid' ? 'default' : 'primary'} disabled={(loading || !!error) && !paymentOperation}
              onClick={() => setMarkTarget(contextTarget)}>
              {contextTarget.paidStatus === 'paid' ? '调整还款' : '还款'}
            </PaymentAction>}
          </div>
        </div>
        {context && !history && <TransactionBillSummary bill={context} />}
        <div className="transaction-context-controls">
        <Segmented value={history ? 'history' : 'bill'} options={[{ value: 'bill', label: '本账单' }, { value: 'history', label: '历史明细' }]} onChange={value => replaceParams({ [value === 'bill' ? 'billId' : 'scopeBillId']: billId })} />
        {history && <DatePicker picker="month" aria-label="账期" placeholder="全部账期" value={params.get('period') ? dayjs(params.get('period')) : null} onChange={value => update({ period: value?.format('YYYY-MM') })} />}
        <Button onClick={() => replaceParams({})}>查看全部明细</Button>
        </div>
      </section>}
      {(!billId || history) && (isMobile ? mobileFilters : desktopFilters)}
      {error && <Alert type="error" showIcon title={paymentSaved ? '还款已标记，账单明细刷新失败' : '账单明细加载失败'} description={error} action={<Button onClick={() => void resource.refresh()}>重试</Button>} />}
      {(!error || resource.data) && (isMobile ? (
        <div className="transaction-mobile-list">
          {loading && data.items.length === 0 ? <Spin /> : data.items.length === 0 ? <Empty description={noRecords} /> : data.items.map((row) => (
            <Card key={row.id} size="small" className={'transaction-mobile-card' + (isAnnualFeeTransaction(row) ? ' annual-fee-row' : '')}>
              <div className="transaction-mobile-heading">
                <strong>{row.bankName}（{row.cardLast4 ?? '----'}）</strong>
                <Tag color={row.unbilled ? 'gold' : undefined}>{row.unbilled ? row.period : displayPeriod(row.period)}</Tag>
              </div>
              <Typography.Paragraph className="transaction-description">{transactionDescription(row)}</Typography.Paragraph>
              <div className="transaction-mobile-meta">
                <div className="transaction-mobile-date"><span>交易日</span><span>{transactionDate(row)}</span></div>
                <div className="transaction-mobile-direction-amount">
                  {transactionDirection(row.amount)}
                  {transactionAmount(row)}
                </div>
              </div>
            </Card>
          ))}
          {data.total > data.pageSize && (
            <Space className="transaction-mobile-pagination">
              <Button disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>上一页</Button>
              <span>{page} / {Math.ceil(data.total / data.pageSize)}</span>
              <Button disabled={page * data.pageSize >= data.total} onClick={() => setPage((value) => value + 1)}>下一页</Button>
            </Space>
          )}
        </div>
      ) : (
        <Table<TransactionRow>
          className="transaction-table"
          tableLayout="fixed"
          scroll={{ x: 850 }}
          rowKey="id"
          rowClassName={row => isAnnualFeeTransaction(row) ? 'annual-fee-row' : ''}
          loading={loading}
          dataSource={data.items}
          locale={{ emptyText: <Empty description={noRecords} image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
          pagination={{ current: data.page, pageSize: data.pageSize, total: data.total, showSizeChanger: false, showTotal: (total) => `共 ${total} 笔`, onChange: setPage }}
          columns={[
            { title: '交易日', width: 130, render: (_, row) => transactionDate(row) },
            { title: '银行 / 卡尾', width: 170, render: (_, row) => `${row.bankName}（${row.cardLast4 ?? '----'}）` },
            { title: '方向', width: 70, align: 'center', render: (_, row) => transactionDirection(row.amount) },
            { title: '交易描述', dataIndex: 'description', render: (_, row) => transactionDescription(row) },
            {
              title: '账期',
              dataIndex: 'period',
              width: 120,
              render: (value, row) => <Tag className="transaction-period" color={row.unbilled ? 'gold' : undefined}>{row.unbilled ? value : displayPeriod(value)}</Tag>,
            },
            { title: '金额', width: 170, align: 'right', fixed: 'right', render: (_, row) => transactionAmount(row) },
          ]}
        />
      ))}
      <MarkPaidModal target={markTarget} onClose={() => setMarkTarget(null)} onDone={async () => {
        setPaymentSaved(true);
        const results = await Promise.all([resource.refresh(), onPaid?.()]);
        return results.every(result => result !== false);
      }} />
    </div>
  );
}

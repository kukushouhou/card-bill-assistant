import { currencyPrefix, formatMoney } from '../lib/money';
import { BellOutlined, ExclamationCircleFilled, FileTextOutlined, WalletOutlined } from '../skins/icons';
import { useResponsive } from '../responsive';
import AnimatedMoney, { AnimatedCount, NumberFlowGroup } from './AnimatedNumber';
import './agenda.css';

const currencyNames: Record<string, string> = {
  CNY: '人民币', USD: '美元', EUR: '欧元', GBP: '英镑', HKD: '港币',
  AUD: '澳元', CAD: '加元', JPY: '日元', KRW: '韩元',
};
type Amount = { currency: string; amount: number };
type SummaryCount = { count: number; label: string; prefix?: string };

function Balance({ currency, amount }: Amount) {
  const code = currency.toUpperCase();
  const formatted = formatMoney(amount, code);
  const prefix = currencyPrefix(code);
  const number = formatted.slice(prefix.length).trim();
  const symbol = code === 'CNY' ? prefix : prefix.slice(code.length).trim();
  return <strong className={'agenda-summary-value agenda-amount' + (number.length > 11 ? ' agenda-summary-value-long' : '')}>
    <span className="agenda-summary-readable">{formatted}</span>
    {symbol && <span className="agenda-summary-unit" aria-hidden="true">{symbol}</span>}
    <span className="agenda-summary-number" aria-hidden="true">
      <AnimatedMoney amount={amount} currency={code} hideCurrencySymbol ariaHidden />
    </span>
  </strong>;
}

/** 主币种作为阅读焦点，其他币种独立呈现；缺少的信息单列为状态区域。 */
export default function AmountSummary({
  title,
  amounts,
  metrics,
  notices = [],
  mobile,
}: {
  title: string;
  amounts: Amount[];
  metrics: SummaryCount[];
  notices?: SummaryCount[];
  mobile?: boolean;
}) {
  const { isMobile } = useResponsive();
  const compact = mobile ?? isMobile;
  // 只调整展示顺序，不换算币种或重新计算合计。
  const primary = amounts.find(entry => entry.currency.toUpperCase() === 'CNY') ?? amounts[0];
  const others = amounts.filter(entry => entry !== primary);
  const counts = <ul className="agenda-summary-metrics">{metrics.map((metric, index) => <li key={metric.label}>
    {!compact && <span className="agenda-summary-metric-icon" aria-hidden="true">{index === 0 ? <FileTextOutlined /> : <BellOutlined />}</span>}
    <span className="agenda-summary-metric-copy"><span className="agenda-summary-metric-number">{metric.prefix}<strong><AnimatedCount value={metric.count} /></strong></span> <span>{metric.label}</span></span>
  </li>)}</ul>;
  return <NumberFlowGroup><section className={'agenda-totals' + (notices.length ? ' agenda-totals-with-notices' : '')} data-skin-slot="summary" aria-label={title}>
    <div className="agenda-summary-overview">
      <header className="agenda-summary-header">
        <div className="agenda-summary-title"><span className="agenda-summary-icon" aria-hidden="true"><WalletOutlined /></span><span>{title}</span></div>
        {compact && counts}
      </header>
      <div className={'agenda-summary-amounts' + (others.length ? ' agenda-summary-multiple' : '')}>
        {primary ? <div className="agenda-summary-primary">
          {primary.currency.toUpperCase() !== 'CNY' && <div className="agenda-summary-currency-name"><span className="agenda-summary-currency-code">{primary.currency.toUpperCase()}</span>{currencyNames[primary.currency.toUpperCase()] && <span>{currencyNames[primary.currency.toUpperCase()]}</span>}</div>}
          <Balance {...primary} />
        </div> : <span className="agenda-summary-empty">暂无可汇总金额</span>}
        {others.length > 0 && <dl className="agenda-summary-other">{others.map(entry => <div className="agenda-summary-currency" key={entry.currency}>
          <dt><span className="agenda-summary-currency-code">{entry.currency.toUpperCase()}</span>{currencyNames[entry.currency.toUpperCase()] && <span>{currencyNames[entry.currency.toUpperCase()]}</span>}</dt>
          <dd><Balance {...entry} /></dd>
        </div>)}</dl>}
      </div>
    </div>
    {!compact && <div className="agenda-summary-records">{counts}</div>}
    {notices.length > 0 && <div className="agenda-summary-notices">
      <span className="agenda-summary-notice-heading"><ExclamationCircleFilled aria-hidden="true" /><span>待补充</span></span>
      <ul className="agenda-summary-notes">{notices.map(notice => <li key={notice.label}>
        <span className="agenda-summary-notice-label">{notice.label}</span>
        <span className="agenda-summary-notice-count"><strong><AnimatedCount value={notice.count} /></strong> <span>笔</span></span>
      </li>)}</ul>
    </div>}
  </section></NumberFlowGroup>;
}

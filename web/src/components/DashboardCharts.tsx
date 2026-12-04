import { useContext, useMemo, useRef } from 'react';
import { Column, Pie } from '@ant-design/plots';
import { theme } from 'antd';
import { SkinAssetsContext } from '../skins/SkinAssets';
import { displayPeriod } from '../lib/displayDate';
import { formatMoney } from '../lib/money';

interface MonthlyColumn {
  period: string;
  displayTotal: number;
  count: number;
}

/** 沿用首页已计算的账期数据，仅将绘制及图形交互交给标准柱状图。 */
export function DashboardColumnChart({ items, currency, selectedPeriod, average, peakPeriod, onSelect }: {
  items: MonthlyColumn[];
  currency: string;
  selectedPeriod: string;
  average?: number;
  peakPeriod?: string;
  onSelect: (period: string) => void;
}) {
  const appearance = useContext(SkinAssetsContext);
  const { token } = theme.useToken();
  const visual = appearance?.skin.manifest.variants[appearance.variant].tokens;
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const data = useMemo(() => items.map((item) => ({ ...item, periodLabel: displayPeriod(item.period) })), [items]);
  const config = useMemo(() => ({
    data,
    xField: 'period',
    yField: 'displayTotal',
    height: 148,
    autoFit: true,
    animate: false,
    theme: appearance?.variant.endsWith('dark') ? 'dark' : 'light',
    legend: false as const,
    style: {
      fill: visual?.primary ?? '#275da8',
      fillOpacity: (item: MonthlyColumn) => item.period === selectedPeriod ? 1 : 0.65,
      radiusTopLeft: 3,
      radiusTopRight: 3,
      maxWidth: 28,
    },
    axis: {
      x: { title: false as const, labelAutoRotate: false, labelAutoHide: true, labelFormatter: (period: string) => displayPeriod(period), labelFill: visual?.textSecondary, labelFontSize: token.fontSizeSM, labelFontFamily: token.fontFamily },
      y: { title: false as const, labelFill: visual?.textSecondary, gridStroke: visual?.border, labelFontSize: token.fontSizeSM, labelFontFamily: token.fontFamily, labelFormatter: (value: number) => Math.abs(value) >= 10000 ? `${(value / 10000).toFixed(1)}万` : String(value) },
    },
    tooltip: {
      title: 'periodLabel',
      items: [
        { field: 'displayTotal', name: '金额', valueFormatter: (value: number) => formatMoney(value, currency) },
        { field: 'count', name: '笔数', valueFormatter: (value: number) => `${value} 笔` },
      ],
    },
    interaction: { tooltip: { shared: true, wait: 0 } },
    labels: peakPeriod ? [{ text: (item: MonthlyColumn) => item.period === peakPeriod ? '峰值' : '', position: 'top', style: { fill: visual?.danger, fontSize: token.fontSizeSM, fontFamily: token.fontFamily, dy: -token.fontSizeSM } }] : [],
    annotations: average == null ? [] : [{ type: 'lineY', data: [{ value: average }], yField: 'value', style: { stroke: visual?.primary, lineDash: [4, 3], opacity: 0.55 } }],
  }), [data, currency, selectedPeriod, average, peakPeriod, appearance?.variant, visual, token.fontSizeSM, token.fontFamily]);

  return <div className="dashboard-column-chart" data-skin-slot="chart">
    <Column {...config} onReady={({ chart }) => {
      chart.on('interval:click', (event: { data?: { data?: MonthlyColumn } }) => {
        const period = event.data?.data?.period;
        if (period) onSelectRef.current(period);
      });
    }} />
  </div>;
}

/** 环形图继续与旁边的业务榜单共用同一份汇总数据和颜色。 */
export function DashboardDonutChart({ rows, palette, label, totalText }: {
  rows: Array<{ name: string; amount: number; count: number }>;
  palette: string[];
  label: string;
  totalText: string;
}) {
  const appearance = useContext(SkinAssetsContext);
  const config = useMemo(() => ({
    data: rows,
    angleField: 'amount',
    colorField: 'name',
    autoFit: true,
    containerStyle: { width: '100%', height: '100%' },
    padding: 0,
    margin: 0,
    inset: 0,
    radius: 0.98,
    innerRadius: 0.72,
    animate: false,
    theme: appearance?.variant.endsWith('dark') ? 'dark' : 'light',
    scale: { color: { domain: rows.map((row) => row.name), range: rows.map((_, index) => palette[index % palette.length]) } },
    legend: false as const,
    label: false as const,
    style: { stroke: appearance?.skin.manifest.variants[appearance.variant].tokens.surface, lineWidth: 1.4 },
    tooltip: { title: 'name', items: [
      { field: 'amount', name: '金额', valueFormatter: (value: number) => formatMoney(value) },
      { field: 'count', name: '笔数', valueFormatter: (value: number) => `${value} 笔` },
    ] },
  }), [rows, palette, appearance]);
  return <div className="dashboard-donut-chart" data-skin-slot="chart">
    <div className="dashboard-donut-plot"><Pie {...config} /></div>
    <div className="dashboard-donut-summary"><span>{label}</span><strong>{totalText}</strong></div>
  </div>;
}

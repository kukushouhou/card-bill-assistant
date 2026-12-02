import { memo, useContext, useMemo } from 'react';
import { SkinAssetsContext } from '../skins/SkinAssets';
import { displayPeriod } from '../lib/displayDate';
import { Empty } from 'antd';
import { Line } from '@ant-design/plots';
import type { TrendItem } from '../api/types';
import { useResponsive } from '../responsive';
import { formatMoney } from '../lib/money';

/**
 * 账单金额走势（@ant-design/plots 现成折线）：
 * - 无数据月份 total=null 断线
 * - 悬停立刻显示期次 / 金额 / 笔数（组件内置 tooltip）
 * - 手机端保持月份横排并自动抽稀，避免坐标轴挤占绘图区
 */
const TrendChart = memo(function TrendChart({
  items,
  currency = 'CNY',
  height = 120,
}: {
  items: TrendItem[];
  currency?: string;
  height?: number;
}) {
  const { isMobile } = useResponsive();
  const appearance = useContext(SkinAssetsContext);
  const variant = appearance?.variant;
  const visual = variant ? appearance?.skin.manifest.variants[variant].tokens : undefined;
  const lineWidth = visual?.chart?.lineWidth ?? 1.5;
  const pointSize = visual?.chart?.pointSize ?? 3;
  const gridWidth = visual?.chart?.gridWidth ?? 1;
  const axisFontSize = visual?.chart?.axisFontSize ?? 12;
  const color = visual?.chartColors[0] ?? '#275da8';
  const chartColors = visual?.chartColors;
  const textSecondary = visual?.textSecondary;
  const fontFamily = visual?.fontFamily;
  const borderColor = visual?.border;

  const data = useMemo(
    () => items.map((item) => ({ ...item, periodLabel: displayPeriod(item.period) })),
    [items],
  );
  const scale = useMemo(() => ({ color: { range: chartColors ?? [color] } }), [chartColors, color]);
  const lineStyle = useMemo(() => ({ stroke: color, lineWidth }), [color, lineWidth]);
  const point = useMemo(
    () => ({ style: { r: pointSize, fill: color, stroke: color, lineWidth: 0 } }),
    [pointSize, color],
  );
  const axis = useMemo(
    () => ({
      x: {
        title: false as const,
        labelFontSize: Math.max(11, axisFontSize - (isMobile ? 1 : 0)),
        labelAutoRotate: false,
        labelAutoHide: true,
        labelFormatter: (v: string) => displayPeriod(v),
        labelFill: textSecondary,
        labelOpacity: 1,
        labelFontFamily: fontFamily,
      },
      y: {
        title: false as const,
        labelFontSize: axisFontSize,
        labelFill: textSecondary,
        labelOpacity: 1,
        labelFontFamily: fontFamily,
        gridStroke: borderColor,
        gridLineWidth: gridWidth,
        labelFormatter: (t: number) =>
          t >= 10000 ? `${(t / 10000).toFixed(t % 10000 === 0 ? 0 : 1)}万` : String(t),
      },
    }),
    [axisFontSize, isMobile, textSecondary, fontFamily, borderColor, gridWidth],
  );
  const tooltip = useMemo(
    () => ({
      title: 'periodLabel',
      items: [
        {
          field: 'total',
          name: '金额',
          valueFormatter: (v: number | null) => (v == null ? '—' : formatMoney(Number(v), currency)),
        },
        { field: 'count', name: '笔数', valueFormatter: (v: number) => `${v} 笔` },
      ],
    }),
    [currency],
  );
  const interaction = useMemo(() => ({ tooltip: { shared: true, wait: 0 } }), []);

  const valid = items.filter((i) => i.total != null);
  if (valid.length === 0) {
    return <Empty description="暂无账单数据" image={Empty.PRESENTED_IMAGE_SIMPLE} style={{ padding: '16px 0' }} />;
  }

  return (
    <div className="trend-wrap" data-skin-slot="chart">
      <Line
        data={data}
        xField="period"
        yField="total"
        height={height}
        autoFit
        animate={false}
        theme={variant?.endsWith('dark') ? 'dark' : 'light'}
        scale={scale}
        style={lineStyle}
        point={point}
        axis={axis}
        tooltip={tooltip}
        interaction={interaction}
        legend={false}
      />
    </div>
  );
});

export default TrendChart;

import { describe, expect, it } from 'vitest';
import {
  addDays,
  dayOfMonthClamped,
  dayOf,
  daysBetween,
  formatCn,
  fromYmd,
  isValidYm,
  isValidYmd,
  lastDayOfMonth,
  monthParts,
  periodOf,
  shanghaiMidnight,
  ymd,
} from '../src/lib/dates';
import { cycleEnd, parseDate } from '../src/parsers/_util';
import { normalizeTransactionDate } from '../src/parsers/pipeline';
import { cmbdaily2026Parser } from '../src/parsers/banks/cmbdaily-2026';

describe('上海时区日期工具', () => {
  it('ymd 输出 YYYY-MM-DD', () => {
    // UTC 2026-08-20 17:00 = 上海 2026-08-21 01:00
    expect(ymd(new Date('2026-08-20T17:00:00Z'))).toBe('2026-08-21');
  });

  it('shanghaiMidnight 锚定 +08:00 零点', () => {
    const d = shanghaiMidnight(new Date('2026-08-20T17:00:00Z'));
    expect(d.toISOString()).toBe('2026-08-20T16:00:00.000Z');
    expect(ymd(d)).toBe('2026-08-21');
  });

  it('fromYmd 构造与校验（含溢出或不存在的日历日期拦截）', () => {
    expect(ymd(fromYmd('2026-08-21'))).toBe('2026-08-21');
    expect(() => fromYmd('2026/08/21')).toThrow();
    expect(() => fromYmd('2026-8-21')).toThrow();
    expect(() => fromYmd('2026-02-31')).toThrow();
    expect(() => fromYmd('2026-99-99')).toThrow();
    expect(isValidYmd('9999-12-15')).toBe(false);
    expect(isValidYmd('1969-12-31')).toBe(false);
    expect(isValidYm('2026-12')).toBe(true);
    expect(isValidYm('2026-00')).toBe(false);
    expect(isValidYm('2026-13')).toBe(false);
    expect(isValidYm('9999-12')).toBe(false);
  });

  it('lastDayOfMonth 处理闰年', () => {
    expect(lastDayOfMonth(2026, 2)).toBe(28);
    expect(lastDayOfMonth(2028, 2)).toBe(29);
    expect(lastDayOfMonth(2026, 12)).toBe(31);
  });

  it('dayOfMonthClamped 钳制到月末', () => {
    expect(ymd(dayOfMonthClamped(2026, 2, 31))).toBe('2026-02-28');
    expect(ymd(dayOfMonthClamped(2028, 2, 31))).toBe('2028-02-29');
    expect(ymd(dayOfMonthClamped(2026, 8, 15))).toBe('2026-08-15');
  });

  it('addDays / daysBetween 往返', () => {
    const a = fromYmd('2026-08-01');
    const b = addDays(a, 30);
    expect(daysBetween(a, b)).toBe(30);
    expect(daysBetween(b, a)).toBe(-30);
  });

  it('dayOf 取"几号"（跨时区安全）', () => {
    expect(dayOf(fromYmd('2026-08-21'))).toBe(21);
    expect(dayOf(new Date('2026-08-20T18:00:00Z'))).toBe(21); // UTC 18 点 = 上海次日 2 点
  });

  it('monthParts 偏移（含跨年）', () => {
    expect(monthParts(fromYmd('2026-08-15'))).toEqual({ year: 2026, month: 8 });
    expect(monthParts(fromYmd('2026-01-15'), -1)).toEqual({ year: 2025, month: 12 });
    expect(monthParts(fromYmd('2026-12-15'), 1)).toEqual({ year: 2027, month: 1 });
  });

  it('periodOf 取出账月', () => {
    expect(periodOf(fromYmd('2026-08-05'))).toBe('2026-08');
  });

  it('formatCn 中文日期', () => {
    expect(formatCn(fromYmd('2026-08-05'))).toBe('8月5日');
    expect(formatCn(fromYmd('2026-11-25'))).toBe('11月25日');
  });

  it('解析器跨层调用链对跨年闰日与占位脏日期宽容降级返回 null，不抛未捕获异常', () => {
    // 非闰年 1 月账单含上年闰日 02/29 分期明细：第一轮 2025-02-29 返回 null，自动落到 2024-02-29
    const leapTx = normalizeTransactionDate('02/29', fromYmd('2025-01-05'));
    expect(leapTx && ymd(leapTx)).toBe('2024-02-29');

    // 银行占位或溢出日期安全降级为 null，不炸毁入库事务
    expect(normalizeTransactionDate('99/99', fromYmd('2026-05-10'))).toBeNull();
    expect(normalizeTransactionDate('0000', fromYmd('2026-05-10'))).toBeNull();
    expect(parseDate('2026-02-30')).toBeNull();
    expect(parseDate('0000-00-00')).toBeNull();
    expect(cycleEnd('2026/01/30-2026/02/30')).toBeNull();

    // 招行日度流水遇到异常日历头安全跳过，继续解析后续正常消费行
    const daily = cmbdaily2026Parser.parse({
      from: 'ccsvc@message.cmbchina.com',
      subject: '每日信用管家',
      date: fromYmd('2026-03-02'),
      text: [
        '2026/02/30 您的消费明细如下',
        '10:00:00',
        'CNY 100.00',
        '尾号3096 消费 异常日期测试',
        '2026/03/01 您的消费明细如下',
        '12:30:00',
        'CNY 88.50',
        '尾号3096 消费 正常消费测试',
      ].join('\n'),
    });
    expect(daily).toHaveLength(1);
    expect(daily[0]?.transactions).toHaveLength(1);
    expect(daily[0]?.transactions[0]?.amount).toBe(88.5);
  });
});

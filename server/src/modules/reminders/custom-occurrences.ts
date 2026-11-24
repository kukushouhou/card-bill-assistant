import { daysBetween, shanghaiMidnight, ymd } from '../../lib/dates';
import type { CustomReminderBusinessType } from './custom-schedule';

export interface CustomOccurrenceLike {
  id: number;
  reminderId: number | null;
  name: string;
  businessType: string;
  targetDate: Date;
  availableDate: Date;
  daysBefore: number[];
  note: string | null;
  amount: number | null;
  status: string;
  completedAt: Date | null;
  suspended: boolean;
}

export function occurrenceToView(occurrence: {
  id: number;
  reminderId: number | null;
  name: string;
  businessType: string;
  targetDate: Date;
  availableDate: Date;
  daysBefore: unknown;
  note: string | null;
  amount: unknown;
  status: string;
  completedAt: Date | null;
  suspended: boolean;
}): CustomOccurrenceLike {
  return {
    ...occurrence,
    daysBefore: ((occurrence.daysBefore as number[]) ?? []).filter(Number.isInteger),
    amount: occurrence.amount == null ? null : Number(occurrence.amount),
  };
}

export function customOccurrenceDaysOverdue(occurrence: Pick<CustomOccurrenceLike, 'targetDate' | 'status'>, now: Date): number | null {
  if (occurrence.status !== 'open') return null;
  const days = daysBetween(shanghaiMidnight(occurrence.targetDate), shanghaiMidnight(now));
  return days > 0 ? days : null;
}

export function customOccurrenceRemaining(occurrence: Pick<CustomOccurrenceLike, 'amount' | 'status'>): number | null {
  if (occurrence.amount == null) return null;
  return occurrence.status === 'paid' ? 0 : occurrence.amount;
}

export function customOccurrencePeriod(occurrence: Pick<CustomOccurrenceLike, 'targetDate'>): string {
  return ymd(occurrence.targetDate).slice(0, 7);
}

export function isCustomBillType(type: string): type is Exclude<CustomReminderBusinessType, 'general'> {
  return type === 'fixed_bill' || type === 'dynamic_bill';
}

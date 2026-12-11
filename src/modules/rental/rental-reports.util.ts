import { PERIOD_PATTERN } from './rental-billing.util';

/**
 * Pure helpers for the rental reports (รายรับ / ลูกหนี้ / สัญญา).
 * No I/O — see rental-reports.service.ts for the queries.
 */

/** Longest range one summary request may cover. */
export const MAX_REPORT_MONTHS = 24;

const DAY_MS = 24 * 60 * 60 * 1000;
const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;

export const AGING_BUCKETS = ['not_due', 'd1_30', 'd31_60', 'd61_90', 'd90_plus'] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];

export function shiftPeriod(period: string, months: number): string {
  const [year, month] = period.split('-').map(Number);
  const d = new Date(Date.UTC(year, month - 1 + months, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Every period from `from` to `to`, inclusive. Throws on a bad or oversized range. */
export function periodRange(from: string, to: string): string[] {
  if (!PERIOD_PATTERN.test(from) || !PERIOD_PATTERN.test(to)) {
    throw new Error('ช่วงเดือนต้องอยู่ในรูปแบบ YYYY-MM');
  }
  if (from > to) throw new Error('เดือนเริ่มต้นต้องไม่อยู่หลังเดือนสิ้นสุด');
  const periods: string[] = [];
  for (let p = from; p <= to; p = shiftPeriod(p, 1)) {
    periods.push(p);
    if (periods.length > MAX_REPORT_MONTHS) {
      throw new Error(`เลือกช่วงได้ไม่เกิน ${MAX_REPORT_MONTHS} เดือน`);
    }
  }
  return periods;
}

/** Billing period ("YYYY-MM") an instant falls in, by Bangkok time. */
export function bangkokPeriodOf(instant: Date): string {
  const bkk = new Date(instant.getTime() + BANGKOK_OFFSET_MS);
  return `${bkk.getUTCFullYear()}-${String(bkk.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** The UTC instants that bound a period's Bangkok calendar month: [start, end). */
export function bangkokMonthBounds(period: string): { start: Date; end: Date } {
  const [year, month] = period.split('-').map(Number);
  return {
    start: new Date(Date.UTC(year, month - 1, 1) - BANGKOK_OFFSET_MS),
    end: new Date(Date.UTC(year, month, 1) - BANGKOK_OFFSET_MS),
  };
}

function utcDay(d: Date): number {
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/**
 * Whole days from `asOf` to `date` (negative = already past).
 * `asOf` is a Bangkok-shifted "today" (see bangkokNow), `date` a DATE column.
 */
export function daysUntil(date: Date, asOf: Date): number {
  return Math.round((utcDay(date) - utcDay(asOf)) / DAY_MS);
}

/** Whole days past the due date; 0 while not yet overdue. */
export function daysOverdue(dueDate: Date, asOf: Date): number {
  return Math.max(0, -daysUntil(dueDate, asOf));
}

export function agingBucket(days: number): AgingBucket {
  if (days <= 0) return 'not_due';
  if (days <= 30) return 'd1_30';
  if (days <= 60) return 'd31_60';
  if (days <= 90) return 'd61_90';
  return 'd90_plus';
}

export function emptyAging(): Record<AgingBucket, number> {
  return { not_due: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0 };
}

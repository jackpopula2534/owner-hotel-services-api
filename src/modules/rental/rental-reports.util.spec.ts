import {
  MAX_REPORT_MONTHS,
  agingBucket,
  bangkokMonthBounds,
  bangkokPeriodOf,
  daysOverdue,
  daysUntil,
  periodRange,
  shiftPeriod,
} from './rental-reports.util';

describe('rental-reports.util', () => {
  it('shifts periods across a year boundary', () => {
    expect(shiftPeriod('2026-12', 1)).toBe('2027-01');
    expect(shiftPeriod('2027-01', -2)).toBe('2026-11');
  });

  describe('periodRange', () => {
    it('lists every month inclusive', () => {
      expect(periodRange('2026-11', '2027-02')).toEqual([
        '2026-11',
        '2026-12',
        '2027-01',
        '2027-02',
      ]);
      expect(periodRange('2026-12', '2026-12')).toEqual(['2026-12']);
    });

    it('rejects a reversed, malformed or oversized range', () => {
      expect(() => periodRange('2027-01', '2026-12')).toThrow('ต้องไม่อยู่หลัง');
      expect(() => periodRange('2026-13', '2027-01')).toThrow('YYYY-MM');
      expect(() => periodRange('2020-01', '2026-12')).toThrow(`${MAX_REPORT_MONTHS} เดือน`);
      expect(periodRange('2025-01', '2026-12')).toHaveLength(MAX_REPORT_MONTHS);
    });
  });

  it('assigns a payment to the Bangkok month it was received in', () => {
    // 31 ธ.ค. 23:30 UTC = 1 ม.ค. 06:30 น. เวลาไทย
    expect(bangkokPeriodOf(new Date('2026-12-31T23:30:00.000Z'))).toBe('2027-01');
    expect(bangkokPeriodOf(new Date('2026-12-31T16:59:00.000Z'))).toBe('2026-12');
    const { start, end } = bangkokMonthBounds('2027-01');
    expect(start.toISOString()).toBe('2026-12-31T17:00:00.000Z');
    expect(end.toISOString()).toBe('2027-01-31T17:00:00.000Z');
  });

  it('counts days to and past a date', () => {
    const asOf = new Date('2027-01-08T09:00:00.000Z');
    expect(daysUntil(new Date('2027-01-05'), asOf)).toBe(-3);
    expect(daysUntil(new Date('2027-02-07'), asOf)).toBe(30);
    expect(daysOverdue(new Date('2027-01-05'), asOf)).toBe(3);
    expect(daysOverdue(new Date('2027-01-08'), asOf)).toBe(0);
    expect(daysOverdue(new Date('2027-01-20'), asOf)).toBe(0);
  });

  it('buckets debt by age', () => {
    expect(agingBucket(0)).toBe('not_due');
    expect(agingBucket(1)).toBe('d1_30');
    expect(agingBucket(30)).toBe('d1_30');
    expect(agingBucket(31)).toBe('d31_60');
    expect(agingBucket(61)).toBe('d61_90');
    expect(agingBucket(91)).toBe('d90_plus');
  });
});

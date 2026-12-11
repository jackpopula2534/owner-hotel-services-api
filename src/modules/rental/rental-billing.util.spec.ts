import {
  buildInvoiceItems,
  checkCompliance,
  computeLateFee,
  costPerUnit,
  depositRefund,
  detectAnomaly,
  dueDateFor,
  invoiceDisplayStatus,
  invoiceNumber,
  isValidPeriod,
  periodBounds,
  rentProration,
  resolveRate,
} from './rental-billing.util';

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

describe('rental-billing.util', () => {
  describe('periods & due dates', () => {
    it('validates YYYY-MM periods', () => {
      expect(isValidPeriod('2026-12')).toBe(true);
      expect(isValidPeriod('2026-13')).toBe(false);
      expect(isValidPeriod('2026-1')).toBe(false);
    });

    it('returns the [start, end) of a period, across the year boundary', () => {
      expect(periodBounds('2026-12')).toEqual({ start: d('2026-12-01'), end: d('2027-01-01') });
    });

    it('falls due on the due day of the following month, clamped to 1–28', () => {
      expect(dueDateFor('2026-12', 5)).toEqual(d('2027-01-05'));
      expect(dueDateFor('2026-01', 31)).toEqual(d('2026-02-28'));
      expect(dueDateFor('2026-01', 0)).toEqual(d('2026-02-01'));
    });
  });

  describe('utility rates (ประกาศ สคบ. 2568)', () => {
    it('works out the cost per unit from the master bill', () => {
      expect(costPerUnit(4512.5, 1000)).toBe(4.5125);
      expect(costPerUnit(100, 0)).toBeNull();
      expect(costPerUnit(null, 100)).toBeNull();
    });

    it('at_cost charges exactly the cost per unit', () => {
      expect(resolveRate({ mode: 'at_cost', masterBillAmount: 900, masterBillUnits: 200 })).toEqual(
        {
          ratePerUnit: 4.5,
          costPerUnit: 4.5,
        },
      );
      expect(() => resolveRate({ mode: 'at_cost' })).toThrow('บิลหลัก');
    });

    it('flat keeps the owner rate and still records the cost when a bill is given', () => {
      expect(
        resolveRate({ mode: 'flat', ratePerUnit: 8, masterBillAmount: 900, masterBillUnits: 200 }),
      ).toEqual({
        ratePerUnit: 8,
        costPerUnit: 4.5,
      });
      expect(() => resolveRate({ mode: 'flat' })).toThrow('อัตราต่อหน่วย');
    });

    it('flags a rate above the real cost', () => {
      expect(checkCompliance(8, 4.5)).toMatchObject({ ok: false, costPerUnit: 4.5 });
      expect(checkCompliance(4.5, 4.5).ok).toBe(true);
      expect(checkCompliance(8, null)).toMatchObject({ ok: true, costPerUnit: null });
    });
  });

  describe('meter anomalies', () => {
    it('flags zero use, a spike and a sharp drop', () => {
      expect(detectAnomaly(0, 100).flagged).toBe(true);
      expect(detectAnomaly(250, 100)).toMatchObject({ flagged: true });
      expect(detectAnomaly(20, 100)).toMatchObject({ flagged: true });
    });

    it('accepts normal month-to-month changes and small absolute jumps', () => {
      expect(detectAnomaly(120, 100).flagged).toBe(false);
      expect(detectAnomaly(10, 4).flagged).toBe(false); // ×2.5 but only +6 units
      expect(detectAnomaly(80, null).flagged).toBe(false);
    });
  });

  describe('late fees & status', () => {
    it('charges per whole day overdue, capped at the maximum', () => {
      const due = d('2027-01-05');
      expect(computeLateFee(due, d('2027-01-05'), 50, null)).toBe(0);
      expect(computeLateFee(due, new Date('2027-01-08T15:00:00Z'), 50, null)).toBe(150);
      expect(computeLateFee(due, d('2027-02-05'), 50, 500)).toBe(500);
      expect(computeLateFee(due, d('2027-02-05'), 0, null)).toBe(0);
    });

    it('derives overdue from the due date', () => {
      const due = d('2027-01-05');
      expect(invoiceDisplayStatus('unpaid', due, d('2027-01-05'))).toBe('unpaid');
      expect(invoiceDisplayStatus('unpaid', due, d('2027-01-06'))).toBe('overdue');
      expect(invoiceDisplayStatus('paid', due, d('2027-03-01'))).toBe('paid');
      expect(invoiceDisplayStatus('void', due, d('2027-03-01'))).toBe('void');
      expect(invoiceDisplayStatus('unpaid', due, d('2027-03-01'), true)).toBe('reviewing');
      expect(invoiceDisplayStatus('paid', due, d('2027-03-01'), true)).toBe('paid');
    });
  });

  describe('invoices', () => {
    it('builds rent, metered utilities and fixed fees with a subtotal', () => {
      const { items, subtotal } = buildInvoiceItems({
        period: '2026-12',
        monthlyRent: 3500,
        commonFee: 200,
        parkingFee: 0,
        electric: { units: 112, ratePerUnit: 4.5125 },
        water: { units: 6, ratePerUnit: 18 },
      });
      expect(items.map((i) => i.kind)).toEqual(['rent', 'electric', 'water', 'common']);
      expect(items[1].amount).toBe(505.4);
      expect(subtotal).toBe(3500 + 505.4 + 108 + 200);
    });

    it('pro-rates the move-in and move-out months', () => {
      expect(rentProration('2026-12', d('2026-12-01'), null)).toBeNull();
      expect(rentProration('2026-12', d('2026-11-15'), null)).toBeNull();
      expect(rentProration('2026-12', d('2026-12-12'), null)).toEqual({
        days: 20,
        daysInMonth: 31,
      });
      expect(rentProration('2027-03', d('2026-12-01'), d('2027-03-10'))).toEqual({
        days: 10,
        daysInMonth: 31,
      });
      expect(rentProration('2027-02', d('2027-02-11'), d('2027-02-20'))).toEqual({
        days: 10,
        daysInMonth: 28,
      });
      const { items } = buildInvoiceItems({
        period: '2026-12',
        monthlyRent: 3100,
        rentProration: { days: 20, daysInMonth: 31 },
        commonFee: 0,
        parkingFee: 0,
      });
      expect(items[0]).toMatchObject({
        amount: 2000,
        description: 'ค่าเช่าห้อง 2026-12 (20/31 วัน)',
      });
    });

    it('omits utilities that are not metered', () => {
      const { items } = buildInvoiceItems({
        period: '2026-12',
        monthlyRent: 3000,
        commonFee: 0,
        parkingFee: 300,
      });
      expect(items.map((i) => i.kind)).toEqual(['rent', 'parking']);
    });

    it('numbers invoices per period and room, suffixing a taken number', () => {
      expect(invoiceNumber('2026-12', '305')).toBe('R202612-305');
      expect(invoiceNumber('2026-12', '305', new Set(['R202612-305', 'R202612-305-2']))).toBe(
        'R202612-305-3',
      );
    });

    it('never refunds a negative deposit', () => {
      expect(depositRefund(7000, [{ amount: 1500 }, { amount: 500 }])).toBe(5000);
      expect(depositRefund(1000, [{ amount: 2500 }])).toBe(0);
    });
  });
});

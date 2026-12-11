/**
 * Pure billing rules for the RENTAL (หอพัก) sub-system — no Prisma, no Nest,
 * so every rule here is unit-tested directly (rental-billing.util.spec.ts).
 *
 * Billing period ("YYYY-MM"): the invoice for period P carries P's rent plus the
 * water/electricity used during P, and falls due on `billingDueDay` of P+1.
 */

export const PERIOD_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export const UTILITIES = ['electric', 'water'] as const;
export type Utility = (typeof UTILITIES)[number];

export const RATE_MODES = ['at_cost', 'flat'] as const;
export type RateMode = (typeof RATE_MODES)[number];

export type InvoiceItemKind = 'rent' | 'electric' | 'water' | 'common' | 'parking' | 'other';
/** `reviewing` = the tenant sent a slip through the portal and it awaits the owner's check. */
export type InvoiceDisplayStatus = 'unpaid' | 'overdue' | 'reviewing' | 'paid' | 'void';

const DAY_MS = 24 * 60 * 60 * 1000;

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function round4(value: number): number {
  return Math.round((value + Number.EPSILON) * 10000) / 10000;
}

export function isValidPeriod(period: string): boolean {
  return PERIOD_PATTERN.test(period);
}

/** [start, end) of a billing period as UTC dates. */
export function periodBounds(period: string): { start: Date; end: Date } {
  const [year, month] = period.split('-').map(Number);
  return {
    start: new Date(Date.UTC(year, month - 1, 1)),
    end: new Date(Date.UTC(year, month, 1)),
  };
}

/** Due date of period P: `dueDay` (clamped to 1–28) of the month after P. */
export function dueDateFor(period: string, dueDay: number): Date {
  const [year, month] = period.split('-').map(Number);
  const day = Math.min(28, Math.max(1, Math.trunc(dueDay) || 1));
  return new Date(Date.UTC(year, month, day));
}

/**
 * Cost per unit from the landlord's master bill (การไฟฟ้า/การประปา).
 * Null when the bill is incomplete — compliance can't be checked then.
 */
export function costPerUnit(
  masterBillAmount: number | null | undefined,
  masterBillUnits: number | null | undefined,
): number | null {
  if (masterBillAmount == null || masterBillUnits == null) return null;
  if (masterBillUnits <= 0 || masterBillAmount < 0) return null;
  return round4(masterBillAmount / masterBillUnits);
}

export interface RateInput {
  mode: RateMode;
  masterBillAmount?: number | null;
  masterBillUnits?: number | null;
  ratePerUnit?: number | null;
}

export interface ResolvedRate {
  ratePerUnit: number;
  costPerUnit: number | null;
}

/**
 * at_cost → the charged rate IS the cost per unit (needs the master bill).
 * flat    → the owner's own rate; the cost is still worked out when a bill is given.
 * Throws an Error with a Thai message when the input can't produce a rate.
 */
export function resolveRate(input: RateInput): ResolvedRate {
  const cost = costPerUnit(input.masterBillAmount, input.masterBillUnits);
  if (input.mode === 'at_cost') {
    if (cost === null) {
      throw new Error('โหมดคิดตามจริงต้องกรอกยอดบิลหลักและจำนวนหน่วยรวม (มากกว่า 0)');
    }
    return { ratePerUnit: cost, costPerUnit: cost };
  }
  if (input.ratePerUnit == null || input.ratePerUnit < 0) {
    throw new Error('กรุณากรอกอัตราต่อหน่วย');
  }
  return { ratePerUnit: round4(input.ratePerUnit), costPerUnit: cost };
}

export interface ComplianceResult {
  ok: boolean;
  costPerUnit: number | null;
  ratePerUnit: number;
  message: string | null;
}

/**
 * ประกาศ สคบ. 2568 (ห้องเช่าตั้งแต่ 3 หน่วย): ค่าน้ำ-ไฟต้องไม่เกินอัตราที่
 * ผู้ให้บริการเรียกเก็บจากเจ้าของ และห้ามบวกกำไร.
 */
export function checkCompliance(ratePerUnit: number, cost: number | null): ComplianceResult {
  if (cost === null) {
    return {
      ok: true,
      costPerUnit: null,
      ratePerUnit,
      message: 'ยังไม่ได้กรอกบิลหลัก จึงยังตรวจเทียบกับต้นทุนจริงไม่ได้',
    };
  }
  const ok = ratePerUnit <= cost + 0.0001;
  return {
    ok,
    costPerUnit: cost,
    ratePerUnit,
    message: ok
      ? null
      : `อัตรา ${ratePerUnit} บาท/หน่วย สูงกว่าต้นทุนจริง ${cost} บาท/หน่วย — ประกาศ สคบ. ห้ามเก็บเกินอัตราที่ผู้ให้บริการเรียกเก็บ`,
  };
}

export interface AnomalyResult {
  flagged: boolean;
  reason: string | null;
}

/** Flags readings worth a second look before bills go out. Units must already be ≥ 0. */
export function detectAnomaly(units: number, previousUnits: number | null): AnomalyResult {
  if (units === 0) return { flagged: true, reason: 'ไม่มีการใช้งานเลยในเดือนนี้' };
  if (previousUnits !== null && previousUnits > 0) {
    if (units >= previousUnits * 2 && units - previousUnits >= 20) {
      return {
        flagged: true,
        reason: `หน่วยเพิ่มขึ้นเกิน 2 เท่าจากเดือนก่อน (${previousUnits} → ${units})`,
      };
    }
    if (units <= previousUnits * 0.3) {
      return { flagged: true, reason: `หน่วยลดลงมากผิดปกติ (${previousUnits} → ${units})` };
    }
  }
  return { flagged: false, reason: null };
}

/** Whole days past the due date × fee per day, capped at `max`. */
export function computeLateFee(
  dueDate: Date,
  asOf: Date,
  feePerDay: number,
  max: number | null | undefined,
): number {
  if (feePerDay <= 0) return 0;
  const days = Math.floor((startOfUtcDay(asOf) - startOfUtcDay(dueDate)) / DAY_MS);
  if (days <= 0) return 0;
  const fee = days * feePerDay;
  return round2(max != null && max >= 0 ? Math.min(fee, max) : fee);
}

export function invoiceDisplayStatus(
  status: string,
  dueDate: Date,
  asOf: Date,
  slipSubmitted = false,
): InvoiceDisplayStatus {
  if (status === 'paid') return 'paid';
  if (status === 'void') return 'void';
  if (slipSubmitted) return 'reviewing';
  return startOfUtcDay(asOf) > startOfUtcDay(dueDate) ? 'overdue' : 'unpaid';
}

export interface MeteredCharge {
  units: number;
  ratePerUnit: number;
}

export interface InvoiceItemDraft {
  kind: InvoiceItemKind;
  description: string;
  quantity: number;
  unitPrice: number;
  amount: number;
  sortOrder: number;
}

export interface RentProration {
  /** Days the room was let in the period (move-in and move-out days included). */
  days: number;
  daysInMonth: number;
}

/**
 * Part-month rent: from the move-in day and/or up to the move-out day within
 * the period. Null for a full month (the usual case).
 */
export function rentProration(
  period: string,
  startDate: Date,
  movedOutAt: Date | null,
): RentProration | null {
  const { start, end } = periodBounds(period);
  const daysInMonth = Math.round((end.getTime() - start.getTime()) / DAY_MS);
  const from = Math.max(start.getTime(), startOfUtcDay(startDate));
  const until = movedOutAt
    ? Math.min(end.getTime(), startOfUtcDay(movedOutAt) + DAY_MS)
    : end.getTime();
  const days = Math.max(0, Math.round((until - from) / DAY_MS));
  return days >= daysInMonth ? null : { days, daysInMonth };
}

export interface InvoiceDraftInput {
  period: string;
  monthlyRent: number;
  rentProration?: RentProration | null;
  commonFee: number;
  parkingFee: number;
  electric?: MeteredCharge | null;
  water?: MeteredCharge | null;
}

export function buildInvoiceItems(input: InvoiceDraftInput): {
  items: InvoiceItemDraft[];
  subtotal: number;
} {
  const items: InvoiceItemDraft[] = [];
  const push = (
    kind: InvoiceItemKind,
    description: string,
    quantity: number,
    unitPrice: number,
  ) => {
    items.push({
      kind,
      description,
      quantity: round2(quantity),
      unitPrice: round4(unitPrice),
      amount: round2(quantity * unitPrice),
      sortOrder: items.length,
    });
  };

  const p = input.rentProration;
  if (p) {
    push(
      'rent',
      `ค่าเช่าห้อง ${input.period} (${p.days}/${p.daysInMonth} วัน)`,
      1,
      round2((input.monthlyRent * p.days) / p.daysInMonth),
    );
  } else {
    push('rent', `ค่าเช่าห้อง ${input.period}`, 1, input.monthlyRent);
  }
  if (input.electric)
    push(
      'electric',
      `ค่าไฟ ${input.electric.units} หน่วย`,
      input.electric.units,
      input.electric.ratePerUnit,
    );
  if (input.water)
    push('water', `ค่าน้ำ ${input.water.units} หน่วย`, input.water.units, input.water.ratePerUnit);
  if (input.commonFee > 0) push('common', 'ค่าส่วนกลาง', 1, input.commonFee);
  if (input.parkingFee > 0) push('parking', 'ค่าที่จอดรถ', 1, input.parkingFee);

  const subtotal = round2(items.reduce((sum, item) => sum + item.amount, 0));
  return { items, subtotal };
}

/** `R202612-305`, with `-2`, `-3`… when the base number is taken (move-out + move-in in one month). */
export function invoiceNumber(
  period: string,
  roomNumber: string,
  taken: ReadonlySet<string> = new Set(),
): string {
  const base = `R${period.replace('-', '')}-${roomNumber}`;
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

/** Deposit back to the tenant after deductions — never negative. */
export function depositRefund(
  deposit: number,
  deductions: ReadonlyArray<{ amount: number }>,
): number {
  const total = deductions.reduce((sum, d) => sum + Math.max(0, d.amount), 0);
  return round2(Math.max(0, deposit - total));
}

function startOfUtcDay(date: Date): number {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

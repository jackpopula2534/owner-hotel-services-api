import { BadRequestException } from '@nestjs/common';

/**
 * Business rules for a tenant switching plans by itself (checkout upgrade +
 * self-service change-plan). Platform admins bypass them — moving a tenant
 * that signed up on the wrong product line is a support action done from the
 * admin console.
 *
 *  1. 1 account = 1 product line. HOTEL ↔ CAMP ↔ RENTAL is never a plan change: the
 *     new line's modules replace the old ones and every room/booking (or
 *     pitch/reservation) becomes unreachable. A customer who wants the other
 *     line registers a new account.
 *  2. The free trial is granted once, at registration (onboarding gives every
 *     new tenant FREE / CAMP_FREE / RENT_FREE). Moving back onto a trial plan later would
 *     be a second trial, so it is rejected.
 */

/** Free-trial plan codes — one per product line, seeded by `seedPlans()`. */
export const TRIAL_PLAN_CODES: ReadonlySet<string> = new Set(['FREE', 'CAMP_FREE', 'RENT_FREE']);

/**
 * HOTEL = โรงแรม, CAMP = ลานกางเต็นท์, RENTAL = หอพัก / อพาร์ตเมนต์รายเดือน.
 * RENTAL has no terminal of its own yet: until it ships, a RENTAL tenant runs
 * on the hotel PMS core (every `=== 'CAMP' ? … : hotel` branch treats it as a
 * hotel), but it is still its own line for plan changes and add-on grants.
 */
export type PlanProductLine = 'HOTEL' | 'CAMP' | 'RENTAL';

/** Thai label of each line, used in user-facing errors. */
export const PRODUCT_LINE_LABEL: Readonly<Record<PlanProductLine, string>> = {
  HOTEL: 'ระบบโรงแรม',
  CAMP: 'ระบบลานกางเต็นท์',
  RENTAL: 'ระบบหอพัก',
};

interface PlanLike {
  id?: string | null;
  code?: string | null;
  system?: string | null;
}

/** Same rule as the frontend: `system`, falling back to the CAMP / RENT code prefix. */
export function planProductLine(plan: PlanLike): PlanProductLine {
  const system = String(plan.system ?? '').toUpperCase();
  const code = String(plan.code ?? '').toUpperCase();
  if (system === 'CAMP') return 'CAMP';
  if (system === 'RENTAL') return 'RENTAL';
  if (system === 'HOTEL') return 'HOTEL';
  if (code.startsWith('CAMP')) return 'CAMP';
  if (code.startsWith('RENT')) return 'RENTAL';
  return 'HOTEL';
}

/** `tenants.property_type` → product line (mirrors onboarding's PROPERTY_TYPE). */
export function productLineFromPropertyType(type: string | null | undefined): PlanProductLine {
  const t = String(type ?? '')
    .trim()
    .toLowerCase();
  if (t === 'campground') return 'CAMP';
  if (t === 'rental') return 'RENTAL';
  return 'HOTEL';
}

export function isTrialPlan(plan: PlanLike): boolean {
  return TRIAL_PLAN_CODES.has(String(plan.code ?? '').toUpperCase());
}

export function assertPlanChangeAllowed(
  currentPlan: PlanLike,
  newPlan: PlanLike,
  options: { isPlatformAdmin?: boolean } = {},
): void {
  if (options.isPlatformAdmin) return;

  const currentLine = planProductLine(currentPlan);
  const newLine = planProductLine(newPlan);
  if (currentLine !== newLine) {
    // Flat { code, message, details } — the shape AllExceptionsFilter passes through.
    throw new BadRequestException({
      code: 'CROSS_PRODUCT_LINE',
      message: crossLineMessage(currentLine, newLine),
      details: { currentLine, requestedLine: newLine },
    });
  }

  const samePlan = !!currentPlan.id && currentPlan.id === newPlan.id;
  if (isTrialPlan(newPlan) && !samePlan) {
    throw new BadRequestException({
      code: 'TRIAL_ALREADY_USED',
      message: 'บัญชีนี้ใช้สิทธิ์ทดลองใช้ฟรีไปแล้ว กรุณาเลือกแพ็กเกจแบบชำระเงิน',
    });
  }
}

function crossLineMessage(current: PlanProductLine, next: PlanProductLine): string {
  const from = PRODUCT_LINE_LABEL[current];
  const to = PRODUCT_LINE_LABEL[next];
  const toPlan = to.replace('ระบบ', 'แพ็กเกจ');
  return `บัญชีนี้ใช้${from} ไม่สามารถเปลี่ยนเป็น${toPlan}ได้ — หากต้องการใช้${to} กรุณาสมัครบัญชีใหม่`;
}

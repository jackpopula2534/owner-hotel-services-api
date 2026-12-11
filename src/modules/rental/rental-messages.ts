/**
 * LINE texts and reminder rules of the rental sub-system — pure functions,
 * unit-tested in rental-messages.spec.ts.
 */

const TH_MONTHS = [
  'ม.ค.',
  'ก.พ.',
  'มี.ค.',
  'เม.ย.',
  'พ.ค.',
  'มิ.ย.',
  'ก.ค.',
  'ส.ค.',
  'ก.ย.',
  'ต.ค.',
  'พ.ย.',
  'ธ.ค.',
];
const DAY_MS = 24 * 60 * 60 * 1000;
/** Days after the due date on which an overdue reminder goes out. */
export const OVERDUE_REMINDER_DAYS: ReadonlySet<number> = new Set([1, 3, 7, 14]);
/** Days before the due date for the "due soon" reminder. */
export const DUE_SOON_DAYS = 2;

const LINK_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const LINK_COMMAND = /เชื่อม\s*หอพัก\s*[:：]?\s*([A-Z0-9]{6})/i;

export type ReminderKind = 'due_soon' | 'overdue';

export function thaiPeriod(period: string): string {
  const [y, m] = period.split('-').map(Number);
  return `${TH_MONTHS[m - 1] ?? '?'} ${y + 543}`;
}

export function thaiDate(date: Date): string {
  return `${date.getUTCDate()} ${TH_MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear() + 543}`;
}

function baht(n: number): string {
  return `${n.toLocaleString('th-TH', { maximumFractionDigits: 2 })} บาท`;
}

function startOfUtcDay(date: Date): number {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

/** Which reminder, if any, an unpaid bill gets on `today` (Bangkok calendar day as UTC date). */
export function reminderKindFor(
  dueDate: Date,
  today: Date,
): { kind: ReminderKind; days: number } | null {
  const diff = Math.round((startOfUtcDay(today) - startOfUtcDay(dueDate)) / DAY_MS);
  if (diff === -DUE_SOON_DAYS) return { kind: 'due_soon', days: DUE_SOON_DAYS };
  if (OVERDUE_REMINDER_DAYS.has(diff)) return { kind: 'overdue', days: diff };
  return null;
}

export interface BillMessageInput {
  propertyName: string;
  roomNumber: string;
  period: string;
  amountDue: number;
  dueDate: Date;
  promptpayId?: string | null;
}

export function billIssuedMessage(input: BillMessageInput): string {
  return [
    `${input.propertyName}: บิลค่าเช่า ${thaiPeriod(input.period)} ห้อง ${input.roomNumber} ออกแล้ว`,
    `ยอดชำระ ${baht(input.amountDue)} ครบกำหนด ${thaiDate(input.dueDate)}`,
    input.promptpayId ? `โอน PromptPay: ${input.promptpayId}` : null,
    'ดูรายละเอียด สแกน QR และส่งสลิปได้ที่ลิงก์พอร์ทัลที่หอพักส่งให้',
  ]
    .filter(Boolean)
    .join('\n');
}

export function reminderMessage(kind: ReminderKind, days: number, input: BillMessageInput): string {
  const head =
    kind === 'due_soon'
      ? `เตือนความจำ: บิลค่าเช่า ${thaiPeriod(input.period)} ห้อง ${input.roomNumber} จะครบกำหนดในอีก ${days} วัน (${thaiDate(input.dueDate)})`
      : `บิลค่าเช่า ${thaiPeriod(input.period)} ห้อง ${input.roomNumber} เลยกำหนดชำระมา ${days} วันแล้ว`;
  return [
    `${input.propertyName}`,
    head,
    `ยอดที่ต้องชำระ ${baht(input.amountDue)}`,
    input.promptpayId ? `โอน PromptPay: ${input.promptpayId}` : null,
    'ถ้าชำระแล้ว ส่งสลิปในลิงก์พอร์ทัลได้เลย ขอบคุณครับ',
  ]
    .filter(Boolean)
    .join('\n');
}

/** Six characters without look-alikes (no 0/O, 1/I/L). */
export function generateLinkCode(random: () => number = Math.random): string {
  let code = '';
  for (let i = 0; i < 6; i += 1) code += LINK_ALPHABET[Math.floor(random() * LINK_ALPHABET.length)];
  return code;
}

/** "เชื่อมหอพัก AB3K9Q" → "AB3K9Q" */
export function parseLinkCommand(text: string): string | null {
  const m = LINK_COMMAND.exec(text.trim());
  return m ? m[1].toUpperCase() : null;
}

export function linkCommandText(code: string): string {
  return `เชื่อมหอพัก ${code}`;
}

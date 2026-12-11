import {
  billIssuedMessage,
  generateLinkCode,
  linkCommandText,
  parseLinkCommand,
  reminderKindFor,
  reminderMessage,
  thaiPeriod,
} from './rental-messages';

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

describe('rental-messages', () => {
  it('schedules reminders 2 days before and 1/3/7/14 days after the due date', () => {
    const due = d('2027-01-05');
    expect(reminderKindFor(due, d('2027-01-03'))).toEqual({ kind: 'due_soon', days: 2 });
    expect(reminderKindFor(due, d('2027-01-04'))).toBeNull();
    expect(reminderKindFor(due, d('2027-01-05'))).toBeNull();
    expect(reminderKindFor(due, d('2027-01-06'))).toEqual({ kind: 'overdue', days: 1 });
    expect(reminderKindFor(due, d('2027-01-08'))).toEqual({ kind: 'overdue', days: 3 });
    expect(reminderKindFor(due, d('2027-01-19'))).toEqual({ kind: 'overdue', days: 14 });
    expect(reminderKindFor(due, d('2027-01-20'))).toBeNull();
  });

  it('writes the bill and reminder texts in Thai with the amount and PromptPay', () => {
    const input = {
      propertyName: 'บ้านสวนแมนชั่น',
      roomNumber: '305',
      period: '2026-12',
      amountDue: 4204,
      dueDate: d('2027-01-05'),
      promptpayId: '0812345678',
    };
    expect(thaiPeriod('2026-12')).toBe('ธ.ค. 2569');
    const bill = billIssuedMessage(input);
    expect(bill).toContain('ห้อง 305');
    expect(bill).toContain('5 ม.ค. 2570');
    expect(bill).toContain('0812345678');
    expect(reminderMessage('overdue', 3, input)).toContain('เลยกำหนดชำระมา 3 วัน');
    expect(reminderMessage('due_soon', 2, { ...input, promptpayId: null })).not.toContain(
      'PromptPay',
    );
  });

  it('round-trips the link command and avoids look-alike characters', () => {
    const code = generateLinkCode(() => 0.999);
    expect(code).toMatch(/^[A-HJ-KM-NP-Z2-9]{6}$/);
    expect(parseLinkCommand(linkCommandText('AB3K9Q'))).toBe('AB3K9Q');
    expect(parseLinkCommand('เชื่อม หอพัก: ab3k9q ')).toBe('AB3K9Q');
    expect(parseLinkCommand('สวัสดีครับ')).toBeNull();
  });
});

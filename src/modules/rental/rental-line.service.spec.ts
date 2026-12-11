import { Prisma } from '@prisma/client';
import { LineTextHookRegistry } from '../messaging/line-text-hooks';
import { RentalBillingService } from './rental-billing.service';
import { RentalLeasesService } from './rental-leases.service';
import { RentalLineService } from './rental-line.service';

const dec = (n: number) => new Prisma.Decimal(n);

function invoice(overrides: Record<string, unknown> = {}) {
  return {
    id: 'inv-1',
    tenantId: 'tenant-1',
    propertyId: 'prop-1',
    period: '2026-12',
    status: 'unpaid',
    dueDate: new Date('2027-01-05T00:00:00.000Z'),
    subtotal: dec(4204),
    lateFee: dec(0),
    slipSubmittedAt: null,
    items: [],
    lease: {
      lateFeePerDay: dec(0),
      lateFeeMax: null,
      room: { number: '305' },
      property: { name: 'บ้านสวนแมนชั่น' },
      resident: {
        id: 'res-1',
        firstName: 'สมชาย',
        lastName: null,
        phone: null,
        lineUserId: 'U123',
      },
    },
    ...overrides,
  };
}

function setup() {
  const prisma = {
    rentalResident: { findFirst: jest.fn(), update: jest.fn().mockResolvedValue({}) },
    rentalInvoice: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    paymentAccount: {
      findMany: jest.fn().mockResolvedValue([{ propertyId: 'prop-1', promptpayId: '0812345678' }]),
    },
  };
  const line = { pushText: jest.fn().mockResolvedValue(true) };
  const channels = {
    getOne: jest.fn().mockResolvedValue({
      status: 'CONNECTED',
      displayName: 'หอบ้านสวน',
      externalAccountId: '@baansuan',
    }),
  };
  const hooks = new LineTextHookRegistry();
  const billing = new RentalBillingService(
    prisma as never,
    new RentalLeasesService(prisma as never),
  );
  const service = new RentalLineService(
    prisma as never,
    line as never,
    hooks,
    channels as never,
    billing,
  );
  return { prisma, line, channels, hooks, service };
}

describe('RentalLineService', () => {
  it('links the sender when the code matches and registers itself as a LINE hook', async () => {
    const { prisma, hooks, service } = setup();
    service.onModuleInit();
    prisma.rentalResident.findFirst.mockResolvedValue({
      id: 'res-1',
      firstName: 'สมชาย',
      leases: [{ room: { number: '305' } }],
    });

    const reply = await hooks.run('tenant-1', 'U999', 'เชื่อมหอพัก AB3K9Q');

    expect(reply).toContain('ห้อง 305');
    expect(prisma.rentalResident.findFirst.mock.calls[0][0].where).toMatchObject({
      tenantId: 'tenant-1',
      lineLinkCode: 'AB3K9Q',
    });
    expect(prisma.rentalResident.update.mock.calls[0][0].data).toMatchObject({
      lineUserId: 'U999',
      lineLinkCode: null,
    });
  });

  it('answers an unknown code and ignores ordinary chat', async () => {
    const { prisma, service } = setup();
    prisma.rentalResident.findFirst.mockResolvedValue(null);
    await expect(
      service.handleLinkCommand('tenant-1', 'U1', 'เชื่อมหอพัก ZZZZZZ'),
    ).resolves.toContain('ไม่ถูกต้อง');
    await expect(service.handleLinkCommand('tenant-1', 'U1', 'ขอบคุณครับ')).resolves.toBeNull();
  });

  it('refuses a link code when the dorm has no LINE OA', async () => {
    const { channels, service } = setup();
    channels.getOne.mockResolvedValue(null);
    await expect(service.issueLinkCode('res-1', 'tenant-1')).rejects.toThrow('LINE OA');
  });

  it('pushes "bill issued" with the amount to linked residents', async () => {
    const { prisma, line, service } = setup();
    prisma.rentalInvoice.findMany.mockResolvedValue([invoice()]);
    await expect(service.notifyBillsIssued(['inv-1'], 'tenant-1')).resolves.toBe(1);
    expect(line.pushText).toHaveBeenCalledWith(
      'tenant-1',
      'U123',
      expect.stringContaining('4,204'),
    );
  });

  it('sends one reminder per bill per day and claims it first', async () => {
    const { prisma, line, service } = setup();
    prisma.rentalInvoice.findMany.mockResolvedValue([
      invoice(),
      invoice({ id: 'inv-2', dueDate: new Date('2027-01-04T00:00:00.000Z') }), // 4 days late: no reminder
    ]);
    // 2027-01-08 09:05 Bangkok = 3 days after the due date
    const res = await service.sendDailyReminders(new Date('2027-01-08T02:05:00.000Z'));
    expect(res).toEqual({ sent: 1, considered: 2 });
    expect(prisma.rentalInvoice.updateMany).toHaveBeenCalledTimes(1);
    expect(line.pushText.mock.calls[0][2]).toContain('เลยกำหนดชำระมา 3 วัน');

    prisma.rentalInvoice.updateMany.mockResolvedValue({ count: 0 }); // already claimed today
    line.pushText.mockClear();
    await service.sendDailyReminders(new Date('2027-01-08T02:10:00.000Z'));
    expect(line.pushText).not.toHaveBeenCalled();
  });
});

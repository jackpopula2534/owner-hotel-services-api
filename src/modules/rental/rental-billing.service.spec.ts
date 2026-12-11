import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { RentalBillingService } from './rental-billing.service';
import { RentalLeasesService } from './rental-leases.service';

const TENANT = 'tenant-1';
const PROPERTY = 'prop-1';
const dec = (n: number) => new Prisma.Decimal(n);

function makePrisma() {
  return {
    property: { findFirst: jest.fn().mockResolvedValue({ id: PROPERTY }) },
    room: { findMany: jest.fn().mockResolvedValue([]) },
    rentalLease: { findMany: jest.fn().mockResolvedValue([]) },
    rentalUtilityRate: { findMany: jest.fn().mockResolvedValue([]), upsert: jest.fn() },
    rentalMeterReading: { findMany: jest.fn().mockResolvedValue([]), upsert: jest.fn() },
    rentalInvoice: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn(),
      create: jest
        .fn()
        .mockImplementation(({ data }) => Promise.resolve({ id: `inv-${data.invoiceNo}` })),
      update: jest.fn(),
    },
    paymentAccount: { findFirst: jest.fn().mockResolvedValue(null) },
  };
}

function lease(overrides: Record<string, unknown> = {}) {
  return {
    id: 'lease-305',
    roomId: 'room-305',
    monthlyRent: dec(3500),
    commonFee: dec(200),
    parkingFee: dec(0),
    billingDueDay: 5,
    room: { number: '305' },
    ...overrides,
  };
}

describe('RentalBillingService', () => {
  let prisma: ReturnType<typeof makePrisma>;
  let service: RentalBillingService;

  beforeEach(() => {
    prisma = makePrisma();
    const leases = new RentalLeasesService(prisma as never);
    service = new RentalBillingService(prisma as never, leases);
  });

  it('rejects a building outside the tenant', async () => {
    prisma.property.findFirst.mockResolvedValue(null);
    await expect(
      service.runBilling({ propertyId: PROPERTY, period: '2026-12' }, TENANT),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  describe('upsertRate', () => {
    it('stores the at-cost rate and reports it compliant', async () => {
      prisma.rentalUtilityRate.upsert.mockImplementation(({ create }) =>
        Promise.resolve({ id: 'r1', ...create }),
      );
      const res = await service.upsertRate(
        {
          propertyId: PROPERTY,
          period: '2026-12',
          utility: 'electric',
          mode: 'at_cost',
          masterBillAmount: 18000,
          masterBillUnits: 4000,
        },
        TENANT,
      );
      expect(res.ratePerUnit).toBe(4.5);
      expect(res.compliance.ok).toBe(true);
    });

    it('flags a flat rate above the real cost', async () => {
      prisma.rentalUtilityRate.upsert.mockImplementation(({ create }) =>
        Promise.resolve({ id: 'r1', ...create }),
      );
      const res = await service.upsertRate(
        {
          propertyId: PROPERTY,
          period: '2026-12',
          utility: 'electric',
          mode: 'flat',
          ratePerUnit: 8,
          masterBillAmount: 18000,
          masterBillUnits: 4000,
        },
        TENANT,
      );
      expect(res.compliance).toMatchObject({ ok: false, costPerUnit: 4.5 });
    });

    it('turns an incomplete at-cost input into a 400', async () => {
      await expect(
        service.upsertRate(
          { propertyId: PROPERTY, period: '2026-12', utility: 'water', mode: 'at_cost' },
          TENANT,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('saveReadings', () => {
    beforeEach(() => {
      prisma.room.findMany.mockResolvedValue([{ id: 'room-305', number: '305' }]);
      prisma.rentalMeterReading.upsert.mockImplementation(({ create }) => Promise.resolve(create));
    });

    it('computes units from last month and flags a spike', async () => {
      prisma.rentalMeterReading.findMany.mockResolvedValue([
        {
          roomId: 'room-305',
          utility: 'electric',
          period: '2026-11',
          currentValue: dec(1000),
          units: dec(100),
        },
      ]);
      const res = await service.saveReadings(
        {
          propertyId: PROPERTY,
          period: '2026-12',
          readings: [{ roomId: 'room-305', utility: 'electric', currentValue: 1250 }],
        },
        TENANT,
        'user-1',
      );
      expect(res.errors).toEqual([]);
      expect(res.saved[0]).toMatchObject({
        previousValue: 1000,
        units: 250,
        flagged: true,
        readById: 'user-1',
      });
    });

    it('starts from the lease meter reading on the first month', async () => {
      prisma.rentalLease.findMany.mockResolvedValue([
        { roomId: 'room-305', electricMeterStart: dec(500), waterMeterStart: null },
      ]);
      const res = await service.saveReadings(
        {
          propertyId: PROPERTY,
          period: '2026-12',
          readings: [{ roomId: 'room-305', utility: 'electric', currentValue: 612 }],
        },
        TENANT,
      );
      expect(res.saved[0]).toMatchObject({ previousValue: 500, units: 112, flagged: false });
    });

    it('refuses a reading lower than the previous one', async () => {
      prisma.rentalMeterReading.findMany.mockResolvedValue([
        {
          roomId: 'room-305',
          utility: 'water',
          period: '2026-11',
          currentValue: dec(400),
          units: dec(6),
        },
      ]);
      const res = await service.saveReadings(
        {
          propertyId: PROPERTY,
          period: '2026-12',
          readings: [{ roomId: 'room-305', utility: 'water', currentValue: 390 }],
        },
        TENANT,
      );
      expect(res.saved).toHaveLength(0);
      expect(res.errors[0].message).toContain('น้อยกว่าครั้งก่อน');
      expect(prisma.rentalMeterReading.upsert).not.toHaveBeenCalled();
    });
  });

  describe('runBilling', () => {
    const electricRate = { utility: 'electric', ratePerUnit: dec(4.5), costPerUnit: dec(4.5) };

    it('bills rent, metered electricity and fees, due on the 5th of next month', async () => {
      prisma.rentalLease.findMany.mockResolvedValue([lease()]);
      prisma.rentalUtilityRate.findMany.mockResolvedValue([electricRate]);
      prisma.rentalMeterReading.findMany.mockResolvedValue([
        { roomId: 'room-305', utility: 'electric', units: dec(112) },
      ]);

      const res = await service.runBilling({ propertyId: PROPERTY, period: '2026-12' }, TENANT);

      expect(res.created).toBe(1);
      const { data } = prisma.rentalInvoice.create.mock.calls[0][0];
      expect(data).toMatchObject({
        invoiceNo: 'R202612-305',
        subtotal: 3500 + 504 + 200,
        tenantId: TENANT,
      });
      expect(data.dueDate).toEqual(new Date('2027-01-05T00:00:00.000Z'));
      expect(data.items.create.map((i: { kind: string }) => i.kind)).toEqual([
        'rent',
        'electric',
        'common',
      ]);
      expect(res.compliance[0].ok).toBe(true);
    });

    it('skips a room already billed and a room missing its meter reading', async () => {
      prisma.rentalLease.findMany.mockResolvedValue([
        lease(),
        lease({ id: 'lease-306', roomId: 'room-306', room: { number: '306' } }),
      ]);
      prisma.rentalUtilityRate.findMany.mockResolvedValue([electricRate]);
      prisma.rentalMeterReading.findMany.mockResolvedValue([
        { roomId: 'room-306', utility: 'electric', units: dec(80) },
      ]);
      prisma.rentalInvoice.findMany.mockResolvedValue([
        { leaseId: 'lease-306', invoiceNo: 'R202612-306', status: 'unpaid' },
      ]);

      const res = await service.runBilling({ propertyId: PROPERTY, period: '2026-12' }, TENANT);

      expect(res.created).toBe(0);
      expect(res.skipped).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            roomNumber: '305',
            reason: 'missing_meter',
            utility: 'electric',
          }),
          expect.objectContaining({ roomNumber: '306', reason: 'already_billed' }),
        ]),
      );
    });

    it('bills again after a void, with a new invoice number', async () => {
      prisma.rentalLease.findMany.mockResolvedValue([lease()]);
      prisma.rentalInvoice.findMany.mockResolvedValue([
        { leaseId: 'lease-305', invoiceNo: 'R202612-305', status: 'void' },
      ]);

      const res = await service.runBilling({ propertyId: PROPERTY, period: '2026-12' }, TENANT);

      expect(res.created).toBe(1);
      expect(prisma.rentalInvoice.create.mock.calls[0][0].data.invoiceNo).toBe('R202612-305-2');
    });
  });

  describe('recordPayment', () => {
    const invoice = {
      id: 'inv-1',
      invoiceNo: 'R202612-305',
      roomId: 'room-305',
      status: 'unpaid',
      dueDate: new Date('2027-01-05T00:00:00.000Z'),
      subtotal: dec(4204),
      lateFee: dec(0),
      lease: {
        lateFeePerDay: dec(50),
        lateFeeMax: dec(500),
        resident: { firstName: 'สมชาย', lastName: null },
      },
    };

    beforeEach(() => {
      prisma.rentalInvoice.findFirst.mockResolvedValue(invoice);
      prisma.rentalInvoice.update.mockImplementation(({ data }) =>
        Promise.resolve({ ...invoice, ...data }),
      );
    });

    it('adds the late fee for days past due', async () => {
      await service.recordPayment(
        'inv-1',
        { amount: 4354, method: 'promptpay', paidAt: '2027-01-08T10:00:00+07:00' },
        TENANT,
      );
      expect(prisma.rentalInvoice.update.mock.calls[0][0].data).toMatchObject({
        status: 'paid',
        lateFee: 150,
        total: 4354,
      });
    });

    it('rejects an amount below the total', async () => {
      await expect(
        service.recordPayment(
          'inv-1',
          { amount: 4204, method: 'cash', paidAt: '2027-01-08T10:00:00+07:00' },
          TENANT,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('can waive the late fee', async () => {
      await service.recordPayment(
        'inv-1',
        {
          amount: 4204,
          method: 'transfer',
          paidAt: '2027-01-08T10:00:00+07:00',
          waiveLateFee: true,
        },
        TENANT,
      );
      expect(prisma.rentalInvoice.update.mock.calls[0][0].data).toMatchObject({
        lateFee: 0,
        total: 4204,
      });
    });

    it('refuses to pay a bill twice', async () => {
      prisma.rentalInvoice.findFirst.mockResolvedValue({ ...invoice, status: 'paid' });
      await expect(
        service.recordPayment('inv-1', { amount: 4204, method: 'cash' }, TENANT),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('slips from the tenant portal', () => {
    const slipInvoice = {
      id: 'inv-1',
      invoiceNo: 'R202612-305',
      roomId: 'room-305',
      status: 'unpaid',
      dueDate: new Date('2027-01-05T00:00:00.000Z'),
      subtotal: dec(4204),
      lateFee: dec(0),
      slipSubmittedAt: new Date('2027-01-03T03:00:00.000Z'),
      slipAmount: dec(4204),
      slipUrl: '/uploads/rental-slips/s.jpg',
      lease: {
        lateFeePerDay: dec(50),
        lateFeeMax: null,
        resident: { firstName: 'สมชาย', lastName: null },
      },
    };

    beforeEach(() => {
      prisma.rentalInvoice.findFirst.mockResolvedValue(slipInvoice);
      prisma.rentalInvoice.update.mockImplementation(({ data }) =>
        Promise.resolve({ ...slipInvoice, ...data }),
      );
    });

    it('approves a slip as a payment dated when the slip was sent', async () => {
      await service.approveSlip('inv-1', {}, TENANT);
      expect(prisma.rentalInvoice.update.mock.calls[0][0].data).toMatchObject({
        status: 'paid',
        paidAmount: 4204,
        paymentMethod: 'promptpay',
        slipUrl: '/uploads/rental-slips/s.jpg',
        lateFee: 0,
      });
    });

    it('rejects a slip and puts the bill back to unpaid with the reason', async () => {
      const res = await service.rejectSlip('inv-1', { reason: 'ยอดไม่ตรง' }, TENANT);
      expect(prisma.rentalInvoice.update.mock.calls[0][0].data).toEqual({
        slipSubmittedAt: null,
        slipAmount: null,
        slipRejectedReason: 'ยอดไม่ตรง',
      });
      expect(res.displayStatus).not.toBe('reviewing');
    });

    it('has nothing to review without a slip', async () => {
      prisma.rentalInvoice.findFirst.mockResolvedValue({ ...slipInvoice, slipSubmittedAt: null });
      await expect(service.approveSlip('inv-1', {}, TENANT)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });
});

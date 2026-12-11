import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { RentalLeasesService, maskIdCard } from './rental-leases.service';

const TENANT = 'tenant-1';
const PROPERTY = 'prop-1';

function makePrisma() {
  const tx = {
    rentalResident: { create: jest.fn().mockResolvedValue({ id: 'res-new' }) },
    rentalLease: {
      create: jest
        .fn()
        .mockImplementation(({ data }) => Promise.resolve({ id: 'lease-1', ...data })),
      update: jest
        .fn()
        .mockImplementation(({ data }) => Promise.resolve({ id: 'lease-1', ...data })),
    },
    room: { update: jest.fn().mockResolvedValue({}) },
  };
  return {
    tx,
    property: { findFirst: jest.fn().mockResolvedValue({ id: PROPERTY }) },
    room: { findFirst: jest.fn().mockResolvedValue({ id: 'room-305', number: '305' }) },
    rentalResident: {
      findFirst: jest.fn().mockResolvedValue({ id: 'res-1' }),
      findMany: jest.fn(),
    },
    rentalLease: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn() },
    rentalInvoice: { count: jest.fn().mockResolvedValue(0) },
    $transaction: jest.fn().mockImplementation((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
}

const baseLease = {
  propertyId: PROPERTY,
  roomId: 'room-305',
  startDate: '2026-12-01',
  monthlyRent: 3500,
};

describe('RentalLeasesService', () => {
  let prisma: ReturnType<typeof makePrisma>;
  let service: RentalLeasesService;

  beforeEach(() => {
    prisma = makePrisma();
    service = new RentalLeasesService(prisma as never);
  });

  it('masks ID card numbers', () => {
    expect(maskIdCard('1103700123456')).toBe('110*******456');
    expect(maskIdCard(null)).toBeNull();
  });

  describe('createLease', () => {
    it('creates the resident inline and marks the room occupied', async () => {
      await service.createLease(
        { ...baseLease, newResident: { firstName: 'สมชาย', phone: '0812345678' } },
        TENANT,
      );

      expect(prisma.tx.rentalResident.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            firstName: 'สมชาย',
            tenantId: TENANT,
            propertyId: PROPERTY,
          }),
        }),
      );
      expect(prisma.tx.rentalLease.create.mock.calls[0][0].data).toMatchObject({
        residentId: 'res-new',
        billingDueDay: 5,
        deposit: 0,
      });
      expect(prisma.tx.room.update).toHaveBeenCalledWith({
        where: { id: 'room-305' },
        data: { status: 'occupied' },
      });
    });

    it('needs a resident', async () => {
      await expect(service.createLease(baseLease, TENANT)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('refuses a second active lease on the same room', async () => {
      prisma.rentalLease.findFirst.mockResolvedValue({ id: 'lease-old' });
      await expect(
        service.createLease({ ...baseLease, residentId: 'res-1' }, TENANT),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('refuses an end date before the start date', async () => {
      await expect(
        service.createLease({ ...baseLease, residentId: 'res-1', endDate: '2026-11-30' }, TENANT),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('endLease', () => {
    const active = {
      id: 'lease-1',
      roomId: 'room-305',
      status: 'active',
      startDate: new Date('2026-12-01'),
      deposit: new Prisma.Decimal(7000),
      note: null,
      resident: { idCardNo: null },
    };

    it('refunds the deposit after deductions and sends the room to cleaning', async () => {
      prisma.rentalLease.findFirst.mockResolvedValue(active);
      prisma.rentalInvoice.count.mockResolvedValue(1);

      const res = await service.endLease(
        'lease-1',
        { moveOutDate: '2027-03-31', deductions: [{ description: 'ทาสีผนัง', amount: 1500 }] },
        TENANT,
      );

      expect(res).toMatchObject({ depositRefund: 5500, unpaidInvoices: 1 });
      expect(prisma.tx.rentalLease.update.mock.calls[0][0].data).toMatchObject({
        status: 'ended',
        depositRefunded: 5500,
      });
      expect(prisma.tx.room.update).toHaveBeenCalledWith({
        where: { id: 'room-305' },
        data: { status: 'cleaning' },
      });
    });

    it('refuses to end a lease twice', async () => {
      prisma.rentalLease.findFirst.mockResolvedValue({ ...active, status: 'ended' });
      await expect(
        service.endLease('lease-1', { moveOutDate: '2027-03-31' }, TENANT),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});

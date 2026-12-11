import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { RentalBillingService } from './rental-billing.service';
import { RentalLeasesService } from './rental-leases.service';
import { PORTAL_REPAIR_NOTE, RentalPortalService } from './rental-portal.service';
import { generatePortalToken, hashPortalToken, isPortalTokenShape } from './rental-portal-token';

const dec = (n: number) => new Prisma.Decimal(n);
const { token, hash } = generatePortalToken();

const RESIDENT = {
  id: 'res-1',
  tenantId: 'tenant-1',
  firstName: 'สมชาย',
  lastName: 'ใจดี',
  phone: '0812345678',
  lineLinkedAt: null,
  property: { id: 'prop-1', name: 'บ้านสวนแมนชั่น', phone: null },
  leases: [
    {
      id: 'lease-1',
      roomId: 'room-305',
      startDate: new Date('2026-12-01'),
      endDate: null,
      monthlyRent: dec(3500),
      billingDueDay: 5,
      room: { number: '305' },
    },
  ],
};

const INVOICE = {
  id: 'inv-1',
  invoiceNo: 'R202612-305',
  period: '2026-12',
  roomId: 'room-305',
  status: 'unpaid',
  dueDate: new Date('2099-01-05T00:00:00.000Z'),
  subtotal: dec(4204),
  lateFee: dec(0),
  paidAmount: dec(0),
  paidAt: null,
  slipSubmittedAt: null,
  slipRejectedReason: null,
  items: [{ description: 'ค่าเช่าห้อง 2026-12', amount: dec(3500) }],
  lease: {
    lateFeePerDay: dec(0),
    lateFeeMax: null,
    resident: { firstName: 'สมชาย', lastName: 'ใจดี' },
  },
};

function makePrisma() {
  return {
    rentalResident: { findFirst: jest.fn().mockResolvedValue(RESIDENT) },
    rentalInvoice: {
      findMany: jest.fn().mockResolvedValue([INVOICE]),
      findFirst: jest.fn().mockResolvedValue(INVOICE),
      update: jest.fn().mockResolvedValue({}),
    },
    paymentAccount: {
      findFirst: jest.fn().mockResolvedValue({ promptpayId: '0812345678', accountName: 'หอ' }),
    },
    maintenanceTask: {
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'mt-1', ...data })),
    },
  };
}

describe('portal tokens', () => {
  it('hashes tokens and only accepts the expected shape', () => {
    expect(hashPortalToken(token)).toBe(hash);
    expect(hash).toHaveLength(64);
    expect(isPortalTokenShape(token)).toBe(true);
    expect(isPortalTokenShape('short')).toBe(false);
    expect(generatePortalToken().token).not.toBe(token);
  });
});

describe('RentalPortalService', () => {
  let prisma: ReturnType<typeof makePrisma>;
  let storage: { save: jest.Mock };
  let service: RentalPortalService;
  let line: { lineStatus: jest.Mock; issueLinkCode: jest.Mock };

  beforeEach(() => {
    prisma = makePrisma();
    storage = { save: jest.fn().mockResolvedValue({ path: '/uploads/rental-slips/slip-1.jpg' }) };
    const billing = new RentalBillingService(
      prisma as never,
      new RentalLeasesService(prisma as never),
    );
    line = {
      lineStatus: jest.fn().mockResolvedValue({
        available: true,
        linked: false,
        oaName: 'หอบ้านสวน',
        oaBasicId: '@baansuan',
      }),
      issueLinkCode: jest.fn().mockResolvedValue({ code: 'AB3K9Q', command: 'เชื่อมหอพัก AB3K9Q' }),
    };
    service = new RentalPortalService(prisma as never, storage as never, billing, line as never);
  });

  it('looks the resident up by the token hash and shows their bills', async () => {
    const portal = await service.getPortal(token);
    expect(prisma.rentalResident.findFirst.mock.calls[0][0].where).toEqual({
      portalTokenHash: hash,
    });
    expect(portal.room.number).toBe('305');
    expect(portal.invoices[0]).toMatchObject({
      invoiceNo: 'R202612-305',
      amountDue: 4204,
      displayStatus: 'unpaid',
    });
    expect(prisma.rentalInvoice.findMany.mock.calls[0][0].where).toMatchObject({
      tenantId: 'tenant-1',
      leaseId: 'lease-1',
    });
    expect(portal).not.toHaveProperty('resident.phone');
  });

  it('tells the tenant whether LINE can be linked and issues a link code', async () => {
    const portal = await service.getPortal(token);
    expect(portal.line).toMatchObject({ available: true, linked: false });
    await expect(service.issueLineLink(token)).resolves.toMatchObject({ code: 'AB3K9Q' });
    expect(line.issueLinkCode).toHaveBeenCalledWith('res-1', 'tenant-1');
  });

  it('rejects malformed, unknown and moved-out links the same way', async () => {
    await expect(service.getPortal('bad')).rejects.toBeInstanceOf(NotFoundException);
    prisma.rentalResident.findFirst.mockResolvedValueOnce(null);
    await expect(service.getPortal(token)).rejects.toBeInstanceOf(NotFoundException);
    prisma.rentalResident.findFirst.mockResolvedValueOnce({ ...RESIDENT, leases: [] });
    await expect(service.getPortal(token)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('stores the slip and marks the bill for review', async () => {
    const res = await service.submitSlip(
      token,
      'inv-1',
      {},
      { buffer: Buffer.from('x'), originalname: 's.jpg', mimetype: 'image/jpeg' },
    );
    expect(res).toEqual({ received: true, displayStatus: 'reviewing' });
    expect(prisma.rentalInvoice.findFirst.mock.calls[0][0].where).toMatchObject({
      id: 'inv-1',
      leaseId: 'lease-1',
      tenantId: 'tenant-1',
    });
    expect(prisma.rentalInvoice.update.mock.calls[0][0].data).toMatchObject({
      slipUrl: '/uploads/rental-slips/slip-1.jpg',
      slipAmount: 4204,
      slipRejectedReason: null,
    });
  });

  it('refuses a second slip while one is waiting, and a missing file', async () => {
    prisma.rentalInvoice.findFirst.mockResolvedValueOnce({
      ...INVOICE,
      slipSubmittedAt: new Date(),
    });
    await expect(
      service.submitSlip(
        token,
        'inv-1',
        {},
        { buffer: Buffer.from('x'), originalname: 's.jpg', mimetype: 'image/jpeg' },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.submitSlip(token, 'inv-1', {}, undefined)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(storage.save).not.toHaveBeenCalled();
  });

  it('raises a repair for the room without switching the room to maintenance', async () => {
    const task = await service.createRepair(token, { category: 'plumbing', title: 'ก๊อกน้ำรั่ว' });
    expect(task).toMatchObject({
      tenantId: 'tenant-1',
      roomId: 'room-305',
      title: 'ห้อง 305: ก๊อกน้ำรั่ว',
      status: 'pending',
    });
    expect(prisma.maintenanceTask.create.mock.calls[0][0].data.notes).toContain(PORTAL_REPAIR_NOTE);
  });
});

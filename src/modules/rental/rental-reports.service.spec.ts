import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { RentalBillingService } from './rental-billing.service';
import { RentalLeasesService } from './rental-leases.service';
import { RentalReportsService } from './rental-reports.service';

const TENANT = 'tenant-1';
const PROPERTY = 'prop-1';
const dec = (n: number) => new Prisma.Decimal(n);

function makePrisma() {
  return {
    property: { findFirst: jest.fn().mockResolvedValue({ id: PROPERTY }) },
    room: { findMany: jest.fn().mockResolvedValue([]) },
    rentalLease: { findMany: jest.fn().mockResolvedValue([]) },
    rentalUtilityRate: { findMany: jest.fn().mockResolvedValue([]) },
    rentalInvoice: { findMany: jest.fn().mockResolvedValue([]) },
  };
}

const item = (kind: string, amount: number, quantity = 1) => ({
  kind,
  amount: dec(amount),
  quantity: dec(quantity),
});

describe('RentalReportsService', () => {
  let prisma: ReturnType<typeof makePrisma>;
  let service: RentalReportsService;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2027-01-08T03:00:00.000Z')); // 8 ม.ค. 10:00 น.
    prisma = makePrisma();
    const leases = new RentalLeasesService(prisma as never);
    const billing = new RentalBillingService(prisma as never, leases);
    service = new RentalReportsService(prisma as never, leases, billing);
  });

  afterEach(() => jest.useRealTimers());

  describe('summary', () => {
    const query = { propertyId: PROPERTY, from: '2026-11', to: '2026-12' };

    it('rejects a bad range before touching the database', async () => {
      await expect(service.summary({ ...query, from: '2027-01' }, TENANT)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(prisma.property.findFirst).not.toHaveBeenCalled();
    });

    it('rejects a building outside the tenant', async () => {
      prisma.property.findFirst.mockResolvedValue(null);
      await expect(service.summary(query, TENANT)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('totals billed, collected, outstanding and cash received per month', async () => {
      const lease = { lateFeePerDay: dec(50), lateFeeMax: dec(500) };
      prisma.rentalInvoice.findMany
        .mockResolvedValueOnce([
          {
            period: '2026-11',
            status: 'paid',
            dueDate: new Date('2026-12-05'),
            subtotal: dec(4000),
            lateFee: dec(100),
            paidAmount: dec(4100),
            items: [item('rent', 3500), item('electric', 450, 100), item('water', 50, 5)],
            lease,
          },
          {
            period: '2026-12',
            status: 'paid',
            dueDate: new Date('2027-01-05'),
            subtotal: dec(3900),
            lateFee: dec(0),
            paidAmount: dec(3900),
            items: [item('rent', 3500), item('electric', 400, 80)],
            lease,
          },
          {
            period: '2026-12',
            status: 'unpaid',
            dueDate: new Date('2027-01-05'),
            subtotal: dec(4100),
            lateFee: dec(0),
            paidAmount: dec(0),
            items: [item('rent', 3500), item('electric', 600, 120)],
            lease,
          },
        ])
        .mockResolvedValueOnce([
          // บิล พ.ย. จ่ายเมื่อ 7 ธ.ค. → เงินเข้าเดือน ธ.ค.
          { paidAt: new Date('2026-12-07T04:00:00.000Z'), paidAmount: dec(4100) },
          // บิล ธ.ค. จ่าย 2 ม.ค. → อยู่นอกช่วงรายงาน
          { paidAt: new Date('2027-01-02T04:00:00.000Z'), paidAmount: dec(3900) },
        ]);
      prisma.rentalUtilityRate.findMany.mockResolvedValue([
        {
          period: '2026-12',
          utility: 'electric',
          mode: 'at_cost',
          ratePerUnit: dec(5),
          costPerUnit: dec(5),
          masterBillAmount: dec(900),
          masterBillUnits: dec(180),
        },
      ]);

      const res = await service.summary(query, TENANT);
      const [nov, decm] = res.months;

      expect(nov).toMatchObject({
        period: '2026-11',
        invoiceCount: 1,
        paidCount: 1,
        billed: 4000,
        collected: 4100,
        lateFees: 100,
        outstanding: 0,
        received: 0,
        collectionRate: 1,
      });
      expect(nov.byKind).toMatchObject({ rent: 3500, electric: 450, water: 50 });
      // ธ.ค.: ค้าง 4,100 + ค่าปรับ 3 วัน × 50
      expect(decm).toMatchObject({
        billed: 8000,
        collected: 3900,
        outstanding: 4250,
        received: 4100,
      });
      expect(decm.collectionRate).toBeCloseTo(0.488, 3);
      expect(res.totals).toMatchObject({ billed: 12000, collected: 8000, outstanding: 4250 });
      expect(res.totals.byKind.rent).toBe(10500);

      // ค่าไฟ ธ.ค.: เก็บ 1,000 จากบิลหลัก 900 → เก็บเกิน
      const decElectric = res.utilities.find(
        (u) => u.period === '2026-12' && u.utility === 'electric',
      );
      expect(decElectric).toMatchObject({
        billedUnits: 200,
        billedAmount: 1000,
        masterBillAmount: 900,
        difference: 100,
        overCollected: true,
      });
      // พ.ย. ไม่ได้ตั้งอัตรา แต่มีการเรียกเก็บ → ยังแสดง โดยไม่มีบิลหลักให้เทียบ
      const novWater = res.utilities.find((u) => u.period === '2026-11' && u.utility === 'water');
      expect(novWater).toMatchObject({ billedAmount: 50, difference: null, overCollected: false });
    });

    it('excludes voided bills and scopes the query to the tenant', async () => {
      await service.summary(query, TENANT);
      const where = prisma.rentalInvoice.findMany.mock.calls[0][0].where;
      expect(where).toMatchObject({
        tenantId: TENANT,
        propertyId: PROPERTY,
        status: { not: 'void' },
        period: { in: ['2026-11', '2026-12'] },
      });
    });
  });

  describe('arrears', () => {
    const invoice = (overrides: Record<string, unknown>) => ({
      id: 'inv-1',
      leaseId: 'lease-101',
      roomId: 'room-101',
      invoiceNo: 'R202612-101',
      period: '2026-12',
      status: 'unpaid',
      dueDate: new Date('2027-01-05'),
      subtotal: dec(4000),
      lateFee: dec(0),
      paidAmount: dec(0),
      slipSubmittedAt: null,
      items: [],
      lease: {
        id: 'lease-101',
        lateFeePerDay: dec(50),
        lateFeeMax: dec(500),
        resident: { id: 'res-1', firstName: 'สมชาย', lastName: 'ใจดี', phone: '0810000101' },
      },
      ...overrides,
    });

    it('groups unpaid bills per lease and ages them', async () => {
      prisma.rentalInvoice.findMany.mockResolvedValue([
        invoice({
          id: 'inv-old',
          invoiceNo: 'R202610-101',
          period: '2026-10',
          dueDate: new Date('2026-11-05'),
        }),
        invoice({}),
        invoice({
          id: 'inv-2',
          leaseId: 'lease-202',
          roomId: 'room-202',
          invoiceNo: 'R202701-202',
          period: '2027-01',
          dueDate: new Date('2027-02-05'),
          subtotal: dec(3000),
          slipSubmittedAt: new Date('2027-01-07T00:00:00.000Z'),
          lease: {
            id: 'lease-202',
            lateFeePerDay: dec(0),
            lateFeeMax: null,
            resident: { id: 'res-2', firstName: 'สมหญิง', lastName: null, phone: null },
          },
        }),
      ]);
      prisma.rentalLease.findMany.mockResolvedValue([
        { id: 'lease-101', status: 'active', deposit: dec(7000), depositRefunded: null },
        { id: 'lease-202', status: 'ended', deposit: dec(7000), depositRefunded: dec(5500) },
      ]);
      prisma.room.findMany.mockResolvedValue([
        { id: 'room-101', number: '101' },
        { id: 'room-202', number: '202' },
      ]);

      const res = await service.arrears({ propertyId: PROPERTY }, TENANT);

      expect(res.asOf).toBe('2027-01-08');
      expect(res.debtorCount).toBe(2);
      expect(res.invoiceCount).toBe(3);
      const [first, second] = res.debtors;
      // 101: ค้าง 2 ใบ — ใบ ต.ค. เกิน 64 วัน (ค่าปรับชนเพดาน 500) + ใบ ธ.ค. เกิน 3 วัน (150)
      expect(first).toMatchObject({
        roomNumber: '101',
        residentName: 'สมชาย ใจดี',
        oldestDaysOverdue: 64,
        bucket: 'd61_90',
        total: 4500 + 4150,
        depositHeld: 7000,
      });
      expect(first.invoices).toHaveLength(2);
      // 202: ยังไม่ถึงกำหนด ส่งสลิปแล้ว ย้ายออกและคืนประกันไปแล้ว
      expect(second).toMatchObject({
        roomNumber: '202',
        leaseStatus: 'ended',
        bucket: 'not_due',
        total: 3000,
        depositHeld: 0,
      });
      expect(second.invoices[0].reviewing).toBe(true);
      expect(res.aging).toEqual({
        not_due: 3000,
        d1_30: 4150,
        d31_60: 0,
        d61_90: 4500,
        d90_plus: 0,
      });
      expect(res.total).toBe(11650);
      expect(res.overdueTotal).toBe(8650);
    });

    it('returns an empty report when nobody owes anything', async () => {
      const res = await service.arrears({ propertyId: PROPERTY }, TENANT);
      expect(res).toMatchObject({ total: 0, debtorCount: 0, debtors: [] });
    });
  });

  describe('leaseWatch', () => {
    const lease = (roomId: string, endDate: string | null, firstName: string) => ({
      id: `lease-${roomId}`,
      roomId,
      startDate: new Date('2026-01-01'),
      endDate: endDate ? new Date(endDate) : null,
      monthlyRent: dec(3500),
      deposit: dec(7000),
      advanceRent: dec(3500),
      resident: { firstName, lastName: null, phone: '0810000000' },
    });

    it('lists leases ending within the window, expired first, plus vacancy cost', async () => {
      prisma.room.findMany.mockResolvedValue([
        { id: 'r101', number: '101', floor: 1, price: dec(3500) },
        { id: 'r102', number: '102', floor: 1, price: dec(3500) },
        { id: 'r103', number: '103', floor: 1, price: dec(3500) },
        { id: 'r104', number: '104', floor: 1, price: dec(4000) },
        { id: 'r105', number: '105', floor: 1, price: dec(3500) },
      ]);
      prisma.rentalLease.findMany.mockResolvedValue([
        lease('r101', '2027-02-28', 'ใกล้หมด'),
        lease('r102', '2026-12-31', 'หมดแล้ว'),
        lease('r103', '2027-12-31', 'อีกนาน'),
        lease('r105', null, 'ไม่กำหนด'),
      ]);

      const res = await service.leaseWatch({ propertyId: PROPERTY, withinDays: 60 }, TENANT);

      expect(res.expiring.map((l) => l.residentName)).toEqual(['หมดแล้ว', 'ใกล้หมด']);
      expect(res.expiring[0].daysLeft).toBe(-8);
      expect(res.expiring[1].daysLeft).toBe(51);
      expect(res).toMatchObject({
        totalRooms: 5,
        occupied: 4,
        occupancyRate: 0.8,
        activeLeases: 4,
        openEndedLeases: 1,
        expired: 1,
        monthlyRentRoll: 14000,
        depositsHeld: 28000,
        advanceRentHeld: 14000,
        vacancyLossPerMonth: 4000,
      });
      expect(res.vacant).toEqual([{ roomId: 'r104', number: '104', floor: 1, price: 4000 }]);
    });

    it('defaults to a 60-day window', async () => {
      const res = await service.leaseWatch({ propertyId: PROPERTY }, TENANT);
      expect(res.withinDays).toBe(60);
      expect(res.occupancyRate).toBeNull();
    });
  });
});

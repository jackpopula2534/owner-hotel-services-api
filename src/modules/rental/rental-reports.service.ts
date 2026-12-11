import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { LeaseWatchQueryDto, PropertyQueryDto, ReportRangeQueryDto } from './dto/rental.dto';
import { INVOICE_INCLUDE, RentalBillingService, bangkokNow } from './rental-billing.service';
import { RentalLeasesService } from './rental-leases.service';
import {
  InvoiceItemKind,
  UTILITIES,
  Utility,
  checkCompliance,
  computeLateFee,
  round2,
} from './rental-billing.util';
import {
  AgingBucket,
  agingBucket,
  bangkokMonthBounds,
  bangkokPeriodOf,
  daysOverdue,
  daysUntil,
  emptyAging,
  periodRange,
} from './rental-reports.util';

const ITEM_KINDS: InvoiceItemKind[] = ['rent', 'electric', 'water', 'common', 'parking', 'other'];
const DEFAULT_WATCH_DAYS = 60;

type KindTotals = Record<InvoiceItemKind, number>;

const emptyKinds = (): KindTotals => ({
  rent: 0,
  electric: 0,
  water: 0,
  common: 0,
  parking: 0,
  other: 0,
});

export interface PeriodSummary {
  period: string;
  invoiceCount: number;
  paidCount: number;
  /** ยอดที่ออกบิลของรอบนี้ (ไม่รวมบิลที่ยกเลิก ไม่รวมค่าปรับ) */
  billed: number;
  byKind: KindTotals;
  /** เงินที่เก็บได้แล้วจากบิลของรอบนี้ (รวมค่าปรับ) */
  collected: number;
  lateFees: number;
  /** ยอดค้างของบิลรอบนี้ ณ วันนี้ (รวมค่าปรับที่เดินอยู่) */
  outstanding: number;
  /** เงินที่รับเข้าจริงในเดือนปฏิทินนี้ ไม่ว่าจะเป็นบิลของรอบไหน */
  received: number;
  /** สัดส่วนยอดบิลที่เก็บได้แล้ว 0–1 (null = รอบนี้ไม่มีบิล) */
  collectionRate: number | null;
}

export interface UtilitySummary {
  period: string;
  utility: Utility;
  mode: string | null;
  ratePerUnit: number | null;
  costPerUnit: number | null;
  masterBillAmount: number | null;
  masterBillUnits: number | null;
  billedUnits: number;
  billedAmount: number;
  /** billedAmount − masterBillAmount (null เมื่อไม่ได้กรอกบิลหลัก) */
  difference: number | null;
  /** เก็บจากผู้เช่ารวมเกินบิลหลัก หรืออัตราต่อหน่วยเกินต้นทุน */
  overCollected: boolean;
}

/**
 * Read-only reports of the rental sub-system: revenue by month, receivables
 * (aging) and the lease watch-list. Nothing here writes.
 */
@Injectable()
export class RentalReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly leases: RentalLeasesService,
    private readonly billing: RentalBillingService,
  ) {}

  // ─── รายรับรายเดือน + ค่าน้ำไฟ ───────────────────────────────────────────

  async summary(query: ReportRangeQueryDto, tenantId: string | undefined) {
    let periods: string[];
    try {
      periods = periodRange(query.from, query.to);
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : 'ช่วงเดือนไม่ถูกต้อง');
    }
    await this.leases.assertProperty(query.propertyId, tenantId);

    const receivedFrom = bangkokMonthBounds(periods[0]).start;
    const receivedTo = bangkokMonthBounds(periods[periods.length - 1]).end;
    const [invoices, payments, rates] = await Promise.all([
      this.prisma.rentalInvoice.findMany({
        where: {
          tenantId,
          propertyId: query.propertyId,
          period: { in: periods },
          status: { not: 'void' },
        },
        select: {
          period: true,
          status: true,
          dueDate: true,
          subtotal: true,
          lateFee: true,
          paidAmount: true,
          items: { select: { kind: true, amount: true, quantity: true } },
          lease: { select: { lateFeePerDay: true, lateFeeMax: true } },
        },
      }),
      this.prisma.rentalInvoice.findMany({
        where: {
          tenantId,
          propertyId: query.propertyId,
          status: 'paid',
          paidAt: { gte: receivedFrom, lt: receivedTo },
        },
        select: { paidAt: true, paidAmount: true },
      }),
      this.prisma.rentalUtilityRate.findMany({
        where: { tenantId, propertyId: query.propertyId, period: { in: periods } },
      }),
    ]);

    const now = bangkokNow();
    const rows = new Map<string, PeriodSummary>(
      periods.map((period) => [
        period,
        {
          period,
          invoiceCount: 0,
          paidCount: 0,
          billed: 0,
          byKind: emptyKinds(),
          collected: 0,
          lateFees: 0,
          outstanding: 0,
          received: 0,
          collectionRate: null,
        },
      ]),
    );
    const paidSubtotal = new Map<string, number>();
    const usage = new Map<string, { units: number; amount: number }>();

    for (const invoice of invoices) {
      const row = rows.get(invoice.period);
      if (!row) continue;
      const subtotal = Number(invoice.subtotal);
      row.invoiceCount += 1;
      row.billed += subtotal;
      for (const item of invoice.items) {
        const kind = ITEM_KINDS.includes(item.kind as InvoiceItemKind)
          ? (item.kind as InvoiceItemKind)
          : 'other';
        row.byKind[kind] += Number(item.amount);
        if (kind === 'electric' || kind === 'water') {
          const key = `${invoice.period}:${kind}`;
          const acc = usage.get(key) ?? { units: 0, amount: 0 };
          usage.set(key, {
            units: acc.units + Number(item.quantity),
            amount: acc.amount + Number(item.amount),
          });
        }
      }
      if (invoice.status === 'paid') {
        row.paidCount += 1;
        row.collected += Number(invoice.paidAmount);
        row.lateFees += Number(invoice.lateFee);
        paidSubtotal.set(invoice.period, (paidSubtotal.get(invoice.period) ?? 0) + subtotal);
      } else {
        row.outstanding +=
          subtotal +
          computeLateFee(
            invoice.dueDate,
            now,
            Number(invoice.lease.lateFeePerDay),
            invoice.lease.lateFeeMax === null ? null : Number(invoice.lease.lateFeeMax),
          );
      }
    }
    for (const payment of payments) {
      if (!payment.paidAt) continue;
      const row = rows.get(bangkokPeriodOf(payment.paidAt));
      if (row) row.received += Number(payment.paidAmount);
    }

    const months = periods.map((period) => {
      const row = rows.get(period)!;
      const kinds = emptyKinds();
      for (const kind of ITEM_KINDS) kinds[kind] = round2(row.byKind[kind]);
      return {
        ...row,
        billed: round2(row.billed),
        byKind: kinds,
        collected: round2(row.collected),
        lateFees: round2(row.lateFees),
        outstanding: round2(row.outstanding),
        received: round2(row.received),
        collectionRate:
          row.billed > 0
            ? Math.round(((paidSubtotal.get(period) ?? 0) / row.billed) * 1000) / 1000
            : null,
      };
    });

    const rateByKey = new Map(rates.map((r) => [`${r.period}:${r.utility}`, r]));
    const utilities: UtilitySummary[] = [];
    for (const period of periods) {
      for (const utility of UTILITIES) {
        const rate = rateByKey.get(`${period}:${utility}`);
        const used = usage.get(`${period}:${utility}`);
        if (!rate && !used) continue;
        const billedAmount = round2(used?.amount ?? 0);
        const master =
          rate && rate.masterBillAmount !== null ? Number(rate.masterBillAmount) : null;
        const ratePerUnit = rate ? Number(rate.ratePerUnit) : null;
        const cost = rate && rate.costPerUnit !== null ? Number(rate.costPerUnit) : null;
        const difference = master === null ? null : round2(billedAmount - master);
        utilities.push({
          period,
          utility,
          mode: rate?.mode ?? null,
          ratePerUnit,
          costPerUnit: cost,
          masterBillAmount: master,
          masterBillUnits:
            rate && rate.masterBillUnits !== null ? Number(rate.masterBillUnits) : null,
          billedUnits: round2(used?.units ?? 0),
          billedAmount,
          difference,
          overCollected:
            (difference !== null && difference > 0) ||
            (ratePerUnit !== null && !checkCompliance(ratePerUnit, cost).ok),
        });
      }
    }

    const sum = (pick: (m: (typeof months)[number]) => number) =>
      round2(months.reduce((s, m) => s + pick(m), 0));
    const totalKinds = emptyKinds();
    for (const kind of ITEM_KINDS) totalKinds[kind] = sum((m) => m.byKind[kind]);
    const billedTotal = sum((m) => m.billed);
    const paidTotal = [...paidSubtotal.values()].reduce((s, v) => s + v, 0);

    return {
      from: query.from,
      to: query.to,
      months,
      utilities,
      totals: {
        invoiceCount: months.reduce((s, m) => s + m.invoiceCount, 0),
        paidCount: months.reduce((s, m) => s + m.paidCount, 0),
        billed: billedTotal,
        byKind: totalKinds,
        collected: sum((m) => m.collected),
        lateFees: sum((m) => m.lateFees),
        outstanding: sum((m) => m.outstanding),
        received: sum((m) => m.received),
        collectionRate:
          billedTotal > 0 ? Math.round((paidTotal / billedTotal) * 1000) / 1000 : null,
      },
    };
  }

  // ─── ลูกหนี้ค้างชำระ (aging) ──────────────────────────────────────────────

  /** Every unpaid bill of the building, grouped per lease, oldest debt first. */
  async arrears(query: PropertyQueryDto, tenantId: string | undefined) {
    await this.leases.assertProperty(query.propertyId, tenantId);
    const invoices = await this.prisma.rentalInvoice.findMany({
      where: { tenantId, propertyId: query.propertyId, status: 'unpaid' },
      include: INVOICE_INCLUDE,
      orderBy: { dueDate: 'asc' },
    });
    const leaseIds = [...new Set(invoices.map((i) => i.leaseId))];
    const roomIds = [...new Set(invoices.map((i) => i.roomId))];
    const [leases, rooms] = await Promise.all([
      this.prisma.rentalLease.findMany({
        where: { tenantId, id: { in: leaseIds } },
        select: { id: true, status: true, deposit: true, depositRefunded: true },
      }),
      this.prisma.room.findMany({
        where: { id: { in: roomIds }, tenantId: tenantId ?? undefined },
        select: { id: true, number: true },
      }),
    ]);
    const leaseById = new Map(leases.map((l) => [l.id, l]));
    const roomNumber = new Map(rooms.map((r) => [r.id, r.number]));

    const now = bangkokNow();
    const aging = emptyAging();
    interface DebtorRow {
      leaseId: string;
      leaseStatus: string;
      roomId: string;
      roomNumber: string;
      residentName: string;
      phone: string | null;
      /** เงินประกันที่ยังถืออยู่ (0 เมื่อคืนไปแล้ว) */
      depositHeld: number;
      total: number;
      oldestDaysOverdue: number;
      bucket: AgingBucket;
      invoices: {
        id: string;
        invoiceNo: string;
        period: string;
        dueDate: Date;
        amountDue: number;
        lateFee: number;
        daysOverdue: number;
        reviewing: boolean;
      }[];
    }
    const byLease = new Map<string, DebtorRow>();

    for (const invoice of invoices) {
      const presented = this.billing.presentInvoice(
        invoice,
        roomNumber.get(invoice.roomId) ?? '',
        now,
      );
      const days = daysOverdue(invoice.dueDate, now);
      aging[agingBucket(days)] += presented.amountDue;
      const lease = leaseById.get(invoice.leaseId);
      const row: DebtorRow = byLease.get(invoice.leaseId) ?? {
        leaseId: invoice.leaseId,
        leaseStatus: lease?.status ?? 'active',
        roomId: invoice.roomId,
        roomNumber: presented.roomNumber,
        residentName: presented.residentName,
        phone: presented.resident.phone,
        depositHeld:
          lease && lease.depositRefunded === null && lease.status === 'active'
            ? Number(lease.deposit)
            : 0,
        total: 0,
        oldestDaysOverdue: 0,
        bucket: 'not_due',
        invoices: [],
      };
      byLease.set(invoice.leaseId, {
        ...row,
        total: row.total + presented.amountDue,
        oldestDaysOverdue: Math.max(row.oldestDaysOverdue, days),
        invoices: [
          ...row.invoices,
          {
            id: invoice.id,
            invoiceNo: invoice.invoiceNo,
            period: invoice.period,
            dueDate: invoice.dueDate,
            amountDue: presented.amountDue,
            lateFee: presented.pendingLateFee,
            daysOverdue: days,
            reviewing: presented.displayStatus === 'reviewing',
          },
        ],
      });
    }

    const debtors = [...byLease.values()]
      .map((d) => ({ ...d, total: round2(d.total), bucket: agingBucket(d.oldestDaysOverdue) }))
      .sort((a, b) => b.oldestDaysOverdue - a.oldestDaysOverdue || b.total - a.total);
    const agingRounded = emptyAging();
    for (const key of Object.keys(aging) as AgingBucket[]) agingRounded[key] = round2(aging[key]);
    const total = round2(debtors.reduce((s, d) => s + d.total, 0));

    return {
      asOf: now.toISOString().slice(0, 10),
      total,
      overdueTotal: round2(total - agingRounded.not_due),
      invoiceCount: invoices.length,
      debtorCount: debtors.length,
      aging: agingRounded,
      debtors,
    };
  }

  // ─── สัญญา / ห้องว่าง / เงินประกัน ───────────────────────────────────────

  /** Leases ending soon, deposits held and what the empty rooms cost per month. */
  async leaseWatch(query: LeaseWatchQueryDto, tenantId: string | undefined) {
    await this.leases.assertProperty(query.propertyId, tenantId);
    const withinDays = query.withinDays ?? DEFAULT_WATCH_DAYS;
    const [rooms, leases] = await Promise.all([
      this.prisma.room.findMany({
        where: { propertyId: query.propertyId, tenantId: tenantId ?? undefined },
        select: { id: true, number: true, floor: true, price: true },
        orderBy: [{ floor: 'asc' }, { number: 'asc' }],
      }),
      this.prisma.rentalLease.findMany({
        where: { tenantId, propertyId: query.propertyId, status: 'active' },
        select: {
          id: true,
          roomId: true,
          startDate: true,
          endDate: true,
          monthlyRent: true,
          deposit: true,
          advanceRent: true,
          resident: { select: { firstName: true, lastName: true, phone: true } },
        },
      }),
    ]);

    const now = bangkokNow();
    const roomNumber = new Map(rooms.map((r) => [r.id, r.number]));
    const occupiedRoomIds = new Set(leases.map((l) => l.roomId));
    const vacant = rooms
      .filter((r) => !occupiedRoomIds.has(r.id))
      .map((r) => ({ roomId: r.id, number: r.number, floor: r.floor, price: Number(r.price) }));

    const expiring = leases
      .filter((l) => l.endDate !== null)
      .map((l) => ({
        leaseId: l.id,
        roomId: l.roomId,
        roomNumber: roomNumber.get(l.roomId) ?? '',
        residentName: [l.resident.firstName, l.resident.lastName].filter(Boolean).join(' '),
        phone: l.resident.phone,
        startDate: l.startDate,
        endDate: l.endDate as Date,
        daysLeft: daysUntil(l.endDate as Date, now),
        monthlyRent: Number(l.monthlyRent),
        deposit: Number(l.deposit),
      }))
      .filter((l) => l.daysLeft <= withinDays)
      .sort((a, b) => a.daysLeft - b.daysLeft);

    const totalOf = (pick: (l: (typeof leases)[number]) => unknown) =>
      round2(leases.reduce((s, l) => s + Number(pick(l)), 0));

    return {
      asOf: now.toISOString().slice(0, 10),
      withinDays,
      totalRooms: rooms.length,
      occupied: occupiedRoomIds.size,
      occupancyRate:
        rooms.length > 0 ? Math.round((occupiedRoomIds.size / rooms.length) * 1000) / 1000 : null,
      activeLeases: leases.length,
      openEndedLeases: leases.filter((l) => l.endDate === null).length,
      monthlyRentRoll: totalOf((l) => l.monthlyRent),
      depositsHeld: totalOf((l) => l.deposit),
      advanceRentHeld: totalOf((l) => l.advanceRent),
      vacancyLossPerMonth: round2(vacant.reduce((s, r) => s + r.price, 0)),
      expired: expiring.filter((l) => l.daysLeft < 0).length,
      expiring,
      vacant,
    };
  }
}

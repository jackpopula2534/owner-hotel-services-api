import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  ApproveSlipDto,
  InvoiceQueryDto,
  PeriodQueryDto,
  RecordPaymentDto,
  RejectSlipDto,
  RunBillingDto,
  SaveMeterReadingsDto,
  UpsertUtilityRateDto,
  VoidInvoiceDto,
} from './dto/rental.dto';
import { RentalLeasesService } from './rental-leases.service';
import {
  ComplianceResult,
  InvoiceDisplayStatus,
  MeteredCharge,
  UTILITIES,
  Utility,
  buildInvoiceItems,
  checkCompliance,
  computeLateFee,
  detectAnomaly,
  dueDateFor,
  invoiceDisplayStatus,
  invoiceNumber,
  periodBounds,
  rentProration,
  resolveRate,
  round2,
} from './rental-billing.util';

/** Business day in Thailand: due dates and late fees follow Bangkok time (UTC+7). */
const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;
export const bangkokNow = (): Date => new Date(Date.now() + BANGKOK_OFFSET_MS);

export const INVOICE_INCLUDE = {
  items: { orderBy: { sortOrder: 'asc' } },
  lease: {
    select: {
      id: true,
      lateFeePerDay: true,
      lateFeeMax: true,
      resident: { select: { id: true, firstName: true, lastName: true, phone: true } },
    },
  },
} satisfies Prisma.RentalInvoiceInclude;

export type InvoiceRecord = Prisma.RentalInvoiceGetPayload<{ include: typeof INVOICE_INCLUDE }>;

export interface SkippedLease {
  leaseId: string;
  roomNumber: string;
  reason: 'already_billed' | 'missing_meter' | 'missing_rate';
  utility?: Utility;
}

export type RoomBillState = 'vacant' | 'not_billed' | InvoiceDisplayStatus;

/**
 * Monthly billing run of the rental sub-system: utility rates (with the OCPB
 * check), meter readings, invoices, payments and the per-room overview.
 */
@Injectable()
export class RentalBillingService {
  private readonly logger = new Logger(RentalBillingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly leases: RentalLeasesService,
  ) {}

  // ─── Utility rates ──────────────────────────────────────────────────────

  async listRates(query: PeriodQueryDto, tenantId: string | undefined) {
    await this.leases.assertProperty(query.propertyId, tenantId);
    const rates = await this.prisma.rentalUtilityRate.findMany({
      where: { tenantId, propertyId: query.propertyId, period: query.period },
    });
    return rates.map((r) => ({
      ...r,
      compliance: checkCompliance(
        Number(r.ratePerUnit),
        r.costPerUnit === null ? null : Number(r.costPerUnit),
      ),
    }));
  }

  async upsertRate(dto: UpsertUtilityRateDto, tenantId: string | undefined) {
    await this.leases.assertProperty(dto.propertyId, tenantId);
    let resolved;
    try {
      resolved = resolveRate(dto);
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : 'อัตราไม่ถูกต้อง');
    }
    const data = {
      mode: dto.mode,
      masterBillAmount: dto.masterBillAmount ?? null,
      masterBillUnits: dto.masterBillUnits ?? null,
      costPerUnit: resolved.costPerUnit,
      ratePerUnit: resolved.ratePerUnit,
    };
    const rate = await this.prisma.rentalUtilityRate.upsert({
      where: {
        propertyId_period_utility: {
          propertyId: dto.propertyId,
          period: dto.period,
          utility: dto.utility,
        },
      },
      create: {
        ...data,
        tenantId,
        propertyId: dto.propertyId,
        period: dto.period,
        utility: dto.utility,
      },
      update: data,
    });
    return { ...rate, compliance: checkCompliance(resolved.ratePerUnit, resolved.costPerUnit) };
  }

  // ─── Meter readings ─────────────────────────────────────────────────────

  /**
   * Meter sheet for one period: every room of the building with last period's
   * reading (or the lease's start reading) and this period's, if taken.
   */
  async meterSheet(query: PeriodQueryDto, tenantId: string | undefined) {
    await this.leases.assertProperty(query.propertyId, tenantId);
    const [rooms, readings, previous, leases] = await Promise.all([
      this.prisma.room.findMany({
        where: { propertyId: query.propertyId, tenantId: tenantId ?? undefined },
        select: { id: true, number: true, floor: true },
        orderBy: [{ floor: 'asc' }, { number: 'asc' }],
      }),
      this.prisma.rentalMeterReading.findMany({
        where: { tenantId, propertyId: query.propertyId, period: query.period },
      }),
      this.previousReadings(query.propertyId, query.period, tenantId),
      this.prisma.rentalLease.findMany({
        where: { tenantId, propertyId: query.propertyId, status: 'active' },
        select: { roomId: true, electricMeterStart: true, waterMeterStart: true },
      }),
    ]);
    const leaseByRoom = new Map(leases.map((l) => [l.roomId, l]));

    return rooms.map((room) => {
      const lease = leaseByRoom.get(room.id);
      const sheet = (utility: Utility) => {
        const current = readings.find((r) => r.roomId === room.id && r.utility === utility);
        const prev = previous.get(`${room.id}:${utility}`);
        const startValue =
          utility === 'electric' ? lease?.electricMeterStart : lease?.waterMeterStart;
        return {
          previousValue: current
            ? Number(current.previousValue)
            : prev
              ? Number(prev.currentValue)
              : Number(startValue ?? 0),
          previousUnits: prev ? Number(prev.units) : null,
          currentValue: current ? Number(current.currentValue) : null,
          units: current ? Number(current.units) : null,
          flagged: current?.flagged ?? false,
          flagReason: current?.flagReason ?? null,
          photoUrl: current?.photoUrl ?? null,
        };
      };
      return {
        roomId: room.id,
        number: room.number,
        floor: room.floor,
        occupied: !!lease,
        electric: sheet('electric'),
        water: sheet('water'),
      };
    });
  }

  async saveReadings(dto: SaveMeterReadingsDto, tenantId: string | undefined, userId?: string) {
    await this.leases.assertProperty(dto.propertyId, tenantId);
    const roomIds = [...new Set(dto.readings.map((r) => r.roomId))];
    const [rooms, previous, leases] = await Promise.all([
      this.prisma.room.findMany({
        where: { id: { in: roomIds }, propertyId: dto.propertyId, tenantId: tenantId ?? undefined },
        select: { id: true, number: true },
      }),
      this.previousReadings(dto.propertyId, dto.period, tenantId),
      this.prisma.rentalLease.findMany({
        where: { tenantId, roomId: { in: roomIds }, status: 'active' },
        select: { roomId: true, electricMeterStart: true, waterMeterStart: true },
      }),
    ]);
    const roomById = new Map(rooms.map((r) => [r.id, r]));
    const leaseByRoom = new Map(leases.map((l) => [l.roomId, l]));

    const saved = [];
    const errors: { roomId: string; utility: Utility; message: string }[] = [];
    for (const input of dto.readings) {
      const room = roomById.get(input.roomId);
      if (!room) {
        errors.push({
          roomId: input.roomId,
          utility: input.utility,
          message: 'ไม่พบห้องนี้ในอาคาร',
        });
        continue;
      }
      const prev = previous.get(`${room.id}:${input.utility}`);
      const lease = leaseByRoom.get(room.id);
      const startValue =
        input.utility === 'electric' ? lease?.electricMeterStart : lease?.waterMeterStart;
      const previousValue = prev ? Number(prev.currentValue) : Number(startValue ?? 0);
      const units = round2(input.currentValue - previousValue);
      if (units < 0) {
        errors.push({
          roomId: room.id,
          utility: input.utility,
          message: `ห้อง ${room.number}: เลขมิเตอร์ (${input.currentValue}) น้อยกว่าครั้งก่อน (${previousValue})`,
        });
        continue;
      }
      const anomaly = detectAnomaly(units, prev ? Number(prev.units) : null);
      const data = {
        previousValue,
        currentValue: input.currentValue,
        units,
        photoUrl: input.photoUrl ?? null,
        flagged: anomaly.flagged,
        flagReason: anomaly.reason,
        readById: userId ?? null,
        readAt: new Date(),
      };
      saved.push(
        await this.prisma.rentalMeterReading.upsert({
          where: {
            roomId_period_utility: { roomId: room.id, period: dto.period, utility: input.utility },
          },
          create: {
            ...data,
            tenantId,
            propertyId: dto.propertyId,
            roomId: room.id,
            period: dto.period,
            utility: input.utility,
          },
          update: data,
        }),
      );
    }
    return { saved, errors };
  }

  /** Latest reading before `period`, per room and utility. */
  private async previousReadings(propertyId: string, period: string, tenantId: string | undefined) {
    const rows = await this.prisma.rentalMeterReading.findMany({
      where: { tenantId, propertyId, period: { lt: period } },
      orderBy: { period: 'desc' },
    });
    const latest = new Map<string, (typeof rows)[number]>();
    for (const row of rows) {
      const key = `${row.roomId}:${row.utility}`;
      if (!latest.has(key)) latest.set(key, row);
    }
    return latest;
  }

  // ─── Billing run ────────────────────────────────────────────────────────

  /**
   * Bills every lease that ran during `period` and has no bill yet. A utility
   * with a rate set for the period must have a reading, otherwise that room is
   * skipped (not billed without it); a utility with neither rate nor reading is
   * simply not charged (e.g. water included in the rent).
   */
  async runBilling(dto: RunBillingDto, tenantId: string | undefined) {
    await this.leases.assertProperty(dto.propertyId, tenantId);
    const { start, end } = periodBounds(dto.period);

    const [leases, rates, readings, existing] = await Promise.all([
      this.prisma.rentalLease.findMany({
        where: {
          tenantId,
          propertyId: dto.propertyId,
          startDate: { lt: end },
          OR: [{ status: 'active' }, { movedOutAt: { gte: start } }],
        },
        include: { room: { select: { number: true } } },
      }),
      this.prisma.rentalUtilityRate.findMany({
        where: { tenantId, propertyId: dto.propertyId, period: dto.period },
      }),
      this.prisma.rentalMeterReading.findMany({
        where: { tenantId, propertyId: dto.propertyId, period: dto.period },
      }),
      this.prisma.rentalInvoice.findMany({
        where: { tenantId, propertyId: dto.propertyId, period: dto.period },
        select: { leaseId: true, invoiceNo: true, status: true },
      }),
    ]);

    const rateByUtility = new Map(rates.map((r) => [r.utility, r]));
    // Voided bills keep their number (history) but free the lease for re-billing.
    const billedLeases = new Set(existing.filter((i) => i.status !== 'void').map((i) => i.leaseId));
    const takenNumbers = new Set(existing.map((i) => i.invoiceNo));
    const compliance: (ComplianceResult & { utility: string })[] = rates.map((r) => ({
      utility: r.utility,
      ...checkCompliance(
        Number(r.ratePerUnit),
        r.costPerUnit === null ? null : Number(r.costPerUnit),
      ),
    }));

    const skipped: SkippedLease[] = [];
    const created: string[] = [];

    for (const lease of leases) {
      const roomNumber = lease.room.number;
      if (billedLeases.has(lease.id)) {
        skipped.push({ leaseId: lease.id, roomNumber, reason: 'already_billed' });
        continue;
      }

      const charges: Partial<Record<Utility, MeteredCharge>> = {};
      let skip: SkippedLease | null = null;
      for (const utility of UTILITIES) {
        const rate = rateByUtility.get(utility);
        const reading = readings.find((r) => r.roomId === lease.roomId && r.utility === utility);
        if (rate && !reading)
          skip = { leaseId: lease.id, roomNumber, reason: 'missing_meter', utility };
        else if (!rate && reading)
          skip = { leaseId: lease.id, roomNumber, reason: 'missing_rate', utility };
        else if (rate && reading)
          charges[utility] = {
            units: Number(reading.units),
            ratePerUnit: Number(rate.ratePerUnit),
          };
        if (skip) break;
      }
      if (skip) {
        skipped.push(skip);
        continue;
      }

      const { items, subtotal } = buildInvoiceItems({
        period: dto.period,
        monthlyRent: Number(lease.monthlyRent),
        rentProration: lease.prorate
          ? rentProration(dto.period, lease.startDate, lease.movedOutAt)
          : null,
        commonFee: Number(lease.commonFee),
        parkingFee: Number(lease.parkingFee),
        electric: charges.electric ?? null,
        water: charges.water ?? null,
      });
      const invoiceNo = invoiceNumber(dto.period, roomNumber, takenNumbers);
      takenNumbers.add(invoiceNo);

      const invoice = await this.prisma.rentalInvoice.create({
        data: {
          tenantId,
          propertyId: dto.propertyId,
          roomId: lease.roomId,
          leaseId: lease.id,
          period: dto.period,
          invoiceNo,
          dueDate: dueDateFor(dto.period, lease.billingDueDay),
          subtotal,
          total: subtotal,
          items: { create: items.map((item) => ({ ...item, tenantId })) },
        },
        select: { id: true },
      });
      created.push(invoice.id);
    }

    this.logger.log(
      `Billing run ${dto.period} property=${dto.propertyId}: ${created.length} created, ${skipped.length} skipped`,
    );
    return {
      period: dto.period,
      created: created.length,
      invoiceIds: created,
      skipped,
      compliance,
    };
  }

  // ─── Invoices & payments ────────────────────────────────────────────────

  async listInvoices(query: InvoiceQueryDto, tenantId: string | undefined) {
    await this.leases.assertProperty(query.propertyId, tenantId);
    const statusFilter =
      query.status === 'overdue' || query.status === 'unpaid' || query.status === 'reviewing'
        ? 'unpaid'
        : query.status;
    const invoices = await this.prisma.rentalInvoice.findMany({
      where: {
        tenantId,
        propertyId: query.propertyId,
        ...(query.period ? { period: query.period } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
      },
      include: INVOICE_INCLUDE,
      orderBy: [{ period: 'desc' }, { invoiceNo: 'asc' }],
      take: 500,
    });
    const roomNumbers = await this.roomNumbers(invoices.map((i) => i.roomId));
    const now = bangkokNow();
    return invoices
      .map((inv) => this.present(inv, roomNumbers.get(inv.roomId) ?? '-', now))
      .filter((inv) => !query.status || inv.displayStatus === query.status);
  }

  async getInvoice(id: string, tenantId: string | undefined) {
    const invoice = await this.findInvoice(id, tenantId);
    const [roomNumbers, promptpay] = await Promise.all([
      this.roomNumbers([invoice.roomId]),
      this.prisma.paymentAccount.findFirst({
        where: { propertyId: invoice.propertyId, kind: 'promptpay', isActive: true },
        orderBy: [{ isDefault: 'desc' }, { sortOrder: 'asc' }],
        select: { promptpayId: true, accountName: true },
      }),
    ]);
    return {
      ...this.present(invoice, roomNumbers.get(invoice.roomId) ?? '-', bangkokNow()),
      promptpay,
    };
  }

  async recordPayment(id: string, dto: RecordPaymentDto, tenantId: string | undefined) {
    const invoice = await this.findInvoice(id, tenantId);
    if (invoice.status !== 'unpaid') throw new BadRequestException('บิลนี้ไม่อยู่ในสถานะรอชำระ');

    const paidAt = dto.paidAt ? new Date(dto.paidAt) : new Date();
    const lateFee = dto.waiveLateFee
      ? 0
      : computeLateFee(
          invoice.dueDate,
          new Date(paidAt.getTime() + BANGKOK_OFFSET_MS),
          Number(invoice.lease.lateFeePerDay),
          invoice.lease.lateFeeMax === null ? null : Number(invoice.lease.lateFeeMax),
        );
    const total = round2(Number(invoice.subtotal) + lateFee);
    if (dto.amount + 0.001 < total) {
      throw new BadRequestException(`ยอดชำระ ${dto.amount} น้อยกว่ายอดบิล ${total} บาท`);
    }

    const updated = await this.prisma.rentalInvoice.update({
      where: { id: invoice.id },
      data: {
        status: 'paid',
        lateFee,
        total,
        paidAmount: dto.amount,
        paidAt,
        paymentMethod: dto.method,
        paymentRef: dto.reference ?? null,
        slipUrl: dto.slipUrl ?? null,
      },
      include: INVOICE_INCLUDE,
    });
    this.logger.log(
      `Rental invoice ${invoice.invoiceNo} paid ${dto.amount} via ${dto.method} (tenant ${tenantId})`,
    );
    const roomNumbers = await this.roomNumbers([updated.roomId]);
    return this.present(updated, roomNumbers.get(updated.roomId) ?? '-', bangkokNow());
  }

  async voidInvoice(id: string, dto: VoidInvoiceDto, tenantId: string | undefined) {
    const invoice = await this.findInvoice(id, tenantId);
    if (invoice.status === 'paid') throw new BadRequestException('บิลที่ชำระแล้วยกเลิกไม่ได้');
    if (invoice.status === 'void') throw new BadRequestException('บิลนี้ถูกยกเลิกไปแล้ว');
    // A voided bill stays as history; the next billing run can bill the room again.
    const updated = await this.prisma.rentalInvoice.update({
      where: { id: invoice.id },
      data: { status: 'void', voidReason: dto.reason },
    });
    this.logger.warn(
      `Rental invoice ${invoice.invoiceNo} voided: ${dto.reason} (tenant ${tenantId})`,
    );
    return updated;
  }

  // ─── Slips sent from the tenant portal ──────────────────────────────────

  /** Accepts the tenant's slip: records the payment for the slip amount. */
  async approveSlip(id: string, dto: ApproveSlipDto, tenantId: string | undefined) {
    const invoice = await this.findInvoice(id, tenantId);
    if (invoice.status !== 'unpaid' || !invoice.slipSubmittedAt) {
      throw new BadRequestException('บิลนี้ไม่มีสลิปที่รอตรวจ');
    }
    return this.recordPayment(
      id,
      {
        amount: Number(invoice.slipAmount ?? invoice.subtotal),
        method: dto.method ?? 'promptpay',
        slipUrl: invoice.slipUrl ?? undefined,
        paidAt: invoice.slipSubmittedAt.toISOString(),
        waiveLateFee: dto.waiveLateFee,
      },
      tenantId,
    );
  }

  /** Sends the slip back: the bill is unpaid again and the tenant sees why. */
  async rejectSlip(id: string, dto: RejectSlipDto, tenantId: string | undefined) {
    const invoice = await this.findInvoice(id, tenantId);
    if (invoice.status !== 'unpaid' || !invoice.slipSubmittedAt) {
      throw new BadRequestException('บิลนี้ไม่มีสลิปที่รอตรวจ');
    }
    const updated = await this.prisma.rentalInvoice.update({
      where: { id: invoice.id },
      data: { slipSubmittedAt: null, slipAmount: null, slipRejectedReason: dto.reason },
      include: INVOICE_INCLUDE,
    });
    this.logger.log(
      `Rental slip for ${invoice.invoiceNo} rejected: ${dto.reason} (tenant ${tenantId})`,
    );
    const roomNumbers = await this.roomNumbers([updated.roomId]);
    return this.present(updated, roomNumbers.get(updated.roomId) ?? '-', bangkokNow());
  }

  // ─── Overview ───────────────────────────────────────────────────────────

  /** Per-room bill board for one period + the KPIs above it. */
  async overview(query: PeriodQueryDto, tenantId: string | undefined) {
    await this.leases.assertProperty(query.propertyId, tenantId);
    const [rooms, leases, invoices] = await Promise.all([
      this.prisma.room.findMany({
        where: { propertyId: query.propertyId, tenantId: tenantId ?? undefined },
        select: { id: true, number: true, floor: true },
        orderBy: [{ floor: 'asc' }, { number: 'asc' }],
      }),
      this.prisma.rentalLease.findMany({
        where: { tenantId, propertyId: query.propertyId, status: 'active' },
        select: {
          id: true,
          roomId: true,
          monthlyRent: true,
          resident: { select: { firstName: true, lastName: true } },
        },
      }),
      this.prisma.rentalInvoice.findMany({
        where: {
          tenantId,
          propertyId: query.propertyId,
          period: query.period,
          status: { not: 'void' },
        },
        include: INVOICE_INCLUDE,
      }),
    ]);
    const now = bangkokNow();
    const leaseByRoom = new Map(leases.map((l) => [l.roomId, l]));
    const invoiceByRoom = new Map(invoices.map((i) => [i.roomId, i]));

    const board = rooms.map((room) => {
      const lease = leaseByRoom.get(room.id) ?? null;
      const invoice = invoiceByRoom.get(room.id);
      const presented = invoice ? this.present(invoice, room.number, now) : null;
      const state: RoomBillState = presented
        ? presented.displayStatus
        : lease
          ? 'not_billed'
          : 'vacant';
      return {
        roomId: room.id,
        number: room.number,
        floor: room.floor,
        state,
        lease: lease
          ? {
              id: lease.id,
              monthlyRent: Number(lease.monthlyRent),
              residentName: fullName(lease.resident),
            }
          : null,
        invoice: presented
          ? {
              id: presented.id,
              invoiceNo: presented.invoiceNo,
              amountDue: presented.amountDue,
              dueDate: presented.dueDate,
            }
          : null,
      };
    });

    const count = (s: RoomBillState) => board.filter((r) => r.state === s).length;
    const billed = invoices.map((i) => this.present(i, '', now));
    return {
      period: query.period,
      kpis: {
        totalRooms: rooms.length,
        occupied: leases.length,
        notBilled: count('not_billed'),
        paid: count('paid'),
        unpaid: count('unpaid'),
        overdue: count('overdue'),
        reviewing: count('reviewing'),
        billedTotal: round2(billed.reduce((s, i) => s + Number(i.subtotal), 0)),
        collected: round2(
          billed.filter((i) => i.status === 'paid').reduce((s, i) => s + Number(i.paidAmount), 0),
        ),
        outstanding: round2(
          billed.filter((i) => i.status === 'unpaid').reduce((s, i) => s + i.amountDue, 0),
        ),
      },
      rooms: board,
    };
  }

  // ─── helpers ────────────────────────────────────────────────────────────

  private async findInvoice(id: string, tenantId: string | undefined): Promise<InvoiceRecord> {
    const invoice = await this.prisma.rentalInvoice.findFirst({
      where: { id, tenantId },
      include: INVOICE_INCLUDE,
    });
    if (!invoice) throw new NotFoundException('ไม่พบบิล');
    return invoice;
  }

  private async roomNumbers(roomIds: string[]): Promise<Map<string, string>> {
    const ids = [...new Set(roomIds)];
    if (ids.length === 0) return new Map();
    const rooms = await this.prisma.room.findMany({
      where: { id: { in: ids } },
      select: { id: true, number: true },
    });
    return new Map(rooms.map((r) => [r.id, r.number]));
  }

  /** Adds the derived status, today's late fee and the amount due to an invoice. */
  presentInvoice(invoice: InvoiceRecord, roomNumber: string, asOf: Date) {
    return this.present(invoice, roomNumber, asOf);
  }

  private present(invoice: InvoiceRecord, roomNumber: string, asOf: Date) {
    const displayStatus = invoiceDisplayStatus(
      invoice.status,
      invoice.dueDate,
      asOf,
      !!invoice.slipSubmittedAt,
    );
    const pendingLateFee =
      invoice.status === 'unpaid'
        ? computeLateFee(
            invoice.dueDate,
            asOf,
            Number(invoice.lease.lateFeePerDay),
            invoice.lease.lateFeeMax === null ? null : Number(invoice.lease.lateFeeMax),
          )
        : Number(invoice.lateFee);
    const amountDue =
      invoice.status === 'unpaid' ? round2(Number(invoice.subtotal) + pendingLateFee) : 0;
    const { lease, ...rest } = invoice;
    return {
      ...rest,
      roomNumber,
      resident: lease.resident,
      residentName: fullName(lease.resident),
      displayStatus,
      pendingLateFee,
      amountDue,
    };
  }
}

function fullName(person: { firstName: string; lastName: string | null }): string {
  return [person.firstName, person.lastName].filter(Boolean).join(' ');
}

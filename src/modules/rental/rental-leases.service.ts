import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  CreateLeaseDto,
  CreateResidentDto,
  EndLeaseDto,
  LeaseQueryDto,
  ResidentQueryDto,
  UpdateResidentDto,
} from './dto/rental.dto';
import { depositRefund } from './rental-billing.util';
import { generatePortalToken } from './rental-portal-token';

const LEASE_INCLUDE = {
  // portalTokenHash never leaves the API
  resident: {
    select: {
      id: true,
      propertyId: true,
      firstName: true,
      lastName: true,
      phone: true,
      email: true,
      idCardNo: true,
      note: true,
      portalTokenIssuedAt: true,
      lineLinkedAt: true,
    },
  },
  room: { select: { id: true, number: true, floor: true, type: true } },
} satisfies Prisma.RentalLeaseInclude;

export type LeaseWithRelations = Prisma.RentalLeaseGetPayload<{ include: typeof LEASE_INCLUDE }>;

/** Masks an ID-card number in lists: `1103700123456` → `110*******456`. */
export function maskIdCard(value: string | null): string | null {
  if (!value) return value;
  if (value.length <= 6) return '*'.repeat(value.length);
  return `${value.slice(0, 3)}${'*'.repeat(value.length - 6)}${value.slice(-3)}`;
}

/**
 * Residents (ผู้เช่า) and leases (สัญญาเช่า) of the rental sub-system.
 * Rooms are the hotel `rooms` of the same property; an active lease marks its
 * room `occupied`, ending it hands the room to housekeeping (`cleaning`).
 */
@Injectable()
export class RentalLeasesService {
  private readonly logger = new Logger(RentalLeasesService.name);

  constructor(private readonly prisma: PrismaService) {}

  async assertProperty(propertyId: string, tenantId: string | undefined): Promise<void> {
    const property = await this.prisma.property.findFirst({
      where: { id: propertyId, tenantId: tenantId ?? undefined, deletedAt: null },
      select: { id: true },
    });
    if (!property) throw new NotFoundException('ไม่พบอาคารนี้ในกิจการของคุณ');
  }

  // ─── Residents ──────────────────────────────────────────────────────────

  async listResidents(query: ResidentQueryDto, tenantId: string | undefined) {
    await this.assertProperty(query.propertyId, tenantId);
    const search = query.search?.trim();
    const residents = await this.prisma.rentalResident.findMany({
      where: {
        tenantId,
        propertyId: query.propertyId,
        ...(search
          ? {
              OR: [
                { firstName: { contains: search } },
                { lastName: { contains: search } },
                { phone: { contains: search } },
              ],
            }
          : {}),
      },
      orderBy: [{ firstName: 'asc' }],
      take: 200,
    });
    return residents.map(({ portalTokenHash, ...r }) => ({
      ...r,
      idCardNo: maskIdCard(r.idCardNo),
      hasPortalLink: portalTokenHash !== null,
    }));
  }

  async createResident(dto: CreateResidentDto, tenantId: string | undefined) {
    await this.assertProperty(dto.propertyId, tenantId);
    return this.prisma.rentalResident.create({ data: { ...dto, tenantId } });
  }

  async updateResident(id: string, dto: UpdateResidentDto, tenantId: string | undefined) {
    const resident = await this.prisma.rentalResident.findFirst({ where: { id, tenantId } });
    if (!resident) throw new NotFoundException('ไม่พบผู้เช่า');
    return this.prisma.rentalResident.update({ where: { id }, data: { ...dto } });
  }

  /**
   * Issues the resident's private portal link. The plain token is returned once;
   * only its hash is kept, so issuing again revokes the previous link.
   */
  async issuePortalLink(
    id: string,
    tenantId: string | undefined,
  ): Promise<{ token: string; issuedAt: Date }> {
    const resident = await this.prisma.rentalResident.findFirst({
      where: { id, tenantId },
      select: { id: true },
    });
    if (!resident) throw new NotFoundException('ไม่พบผู้เช่า');
    const { token, hash } = generatePortalToken();
    const issuedAt = new Date();
    await this.prisma.rentalResident.update({
      where: { id: resident.id },
      data: { portalTokenHash: hash, portalTokenIssuedAt: issuedAt },
    });
    this.logger.log(`Portal link issued for resident ${resident.id} (tenant ${tenantId})`);
    return { token, issuedAt };
  }

  // ─── Leases ─────────────────────────────────────────────────────────────

  async listLeases(
    query: LeaseQueryDto,
    tenantId: string | undefined,
  ): Promise<LeaseWithRelations[]> {
    await this.assertProperty(query.propertyId, tenantId);
    const leases = await this.prisma.rentalLease.findMany({
      where: {
        tenantId,
        propertyId: query.propertyId,
        ...(query.status ? { status: query.status } : {}),
      },
      include: LEASE_INCLUDE,
      orderBy: [{ status: 'asc' }, { startDate: 'desc' }],
    });
    return leases.map((l) => ({
      ...l,
      resident: { ...l.resident, idCardNo: maskIdCard(l.resident.idCardNo) },
    }));
  }

  async getLease(id: string, tenantId: string | undefined): Promise<LeaseWithRelations> {
    const lease = await this.prisma.rentalLease.findFirst({
      where: { id, tenantId },
      include: LEASE_INCLUDE,
    });
    if (!lease) throw new NotFoundException('ไม่พบสัญญาเช่า');
    return lease;
  }

  async createLease(
    dto: CreateLeaseDto,
    tenantId: string | undefined,
  ): Promise<LeaseWithRelations> {
    await this.assertProperty(dto.propertyId, tenantId);
    if (!dto.residentId && !dto.newResident) {
      throw new BadRequestException('กรุณาเลือกผู้เช่า หรือกรอกข้อมูลผู้เช่าใหม่');
    }
    if (dto.endDate && new Date(dto.endDate) <= new Date(dto.startDate)) {
      throw new BadRequestException('วันสิ้นสุดสัญญาต้องอยู่หลังวันเริ่มสัญญา');
    }

    const room = await this.prisma.room.findFirst({
      where: { id: dto.roomId, propertyId: dto.propertyId, tenantId: tenantId ?? undefined },
      select: { id: true, number: true },
    });
    if (!room) throw new NotFoundException('ไม่พบห้องนี้ในอาคาร');

    const active = await this.prisma.rentalLease.findFirst({
      where: { tenantId, roomId: room.id, status: 'active' },
      select: { id: true },
    });
    if (active)
      throw new ConflictException(`ห้อง ${room.number} มีสัญญาเช่าที่ยังไม่สิ้นสุดอยู่แล้ว`);

    if (dto.residentId) {
      const resident = await this.prisma.rentalResident.findFirst({
        where: { id: dto.residentId, tenantId, propertyId: dto.propertyId },
        select: { id: true },
      });
      if (!resident) throw new NotFoundException('ไม่พบผู้เช่าในอาคารนี้');
    }

    const lease = await this.prisma.$transaction(async (tx) => {
      const residentId =
        dto.residentId ??
        (
          await tx.rentalResident.create({
            data: {
              ...(dto.newResident as NonNullable<CreateLeaseDto['newResident']>),
              tenantId,
              propertyId: dto.propertyId,
            },
            select: { id: true },
          })
        ).id;

      const created = await tx.rentalLease.create({
        data: {
          tenantId,
          propertyId: dto.propertyId,
          roomId: room.id,
          residentId,
          startDate: new Date(dto.startDate),
          endDate: dto.endDate ? new Date(dto.endDate) : null,
          monthlyRent: dto.monthlyRent,
          deposit: dto.deposit ?? 0,
          advanceRent: dto.advanceRent ?? 0,
          commonFee: dto.commonFee ?? 0,
          parkingFee: dto.parkingFee ?? 0,
          billingDueDay: dto.billingDueDay ?? 5,
          prorate: dto.prorate ?? true,
          lateFeePerDay: dto.lateFeePerDay ?? 0,
          lateFeeMax: dto.lateFeeMax ?? null,
          electricMeterStart: dto.electricMeterStart ?? null,
          waterMeterStart: dto.waterMeterStart ?? null,
          note: dto.note,
        },
        include: LEASE_INCLUDE,
      });
      await tx.room.update({ where: { id: room.id }, data: { status: 'occupied' } });
      return created;
    });

    this.logger.log(`Lease ${lease.id} created for room ${room.number} (tenant ${tenantId})`);
    return lease;
  }

  /**
   * Ends a lease: records the move-out and the deposit refund after deductions,
   * and hands the room to housekeeping. Unpaid bills stay open — the count is
   * returned so the screen can warn before the deposit is handed back.
   */
  async endLease(id: string, dto: EndLeaseDto, tenantId: string | undefined) {
    const lease = await this.getLease(id, tenantId);
    if (lease.status !== 'active') throw new BadRequestException('สัญญานี้สิ้นสุดไปแล้ว');
    if (new Date(dto.moveOutDate) < lease.startDate) {
      throw new BadRequestException('วันย้ายออกต้องไม่ก่อนวันเริ่มสัญญา');
    }

    const deductions = dto.deductions ?? [];
    const refund = depositRefund(Number(lease.deposit), deductions);
    const unpaidInvoices = await this.prisma.rentalInvoice.count({
      where: { tenantId, leaseId: lease.id, status: 'unpaid' },
    });

    const ended = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.rentalLease.update({
        where: { id: lease.id },
        data: {
          status: 'ended',
          movedOutAt: new Date(dto.moveOutDate),
          depositRefunded: refund,
          depositDeductions: deductions.map((d) => ({
            description: d.description,
            amount: d.amount,
          })),
          note: dto.note ?? lease.note,
        },
        include: LEASE_INCLUDE,
      });
      await tx.room.update({ where: { id: lease.roomId }, data: { status: 'cleaning' } });
      return updated;
    });

    this.logger.log(`Lease ${lease.id} ended, deposit refund ${refund} (tenant ${tenantId})`);
    return { lease: ended, depositRefund: refund, unpaidInvoices };
  }
}

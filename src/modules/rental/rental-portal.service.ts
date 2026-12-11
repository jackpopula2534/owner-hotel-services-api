import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService, UploadableFile } from '../../common/storage/storage.service';
import { PortalRepairDto, PortalSlipDto } from './dto/rental.dto';
import { INVOICE_INCLUDE, RentalBillingService, bangkokNow } from './rental-billing.service';
import { RentalLineService } from './rental-line.service';
import { hashPortalToken, isPortalTokenShape } from './rental-portal-token';
import { round2 } from './rental-billing.util';

/** Marks maintenance tasks raised by a tenant, so the portal lists only their own. */
export const PORTAL_REPAIR_NOTE = 'แจ้งผ่านพอร์ทัลผู้เช่า';
const SLIP_FOLDER = 'rental-slips';
const INVALID_LINK = 'ลิงก์นี้ใช้ไม่ได้แล้ว กรุณาขอลิงก์ใหม่จากหอพัก';

/**
 * Tenant portal (no StaySync account): a resident opens `/rent/<token>` — sent
 * by the owner, usually over LINE — to see their bills, pay by PromptPay, send
 * the slip and report a repair. Every query is scoped by hand to the resident's
 * own tenant / lease / room because public requests carry no tenant context.
 */
@Injectable()
export class RentalPortalService {
  private readonly logger = new Logger(RentalPortalService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly billing: RentalBillingService,
    private readonly line: RentalLineService,
  ) {}

  private async resolve(token: string) {
    if (!isPortalTokenShape(token)) throw new NotFoundException(INVALID_LINK);
    const resident = await this.prisma.rentalResident.findFirst({
      where: { portalTokenHash: hashPortalToken(token) },
      select: {
        id: true,
        tenantId: true,
        firstName: true,
        lastName: true,
        phone: true,
        lineLinkedAt: true,
        property: { select: { id: true, name: true, phone: true } },
        leases: {
          where: { status: 'active' },
          orderBy: { startDate: 'desc' },
          take: 1,
          select: {
            id: true,
            roomId: true,
            startDate: true,
            endDate: true,
            monthlyRent: true,
            billingDueDay: true,
            room: { select: { number: true } },
          },
        },
      },
    });
    const lease = resident?.leases[0];
    // A link stops working when the resident has moved out.
    if (!resident || !lease) throw new NotFoundException(INVALID_LINK);
    return { resident, lease };
  }

  async getPortal(token: string) {
    const { resident, lease } = await this.resolve(token);
    const [invoices, promptpay, repairs, line] = await Promise.all([
      this.prisma.rentalInvoice.findMany({
        where: { tenantId: resident.tenantId, leaseId: lease.id, status: { not: 'void' } },
        include: INVOICE_INCLUDE,
        orderBy: { period: 'desc' },
        take: 12,
      }),
      this.prisma.paymentAccount.findFirst({
        where: { propertyId: resident.property.id, kind: 'promptpay', isActive: true },
        orderBy: [{ isDefault: 'desc' }, { sortOrder: 'asc' }],
        select: { promptpayId: true, accountName: true },
      }),
      this.prisma.maintenanceTask.findMany({
        where: {
          tenantId: resident.tenantId ?? undefined,
          roomId: lease.roomId,
          notes: { startsWith: PORTAL_REPAIR_NOTE },
          createdAt: { gte: lease.startDate },
        },
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: { id: true, title: true, category: true, status: true, createdAt: true },
      }),
      this.line.lineStatus(resident.tenantId, resident.lineLinkedAt !== null),
    ]);

    const now = bangkokNow();
    return {
      resident: { firstName: resident.firstName },
      property: resident.property,
      room: { number: lease.room.number },
      lease: {
        startDate: lease.startDate,
        endDate: lease.endDate,
        monthlyRent: Number(lease.monthlyRent),
        billingDueDay: lease.billingDueDay,
      },
      promptpay,
      line,
      invoices: invoices.map((inv) => {
        const p = this.billing.presentInvoice(inv, lease.room.number, now);
        return {
          id: p.id,
          invoiceNo: p.invoiceNo,
          period: p.period,
          dueDate: p.dueDate,
          items: p.items.map((i) => ({ description: i.description, amount: Number(i.amount) })),
          subtotal: Number(p.subtotal),
          pendingLateFee: p.pendingLateFee,
          amountDue: p.amountDue,
          paidAmount: Number(p.paidAmount),
          paidAt: p.paidAt,
          displayStatus: p.displayStatus,
          slipRejectedReason: p.slipRejectedReason,
        };
      }),
      repairs,
    };
  }

  async submitSlip(
    token: string,
    invoiceId: string,
    dto: PortalSlipDto,
    file: UploadableFile | undefined,
  ) {
    if (!file) throw new BadRequestException('กรุณาแนบรูปสลิป');
    const { resident, lease } = await this.resolve(token);
    const invoice = await this.prisma.rentalInvoice.findFirst({
      where: { id: invoiceId, tenantId: resident.tenantId, leaseId: lease.id },
      include: INVOICE_INCLUDE,
    });
    if (!invoice) throw new NotFoundException('ไม่พบบิลนี้');
    if (invoice.status !== 'unpaid') throw new BadRequestException('บิลนี้ชำระแล้วหรือถูกยกเลิก');
    if (invoice.slipSubmittedAt)
      throw new BadRequestException('ส่งสลิปบิลนี้แล้ว กำลังรอหอพักตรวจสอบ');

    const amountDue = this.billing.presentInvoice(
      invoice,
      lease.room.number,
      bangkokNow(),
    ).amountDue;
    const saved = await this.storage.save({ folder: SLIP_FOLDER, file, prefix: 'slip' });
    await this.prisma.rentalInvoice.update({
      where: { id: invoice.id },
      data: {
        slipUrl: saved.path,
        slipSubmittedAt: new Date(),
        slipAmount: round2(dto.amount ?? amountDue),
        slipRejectedReason: null,
      },
    });
    this.logger.log(
      `Slip received for rental invoice ${invoice.invoiceNo} (tenant ${resident.tenantId})`,
    );
    return { received: true, displayStatus: 'reviewing' as const };
  }

  /** Code the resident sends to the OA ("เชื่อมหอพัก <code>") to get bills on LINE. */
  async issueLineLink(token: string) {
    const { resident } = await this.resolve(token);
    return this.line.issueLinkCode(resident.id, resident.tenantId);
  }

  async createRepair(token: string, dto: PortalRepairDto) {
    const { resident, lease } = await this.resolve(token);
    if (!resident.tenantId) throw new NotFoundException(INVALID_LINK);
    const who = [resident.firstName, resident.lastName].filter(Boolean).join(' ');
    // Created directly (not via MaintenanceService) so an occupied room is not
    // switched to "maintenance" for a dripping tap.
    const task = await this.prisma.maintenanceTask.create({
      data: {
        tenantId: resident.tenantId,
        propertyId: resident.property.id,
        roomId: lease.roomId,
        title: `ห้อง ${lease.room.number}: ${dto.title}`,
        description: dto.description,
        category: dto.category,
        priority: 'medium',
        status: 'pending',
        requestedDate: new Date(),
        notes: `${PORTAL_REPAIR_NOTE} · ${who}${resident.phone ? ` · ${resident.phone}` : ''}`,
      },
      select: { id: true, title: true, category: true, status: true, createdAt: true },
    });
    this.logger.log(`Repair ${task.id} reported from tenant portal (tenant ${resident.tenantId})`);
    return task;
  }
}

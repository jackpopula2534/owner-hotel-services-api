import { Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { ChannelIntegrationService } from '../messaging/channel-integration.service';
import { LineMessagingService } from '../messaging/line-messaging.service';
import { LineTextHookRegistry } from '../messaging/line-text-hooks';
import { RentalBillingService, bangkokNow } from './rental-billing.service';
import {
  billIssuedMessage,
  generateLinkCode,
  linkCommandText,
  parseLinkCommand,
  reminderKindFor,
  reminderMessage,
} from './rental-messages';

const LINK_CODE_TTL_MS = 30 * 60 * 1000;
/** A second run within this window (another instance, a restart) sends nothing. */
const REMINDER_COOLDOWN_MS = 20 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const NOTIFY_INCLUDE = {
  items: { orderBy: { sortOrder: 'asc' } },
  lease: {
    select: {
      id: true,
      lateFeePerDay: true,
      lateFeeMax: true,
      room: { select: { number: true } },
      property: { select: { name: true } },
      resident: {
        select: { id: true, firstName: true, lastName: true, phone: true, lineUserId: true },
      },
    },
  },
} as const;

/**
 * LINE side of the rental sub-system, through the tenant's own LINE OA
 * (connected in the messaging/omnichannel settings):
 *  - residents link their LINE by sending "เชื่อมหอพัก <code>" to the OA;
 *  - a push when the month's bill is issued;
 *  - a daily reminder 2 days before the due date and 1/3/7/14 days after it.
 * Without a connected OA nothing is sent and nothing fails.
 */
@Injectable()
export class RentalLineService implements OnModuleInit {
  private readonly logger = new Logger(RentalLineService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly line: LineMessagingService,
    private readonly hooks: LineTextHookRegistry,
    private readonly channels: ChannelIntegrationService,
    private readonly billing: RentalBillingService,
  ) {}

  onModuleInit(): void {
    this.hooks.register((tenantId, lineUserId, text) =>
      this.handleLinkCommand(tenantId, lineUserId, text),
    );
  }

  // ─── Linking ────────────────────────────────────────────────────────────

  async lineStatus(tenantId: string | null, linked: boolean) {
    const oa = tenantId ? await this.channels.getOne(tenantId, 'LINE') : null;
    const connected = oa?.status === 'CONNECTED';
    return {
      available: connected,
      linked,
      oaName: connected ? (oa?.displayName ?? null) : null,
      oaBasicId: connected ? (oa?.externalAccountId ?? null) : null,
    };
  }

  /** A fresh 6-character code, valid 30 minutes, for the resident to send to the OA. */
  async issueLinkCode(residentId: string, tenantId: string | null) {
    const status = await this.lineStatus(tenantId, false);
    if (!status.available) throw new NotFoundException('หอพักนี้ยังไม่ได้เชื่อมต่อ LINE OA');
    let code = generateLinkCode();
    for (let i = 0; i < 5; i += 1) {
      const taken = await this.prisma.rentalResident.findFirst({
        where: { lineLinkCode: code },
        select: { id: true },
      });
      if (!taken) break;
      code = generateLinkCode();
    }
    const expiresAt = new Date(Date.now() + LINK_CODE_TTL_MS);
    await this.prisma.rentalResident.update({
      where: { id: residentId },
      data: { lineLinkCode: code, lineLinkCodeExpiresAt: expiresAt },
    });
    return {
      code,
      command: linkCommandText(code),
      expiresAt,
      oaName: status.oaName,
      oaBasicId: status.oaBasicId,
    };
  }

  /** LINE text hook: "เชื่อมหอพัก <code>" links the sender to the resident. */
  async handleLinkCommand(
    tenantId: string,
    lineUserId: string,
    text: string,
  ): Promise<string | null> {
    const code = parseLinkCommand(text);
    if (!code) return null;
    const resident = await this.prisma.rentalResident.findFirst({
      where: { tenantId, lineLinkCode: code, lineLinkCodeExpiresAt: { gt: new Date() } },
      select: {
        id: true,
        firstName: true,
        leases: {
          where: { status: 'active' },
          take: 1,
          select: { room: { select: { number: true } } },
        },
      },
    });
    if (!resident)
      return 'รหัสเชื่อมหอพักไม่ถูกต้องหรือหมดอายุ กรุณาขอรหัสใหม่จากลิงก์พอร์ทัลผู้เช่า';
    await this.prisma.rentalResident.update({
      where: { id: resident.id },
      data: {
        lineUserId,
        lineLinkedAt: new Date(),
        lineLinkCode: null,
        lineLinkCodeExpiresAt: null,
      },
    });
    const room = resident.leases[0]?.room.number;
    this.logger.log(`Resident ${resident.id} linked LINE (tenant ${tenantId})`);
    return `เชื่อม LINE กับ${room ? `ห้อง ${room}` : 'หอพัก'}เรียบร้อยแล้ว คุณ${resident.firstName} จะได้รับแจ้งบิลและเตือนชำระทางนี้`;
  }

  // ─── Notifications ──────────────────────────────────────────────────────

  /** Pushes "บิลออกแล้ว" to every linked resident among the new invoices. */
  async notifyBillsIssued(invoiceIds: string[], tenantId: string | undefined): Promise<number> {
    if (!tenantId || invoiceIds.length === 0) return 0;
    const invoices = await this.prisma.rentalInvoice.findMany({
      where: {
        id: { in: invoiceIds },
        tenantId,
        lease: { resident: { lineUserId: { not: null } } },
      },
      include: NOTIFY_INCLUDE,
    });
    const promptpay = await this.promptpayFor(invoices.map((i) => i.propertyId));
    let sent = 0;
    for (const inv of invoices) {
      const to = inv.lease.resident.lineUserId;
      if (!to) continue;
      const amountDue = this.billing.presentInvoice(
        inv,
        inv.lease.room.number,
        bangkokNow(),
      ).amountDue;
      const text = billIssuedMessage({
        propertyName: inv.lease.property.name,
        roomNumber: inv.lease.room.number,
        period: inv.period,
        amountDue,
        dueDate: inv.dueDate,
        promptpayId: promptpay.get(inv.propertyId),
      });
      if (await this.line.pushText(tenantId, to, text)) sent += 1;
    }
    this.logger.log(`Bill-issued LINE push: ${sent}/${invoices.length} (tenant ${tenantId})`);
    return sent;
  }

  /** Every morning (Bangkok): reminders before and after the due date. */
  @Cron('5 9 * * *', { name: 'rental-payment-reminders', timeZone: 'Asia/Bangkok' })
  async sendDailyReminders(now: Date = new Date()): Promise<{ sent: number; considered: number }> {
    const local = new Date(now.getTime() + 7 * 60 * 60 * 1000);
    const today = new Date(
      Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()),
    );
    const invoices = await this.prisma.rentalInvoice.findMany({
      where: {
        status: 'unpaid',
        slipSubmittedAt: null,
        dueDate: {
          gte: new Date(today.getTime() - 15 * DAY_MS),
          lte: new Date(today.getTime() + 2 * DAY_MS),
        },
        lease: { resident: { lineUserId: { not: null } } },
      },
      include: NOTIFY_INCLUDE,
      take: 2000,
    });
    const promptpay = await this.promptpayFor(invoices.map((i) => i.propertyId));
    let sent = 0;
    for (const inv of invoices) {
      const due = reminderKindFor(inv.dueDate, today);
      const to = inv.lease.resident.lineUserId;
      if (!due || !to || !inv.tenantId) continue;
      // Claim the reminder first: a second instance or a re-run finds it taken.
      const claimed = await this.prisma.rentalInvoice.updateMany({
        where: {
          id: inv.id,
          OR: [
            { lastReminderAt: null },
            { lastReminderAt: { lt: new Date(now.getTime() - REMINDER_COOLDOWN_MS) } },
          ],
        },
        data: { lastReminderAt: now, reminderCount: { increment: 1 } },
      });
      if (claimed.count === 0) continue;
      const amountDue = this.billing.presentInvoice(inv, inv.lease.room.number, local).amountDue;
      const text = reminderMessage(due.kind, due.days, {
        propertyName: inv.lease.property.name,
        roomNumber: inv.lease.room.number,
        period: inv.period,
        amountDue,
        dueDate: inv.dueDate,
        promptpayId: promptpay.get(inv.propertyId),
      });
      if (await this.line.pushText(inv.tenantId, to, text)) sent += 1;
    }
    if (invoices.length)
      this.logger.log(
        `Rental reminders: ${sent} sent of ${invoices.length} unpaid bills considered`,
      );
    return { sent, considered: invoices.length };
  }

  private async promptpayFor(propertyIds: string[]): Promise<Map<string, string | null>> {
    const ids = [...new Set(propertyIds)];
    if (ids.length === 0) return new Map();
    const accounts = await this.prisma.paymentAccount.findMany({
      where: { propertyId: { in: ids }, kind: 'promptpay', isActive: true },
      orderBy: [{ isDefault: 'desc' }, { sortOrder: 'asc' }],
      select: { propertyId: true, promptpayId: true },
    });
    const map = new Map<string, string | null>();
    for (const a of accounts) if (!map.has(a.propertyId)) map.set(a.propertyId, a.promptpayId);
    return map;
  }
}

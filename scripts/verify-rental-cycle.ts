/**
 * พิสูจน์รอบบิลหอพัก (RENTAL) ตั้งแต่ต้นจนจบกับฐานข้อมูลจริง
 *
 * ทำสัญญา → ตั้งอัตราค่าน้ำไฟ → จดมิเตอร์ → ออกบิลทั้งตึก → ผู้เช่าส่งสลิปผ่านพอร์ทัล
 * → อนุมัติ / ตีกลับ → รับเงินสดพร้อมค่าปรับ → ผูก LINE + แจ้งเตือน → แจ้งซ่อม
 * → ยกเลิกบิลแล้วออกใหม่ → ย้ายออก → รอบบิลเดือนถัดไป
 *
 * เรียก service ตัวจริงผ่าน PrismaService ตัวจริง (middleware กรอง tenant, transaction,
 * unique constraint จริง) ข้ามแค่ชั้น HTTP เหมือน scripts/verify-camp-revenue.ts
 * ส่วนที่ออกนอกระบบถูกแทนด้วย stub: LINE (บันทึกข้อความที่จะส่ง ไม่ได้ส่งจริง)
 * และที่เก็บไฟล์สลิป (ไม่ได้เขียนไฟล์)
 *
 * สร้าง tenant "หอนำร่อง (ทดสอบ)" แยกของตัวเอง 12 ห้อง แล้วลบทิ้งทั้งหมดตอนจบ
 * ใส่ --keep เพื่อเก็บข้อมูลไว้เปิดดูในหน้าจอ (ลบภายหลังด้วยการรันซ้ำโดยไม่ใส่ --keep)
 *
 * Run: npx ts-node -r tsconfig-paths/register scripts/verify-rental-cycle.ts [--keep]
 */
import { ConfigService } from '@nestjs/config';
import { config as loadEnv } from 'dotenv';
import { EncryptionService } from '@/common/services/encryption.service';
import { TenantContextService } from '@/common/tenant/tenant-context.service';
import { PrismaService } from '@/prisma/prisma.service';
import { LineTextHookRegistry } from '@/modules/messaging/line-text-hooks';
import { RentalBillingService } from '@/modules/rental/rental-billing.service';
import { RentalLeasesService } from '@/modules/rental/rental-leases.service';
import { RentalLineService } from '@/modules/rental/rental-line.service';
import { RentalPortalService } from '@/modules/rental/rental-portal.service';
import { RentalReportsService } from '@/modules/rental/rental-reports.service';

loadEnv();

const PREFIX = 'verify-rental-';
const TENANT_ID = `${PREFIX}tenant`;
const PROPERTY_ID = `${PREFIX}property`;
const KEEP = process.argv.includes('--keep');

let passed = 0;
let failed = 0;

function check(label: string, ok: boolean, detail = ''): void {
  if (ok) {
    passed += 1;
    console.log(`  ✅ ${label}`);
  } else {
    failed += 1;
    console.log(`  ❌ ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

function eq(label: string, actual: unknown, expected: unknown): void {
  check(
    label,
    String(actual) === String(expected),
    `ได้ ${String(actual)} คาดว่า ${String(expected)}`,
  );
}

async function rejects(label: string, fn: () => Promise<unknown>, contains: string): Promise<void> {
  try {
    await fn();
    check(label, false, 'ไม่ได้ throw');
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    check(label, message.includes(contains), message);
  }
}

function section(title: string): void {
  console.log(`\n── ${title}`);
}

async function main(): Promise<void> {
  const tenantContext = new TenantContextService();
  const prisma = new PrismaService(new EncryptionService(new ConfigService()), tenantContext);
  await prisma.$connect();

  const pushes: { to: string; text: string }[] = [];
  const lineStub = {
    pushText: async (_tenantId: string, to: string, text: string) => {
      pushes.push({ to, text });
      return true;
    },
  };
  const channelsStub = {
    getOne: async () => ({
      status: 'CONNECTED',
      displayName: 'หอนำร่อง',
      externalAccountId: '@pilotdorm',
    }),
  };
  const storageStub = {
    save: async () => ({
      filename: 'slip.jpg',
      key: 'rental-slips/slip.jpg',
      path: '/uploads/rental-slips/verify-slip.jpg',
      url: '',
    }),
  };
  const hooks = new LineTextHookRegistry();
  const leases = new RentalLeasesService(prisma);
  const billing = new RentalBillingService(prisma, leases);
  const line = new RentalLineService(
    prisma,
    lineStub as never,
    hooks,
    channelsStub as never,
    billing,
  );
  line.onModuleInit();
  const portal = new RentalPortalService(prisma, storageStub as never, billing, line);
  const reports = new RentalReportsService(prisma, leases, billing);
  const slipFile = {
    buffer: Buffer.from('slip'),
    originalname: 'slip.jpg',
    mimetype: 'image/jpeg',
  };

  const cleanup = async (): Promise<void> => {
    await prisma.rentalUtilityRate.deleteMany({ where: { propertyId: PROPERTY_ID } });
    await prisma.rentalInvoice.deleteMany({ where: { propertyId: PROPERTY_ID } });
    await prisma.rentalLease.deleteMany({ where: { propertyId: PROPERTY_ID } });
    await prisma.rentalResident.deleteMany({ where: { propertyId: PROPERTY_ID } });
    await prisma.maintenanceTask.deleteMany({ where: { propertyId: PROPERTY_ID } });
    await prisma.property.deleteMany({ where: { id: PROPERTY_ID } }); // rooms, meters, payment accounts cascade
    await prisma.tenants.deleteMany({ where: { id: TENANT_ID } });
  };
  await tenantContext.runUnscoped(cleanup);

  // Every owner-side step runs inside the tenant context, like an authenticated request.
  const asOwner = <T>(fn: () => Promise<T>): Promise<T> =>
    tenantContext.run({ tenantId: TENANT_ID, skipScope: false }, fn);

  try {
    section('เตรียมหอนำร่อง 3 ชั้น 12 ห้อง');
    await tenantContext.runUnscoped(async () => {
      await prisma.tenants.create({
        data: { id: TENANT_ID, name: 'หอนำร่อง (ทดสอบ)', property_type: 'rental' },
      });
    });
    await asOwner(async () => {
      await prisma.property.create({
        data: {
          id: PROPERTY_ID,
          tenantId: TENANT_ID,
          name: 'หอนำร่อง บ้านสวน (ทดสอบ)',
          code: 'VRT01',
          floors: 3,
          phone: '021234567',
        },
      });
      for (let floor = 1; floor <= 3; floor += 1) {
        for (let n = 1; n <= 4; n += 1) {
          await prisma.room.create({
            data: {
              id: `${PREFIX}room-${floor}0${n}`,
              tenantId: TENANT_ID,
              propertyId: PROPERTY_ID,
              number: `${floor}0${n}`,
              type: 'standard',
              floor,
              price: 3500,
            },
          });
        }
      }
      await prisma.paymentAccount.create({
        data: {
          propertyId: PROPERTY_ID,
          kind: 'promptpay',
          promptpayId: '0812345678',
          accountName: 'หอนำร่อง',
          isDefault: true,
        },
      });
    });
    const room = (n: string) => `${PREFIX}room-${n}`;

    section('1) ทำสัญญาเช่า 10 ห้อง (เว้นว่าง 104, 204)');
    const leaseByRoom = new Map<string, string>();
    const residentByRoom = new Map<string, string>();
    const rooms = ['101', '102', '103', '201', '202', '203', '301', '302', '303', '304'];
    await asOwner(async () => {
      for (const r of rooms) {
        const lease = await leases.createLease(
          {
            propertyId: PROPERTY_ID,
            roomId: room(r),
            newResident: { firstName: `ผู้เช่า${r}`, phone: `08100000${r}` },
            startDate: r === '304' ? '2026-12-12' : '2026-11-01',
            monthlyRent: r === '304' ? 3100 : 3500,
            deposit: 7000,
            commonFee: 200,
            billingDueDay: 5,
            lateFeePerDay: 50,
            lateFeeMax: 500,
            electricMeterStart: 1000,
            waterMeterStart: 100,
          },
          TENANT_ID,
        );
        leaseByRoom.set(r, lease.id);
        residentByRoom.set(r, lease.residentId);
      }
    });
    eq('สร้างสัญญาครบ', leaseByRoom.size, 10);
    const occupiedRooms = await asOwner(
      async () =>
        await prisma.room.count({ where: { propertyId: PROPERTY_ID, status: 'occupied' } }),
    );
    eq('ห้องที่ทำสัญญาเป็น occupied', occupiedRooms, 10);
    await rejects(
      'ทำสัญญาซ้ำห้องที่มีผู้เช่าอยู่ไม่ได้',
      () =>
        asOwner(() =>
          leases.createLease(
            {
              propertyId: PROPERTY_ID,
              roomId: room('101'),
              newResident: { firstName: 'ซ้ำ' },
              startDate: '2026-12-01',
              monthlyRent: 3500,
            },
            TENANT_ID,
          ),
        ),
      'มีสัญญาเช่าที่ยังไม่สิ้นสุด',
    );

    section('2) อัตราค่าน้ำ-ไฟ ธ.ค. 2569 (ตรวจตามประกาศ สคบ.)');
    const electric = await asOwner(() =>
      billing.upsertRate(
        {
          propertyId: PROPERTY_ID,
          period: '2026-12',
          utility: 'electric',
          mode: 'at_cost',
          masterBillAmount: 18045,
          masterBillUnits: 4010,
        },
        TENANT_ID,
      ),
    );
    eq('ค่าไฟคิดตามจริง = บิลหลัก ÷ หน่วย', Number(electric.ratePerUnit), 4.5);
    const waterHigh = await asOwner(() =>
      billing.upsertRate(
        {
          propertyId: PROPERTY_ID,
          period: '2026-12',
          utility: 'water',
          mode: 'flat',
          ratePerUnit: 25,
          masterBillAmount: 1800,
          masterBillUnits: 150,
        },
        TENANT_ID,
      ),
    );
    check(
      'อัตราน้ำ 25 บาท เกินต้นทุน 12 บาท → ระบบเตือน',
      waterHigh.compliance.ok === false,
      JSON.stringify(waterHigh.compliance),
    );
    const water = await asOwner(() =>
      billing.upsertRate(
        {
          propertyId: PROPERTY_ID,
          period: '2026-12',
          utility: 'water',
          mode: 'at_cost',
          masterBillAmount: 1800,
          masterBillUnits: 150,
        },
        TENANT_ID,
      ),
    );
    check(
      'เปลี่ยนเป็นคิดตามจริงแล้วผ่าน',
      water.compliance.ok === true && Number(water.ratePerUnit) === 12,
    );

    section('3) จดมิเตอร์ ธ.ค.');
    const sheet = await asOwner(() =>
      billing.meterSheet({ propertyId: PROPERTY_ID, period: '2026-12' }, TENANT_ID),
    );
    eq('ใบจดมิเตอร์มีทุกห้อง', sheet.length, 12);
    eq('ห้องที่มีผู้เช่า', sheet.filter((r) => r.occupied).length, 10);
    eq(
      'ค่าครั้งก่อนเดือนแรก = เลขวันเข้าอยู่',
      sheet.find((r) => r.number === '101')?.electric.previousValue,
      1000,
    );

    const readings = rooms.flatMap((r) => [
      // 202 จดผิด (น้อยกว่าครั้งก่อน) — ต้องถูกปฏิเสธ
      {
        roomId: room(r),
        utility: 'electric' as const,
        currentValue: r === '202' ? 990 : 1000 + 100 + Number(r.slice(-1)) * 3,
      },
      // 301 ไม่ได้ใช้น้ำเลย — ต้องถูกเตือน
      { roomId: room(r), utility: 'water' as const, currentValue: r === '301' ? 100 : 106 },
    ]);
    const saved = await asOwner(() =>
      billing.saveReadings(
        { propertyId: PROPERTY_ID, period: '2026-12', readings },
        TENANT_ID,
        'verify-user',
      ),
    );
    eq('บันทึกเลขมิเตอร์ได้', saved.saved.length, 19);
    check(
      '202 จดผิดถูกปฏิเสธ',
      saved.errors.length === 1 && saved.errors[0].message.includes('น้อยกว่าครั้งก่อน'),
      JSON.stringify(saved.errors),
    );
    check(
      '301 ไม่ใช้น้ำเลยถูกเตือน',
      saved.saved.some((s) => s.roomId === room('301') && s.utility === 'water' && s.flagged),
    );

    section('4) ออกบิลทั้งตึก ธ.ค.');
    const run1 = await asOwner(() =>
      billing.runBilling({ propertyId: PROPERTY_ID, period: '2026-12' }, TENANT_ID),
    );
    eq('ออกบิลได้ 9 ห้อง', run1.created, 9);
    check(
      '202 ถูกข้ามเพราะยังไม่มีเลขมิเตอร์ไฟ',
      run1.skipped.some((s) => s.roomNumber === '202' && s.reason === 'missing_meter'),
      JSON.stringify(run1.skipped),
    );
    await asOwner(() =>
      billing.saveReadings(
        {
          propertyId: PROPERTY_ID,
          period: '2026-12',
          readings: [{ roomId: room('202'), utility: 'electric', currentValue: 1106 }],
        },
        TENANT_ID,
      ),
    );
    const run2 = await asOwner(() =>
      billing.runBilling({ propertyId: PROPERTY_ID, period: '2026-12' }, TENANT_ID),
    );
    eq('แก้เลขมิเตอร์แล้วออกบิล 202 ได้', run2.created, 1);
    eq(
      'ห้องที่ออกไปแล้วไม่ออกซ้ำ',
      run2.skipped.filter((s) => s.reason === 'already_billed').length,
      9,
    );

    const invoices = await asOwner(() =>
      billing.listInvoices({ propertyId: PROPERTY_ID, period: '2026-12' }, TENANT_ID),
    );
    const inv = (r: string) => invoices.find((i) => i.roomNumber === r)!;
    // 101: ค่าห้อง 3,500 + ไฟ 103 หน่วย × 4.5 = 463.5 + น้ำ 6 × 12 = 72 + ส่วนกลาง 200
    eq('ยอดบิล 101 ถูกต้อง', Number(inv('101').subtotal), 3500 + 463.5 + 72 + 200);
    eq(
      'ครบกำหนด 5 ม.ค. 2570',
      new Date(inv('101').dueDate).toISOString().slice(0, 10),
      '2027-01-05',
    );
    const rent304 = inv('304').items.find((i) => i.kind === 'rent');
    eq('304 ย้ายเข้า 12 ธ.ค. คิดค่าเช่า 20/31 วัน', Number(rent304?.amount), 2000);
    eq('เลขที่บิล', inv('101').invoiceNo, 'R202612-101');

    let overview = await asOwner(() =>
      billing.overview({ propertyId: PROPERTY_ID, period: '2026-12' }, TENANT_ID),
    );
    eq('ภาพรวม: รอชำระ 10 ห้อง', overview.kpis.unpaid + overview.kpis.overdue, 10);
    eq('ภาพรวม: ห้องว่าง 2 ห้อง', overview.rooms.filter((r) => r.state === 'vacant').length, 2);

    section('5) ผู้เช่าส่งสลิปผ่านพอร์ทัล → อนุมัติ');
    const { token: token101 } = await asOwner(() =>
      leases.issuePortalLink(residentByRoom.get('101')!, TENANT_ID),
    );
    const view = await portal.getPortal(token101); // public request: no tenant context
    eq('พอร์ทัลเห็นห้องของตัวเอง', view.room.number, '101');
    eq('พอร์ทัลเห็นบิล ธ.ค.', view.invoices[0]?.invoiceNo, 'R202612-101');
    check(
      'พอร์ทัลไม่ส่งข้อมูลส่วนตัวเกินจำเป็น',
      !('phone' in view.resident) && !('idCardNo' in view.resident),
    );
    await portal.submitSlip(token101, inv('101').id, {}, slipFile);
    overview = await asOwner(() =>
      billing.overview({ propertyId: PROPERTY_ID, period: '2026-12' }, TENANT_ID),
    );
    eq('ภาพรวม: รอตรวจสลิป 1 ห้อง', overview.kpis.reviewing, 1);
    await rejects(
      'ส่งสลิปซ้ำระหว่างรอตรวจไม่ได้',
      () => portal.submitSlip(token101, inv('101').id, {}, slipFile),
      'รอหอพักตรวจสอบ',
    );
    const approved = await asOwner(() => billing.approveSlip(inv('101').id, {}, TENANT_ID));
    eq('อนุมัติแล้วบิลเป็นจ่ายแล้ว', approved.displayStatus, 'paid');
    eq('ยอดรับ = ยอดบิล', Number(approved.paidAmount), Number(inv('101').subtotal));
    const other = await asOwner(() =>
      leases.issuePortalLink(residentByRoom.get('102')!, TENANT_ID),
    );
    await rejects(
      'ลิงก์ของห้องหนึ่งส่งสลิปบิลห้องอื่นไม่ได้',
      () => portal.submitSlip(other.token, inv('101').id, {}, slipFile),
      'ไม่พบบิลนี้',
    );

    section('6) สลิปไม่ผ่าน → ตีกลับ → รับเงินสดหลังครบกำหนดพร้อมค่าปรับ');
    await portal.submitSlip(other.token, inv('102').id, { amount: 1000 }, slipFile);
    const rejected = await asOwner(() =>
      billing.rejectSlip(inv('102').id, { reason: 'ยอดในสลิปไม่ครบ' }, TENANT_ID),
    );
    eq(
      'ตีกลับแล้วกลับเป็นรอชำระ',
      rejected.displayStatus === 'unpaid' || rejected.displayStatus === 'overdue',
      true,
    );
    const view102 = await portal.getPortal(other.token);
    eq('ผู้เช่าเห็นเหตุผลที่ตีกลับ', view102.invoices[0]?.slipRejectedReason, 'ยอดในสลิปไม่ครบ');
    const total102 = Number(inv('102').subtotal) + 150; // 8 ม.ค. = เลยกำหนด 3 วัน × 50
    await rejects(
      'รับเงินไม่ครบยอด (ไม่รวมค่าปรับ) ไม่ได้',
      () =>
        asOwner(() =>
          billing.recordPayment(
            inv('102').id,
            {
              amount: Number(inv('102').subtotal),
              method: 'cash',
              paidAt: '2027-01-08T10:00:00+07:00',
            },
            TENANT_ID,
          ),
        ),
      'น้อยกว่ายอดบิล',
    );
    const paid102 = await asOwner(() =>
      billing.recordPayment(
        inv('102').id,
        { amount: total102, method: 'cash', paidAt: '2027-01-08T10:00:00+07:00' },
        TENANT_ID,
      ),
    );
    eq('ค่าปรับจ่ายช้า 3 วัน', Number(paid102.lateFee), 150);

    section('7) ผูก LINE + แจ้งบิล + เตือนชำระ');
    const code = await line.issueLinkCode(residentByRoom.get('103')!, TENANT_ID);
    const reply = await hooks.run(TENANT_ID, 'U-verify-103', code.command);
    check('ส่งรหัสหา OA แล้วผูกสำเร็จ', !!reply && reply.includes('ห้อง 103'), reply ?? '');
    eq(
      'รหัสใช้ซ้ำไม่ได้',
      (await hooks.run(TENANT_ID, 'U-other', code.command))?.includes('ไม่ถูกต้อง'),
      true,
    );
    const notified = await line.notifyBillsIssued(
      [...run1.invoiceIds, ...run2.invoiceIds],
      TENANT_ID,
    );
    eq('แจ้งบิลออกเฉพาะคนที่ผูก LINE', notified, 1);
    pushes.length = 0;
    const remind = await line.sendDailyReminders(new Date('2027-01-03T02:05:00.000Z')); // 3 ม.ค. 09:05 น.
    check(
      'เตือนก่อนครบกำหนด 2 วัน',
      remind.sent === 1 && pushes[0]?.text.includes('จะครบกำหนดในอีก 2 วัน'),
      JSON.stringify(remind),
    );
    const again = await line.sendDailyReminders(new Date('2027-01-03T03:00:00.000Z'));
    eq('วันเดียวกันไม่เตือนซ้ำ', again.sent, 0);

    section('8) แจ้งซ่อมผ่านพอร์ทัล');
    const repair = await portal.createRepair(token101, {
      category: 'plumbing',
      title: 'ก๊อกน้ำรั่ว',
    });
    eq('สร้างงานซ่อมของห้อง', repair.title, 'ห้อง 101: ก๊อกน้ำรั่ว');
    const room101 = await asOwner(
      async () =>
        await prisma.room.findFirst({ where: { id: room('101') }, select: { status: true } }),
    );
    eq(
      'ห้องที่มีผู้เช่ายังเป็น occupied (ไม่ถูกเปลี่ยนเป็น maintenance)',
      room101?.status,
      'occupied',
    );
    eq('พอร์ทัลเห็นเรื่องที่แจ้ง', (await portal.getPortal(token101)).repairs.length, 1);

    section('9) ยกเลิกบิลแล้วออกใหม่');
    await asOwner(() =>
      billing.voidInvoice(inv('201').id, { reason: 'ทดสอบออกบิลผิด' }, TENANT_ID),
    );
    const run3 = await asOwner(() =>
      billing.runBilling({ propertyId: PROPERTY_ID, period: '2026-12' }, TENANT_ID),
    );
    eq('ออกบิลใหม่ได้ 1 ใบ', run3.created, 1);
    const reissued = await asOwner(() =>
      billing.listInvoices({ propertyId: PROPERTY_ID, period: '2026-12' }, TENANT_ID),
    );
    check(
      'เลขที่บิลใหม่ไม่ชนของเดิม',
      reissued.some((i) => i.invoiceNo === 'R202612-201-2'),
    );

    section('10) ย้ายออก + คืนเงินประกัน');
    const { token: token302 } = await asOwner(() =>
      leases.issuePortalLink(residentByRoom.get('302')!, TENANT_ID),
    );
    const ended = await asOwner(() =>
      leases.endLease(
        leaseByRoom.get('302')!,
        { moveOutDate: '2027-01-10', deductions: [{ description: 'ทาสีผนัง', amount: 1500 }] },
        TENANT_ID,
      ),
    );
    eq('คืนเงินประกันหลังหัก', ended.depositRefund, 5500);
    eq('มีบิลค้างชำระแจ้งเตือน', ended.unpaidInvoices, 1);
    const room302 = await asOwner(
      async () =>
        await prisma.room.findFirst({ where: { id: room('302') }, select: { status: true } }),
    );
    eq('ห้องส่งให้แม่บ้าน', room302?.status, 'cleaning');
    await rejects(
      'ลิงก์พอร์ทัลของคนที่ย้ายออกใช้ไม่ได้',
      () => portal.getPortal(token302),
      'ลิงก์นี้ใช้ไม่ได้แล้ว',
    );

    section('11) รอบบิล ม.ค. 2570 (ต่อจากเดือนก่อน)');
    await asOwner(() =>
      billing.upsertRate(
        {
          propertyId: PROPERTY_ID,
          period: '2027-01',
          utility: 'electric',
          mode: 'at_cost',
          masterBillAmount: 18045,
          masterBillUnits: 4010,
        },
        TENANT_ID,
      ),
    );
    const janSheet = await asOwner(() =>
      billing.meterSheet({ propertyId: PROPERTY_ID, period: '2027-01' }, TENANT_ID),
    );
    eq(
      'ค่าครั้งก่อนของ ม.ค. = เลขที่จด ธ.ค.',
      janSheet.find((r) => r.number === '101')?.electric.previousValue,
      1103,
    );
    const janRooms = rooms.filter((r) => r !== '302');
    await asOwner(() =>
      billing.saveReadings(
        {
          propertyId: PROPERTY_ID,
          period: '2027-01',
          readings: janRooms.map((r) => ({
            roomId: room(r),
            utility: 'electric' as const,
            currentValue: 1250,
          })),
        },
        TENANT_ID,
      ),
    );
    await asOwner(() =>
      billing.saveReadings(
        {
          propertyId: PROPERTY_ID,
          period: '2027-01',
          readings: [{ roomId: room('302'), utility: 'electric', currentValue: 1140 }],
        },
        TENANT_ID,
      ),
    );
    const jan = await asOwner(() =>
      billing.runBilling({ propertyId: PROPERTY_ID, period: '2027-01' }, TENANT_ID),
    );
    eq('ออกบิล ม.ค. รวมห้องที่ย้ายออกกลางเดือน', jan.created, 10);
    const janInvoices = await asOwner(() =>
      billing.listInvoices({ propertyId: PROPERTY_ID, period: '2027-01' }, TENANT_ID),
    );
    const rent302 = janInvoices
      .find((i) => i.roomNumber === '302')
      ?.items.find((i) => i.kind === 'rent');
    eq(
      '302 ย้ายออก 10 ม.ค. คิดค่าเช่า 10/31 วัน',
      rent302?.description.includes('(10/31 วัน)'),
      true,
    );
    check(
      'ม.ค. ไม่มีค่าน้ำเพราะไม่ได้ตั้งอัตราน้ำ',
      janInvoices.every((i) => !i.items.some((it) => it.kind === 'water')),
    );

    section('12) รายงาน: รายรับ · ลูกหนี้ · สัญญา');
    const report = await asOwner(() =>
      reports.summary({ propertyId: PROPERTY_ID, from: '2026-12', to: '2027-01' }, TENANT_ID),
    );
    const decLive = reissued.filter((i) => i.displayStatus !== 'void');
    const decBilled = decLive.reduce((sum, i) => sum + Number(i.subtotal), 0);
    const [decRow, janRow] = report.months;
    eq('รายรับ ธ.ค.: จำนวนบิลไม่นับใบที่ยกเลิก', decRow.invoiceCount, 10);
    eq('รายรับ ธ.ค.: ยอดออกบิลตรงกับผลรวมบิล', decRow.billed, Math.round(decBilled * 100) / 100);
    eq(
      'รายรับ ธ.ค.: เก็บได้ = 101 + 102 (รวมค่าปรับ)',
      decRow.collected,
      Number(approved.paidAmount) + total102,
    );
    eq('รายรับ ธ.ค.: ค่าปรับที่เก็บได้', decRow.lateFees, Number(approved.lateFee) + 150);
    eq('เงินรับเข้า ม.ค. = เงินสดของ 102 ที่รับ 8 ม.ค.', janRow.received, total102);
    const decElectric = report.utilities.find(
      (u) => u.period === '2026-12' && u.utility === 'electric',
    );
    check(
      'ค่าไฟ ธ.ค. เรียกเก็บไม่เกินบิลหลัก',
      !!decElectric && decElectric.overCollected === false,
      JSON.stringify(decElectric),
    );

    const debt = await asOwner(() => reports.arrears({ propertyId: PROPERTY_ID }, TENANT_ID));
    eq('ลูกหนี้: บิลค้าง = ธ.ค. 8 ใบ + ม.ค. 10 ใบ', debt.invoiceCount, 18);
    eq('ลูกหนี้: จัดกลุ่มตามสัญญา', debt.debtorCount, 10);
    eq(
      'ลูกหนี้: ยอดรวม = ผลรวมรายห้อง',
      debt.total,
      Math.round(debt.debtors.reduce((sum, d) => sum + d.total, 0) * 100) / 100,
    );
    const debtor302 = debt.debtors.find((d) => d.roomNumber === '302');
    check(
      'ลูกหนี้: ห้องที่ย้ายออกแล้วยังตามหนี้ได้',
      debtor302?.leaseStatus === 'ended' && debtor302.depositHeld === 0,
      JSON.stringify(debtor302),
    );

    const watch = await asOwner(() => reports.leaseWatch({ propertyId: PROPERTY_ID }, TENANT_ID));
    eq('สัญญา: เช่าอยู่ 9 จาก 12 ห้อง', `${watch.occupied}/${watch.totalRooms}`, '9/12');
    eq('สัญญา: เงินประกันที่ถืออยู่', watch.depositsHeld, 63000);
    eq('สัญญา: รายได้ที่เสียจากห้องว่าง 3 ห้อง', watch.vacancyLossPerMonth, 10500);
  } finally {
    if (KEEP) {
      console.log(`\n(--keep) เก็บข้อมูลทดสอบไว้ที่ tenant ${TENANT_ID}`);
    } else {
      await tenantContext.runUnscoped(cleanup);
      console.log('\nลบข้อมูลทดสอบแล้ว');
    }
    await prisma.$disconnect();
  }

  console.log(`\nผลรวม: ผ่าน ${passed} · ไม่ผ่าน ${failed}`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

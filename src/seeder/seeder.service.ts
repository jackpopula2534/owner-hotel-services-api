import { Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { BookingsService } from '../modules/bookings/bookings.service';
import { CampAccountingService } from '../modules/camp/camp-accounting.service';
import { ensureDefaultChartOfAccounts } from '../modules/accounting/chart-of-accounts/default-chart-of-accounts';
import { PlansService } from '../plans/plans.service';
import { FeaturesService } from '../features/features.service';
import { PlanFeaturesService } from '../plan-features/plan-features.service';
import { AddonService, isAddonAvailableForSystem } from '../modules/addons/addon.service';
import { AddonBillingCycle } from '../modules/addons/dto/create-addon.dto';
import { AdminsService } from '../admins/admins.service';
import { TenantsService } from '../tenants/tenants.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { InvoicesService } from '../invoices/invoices.service';
import { PaymentsService } from '../payments/payments.service';
import { SubscriptionFeaturesService } from '../subscription-features/subscription-features.service';
import { FeatureType } from '../features/entities/feature.entity';
import { TenantStatus } from '../tenants/entities/tenant.entity';
import { SubscriptionStatus } from '../subscriptions/entities/subscription.entity';
import { InvoiceStatus } from '../invoices/entities/invoice.entity';
import { PaymentMethod, PaymentStatus } from '../payments/entities/payment.entity';
import { PrismaService } from '../prisma/prisma.service';
import { ReadyMadeGoodsSeeder } from './ready-made-goods.seeder';
import { RetailPromotionsSeeder } from './retail-promotions.seeder';
import { SeedLotsSeeder } from './seed-lots.seeder';
import { WarehouseGroupsSeeder } from './warehouse-groups.seeder';
import { CAMP_PREMIUM_TENANT_NAME, CampPremiumSeeder } from './camp-premium.seeder';
import { CampSuppliersSeeder } from './camp-suppliers.seeder';
import { Hotel3dDemoSeeder } from './hotel-3d-demo.seeder';
import {
  CostCenterType,
  CostCategory,
  WarehouseType,
  PurchaseRequisitionStatus,
  PurchaseOrderStatus,
  SupplierQuoteStatus,
  InventoryLotStatus,
  RevenueType,
  Prisma,
} from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { DEFAULT_HR_PERMISSIONS as HR_DEFAULT_PERMISSIONS } from '../modules/hr-terminal-users/dto/create-hr-terminal-user.dto';
import { SUB_SYSTEM_ADDON_META } from '../modules/sub-systems/sub-systems.catalog';
import { v4 as uuidv4 } from 'uuid';
import {
  buildBangkokDateTime,
  DEFAULT_CHECK_IN_TIME,
  DEFAULT_CHECK_OUT_TIME,
} from '../common/availability/availability.util';
import {
  sanitizeSeo,
  sanitizeSiteContent,
  sanitizeTheme,
} from '../modules/website/website-content';
import {
  MOUNTAIN_VIEW_PROPERTY,
  MOUNTAIN_VIEW_REVIEWS,
  MOUNTAIN_VIEW_SEO,
  MOUNTAIN_VIEW_THEME,
  ROOM_TYPE_SEED,
  buildMountainViewContent,
} from './website-demo.seed-data';

@Injectable()
export class SeederService {
  private readonly logger = new Logger(SeederService.name);

  constructor(
    private plansService: PlansService,
    private featuresService: FeaturesService,
    private planFeaturesService: PlanFeaturesService,
    private adminsService: AdminsService,
    private tenantsService: TenantsService,
    private subscriptionsService: SubscriptionsService,
    private invoicesService: InvoicesService,
    private paymentsService: PaymentsService,
    private subscriptionFeaturesService: SubscriptionFeaturesService,
    private addonService: AddonService,
    private prisma: PrismaService,
    private readyMadeGoods: ReadyMadeGoodsSeeder,
    private retailPromotions: RetailPromotionsSeeder,
    private seedLots: SeedLotsSeeder,
    private warehouseGroups: WarehouseGroupsSeeder,
    private campPremium: CampPremiumSeeder,
    private campSuppliers: CampSuppliersSeeder,
    private hotel3dDemo: Hotel3dDemoSeeder,
    private moduleRef: ModuleRef,
  ) {}

  /**
   * ผังบัญชีมาตรฐานให้ทุก tenant + ลงสมุดรายวันย้อนหลังจากการจองที่เช็คเอาต์แล้ว/การชำระของลาน
   * ไม่งั้นหลัง db:refresh หน้าระบบบัญชีจะเป็น 0 ทุกช่องทั้งที่มีรายได้เดโมอยู่เต็ม
   * ใช้ service จริง (ไม่เขียน JE เอง) เพื่อให้เลขที่เอกสาร/ledger_balances ถูกต้องเหมือนใช้งานจริง
   */
  private async seedAccounting(): Promise<void> {
    this.logger.log('📒 Seeding chart of accounts + backfilling journal entries...');
    const bookings = this.moduleRef.get(BookingsService, { strict: false });
    const camp = this.moduleRef.get(CampAccountingService, { strict: false });
    const tenants = await this.prisma.tenants.findMany({ select: { id: true, name: true } });

    for (const tenant of tenants) {
      const accounts = await ensureDefaultChartOfAccounts(this.prisma, tenant.id);
      const hotel = await bookings.backfillJournalEntries(tenant.id);
      const campResult = await camp.backfillJournals(tenant.id);
      if (accounts || hotel.created || campResult.created) {
        this.logger.log(
          `  ${tenant.name}: ผังบัญชี ${accounts} บัญชี, JE การจอง ${hotel.created}, JE ลาน ${campResult.created}`,
        );
      }
    }
  }

  /**
   * รัน seeder ทั้งหมด
   */
  async seed(): Promise<void> {
    this.logger.log('🌱 Starting database seeding...');

    try {
      await this.seedPlans();
      await this.seedFeatures();
      await this.seedAddOns();
      await this.seedAddonUsageQuotas();
      await this.seedModuleFeatures();
      await this.seedPlanFeatures();
      await this.seedPlanAddons();
      await this.seedAdmins();
      await this.seedUsers();
      await this.seedAdminPanelTestData();
      await this.seedDemoGuests();
      await this.seedDemoBookings();
      // ต้องมาก่อน seedDemoReviews — รีวิวสุ่มจะข้าม tenant ที่มีรีวิวอยู่แล้ว ทำให้คะแนนเว็บเดโมนิ่ง
      await this.seedMountainViewWebsite();
      await this.seedDemoReviews();
      await this.seedHrMasterData();
      await this.seedEmployeesForAllTenants();
      await this.seedKpiTemplates();
      await this.seedHotelStaff();
      // ห้อง/การจอง/งานแม่บ้าน-ซ่อม "วันนี้" + ฉาก 3D ของ Mountain View — รีเฟรชรายวันด้วย npm run seed:hotel-3d
      await this.hotel3dDemo.seed();
      await this.seedOperationalStaff();
      await this.seedPremiumHrData();
      await this.seedHrPerformanceData();
      await this.seedRestaurantData();
      await this.seedInventoryData();
      // ต้องอยู่หลังคลัง — เมนูของสำเร็จรูปผูกกับสินค้าในคลัง จึงต้องมีสินค้าก่อน
      await this.readyMadeGoods.seed();
      // ลาน/โซน/จุดกาง/อุปกรณ์เช่า/การจอง/เว็บจองลาน ของ premium.camp — หลังคลัง/HR เพื่อให้ tenant มีครบ
      await this.campPremium.seed();
      // ซัพพลายเออร์ของลาน — ขอใบเสนอราคาต้องมีอย่างน้อย 1 ราย
      await this.campSuppliers.seed();
      // คลังของแถม + โปรตัวอย่าง — ต้องมีคลังร้านขายของ (WH-RETAIL) ก่อน
      await this.retailPromotions.seed();
      // กลุ่มคลัง — ต้องอยู่หลังคลังทุกตัวถูกสร้าง (คลังร้าน/มินิบาร์มาจาก readyMadeGoods)
      await this.warehouseGroups.seed();
      await this.seedRestaurantRecipes();
      await this.seedProcurementUsersAndFlows();
      await this.seedPurchaseRequisitionData();
      await this.seedCostAccountingData();
      await this.seedDepartmentCostCenterMapping();
      await this.seedOpCostCategories();
      await this.seedRecruitmentPipeline();
      // ท้ายสุด — ต้องมีการจองที่เช็คเอาต์แล้ว/การจองลานครบก่อนถึงลงบัญชีย้อนหลังได้
      await this.seedAccounting();
      // ท้ายสุดจริง ๆ — หลังทุกตัวที่เขียนยอดคลัง: ให้ของที่ซีดไว้มี lot ครบ (ยอด lot = ยอดคลัง)
      await this.seedLots.seed();

      this.logger.log('✅ Database seeding completed successfully!');
    } catch (error) {
      this.logger.error('❌ Error seeding database:', error);
      throw error;
    }
  }

  /**
   * 1️⃣ Seed Plans (Starter, Professional, Enterprise)
   * ราคาและข้อมูลตาม UI Sales Page
   */
  private async seedPlans(): Promise<void> {
    this.logger.log('📦 Seeding Plans for Sales Page...');

    const plans = [
      {
        code: 'FREE',
        name: 'ทดลองฟรี',
        system: 'HOTEL',
        priceMonthly: 0,
        yearlyDiscountPercent: 0,
        maxRooms: 5,
        maxUsers: 2,
        maxProperties: 2,
        isActive: true,
        description: 'ลองใช้ทุกฟีเจอร์ได้เต็มที่ 15 วัน ไม่ต้องผูกบัตรเครดิต',
        subtitle: 'เริ่มต้นใน 2 นาที ไม่มีค่าใช้จ่าย',
        targetAudience: 'สำหรับทุกโรงแรมที่อยากลองก่อนตัดสินใจ',
        pricePerRoom: null,
        displayOrder: 0,
        isPopular: false,
        badge: 'ฟรี 15 วัน',
        highlightColor: null,
        features: JSON.stringify([
          'ฟีเจอร์ครบทุกระบบ ไม่มีกั๊ก',
          'จัดการจอง + เช็คอิน/เอาท์',
          'ระบบ Housekeeping อัตโนมัติ',
          'รายงานรายได้แบบเรียลไทม์',
          'ไม่ต้องผูกบัตรเครดิต',
          'ยกเลิกได้ตลอดเวลา',
        ]),
        buttonText: 'เริ่มทดลองฟรี — ไม่มีค่าใช้จ่าย',
      },
      {
        code: 'S',
        name: 'Starter',
        system: 'HOTEL',
        priceMonthly: 590,
        yearlyDiscountPercent: 15,
        maxRooms: 20,
        maxUsers: 3,
        maxProperties: 1,
        isActive: true,
        description: 'ลดงานซ้ำซ้อน จัดการจองและห้องพักได้จากที่เดียว',
        subtitle: 'เปลี่ยนจากสมุดจดมาเป็นระบบมืออาชีพ',
        targetAudience: 'โรงแรมขนาดเล็ก · เกสต์เฮาส์ · โฮสเทล 1-20 ห้อง',
        pricePerRoom: '~฿30/ห้อง/เดือน',
        displayOrder: 1,
        isPopular: false,
        badge: null,
        highlightColor: null,
        features: JSON.stringify([
          'Front Desk + จองออนไลน์',
          'เช็คอิน / เช็คเอาท์ดิจิทัล',
          'แจ้งเตือนผ่าน LINE Notify',
          'รับชำระด้วย PromptPay QR',
          'รายงานรายได้รายวัน',
          'Email Support ตอบภายใน 24 ชม.',
        ]),
        buttonText: 'เริ่มใช้งาน Starter',
      },
      {
        code: 'M',
        name: 'Professional',
        system: 'HOTEL',
        priceMonthly: 1290,
        yearlyDiscountPercent: 15,
        maxRooms: 80,
        maxUsers: 5,
        maxProperties: 3,
        isActive: true,
        description: 'ระบบจัดการครบวงจร เพิ่มรายได้ ลดต้นทุน วิเคราะห์ข้อมูลเชิงลึก',
        subtitle: 'ฟีเจอร์ครบ คุ้มที่สุด สำหรับโรงแรมที่พร้อมเติบโต',
        targetAudience: 'โรงแรม · รีสอร์ท · บูทีค 21-80 ห้อง',
        pricePerRoom: '~฿16/ห้อง/เดือน',
        displayOrder: 2,
        isPopular: true,
        badge: 'ขายดีที่สุด',
        highlightColor: '#8B5CF6',
        features: JSON.stringify([
          'ทุกฟีเจอร์ของ Starter +',
          'Housekeeping + Maintenance',
          'ระบบร้านอาหาร (F&B) + POS + Kitchen',
          'CRM & Guest 360 + Loyalty สะสมแต้ม',
          'Priority Support ตอบภายใน 4 ชม.',
        ]),
        buttonText: 'เริ่มใช้งาน Professional',
      },
      {
        code: 'L',
        name: 'Business',
        system: 'HOTEL',
        priceMonthly: 2490,
        yearlyDiscountPercent: 15,
        maxRooms: 200,
        maxUsers: 50,
        maxProperties: 5,
        isActive: true,
        description: 'สำหรับโรงแรมกลาง-ใหญ่และกลุ่มธุรกิจ บริหารหลาย property จากที่เดียว',
        subtitle: 'ควบคุมทุกสาขาจาก Dashboard เดียว',
        targetAudience: 'โรงแรมกลาง-ใหญ่ · เชน · กลุ่มธุรกิจ 81-200+ ห้อง',
        pricePerRoom: '~฿12/ห้อง/เดือน',
        displayOrder: 3,
        isPopular: false,
        badge: 'ประหยัดสุด/ห้อง',
        highlightColor: null,
        features: JSON.stringify([
          'ทุกฟีเจอร์ของ Professional +',
          'Inventory + จัดซื้อ + คลังสินค้า',
          'ระบบ HR ครบวงจร',
          'ระบบบัญชี + Cost Accounting (USALI)',
          'Multi-property Dashboard รวมศูนย์',
          'Audit Log + API + Security ระดับองค์กร',
          '24/7 Priority Support โทร + แชท',
        ]),
        buttonText: 'เริ่มใช้งาน Business',
      },
      // ─── ระบบลานกางเต็นท์ (CAMP) ──────────────────────────────
      {
        code: 'CAMP_FREE',
        name: 'ทดลองฟรี (ลานกางเต็นท์)',
        system: 'CAMP',
        priceMonthly: 0,
        yearlyDiscountPercent: 0,
        maxRooms: 10,
        maxUsers: 2,
        maxProperties: 1,
        isActive: true,
        description: 'ลองใช้ระบบจัดการลานกางเต็นท์ได้เต็มที่ 15 วัน ไม่ต้องผูกบัตรเครดิต',
        subtitle: 'เริ่มต้นใน 2 นาที ไม่มีค่าใช้จ่าย',
        targetAudience: 'สำหรับลานกางเต็นท์ที่อยากลองก่อนตัดสินใจ',
        pricePerRoom: null,
        displayOrder: 0,
        isPopular: false,
        badge: 'ฟรี 15 วัน',
        highlightColor: null,
        features: JSON.stringify([
          'จัดการลาน / โซน / จุดกางเต็นท์',
          'จอง + แผนผังลาน 2D',
          'อุปกรณ์ให้เช่า (เต็นท์/ถุงนอน/เก้าอี้)',
          'Retail POS หน้าลาน',
          'รับชำระด้วย PromptPay QR',
          'ลองสร้างเว็บไซต์จองลาน (ออกแบบ + ดูตัวอย่าง)',
          'ยกเลิกได้ตลอดเวลา',
        ]),
        buttonText: 'เริ่มทดลองฟรี — ไม่มีค่าใช้จ่าย',
      },
      {
        code: 'CAMP',
        name: 'Camp',
        system: 'CAMP',
        priceMonthly: 199,
        yearlyDiscountPercent: 15,
        maxRooms: 100,
        maxUsers: 5,
        maxProperties: 1,
        isActive: true,
        description: 'ระบบจัดการลานกางเต็นท์ครบวงจร ราคาเดียวจบ',
        subtitle: 'คุ้มที่สุดสำหรับลานกางเต็นท์',
        targetAudience: 'ลานกางเต็นท์ · แคมป์ไซต์ · กลามปิ้ง',
        pricePerRoom: null,
        displayOrder: 1,
        isPopular: true,
        badge: 'ราคาเดียวจบ',
        highlightColor: '#10B981',
        features: JSON.stringify([
          'จัดการลาน / โซน / จุดกางเต็นท์',
          'จอง + แผนผังลาน 2D',
          'อุปกรณ์ให้เช่า (เต็นท์/ถุงนอน/เก้าอี้)',
          'Retail POS หน้าลาน',
          'รับชำระด้วย PromptPay QR',
          'รายงานรายได้รายวัน',
          'ร้านอาหาร & F&B ในลาน',
          'เว็บไซต์จองลานซื้อเพิ่มได้ (฿590/เดือน)',
        ]),
        buttonText: 'เริ่มใช้งาน Camp',
      },
      {
        code: 'CAMP_PLUS',
        name: 'Camp Plus',
        system: 'CAMP',
        // ฿999 → ฿1,290 เมื่อรวมเว็บไซต์จองลาน (add-on ฿590): มูลค่ารวม ฿7,240 ยังลด ~82%
        // และยังห่างจาก Camp + เว็บ (฿199 + ฿590 = ฿789) พอให้คุ้มที่จะอัปเกรด
        priceMonthly: 1290,
        yearlyDiscountPercent: 15,
        maxRooms: 300,
        maxUsers: 20,
        maxProperties: 3,
        isActive: true,
        description: 'ลานกางเต็นท์ที่ต้องการระบบหลังบ้านครบ + เว็บไซต์ให้ลูกค้าจองลานเอง',
        subtitle: 'ครบทุกโมดูลสำหรับลานขนาดใหญ่',
        targetAudience: 'ลานกางเต็นท์หลายสาขา · รีสอร์ทแคมป์ · กลามปิ้งขนาดใหญ่',
        pricePerRoom: null,
        displayOrder: 2,
        isPopular: false,
        badge: 'ครบทุกโมดูล',
        highlightColor: '#0EA5E9',
        features: JSON.stringify([
          'ทุกอย่างในแพ็ก Camp',
          'เว็บไซต์จองลานออนไลน์ + รับโอน PromptPay',
          'ระบบบัญชี (Accounting)',
          'ระบบพนักงาน / HR',
          'จัดการสต๊อก (Inventory)',
          'งานซ่อมบำรุง (Maintenance)',
          'CRM & Guest 360',
          'รองรับหลายลาน (สูงสุด 3 แห่ง)',
        ]),
        buttonText: 'อัปเกรดเป็น Camp Plus',
      },
      // ─── ระบบหอพัก / อพาร์ตเมนต์ (RENTAL) ─────────────────────────
      // maxRooms = จำนวนห้องเช่า, maxProperties = จำนวนอาคาร
      {
        code: 'RENT_FREE',
        name: 'ทดลองฟรี (หอพัก)',
        system: 'RENTAL',
        priceMonthly: 0,
        yearlyDiscountPercent: 0,
        maxRooms: 30,
        maxUsers: 2,
        maxProperties: 1,
        isActive: true,
        description: 'ลองออกบิลค่าเช่าจริงได้เต็มที่ 15 วัน ไม่ต้องผูกบัตรเครดิต',
        subtitle: 'เริ่มต้นใน 2 นาที ไม่มีค่าใช้จ่าย',
        targetAudience: 'สำหรับหอพักที่อยากลองก่อนตัดสินใจ',
        pricePerRoom: null,
        displayOrder: 0,
        isPopular: false,
        badge: 'ฟรี 15 วัน',
        highlightColor: null,
        features: JSON.stringify([
          'นำเข้าห้อง/ผู้เช่าจาก Excel',
          'ออกบิล + QR PromptPay',
          'ยกเลิกได้ตลอดเวลา',
        ]),
        buttonText: 'เริ่มทดลองฟรี — ไม่มีค่าใช้จ่าย',
      },
      {
        code: 'RENT_S',
        name: 'Rent Starter',
        system: 'RENTAL',
        priceMonthly: 390,
        yearlyDiscountPercent: 15,
        maxRooms: 30,
        maxUsers: 2,
        maxProperties: 1,
        isActive: true,
        description: 'เลิกใช้ Excel ปิดรอบบิลค่าเช่าทั้งตึกได้ในบ่ายเดียว',
        subtitle: 'ครบทุกอย่างที่หอพักเล็กต้องใช้',
        targetAudience: 'หอพัก · ห้องเช่า 1-30 ห้อง',
        pricePerRoom: '~฿13/ห้อง/เดือน',
        displayOrder: 1,
        isPopular: false,
        badge: null,
        highlightColor: null,
        features: JSON.stringify([
          'ผังห้อง & สัญญาเช่า',
          'จดมิเตอร์น้ำ/ไฟผ่านมือถือ',
          'ออกบิลทั้งตึกในคลิกเดียว',
          'ส่งบิล LINE + QR PromptPay',
          'รายงานรายรับ & ค้างชำระ',
        ]),
        buttonText: 'เริ่มใช้งาน Rent Starter',
      },
      {
        code: 'RENT_M',
        name: 'Rent Pro',
        system: 'RENTAL',
        priceMonthly: 890,
        yearlyDiscountPercent: 15,
        maxRooms: 100,
        maxUsers: 5,
        maxProperties: 2,
        isActive: true,
        description: 'ระบบหอพักครบวงจร ผู้เช่าจ่ายเอง แจ้งซ่อมเอง ผ่าน LINE',
        subtitle: 'คุ้มที่สุดสำหรับอพาร์ตเมนต์ที่กำลังโต',
        targetAudience: 'อพาร์ตเมนต์ · แมนชั่น 31-100 ห้อง',
        pricePerRoom: '~฿9/ห้อง/เดือน',
        displayOrder: 2,
        isPopular: true,
        badge: 'แนะนำ',
        highlightColor: '#C2410C',
        features: JSON.stringify([
          'ทุกอย่างใน Rent Starter +',
          'พอร์ทัลผู้เช่าใน LINE',
          'ย้ายเข้า/ออก & คืนเงินประกัน',
          'แจ้งซ่อม + รับพัสดุ',
          'ห้องรายวัน + รายเดือนในตึกเดียว',
        ]),
        buttonText: 'เริ่มใช้งาน Rent Pro',
      },
      {
        code: 'RENT_L',
        name: 'Rent Business',
        system: 'RENTAL',
        priceMonthly: 1690,
        yearlyDiscountPercent: 15,
        maxRooms: 300,
        maxUsers: 20,
        maxProperties: 10,
        isActive: true,
        description: 'สำหรับเจ้าของหลายอาคาร ดูทุกตึกจาก Dashboard เดียว',
        subtitle: 'ควบคุมทุกอาคารจากที่เดียว',
        targetAudience: 'เจ้าของหลายตึก · 101-300+ ห้อง',
        pricePerRoom: '~฿6/ห้อง/เดือน',
        displayOrder: 3,
        isPopular: false,
        badge: 'หลายอาคาร',
        highlightColor: null,
        features: JSON.stringify([
          'ทุกอย่างใน Rent Pro +',
          'Dashboard รวมหลายอาคาร',
          'บัญชี & ภาษี',
          'ตรวจสลิปอัตโนมัติ',
          'Priority Support',
        ]),
        buttonText: 'เริ่มใช้งาน Rent Business',
      },
    ];

    for (const planData of plans) {
      const existing = await this.plansService.findByCode(planData.code);
      if (!existing) {
        await this.plansService.create(planData);
        this.logger.log(
          `  ✓ Created plan: ${planData.code} - ${planData.name} (฿${planData.priceMonthly}/mo)`,
        );
      } else {
        // Update existing plan with Sales Page data
        await this.plansService.update(existing.id, planData);
        this.logger.log(`  ⊙ Updated plan: ${planData.code} - ${planData.name}`);
      }
    }
  }

  /**
   * 2️⃣ Seed Features (Master catalog)
   *
   * Each feature now carries a `category` and `icon` so the admin UI can group
   * the catalog instead of showing a flat list of N/A cells. Categories follow
   * the StaySync taxonomy: CORE / PMS / RESTAURANT / HR / HOUSEKEEPING /
   * MAINTENANCE / REPORTING / INTEGRATION / ADVANCED.
   *
   * The seeder upserts by code so re-running keeps the catalog in sync with
   * the latest definitions (renaming a feature, retagging a category, etc.).
   */
  private async seedFeatures(): Promise<void> {
    this.logger.log('⚙️ Seeding Features (master catalog — toggle/limit only)...');

    /**
     * Features = ความสามารถพื้นฐานของระบบ (system capabilities).
     * เก็บเฉพาะ type = TOGGLE (เปิด/ปิด) และ LIMIT (เพิ่ม cap) เท่านั้น
     * type = MODULE ย้ายไปเก็บใน `add_ons` table (ดู seedAddOns) เพื่อไม่ให้
     * ข้อมูลซ้ำกับ Add-on catalog
     *
     * Code style: lower_snake_case
     * Categories: CORE, PMS, REPORTING, ADVANCED (4 หมวด — ไม่ทับ Add-ons)
     */
    const features = [
      // ─── CORE ─────────────────────────────────────────────
      {
        code: 'basic_report',
        name: 'Basic Report',
        description: 'รายงานพื้นฐานสำหรับการดำเนินงานประจำวัน',
        type: FeatureType.TOGGLE,
        category: 'CORE',
        icon: 'FileText',
        displayOrder: 10,
        priceMonthly: 0,
        isActive: true,
      },
      {
        code: 'extra_user',
        name: 'Extra User',
        description: 'เพิ่มจำนวน user ที่ใช้งานได้เกิน cap ของแผน',
        type: FeatureType.LIMIT,
        category: 'CORE',
        icon: 'Users',
        displayOrder: 20,
        priceMonthly: 200,
        isActive: true,
      },
      {
        code: 'audit_log',
        name: 'Audit Log',
        description: 'บันทึกประวัติการแก้ไขข้อมูลเพื่อ compliance และ traceability',
        type: FeatureType.TOGGLE,
        category: 'CORE',
        icon: 'FileText',
        displayOrder: 30,
        priceMonthly: 290,
        isActive: true,
      },

      // ─── PMS ──────────────────────────────────────────────
      {
        code: 'tax_invoice',
        name: 'Tax Invoice',
        description: 'ระบบออกใบกำกับภาษีอัตโนมัติ พร้อม e-Tax',
        type: FeatureType.TOGGLE,
        category: 'PMS',
        icon: 'Receipt',
        displayOrder: 10,
        priceMonthly: 500,
        isActive: true,
      },
      {
        code: 'multi_property',
        name: 'Multi-Property Management',
        description: 'จัดการโรงแรมหลายสาขาภายใต้บัญชีเดียว สลับ property ได้รวดเร็ว',
        type: FeatureType.LIMIT,
        category: 'PMS',
        icon: 'Layers',
        displayOrder: 20,
        priceMonthly: 0,
        isActive: true,
      },

      // ─── REPORTING ────────────────────────────────────────
      {
        code: 'advanced_report',
        name: 'Advanced Report',
        description: 'รายงานขั้นสูงและ analytics สำหรับผู้บริหาร',
        type: FeatureType.TOGGLE,
        category: 'REPORTING',
        icon: 'BarChart3',
        displayOrder: 10,
        priceMonthly: 500,
        isActive: true,
      },
      {
        code: 'daily_manager_report',
        name: 'Daily Manager Report',
        description: 'รายงานสรุปประจำวันส่งอัตโนมัติทุกเช้าให้ GM พร้อม KPI ครบ',
        type: FeatureType.TOGGLE,
        category: 'REPORTING',
        icon: 'BarChart3',
        displayOrder: 20,
        priceMonthly: 290,
        isActive: true,
      },

      // ─── ADVANCED ─────────────────────────────────────────
      {
        code: 'api_access',
        name: 'API Access',
        description: 'เข้าถึง API สำหรับ integration กับระบบอื่น (REST + Webhooks)',
        type: FeatureType.TOGGLE,
        category: 'ADVANCED',
        icon: 'Plug',
        displayOrder: 10,
        priceMonthly: 1500,
        isActive: true,
      },
      {
        code: 'webhook_events',
        name: 'Webhook Events',
        description: 'ส่ง webhook events ออกไประบบภายนอกเมื่อมี booking/payment events',
        type: FeatureType.TOGGLE,
        category: 'ADVANCED',
        icon: 'Network',
        displayOrder: 20,
        priceMonthly: 990,
        isActive: true,
      },

      // ─── COMMUNICATION ────────────────────────────────────
      {
        code: 'messaging_inbox',
        name: 'แชทรวม FB/LINE (Omnichannel Inbox)',
        description:
          'กล่องข้อความรวมจาก Facebook Messenger และ LINE ในที่เดียว — ตอบแชทลูกค้าได้ครบทุกช่องทาง ขายแยก ไม่รวมในแพ็กใด',
        type: FeatureType.TOGGLE,
        category: 'COMMUNICATION',
        icon: 'MessageCircle',
        displayOrder: 10,
        priceMonthly: 390,
        isActive: true,
      },

      // ─── STANDALONE MODULE GRANT ──────────────────────────
      // ข้อยกเว้นของกติกา "toggle/limit only": add-on ที่ขายแยก (ไม่ bundle ในแพลนไหน)
      // ให้สิทธิ์ได้ทางเดียวคือ subscription_features → features(type=module, code = add_ons.code)
      // (ดู AddonService.getActiveAddons ขั้นที่ 3) ไม่มีแถวนี้ = ซื้อแล้วก็ไม่ได้สิทธิ์
      // module_code ปล่อย null → ไม่โผล่ซ้ำใน /addons/public (catalog ดึงจาก add_ons)
      {
        code: 'WEBSITE_BUILDER',
        name: 'เว็บไซต์โรงแรม (Website Builder)',
        description: 'สิทธิ์ใช้ add-on WEBSITE_BUILDER เมื่อซื้อแยกผ่าน subscription',
        type: FeatureType.MODULE,
        category: 'MARKETING',
        icon: 'Globe',
        displayOrder: 10,
        priceMonthly: 590,
        isActive: true,
      },
      {
        code: 'CAMP_3D_MAP',
        name: 'แผนที่ลาน 3D (Campground 3D Map)',
        description: 'สิทธิ์ใช้ add-on CAMP_3D_MAP เมื่อซื้อแยกผ่าน subscription',
        type: FeatureType.MODULE,
        category: 'CAMP',
        icon: 'Box',
        displayOrder: 20,
        priceMonthly: 790,
        isActive: true,
      },
    ];

    for (const featureData of features) {
      await this.featuresService.upsertByCode(featureData);
      this.logger.log(
        `  ✓ Upserted feature: ${featureData.code} [${featureData.category}/${featureData.type}] (฿${featureData.priceMonthly}/mo)`,
      );
    }

    this.logger.log(
      `  ✅ Seeded ${features.length} features (toggle/limit + standalone module grants)`,
    );
  }

  /**
   * 2️⃣A′ Seed Module Sub-Features (feature ย่อยที่อยู่ "ใต้" module แม่)
   *
   * ตาม pricing restructure: **ซื้อ module = ได้ครบทุก feature ในนั้น**
   * feature กลุ่มนี้จึง priceMonthly = 0 (แถมมากับ module) และผูก `moduleCode`
   * ชี้ไปที่ `add_ons.code` ของ module แม่ เพื่อให้ `/addons/public`
   * (listPublicCatalog) group เป็น tree `module ▸ feature` ได้จริง
   *
   * ต่างจาก seedFeatures() ที่เก็บ feature ทั่วไป "ขายแยก" (moduleCode = null)
   * — ที่นี่เก็บเฉพาะ capability ภายในแต่ละ module (ดู Bundle Matrix ในแผน)
   */
  private async seedModuleFeatures(): Promise<void> {
    this.logger.log('🌳 Seeding Module Sub-Features (feature ย่อยใต้ module แม่)...');

    // spec แบบกระชับ: [moduleCode, category, icon, [ {code,name,description} ... ]]
    // ทุกตัว type = TOGGLE, priceMonthly = 0 (รวมอยู่ในราคา module แม่)
    const moduleFeatureGroups: Array<{
      moduleCode: string;
      category: string;
      icon: string;
      features: Array<{ code: string; name: string; description: string }>;
    }> = [
      {
        moduleCode: 'RESTAURANT_MODULE',
        category: 'RESTAURANT',
        icon: 'UtensilsCrossed',
        features: [
          { code: 'restaurant_pos', name: 'Restaurant POS', description: 'ระบบขายหน้าร้านอาหาร (POS) สั่งอาหาร เปิดโต๊ะ เก็บเงิน เชื่อม Folio แขก' },
          { code: 'kitchen_display', name: 'Kitchen Display (KDS)', description: 'จอครัวแสดงออร์เดอร์ real-time จัดคิวทำอาหารตามลำดับ' },
          { code: 'table_management', name: 'จัดการโต๊ะ', description: 'ผังโต๊ะ สถานะโต๊ะ ว่าง/ไม่ว่าง ย้าย/รวมโต๊ะ' },
          { code: 'table_reservation', name: 'จองโต๊ะ', description: 'รับจองโต๊ะล่วงหน้า จัดการรอบ และแจ้งเตือน' },
          { code: 'menu_management', name: 'จัดการเมนู', description: 'สร้าง/แก้ไขเมนู หมวดหมู่ ราคา ตัวเลือกเสริม (modifier)' },
        ],
      },
      {
        moduleCode: 'INVENTORY_MODULE',
        category: 'INVENTORY',
        icon: 'Package',
        features: [
          { code: 'purchasing_pr_po', name: 'จัดซื้อ (PR/RFQ/PO)', description: 'ใบขอซื้อ (PR) ขอราคา (RFQ) และใบสั่งซื้อ (PO) ครบวงจร' },
          { code: 'warehouse_stock', name: 'คลังสินค้า (Warehouse)', description: 'จัดการสต็อก รับ/จ่าย นับสต็อก โอนย้าย และแจ้งเตือนสต็อกต่ำ' },
          { code: 'retail_pos', name: 'Retail POS', description: 'ระบบขายหน้าร้านค้าปลีก (มินิมาร์ท/ของที่ระลึก) ตัดสต็อกอัตโนมัติ' },
        ],
      },
      {
        moduleCode: 'HR_MODULE',
        category: 'HR',
        icon: 'Briefcase',
        features: [
          { code: 'hr_payroll', name: 'พนักงาน/เงินเดือน', description: 'จัดการข้อมูลพนักงานและคำนวณเงินเดือน หัก/เพิ่ม รายการต่าง ๆ' },
          { code: 'leave_management', name: 'การลา', description: 'ระบบขอลา อนุมัติลา และยอดวันลาคงเหลือ' },
          { code: 'hr_kpi', name: 'KPI', description: 'ประเมินผลงานพนักงานด้วย KPI template' },
          { code: 'gov_documents', name: 'เอกสารราชการ', description: 'จัดทำเอกสารราชการ (ภ.ง.ด. ประกันสังคม ฯลฯ)' },
          // งานแม่บ้าน/แจ้งซ่อมเป็นการจัดการ "คน" ของแผนกปฏิบัติการ จึงอยู่ในระบบ HR
          // (เดิมแยกขายเป็น HOUSEKEEPING_MODULE / MAINTENANCE_MODULE ซึ่งถอดออกจาก catalog แล้ว)
          { code: 'hk_task_assignment', name: 'มอบหมายงานแม่บ้าน', description: 'สร้างและมอบหมายงานทำความสะอาดห้องให้ทีมแม่บ้าน' },
          { code: 'room_inspection', name: 'ตรวจห้อง', description: 'เช็กลิสต์ตรวจห้องหลังทำความสะอาด อนุมัติห้องพร้อมขาย' },
          { code: 'room_status_realtime', name: 'สถานะห้อง real-time', description: 'ติดตามสถานะห้อง (ว่าง/กำลังทำ/พร้อมขาย/ซ่อม) แบบ real-time' },
          { code: 'maintenance_ticket', name: 'ใบแจ้งซ่อม', description: 'แจ้งซ่อม/งานบำรุงรักษา ติดตามสถานะ มอบหมายช่าง' },
          { code: 'preventive_schedule', name: 'Preventive Schedule', description: 'ตารางบำรุงรักษาเชิงป้องกันตามรอบเวลา แจ้งเตือนล่วงหน้า' },
          { code: 'asset_register', name: 'Asset Register', description: 'ทะเบียนสินทรัพย์/อุปกรณ์ พร้อม QR code และประวัติการซ่อม' },
        ],
      },
      {
        moduleCode: 'CRM_MODULE',
        category: 'CRM',
        icon: 'Users',
        features: [
          { code: 'guest_360', name: 'Guest 360', description: 'มุมมองลูกค้า 360 องศา ประวัติเข้าพัก การใช้จ่าย และ preference' },
          { code: 'crm_campaign', name: 'Campaign', description: 'สร้างและส่งแคมเปญการตลาดถึงลูกค้าตาม segment' },
          { code: 'sales_pipeline', name: 'Sales Pipeline', description: 'จัดการดีลการขาย (MICE/กรุ๊ป) ตาม stage แบบ pipeline' },
          { code: 'service_desk', name: 'Service Desk', description: 'รับเรื่องร้องเรียน/คำขอบริการจากแขก ติดตามจนปิดงาน' },
          { code: 'loyalty_rewards', name: 'Loyalty & Rewards', description: 'โปรแกรมสะสมแต้ม ระดับสมาชิก และแลกรางวัล' },
          { code: 'nps_csat', name: 'NPS / CSAT', description: 'สำรวจความพึงพอใจแขก (NPS/CSAT) และวิเคราะห์คะแนน' },
        ],
      },
      {
        moduleCode: 'ACCOUNTING_MODULE',
        category: 'ACCOUNTING',
        icon: 'BookOpen',
        features: [
          { code: 'chart_of_accounts', name: 'ผังบัญชี', description: 'จัดการผังบัญชี (Chart of Accounts) ตามมาตรฐาน' },
          { code: 'general_journal', name: 'สมุดรายวัน', description: 'บันทึกรายการบัญชีในสมุดรายวันทั่วไป (GL/Journal)' },
          { code: 'ar_ap', name: 'AR / AP', description: 'ลูกหนี้ (AR) และเจ้าหนี้ (AP) ติดตามยอดค้างและกำหนดชำระ' },
          { code: 'financial_statements', name: 'งบการเงิน', description: 'ออกงบการเงิน งบดุล งบกำไรขาดทุน และกระแสเงินสด' },
          { code: 'night_audit', name: 'Night Audit', description: 'ปิดยอดประจำวัน ตรวจสอบรายได้และกระทบยอดอัตโนมัติ' },
          { code: 'cost_accounting_usali', name: 'Cost Accounting (USALI)', description: 'บัญชีต้นทุนรายแผนกตามมาตรฐาน USALI พร้อม P&L รายแผนก' },
        ],
      },
      {
        moduleCode: 'CAMP_MODULE',
        category: 'CAMP',
        icon: 'Tent',
        features: [
          { code: 'camp_zone_management', name: 'จัดการลาน/โซน', description: 'จัดการลานกางเต็นท์ โซน และจุดกางเต็นท์' },
          { code: 'camp_booking_map2d', name: 'จอง + แผนผัง 2D', description: 'รับจองจุดกางเต็นท์ผ่านผังแผนที่ 2D แบบเห็นภาพ' },
          { code: 'camp_equipment_rental', name: 'อุปกรณ์ให้เช่า', description: 'จัดการอุปกรณ์แคมป์ปิ้งให้เช่า ติดตามสต็อกและการคืน' },
          { code: 'camp_retail_pos', name: 'Retail POS หน้าลาน', description: 'ระบบขายหน้าลาน (ของกิน/ของใช้/ของที่ระลึก)' },
          { code: 'camp_promptpay', name: 'PromptPay', description: 'รับชำระเงินผ่าน PromptPay QR หน้าลาน' },
        ],
      },
    ];

    let count = 0;
    for (const group of moduleFeatureGroups) {
      let displayOrder = 10;
      for (const feature of group.features) {
        await this.featuresService.upsertByCode({
          code: feature.code,
          name: feature.name,
          description: feature.description,
          type: FeatureType.TOGGLE,
          category: group.category,
          icon: group.icon,
          displayOrder,
          priceMonthly: 0,
          isActive: true,
          moduleCode: group.moduleCode,
        });
        displayOrder += 10;
        count += 1;
      }
      this.logger.log(
        `  ✓ ${group.moduleCode} ← ${group.features.length} sub-features`,
      );
    }

    this.logger.log(
      `  ✅ Seeded ${count} module sub-features across ${moduleFeatureGroups.length} modules (moduleCode set)`,
    );
  }

  /**
   * 2️⃣B Seed Add-ons (Master catalog for the SaaS billing/upsell flows)
   *
   * Add-ons are billable items attached to a tenant's subscription. They live
   * in their own `add_ons` table (separate from `features`) so the billing
   * system can price/quote them independently.
   *
   * Catalog sources:
   *   • 8 paid module add-ons (HR/POS/RESTAURANT/HOUSEKEEPING/CHANNEL_MANAGER/
   *     LOYALTY/INVENTORY/COST_ACCOUNTING) — these mirror the feature codes
   *     used by the AddonGate UI.
   *   • 5 platform add-ons (OTA Booking, Automation, API Access, Extra
   *     Analytics, Custom Branding) — these match what tenants see in the
   *     subscription detail modal (see Mountain View Resort example).
   */
  private async seedAddOns(): Promise<void> {
    this.logger.log('🔌 Seeding Add-ons (master catalog — sellable modules only)...');

    /**
     * Add-ons = โมดูลที่ขายเป็นแพ็กเกจ (sellable modules).
     * แต่ละ add-on เป็น "module ใหญ่" ที่ลูกค้าซื้อทับบนแผนหลัก เช่น POS, HR
     *
     * Code style: UPPER_SNAKE_CASE (ตรงกับ AddonCode constants ที่ AddonGuard
     *   ใช้ผ่าน `@RequireAddon('POS_MODULE')`)
     * Categories: RESTAURANT, HR, HOUSEKEEPING, MAINTENANCE, INTEGRATION,
     *   ADVANCED, REPORTING (7 หมวด — ไม่ทับ Features)
     */
    const addons = [
      // ─── RESTAURANT (รวม POS + Kitchen) ────────────────────
      {
        code: 'RESTAURANT_MODULE',
        name: 'Restaurant & F&B Module',
        system: 'BOTH',
        description:
          'ระบบจัดการร้านอาหาร F&B ครบวงจร: Restaurant POS, Kitchen Display (KDS), จัดการโต๊ะ, จองโต๊ะ, จัดการเมนู และเชื่อม Folio แขก',
        price: 990,
        billingCycle: AddonBillingCycle.MONTHLY,
        category: 'RESTAURANT',
        icon: 'UtensilsCrossed',
        displayOrder: 110,
        minQuantity: 1,
        maxQuantity: 1,
        isActive: true,
      },

      // HOUSEKEEPING_MODULE / MAINTENANCE_MODULE ถูกถอดออกจาก catalog แล้ว
      // งานแม่บ้านและงานแจ้งซ่อมเป็นความสามารถของ HR_MODULE ไม่ขายแยก
      // (ลบแถวเดิมในฐานข้อมูลด้วย migration 20260826060000)

      // ─── INVENTORY (รวม จัดซื้อ + คลัง + Retail POS) ───────
      {
        code: 'INVENTORY_MODULE',
        name: 'Inventory Management',
        system: 'BOTH',
        description:
          'ระบบคลังสินค้าครบวงจร: จัดซื้อ (PR/RFQ/PO), คลังสินค้า (Warehouse), Retail POS หน้าร้าน, คุมสต็อก นับสต็อก และแจ้งเตือนสต็อกต่ำ',
        price: 990,
        billingCycle: AddonBillingCycle.MONTHLY,
        category: 'INVENTORY',
        icon: 'Package',
        displayOrder: 410,
        minQuantity: 1,
        maxQuantity: 1,
        isActive: true,
      },

      // ─── HR ───────────────────────────────────────────────
      {
        code: 'HR_MODULE',
        name: 'HR Module',
        system: 'BOTH',
        description:
          'ระบบ HR ครบวงจร: จัดการพนักงาน เงินเดือน การลา KPI เอกสารราชการ รวมถึงงานแม่บ้านและใบแจ้งซ่อม',
        price: 1200,
        billingCycle: AddonBillingCycle.MONTHLY,
        category: 'HR',
        icon: 'Briefcase',
        displayOrder: 510,
        minQuantity: 1,
        maxQuantity: 1,
        isActive: true,
      },

      // ─── CRM (รวม Loyalty) ────────────────────────────────
      {
        code: 'CRM_MODULE',
        name: 'CRM & Guest 360',
        system: 'BOTH',
        description:
          'ระบบ CRM ครบวงจร: Guest 360, Campaign, Sales Pipeline, Service Desk, Loyalty & Rewards (สะสมแต้ม) และ NPS/CSAT',
        price: 890,
        billingCycle: AddonBillingCycle.MONTHLY,
        category: 'CRM',
        icon: 'Users',
        displayOrder: 610,
        minQuantity: 1,
        maxQuantity: 1,
        isActive: true,
      },

      // ─── WEBSITE BUILDER (เว็บไซต์โรงแรม) ─────────────────
      // ราคาชั่วคราว (MVP เว็บ + รับคำขอจอง ~490–590) — รอสรุป pricing source of truth
      {
        code: 'WEBSITE_BUILDER',
        name: 'เว็บไซต์ + จองออนไลน์ (Website Builder)',
        // ใช้ได้ทั้งสองสายธุรกิจ: โรงแรม (จองห้อง) และลานกางเต็นท์ (จองจุดกางเต็นท์)
        system: 'BOTH',
        description:
          'สร้างเว็บไซต์ของโรงแรม/ลานกางเต็นท์เองที่ <ชื่อ>.staysync.io: เลือกเทมเพลต ห้องพักหรือโซนลานพร้อมราคาดึงจากระบบอัตโนมัติ แกลเลอรี โปรโมชัน แผนที่ ลูกค้าจองและโอน PromptPay ได้เองบนเว็บ พร้อมฟอร์มติดต่อที่เด้งเข้ากล่องคำขอ (ช่วงทดลองใช้แก้และดูตัวอย่างได้ เปิดเว็บสาธารณะหลังชำระเงิน)',
        price: 590,
        billingCycle: AddonBillingCycle.MONTHLY,
        category: 'MARKETING',
        icon: 'Globe',
        displayOrder: 620,
        minQuantity: 1,
        maxQuantity: 1,
        isActive: true,
      },

      // ─── ACCOUNTING (รวม Cost Accounting USALI) ────────────
      {
        code: 'ACCOUNTING_MODULE',
        name: 'Accounting Module',
        system: 'BOTH',
        description:
          'ระบบบัญชีครบวงจร: ผังบัญชี, สมุดรายวัน, AR/AP, Night Audit, งบการเงิน, สินทรัพย์ถาวร, ภาษี และ Cost Accounting (USALI) ต้นทุนรายแผนก P&L',
        price: 1990,
        billingCycle: AddonBillingCycle.MONTHLY,
        category: 'ACCOUNTING',
        icon: 'BookOpen',
        displayOrder: 710,
        minQuantity: 1,
        maxQuantity: 1,
        isActive: true,
      },

      // ─── CAMP (ลานกางเต็นท์) ────────────────────────────────
      // system: 'CAMP' — โมดูลนี้เป็นของ product line ลานกางเต็นท์ล้วน ไม่ใช่
      // add-on ที่แผนโรงแรมซื้อเสริมได้ ค่านี้คือสิ่งที่ทำให้ CAMP_MODULE หายไป
      // จาก /addons/public?system=HOTEL และจากตัวเลือก add-on ของแผนโรงแรม
      {
        code: 'CAMP_MODULE',
        name: 'Campground Module',
        system: 'CAMP',
        description:
          'ระบบจัดการลานกางเต็นท์ครบวงจร: จัดการลาน โซน จุดกางเต็นท์ ผังแผนที่ 2D อุปกรณ์ให้เช่า และการจอง — รวมอยู่ในแผนลานกางเต็นท์ (CAMP) โดยอัตโนมัติ',
        price: 590,
        billingCycle: AddonBillingCycle.MONTHLY,
        category: 'CAMP',
        icon: 'Tent',
        displayOrder: 810,
        minQuantity: 1,
        maxQuantity: 1,
        isActive: true,
      },
      // ขายแยกบนแผนลานกางเต็นท์ — สิทธิ์มาทาง subscription_features → features(CAMP_3D_MAP)
      // โควตา AI ร่างฉากอยู่ที่ addon_quota_configs (ดู seedAddonUsageQuotas)
      {
        code: 'CAMP_3D_MAP',
        name: 'แผนที่ลาน 3D (Campground 3D Map)',
        system: 'CAMP',
        description:
          'แผนผังลานกางเต็นท์แบบ 3D หมุน/ซูมได้ ผูกกับโซนและจุดกางเต็นท์จริง เห็นสถานะว่าง/จองในแผนที่ พร้อม AI ร่างฉากจากรูปแผนผังที่อัปโหลด (มีโควตาต่อเดือน ใช้เกินคิดเป็นครั้ง)',
        price: 790,
        billingCycle: AddonBillingCycle.MONTHLY,
        category: 'CAMP',
        icon: 'Box',
        displayOrder: 820,
        minQuantity: 1,
        maxQuantity: 1,
        isActive: true,
      },
    ];

    // Add-on codes ที่เลิกขายแล้ว (placeholder ยังไม่มีของจริง หรือถูกยุบเป็น
    // feature ใต้ module อื่น) — deactivate ใน DB เพื่อไม่ให้โผล่ใน catalog อีก
    //   • OTA/Channel Manager : ระบบ OTA ยังไม่พร้อม
    //   • Extra Analytics/Automation/Custom Branding : placeholder
    //   • POS → Restaurant, Loyalty → CRM, Cost Accounting → Accounting (fold)
    const RETIRED_ADDON_CODES = [
      'OTA_INTEGRATION',
      'CHANNEL_MANAGER',
      'EXTRA_ANALYTICS',
      'AUTOMATION_MODULE',
      'CUSTOM_BRANDING',
      'POS_MODULE',
      'LOYALTY_MODULE',
      'COST_ACCOUNTING_MODULE',
    ];
    const addOnsClientForRetire = (
      this.prisma as unknown as {
        add_ons: { updateMany: (a: Record<string, unknown>) => Promise<{ count: number }> };
      }
    ).add_ons;
    const retired = await addOnsClientForRetire.updateMany({
      where: { code: { in: RETIRED_ADDON_CODES } },
      data: { is_active: 0 },
    });
    this.logger.log(`  ⊘ Deactivated ${retired.count} retired add-on(s)`);

    for (const addonData of addons) {
      // Flag Sub-System (Terminal) add-ons + attach their card metadata so the
      // Sub Systems page can be rendered data-driven from the add-on catalog.
      const subSystemMeta = SUB_SYSTEM_ADDON_META[addonData.code];
      if (subSystemMeta) {
        (addonData as typeof addonData & { isSubSystem?: boolean }).isSubSystem = true;
        (addonData as typeof addonData & { subSystemMeta?: unknown }).subSystemMeta = subSystemMeta;
      }
      await this.addonService.upsertByCode(addonData);
      this.logger.log(
        `  ✓ Upserted add-on: ${addonData.code} [${addonData.category}]` +
          (subSystemMeta ? ' [sub-system]' : '') +
          ` (฿${addonData.price}/${addonData.billingCycle})`,
      );
    }

    this.logger.log(`  ✅ Seeded ${addons.length} sellable module add-ons (HOTEL/CAMP)`);
  }

  /**
   * 2️⃣B′ Usage metric + โควตาของ add-on ที่คิดตามจำนวนครั้ง (CAMP_3D_MAP)
   *
   * ราคาส่วนเกินเก็บที่ addon_quota_configs ที่เดียว — usage_metric_definitions
   * ตั้ง overage_unit_price = 0 ไว้ ไม่ให้ OverageBillingService คิดซ้ำทางแผน
   * update ไม่ทับค่าที่แอดมินแก้ไว้แล้ว (seed ซ้ำบน production ได้)
   */
  private async seedAddonUsageQuotas(): Promise<void> {
    this.logger.log('📏 Seeding add-on usage metrics + quotas...');
    const metricCode = 'CAMP_3D_AI_EXTRACT';

    await this.prisma.usage_metric_definitions.upsert({
      where: { code: metricCode },
      update: { name: 'AI ร่างฉาก 3D', unit: 'count', is_active: 1 },
      create: {
        code: metricCode,
        name: 'AI ร่างฉาก 3D',
        description: 'จำนวนครั้งที่ลูกค้าใช้ AI ร่างฉาก 3D จากรูปแผนผังลาน (add-on CAMP_3D_MAP)',
        unit: 'count',
        aggregation: 'sum_per_period',
        overage_unit_price: 0,
        is_active: 1,
      },
    });

    await this.prisma.addonQuotaConfig.upsert({
      where: { addonCode: 'CAMP_3D_MAP' },
      update: { metricCode },
      create: {
        addonCode: 'CAMP_3D_MAP',
        metricCode,
        includedPerPeriod: 3,
        overageUnitPriceThb: 79,
        maxOveragePerPeriod: 20,
        trialDays: 14,
        trialIncluded: 1,
        rateLimitPerMinute: 5,
        refundOnFailure: true,
      },
    });

    this.logger.log(`  ✓ CAMP_3D_MAP ↔ ${metricCode}`);
  }

  /**
   * 3️⃣ Seed Plan Features (toggle/limit features bundled with each plan)
   *
   * Modules ที่เป็น sellable add-on (HR, POS, Restaurant, …) ไม่ได้ผูกผ่าน
   * plan_features — ใช้ plan_addons แทน (ดู seedPlanAddons ด้านล่าง)
   */
  private async seedPlanFeatures(): Promise<void> {
    this.logger.log('🔗 Seeding Plan Features (toggle/limit bundling)...');

    const planFree = await this.plansService.findByCode('FREE');
    const planS = await this.plansService.findByCode('S');
    const planM = await this.plansService.findByCode('M');
    const planL = await this.plansService.findByCode('L');
    const planCampFree = await this.plansService.findByCode('CAMP_FREE');
    const planCamp = await this.plansService.findByCode('CAMP');
    const planCampPlus = await this.plansService.findByCode('CAMP_PLUS');

    const basicReport = await this.featuresService.findByCode('basic_report');
    const taxInvoice = await this.featuresService.findByCode('tax_invoice');
    const advancedReport = await this.featuresService.findByCode('advanced_report');
    const auditLog = await this.featuresService.findByCode('audit_log');
    const dailyManagerReport = await this.featuresService.findByCode('daily_manager_report');
    const apiAccess = await this.featuresService.findByCode('api_access');
    const multiProperty = await this.featuresService.findByCode('multi_property');

    // Plan FREE — ลองใช้ฟรี: basic report
    await this.assignPlanFeatures(planFree?.id, [basicReport]);

    // Plan S — basic + tax invoice
    await this.assignPlanFeatures(planS?.id, [basicReport, taxInvoice]);

    // Plan M — basic + tax + advanced + audit log
    await this.assignPlanFeatures(planM?.id, [basicReport, taxInvoice, advancedReport, auditLog]);

    // Plan L (Business) — ทุก toggle/limit features (รวม multi-property + audit + API)
    await this.assignPlanFeatures(planL?.id, [
      basicReport,
      taxInvoice,
      advancedReport,
      auditLog,
      dailyManagerReport,
      apiAccess,
      multiProperty,
    ]);

    // ── ลานกางเต็นท์ ────────────────────────────────────────
    // CAMP_FREE — ทดลอง: basic + advanced report
    await this.assignPlanFeatures(planCampFree?.id, [basicReport, advancedReport]);
    // CAMP ฿199 — basic report (แชท FB/LINE ขายแยก ไม่รวมในแพ็ก)
    await this.assignPlanFeatures(planCamp?.id, [basicReport]);
    // CAMP_PLUS ฿1,290 — รายงานเชิงลึก + audit log + หลายลาน
    await this.assignPlanFeatures(planCampPlus?.id, [
      basicReport,
      advancedReport,
      auditLog,
      dailyManagerReport,
      multiProperty,
    ]);
  }

  private async assignPlanFeatures(
    planId: string | undefined,
    features: Array<{ id: string; code?: string } | null | undefined>,
  ): Promise<void> {
    if (!planId) return;
    const existing = await this.planFeaturesService.findByPlanId(planId);
    const existingFeatureIds = new Set(existing.map((pf: any) => pf.featureId ?? pf.feature_id));

    for (const feature of features) {
      if (!feature) continue;
      if (existingFeatureIds.has(feature.id)) continue;
      await this.planFeaturesService.create({ planId, featureId: feature.id });
      this.logger.log(`  ✓ plan_features: ${planId} ← ${feature.code ?? feature.id}`);
    }
  }

  /**
   * 3️⃣B Seed Plan Add-ons (sellable modules bundled with each plan)
   *
   * Bundles modules from `add_ons` into specific plans via the `plan_addons`
   * join table. Tenants on those plans get module entitlement automatically
   * — see AddonService.getActiveAddons() which unions plan_features +
   * plan_addons + subscription_features.
   */
  private async seedPlanAddons(): Promise<void> {
    this.logger.log('🧩 Seeding Plan Add-ons (sellable modules per plan)...');

    const planFree = await this.plansService.findByCode('FREE');
    const planS = await this.plansService.findByCode('S');
    const planM = await this.plansService.findByCode('M');
    const planL = await this.plansService.findByCode('L');
    const planCampFree = await this.plansService.findByCode('CAMP_FREE');
    const planCamp = await this.plansService.findByCode('CAMP');
    const planCampPlus = await this.plansService.findByCode('CAMP_PLUS');

    // Resolve add-ons by code through Prisma since AddonService.findByCode
    // does not exist; the catalog was just upserted in seedAddOns.
    const addOnsClient = (
      this.prisma as unknown as {
        add_ons: { findUnique: (a: Record<string, unknown>) => Promise<any | null> };
      }
    ).add_ons;
    const findAddon = async (code: string) => addOnsClient.findUnique({ where: { code } });

    // 5 sellable modules (POS/Loyalty/USALI ยุบเข้า Restaurant/CRM/Accounting,
    //  Housekeeping/Maintenance ยุบเข้า HR)
    const restaurantModule = await findAddon('RESTAURANT_MODULE');
    const hrModule = await findAddon('HR_MODULE');
    const inventoryModule = await findAddon('INVENTORY_MODULE');
    const accountingModule = await findAddon('ACCOUNTING_MODULE');
    const crmModule = await findAddon('CRM_MODULE');
    const campModule = await findAddon('CAMP_MODULE');
    const websiteBuilder = await findAddon('WEBSITE_BUILDER');

    const allHotelModules = [
      restaurantModule,
      hrModule,
      inventoryModule,
      accountingModule,
      crmModule,
    ];
    // โมดูลที่ใช้กับลานได้ (ไม่รวม Housekeeping ซึ่งเป็นของโรงแรมล้วน)
    const campApplicableModules = [
      restaurantModule,
      hrModule,
      inventoryModule,
      accountingModule,
      crmModule,
    ];

    // ── โรงแรม ──────────────────────────────────────────────
    // แผนโรงแรมไม่มี CAMP_MODULE ทุกระดับ — ลานกางเต็นท์เป็นคนละ product line
    // ขายแยกด้วยแผน CAMP ของตัวเอง ไม่ใช่ add-on ที่แถมหรือซื้อเสริมบนแผนโรงแรม
    // ("ฟีเจอร์ครบทุกระบบ" ของแผน FREE หมายถึงครบทุกระบบ *ของโรงแรม*)
    await this.assignPlanAddons(planFree?.id, allHotelModules);

    // Starter — ไม่มี module add-on แถม (เดิมแถม Housekeeping ซึ่งยุบเข้า HR แล้ว)
    // ยังไม่ผูก HR ให้แทน เพราะเป็นการตัดสินใจเรื่องราคา ไม่ใช่การย้ายโมดูล

    // Professional — Restaurant (POS+Kitchen) + CRM (รวม Loyalty)
    // งานแม่บ้าน/แจ้งซ่อมไม่อยู่ในนี้แล้ว — เป็นความสามารถของ HR_MODULE
    await this.assignPlanAddons(planM?.id, [restaurantModule, crmModule]);

    // Business — ครบทุก module ของโรงแรม (รวม Inventory + HR + Accounting/USALI)
    await this.assignPlanAddons(planL?.id, allHotelModules);

    // ── ลานกางเต็นท์ ────────────────────────────────────────
    // แผนลานแบ่งเป็น 3 ระดับ: ฟรี / Camp ฿199 / Camp Plus ฿1,290
    // ฟรีกับ ฿199 ได้เฉพาะแกนหลักของลาน (Campground + Restaurant/F&B)
    // ส่วนโมดูลหลังบ้านที่เหลือ + เว็บไซต์จองลาน เป็นจุดขายของ Camp Plus
    // (แผน ฿199 ซื้อเว็บไซต์แยกได้ ฿590/เดือน)
    const campCoreModules = [campModule, restaurantModule];

    // ทดลองใช้ได้เว็บไซต์ด้วย — ออกแบบ/ดูตัวอย่างได้ แต่เผยแพร่ไม่ได้จนกว่าจะชำระเงิน
    // (WebsiteEntitlementService บล็อก subscription สถานะ trial กัน spam ใต้โดเมนเรา)
    await this.syncPlanAddons(planCampFree?.id, [...campCoreModules, websiteBuilder]);
    await this.syncPlanAddons(planCamp?.id, campCoreModules);

    // CAMP_PLUS — ทุก module ที่ใช้กับลานได้ + เว็บไซต์จองลาน
    await this.syncPlanAddons(planCampPlus?.id, [
      campModule,
      ...campApplicableModules,
      websiteBuilder,
    ]);

    await this.pruneCrossSystemPlanAddons();
  }

  /**
   * `assignPlanAddons` only ever inserts, so a DB seeded before Campground was
   * split out still carries `plan_addons` rows tying CAMP_MODULE to the hotel
   * FREE/Business plans — the tenants in those plans would keep the entitlement
   * forever. Drop every row whose add-on belongs to a different product line
   * than its plan, which both cleans up that legacy bundling and enforces the
   * invariant on any future mis-assignment.
   */
  private async pruneCrossSystemPlanAddons(): Promise<void> {
    const rows = (await (this.prisma as unknown as { plan_addons: any }).plan_addons.findMany({
      include: { plans: { select: { code: true, system: true } }, add_ons: { select: { code: true, system: true } } },
    })) as Array<{
      plan_id: string;
      addon_id: string;
      plans?: { code: string; system: string } | null;
      add_ons?: { code: string; system: string } | null;
    }>;

    const stale = rows.filter(
      (row) =>
        row.plans &&
        row.add_ons &&
        !isAddonAvailableForSystem(row.add_ons.system, row.plans.system),
    );

    for (const row of stale) {
      await (this.prisma as unknown as { plan_addons: any }).plan_addons.deleteMany({
        where: { plan_id: row.plan_id, addon_id: row.addon_id },
      });
      this.logger.log(
        `  ⊘ plan_addons: removed ${row.add_ons?.code} (${row.add_ons?.system}) from plan ` +
          `${row.plans?.code} (${row.plans?.system}) — cross product line`,
      );
    }

    if (stale.length === 0) {
      this.logger.log('  ✓ plan_addons: no cross-product-line bundling found');
    }
  }

  private async assignPlanAddons(
    planId: string | undefined,
    addons: Array<{ id: string; code?: string } | null>,
  ): Promise<void> {
    if (!planId) return;

    const planAddonsClient = (
      this.prisma as unknown as {
        plan_addons: {
          findUnique: (a: Record<string, unknown>) => Promise<any | null>;
          create: (a: Record<string, unknown>) => Promise<any>;
        };
      }
    ).plan_addons;

    for (const addon of addons) {
      if (!addon) continue;
      const existing = await planAddonsClient.findUnique({
        where: { plan_id_addon_id: { plan_id: planId, addon_id: addon.id } },
      });
      if (existing) continue;
      await planAddonsClient.create({
        data: { plan_id: planId, addon_id: addon.id },
      });
      this.logger.log(`  ✓ plan_addons: ${planId} ← ${addon.code ?? addon.id}`);
    }
  }

  /**
   * `assignPlanAddons` only inserts, so trimming a plan's bundle in the seeder
   * would leave the removed rows behind on any database seeded earlier — the
   * tenants on that plan keep the entitlement forever. Use this instead when a
   * plan's add-on list is authoritative: it inserts what's missing and deletes
   * whatever the plan carries beyond `addons`.
   */
  private async syncPlanAddons(
    planId: string | undefined,
    addons: Array<{ id: string; code?: string } | null>,
  ): Promise<void> {
    if (!planId) return;

    await this.assignPlanAddons(planId, addons);

    const keepIds = addons.filter(Boolean).map((addon) => (addon as { id: string }).id);
    const planAddonsClient = (this.prisma as unknown as { plan_addons: any }).plan_addons;
    const removed = await planAddonsClient.deleteMany({
      where: { plan_id: planId, addon_id: { notIn: keepIds } },
    });
    if (removed?.count) {
      this.logger.log(`  ✂ plan_addons: ${planId} → removed ${removed.count} stale add-on(s)`);
      // Entitlements are cached per tenant for 5 minutes — without this, tenants
      // on this plan keep passing the gate for add-ons they just lost.
      await this.addonService.invalidateAddonCacheForPlan(planId);
    }
  }

  /**
   * 4️⃣ Seed Admin Users (Legacy Admin table)
   */
  private async seedAdmins(): Promise<void> {
    this.logger.log('👤 Seeding Admins...');

    // menuAccess = รายการ href ของเมนูใน Admin Panel ที่ admin คนนั้นเข้าถึงได้
    // ต้องตรงกับ href ใน frontend: lib/constants/adminMenu.ts
    // ค่า [] (ว่าง) = เข้าถึงได้ทุกเมนู (full access)
    const FINANCE_MENUS = [
      '/admin',
      '/admin/analytics',
      '/admin/subscriptions',
      '/admin/invoices',
      '/admin/invoice-settings',
      '/admin/payment-approvals',
      '/admin/refunds',
      '/admin/dunning',
      '/admin/coupons',
      '/admin/bank-accounts',
      '/admin/operating-costs',
      '/admin/operating-costs/budgets',
      '/admin/operating-costs/categories',
      '/admin/operating-costs/vendors',
      '/admin/operating-costs/campaigns',
    ];
    const SUPPORT_MENUS = [
      '/admin',
      '/admin/hotels',
      '/admin/users',
      '/admin/audit-logs',
      '/admin/email-templates',
    ];

    const admins = [
      {
        firstName: 'Super',
        lastName: 'Admin',
        email: 'admin@hotelservices.com',
        role: 'platform_admin',
        password: 'Admin@123',
        menuAccess: [] as string[], // full access
      },
      {
        firstName: 'Finance',
        lastName: 'Admin',
        email: 'finance@hotelservices.com',
        role: 'platform_admin',
        password: 'Finance@123',
        menuAccess: FINANCE_MENUS,
      },
      {
        firstName: 'Support',
        lastName: 'Admin',
        email: 'support@hotelservices.com',
        role: 'platform_admin',
        password: 'Support@123',
        menuAccess: SUPPORT_MENUS,
      },
    ];

    for (const adminData of admins) {
      // create()/update() ของ AdminsService จะ hash password ให้เอง → ส่ง plaintext
      const existing = await this.adminsService.findByEmail(adminData.email);
      const accessLabel =
        adminData.menuAccess.length === 0 ? 'full access' : `${adminData.menuAccess.length} menus`;

      if (!existing) {
        await this.adminsService.create(adminData);
        this.logger.log(`  ✓ Created admin: ${adminData.email} (${accessLabel})`);
      } else {
        // อัพเดทฟิลด์ต่างๆ ของ admin เดิม (ชื่อ, role, menuAccess) + reset password
        await this.adminsService.update(existing.id, adminData);
        this.logger.log(`  ↻ Updated admin: ${adminData.email} (${accessLabel})`);
      }
    }
  }

  /**
   * 5️⃣ Seed Test Users (User table → login ผ่าน /login)
   * ⚠️ User table ใช้สำหรับ subscription customers เท่านั้น
   * Platform Admin ต้อง login ผ่าน /auth/admin/login (Admin table)
   */
  private async seedUsers(): Promise<void> {
    this.logger.log('👥 Seeding Test Users (User table)...');
    this.logger.log('  ℹ️  User table สำหรับ subscription customers เท่านั้น');
    this.logger.log('  ℹ️  Platform Admin ใช้ Admin table → /auth/admin/login');
  }

  /**
   * 6️⃣ Seed Admin Panel Test Data
   * สร้างข้อมูลตาม UI ที่แสดง
   */
  private async seedAdminPanelTestData(): Promise<void> {
    this.logger.log('🏨 Seeding Admin Panel Test Data (matching UI)...');

    const planS = await this.plansService.findByCode('S');
    const planM = await this.plansService.findByCode('M');
    const planL = await this.plansService.findByCode('L');
    const planCampPlus = await this.plansService.findByCode('CAMP_PLUS');

    if (!planS || !planM || !planL) {
      this.logger.warn('  ⚠️ Plans not found, skipping Admin Panel test data');
      return;
    }

    // Lookup the toggle/limit features that test hotels can be charged extra
    // for via subscription_features. Module entitlements (HR, POS, …) are
    // delivered through plan_addons (see seedPlanAddons), so we don't fetch
    // them here.
    const apiAccess = await this.featuresService.findByCode('api_access');
    const taxInvoice = await this.featuresService.findByCode('tax_invoice');
    const extraUser = await this.featuresService.findByCode('extra_user');
    const advancedReport = await this.featuresService.findByCode('advanced_report');
    const auditLog = await this.featuresService.findByCode('audit_log');
    const dailyManagerReport = await this.featuresService.findByCode('daily_manager_report');
    const websiteBuilder = await this.featuresService.findByCode('WEBSITE_BUILDER');

    // Dynamic dates based on current date — subscriptions always valid when seeding
    const now = new Date();

    // ACTIVE: started 1 month ago, renews 1 month from now (monthly billing)
    const activeStart = new Date(now);
    activeStart.setMonth(activeStart.getMonth() - 1);
    const activeEnd = new Date(now);
    activeEnd.setMonth(activeEnd.getMonth() + 1);

    // VIP (premium.test): annual plan that keeps the dashboard clear of the
    // 30-day-renewal Trial banner so QA can exercise full Enterprise UX.
    // Started 1 month ago, renews 1 YEAR from now.
    const vipStart = new Date(now);
    vipStart.setMonth(vipStart.getMonth() - 1);
    const vipEnd = new Date(now);
    vipEnd.setFullYear(vipEnd.getFullYear() + 1);

    // TRIAL: started today, expires in 15 days (StaySync trial = 15 วัน)
    const trialStart = new Date(now);
    const trialEnd = new Date(now);
    trialEnd.setDate(trialEnd.getDate() + 15);

    // PENDING: starts today, cycle ends in 1 month
    const pendingStart = new Date(now);
    const pendingEnd = new Date(now);
    pendingEnd.setMonth(pendingEnd.getMonth() + 1);

    // ข้อมูลโรงแรมตาม UI Screenshot - Reduced to 4 hotels
    const hotels = [
      {
        // SUB-001: โรงแรมสุขใจ - Professional
        code: 'SUB-001',
        slug: 'sukjai',
        name: 'โรงแรมสุขใจ (Sukjai Hotel)',
        nameEn: 'Sukjai Hotel',
        customerName: 'Sukjai Hotel Co., Ltd.',
        roomCount: 45,
        status: TenantStatus.ACTIVE,
        plan: planM,
        previousPlan: planS,
        subscriptionStatus: SubscriptionStatus.ACTIVE,
        startDate: activeStart.toISOString().split('T')[0],
        endDate: activeEnd.toISOString().split('T')[0],
        email: 'info.sukjai@hotel.test',
        phone: '02-123-4567',
        address: '123 Sukhumvit Rd, Bangkok',
        owner: {
          email: 'somchai@email.com',
          firstName: 'Somchai',
          lastName: 'Jaidee',
        },
        // Tenant-level extras (subscription_features). Module add-ons are
        // delivered through the plan itself via seedPlanAddons.
        addons: [
          { feature: taxInvoice, price: 500 },
          { feature: advancedReport, price: 500 },
        ],
        invoices: [{ amount: 7470, status: InvoiceStatus.PAID, daysAgo: 0 }],
      },
      {
        // SUB-002: Mountain View Resort - Enterprise + ALL add-ons (VIP test account)
        // Uses vipStart/vipEnd (annual term) so the dashboard never shows the
        // "Trial / renewal in N days" banner — premium.test@email.com must demo
        // a fully-paid VIP experience.
        code: 'SUB-002',
        slug: 'mountain',
        name: 'Mountain View Resort (Premium Test)',
        nameEn: 'Mountain View Resort',
        customerName: 'Mountain View Development Co., Ltd.',
        roomCount: 80,
        status: TenantStatus.ACTIVE,
        plan: planL,
        previousPlan: null,
        subscriptionStatus: SubscriptionStatus.ACTIVE,
        startDate: vipStart.toISOString().split('T')[0],
        endDate: vipEnd.toISOString().split('T')[0],
        email: 'info.mountain@hotel.test',
        phone: '053-123-456',
        address: '456 Mountain Rd, Chiang Mai',
        owner: {
          email: 'premium.test@email.com',
          firstName: 'Premium',
          lastName: 'Tester',
        },
        // Tenant-level extras (subscription_features). Mountain View tests
        // the "all toggles on" path — modules are wired through plan_addons
        // for plan L (see seedPlanAddons), so they don't appear here.
        addons: [
          { feature: apiAccess, price: 1500 },
          { feature: extraUser, price: 200 },
          { feature: taxInvoice, price: 500 },
          { feature: advancedReport, price: 500 },
          { feature: auditLog, price: 290 },
          { feature: dailyManagerReport, price: 290 },
          // ซื้อแยก (ไม่อยู่ในแพลน L) — ให้ demo สร้าง/เผยแพร่เว็บโรงแรมได้ครบวงจร
          { feature: websiteBuilder, price: 590 },
        ],
        invoices: [{ amount: 23200, status: InvoiceStatus.PAID, daysAgo: 0 }],
      },
      {
        // SUB-003: บ้านพักริมทะเล - Starter (Trial)
        code: 'SUB-003',
        slug: 'seaside',
        name: 'บ้านพักริมทะเล (Seaside Stay)',
        nameEn: 'Seaside Stay',
        customerName: 'Seaside Hospitality Group',
        roomCount: 15,
        status: TenantStatus.TRIAL,
        plan: planS,
        previousPlan: null,
        subscriptionStatus: SubscriptionStatus.TRIAL,
        startDate: trialStart.toISOString().split('T')[0],
        endDate: trialEnd.toISOString().split('T')[0],
        email: 'info.seaside@hotel.test',
        phone: '076-123-456',
        address: '789 Beach Rd, Phuket',
        owner: {
          email: 'seaside@email.com',
          firstName: 'Somying',
          lastName: 'Seaside',
        },
        addons: [],
        invoices: [],
      },
      {
        // SUB-004: Garden Resort & Spa - Professional
        code: 'SUB-004',
        slug: 'garden',
        name: 'Garden Resort & Spa',
        nameEn: 'Garden Resort & Spa',
        customerName: 'Garden Resort Co., Ltd.',
        roomCount: 60,
        status: TenantStatus.ACTIVE,
        plan: planM,
        previousPlan: planL,
        subscriptionStatus: SubscriptionStatus.PENDING,
        startDate: pendingStart.toISOString().split('T')[0],
        endDate: pendingEnd.toISOString().split('T')[0],
        email: 'info.garden@hotel.test',
        phone: '038-123-456',
        address: '101 Garden St, Pattaya',
        owner: {
          email: 'garden@email.com',
          firstName: 'Wipa',
          lastName: 'Garden',
        },
        addons: [],
        invoices: [{ amount: 4990, status: InvoiceStatus.PENDING, daysAgo: 0 }],
      },
      // SUB-005: Pine Valley Camp — คู่แฝดของ premium.test ฝั่งลานกางเต็นท์
      // แพ็กใหญ่สุด (CAMP_PLUS: ทุกโมดูล + เว็บไซต์จองลาน) แบบรายปี ไม่มีแบนเนอร์ทดลองใช้
      // ข้อมูลลาน/โซน/จุดกาง/การจอง/เว็บ มาจาก CampPremiumSeeder
      ...(planCampPlus
        ? [
            {
              code: 'SUB-005',
              slug: 'pinevalley',
              name: CAMP_PREMIUM_TENANT_NAME,
              nameEn: 'Pine Valley Camp',
              customerName: 'Pine Valley Outdoor Co., Ltd.',
              roomCount: 0,
              propertyType: 'campground',
              status: TenantStatus.ACTIVE,
              plan: planCampPlus,
              previousPlan: null,
              subscriptionStatus: SubscriptionStatus.ACTIVE,
              startDate: vipStart.toISOString().split('T')[0],
              endDate: vipEnd.toISOString().split('T')[0],
              email: 'info.pinevalley@camp.test',
              phone: '044-123-456',
              address: '88 หมู่ 5 ต.หมูสี อ.ปากช่อง จ.นครราชสีมา',
              owner: {
                email: 'premium.camp@email.com',
                firstName: 'Premium',
                lastName: 'Camper',
              },
              addons: [
                { feature: taxInvoice, price: 500 },
                { feature: advancedReport, price: 500 },
                { feature: auditLog, price: 290 },
              ],
              invoices: [{ amount: 13158, status: InvoiceStatus.PAID, daysAgo: 0 }],
            },
          ]
        : []),
    ];

    let invoiceCounter = 1;

    for (const hotelData of hotels) {
      try {
        // ตรวจสอบว่ามี tenant อยู่แล้วหรือไม่
        const allTenants = await this.tenantsService.findAll();
        const existingTenant = allTenants.find((t) => t.name === hotelData.name);

        if (existingTenant) {
          this.logger.log(`  ⊙ Hotel already exists: ${hotelData.name}`);
          continue;
        }

        // สร้าง tenant
        const trialEndsAt = new Date();
        if (hotelData.status === TenantStatus.TRIAL) {
          trialEndsAt.setDate(trialEndsAt.getDate() + 15);
        } else {
          trialEndsAt.setDate(trialEndsAt.getDate() - 30);
        }

        const tenant = await this.tenantsService.create({
          name: hotelData.name,
          nameEn: hotelData.nameEn,
          propertyType: hotelData.propertyType,
          customerName: hotelData.customerName,
          email: hotelData.email,
          phone: hotelData.phone,
          address: hotelData.address,
          roomCount: hotelData.roomCount,
          status: hotelData.status,
          trialEndsAt,
        });

        this.logger.log(
          `  ✓ Created hotel: ${hotelData.code} - ${hotelData.name} (${hotelData.status})`,
        );

        //สร้าง Property record สอดรับกับ Prisma Schema
        const property = await this.prisma.property.create({
          data: {
            tenantId: tenant.id,
            name: hotelData.name,
            code: hotelData.code.replace('-', ''),
            email: hotelData.email,
            phone: hotelData.phone,
            location: hotelData.address,
            status: 'active',
            isDefault: true,
          },
        });
        this.logger.log(`    ✓ Created Property: ${property.id}`);

        // สร้าง subscription with code and previousPlan
        const subscription = await this.subscriptionsService.create({
          subscriptionCode: hotelData.code,
          tenantId: tenant.id,
          planId: hotelData.plan.id,
          previousPlanId: hotelData.previousPlan?.id || null,
          status: hotelData.subscriptionStatus,
          startDate: new Date(hotelData.startDate),
          endDate: new Date(hotelData.endDate),
          autoRenew: hotelData.status === TenantStatus.ACTIVE,
        });

        // ... (owner creation script remains same)
        const ownerData = hotelData.owner;
        const seedPassword = process.env.SEED_DEFAULT_PASSWORD || 'SeedDev@2026!';
        const hashedPassword = await bcrypt.hash(seedPassword, 10);

        try {
          const existingOwner = await this.prisma.user.findUnique({
            where: { email: ownerData.email },
          });

          if (!existingOwner) {
            const newOwner = await this.prisma.user.create({
              data: {
                id: uuidv4(),
                email: ownerData.email,
                password: hashedPassword,
                firstName: ownerData.firstName,
                lastName: ownerData.lastName,
                role: 'tenant_admin',
                status: 'active',
                tenantId: tenant.id,
              },
            });

            // Create UserTenant junction record so fetchMyCompanies() works correctly
            await this.prisma.userTenant.create({
              data: {
                userId: newOwner.id,
                tenantId: tenant.id,
                role: 'owner',
                isDefault: true,
              },
            });

            this.logger.log(`    ✓ Created owner: ${ownerData.firstName} ${ownerData.lastName}`);
          } else {
            // CRITICAL FIX: Update user.tenantId so JWT always carries the correct tenantId
            // after a re-seed (prevents 403 on /tenants/hotels/:id after db:refresh)
            await this.prisma.user.update({
              where: { id: existingOwner.id },
              data: {
                tenantId: tenant.id,
                password: hashedPassword, // refresh password in case it changed
              },
            });

            // Reset all existing default flags for this user, then mark the new tenant as default
            await this.prisma.userTenant.updateMany({
              where: { userId: existingOwner.id, isDefault: true },
              data: { isDefault: false },
            });

            // Upsert UserTenant junction record — ensure this tenant is marked as default
            const existingUserTenant = await this.prisma.userTenant.findUnique({
              where: { userId_tenantId: { userId: existingOwner.id, tenantId: tenant.id } },
            });
            if (!existingUserTenant) {
              await this.prisma.userTenant.create({
                data: {
                  userId: existingOwner.id,
                  tenantId: tenant.id,
                  role: 'owner',
                  isDefault: true,
                },
              });
            } else {
              await this.prisma.userTenant.update({
                where: { userId_tenantId: { userId: existingOwner.id, tenantId: tenant.id } },
                data: { isDefault: true },
              });
            }
            this.logger.log(
              `    ✓ Updated existing owner: ${ownerData.email} → tenantId synced to ${tenant.id}`,
            );
          }
        } catch (error) {
          this.logger.warn(`    ⚠️  Could not create owner: ${error.message}`);
        }

        // สร้าง add-ons (subscription features)
        for (const addon of hotelData.addons) {
          if (addon.feature) {
            try {
              await this.subscriptionFeaturesService.create({
                subscriptionId: subscription.id,
                featureId: addon.feature.id,
                price: addon.price,
              });
              this.logger.log(`    ✓ Added add-on: ${addon.feature.name} (฿${addon.price})`);
            } catch {
              // ignore if already exists
            }
          }
        }

        // สร้าง invoices
        for (const invoiceData of hotelData.invoices) {
          const invoiceNo = `INV-${now.getFullYear()}-${String(invoiceCounter++).padStart(3, '0')}`;
          const createdDate = new Date();
          createdDate.setDate(createdDate.getDate() - invoiceData.daysAgo);
          const dueDate = new Date(createdDate);
          dueDate.setDate(dueDate.getDate() + 15);

          const invoice = await this.invoicesService.create(
            {
              tenantId: tenant.id,
              subscriptionId: subscription.id,
              invoiceNo,
              amount: invoiceData.amount,
              status: invoiceData.status,
              dueDate: dueDate.toISOString(),
            },
            // Seeder intentionally creates multiple invoices per tenant for
            // demo data — bypass the outstanding-invoice guard here only.
            { skipOutstandingCheck: true },
          );

          this.logger.log(
            `    ✓ Created invoice: ${invoiceNo} (฿${invoiceData.amount}) - ${invoiceData.status}`,
          );

          // สร้าง payment
          if (invoiceData.status !== InvoiceStatus.REJECTED) {
            const paymentStatus =
              invoiceData.status === InvoiceStatus.PAID
                ? PaymentStatus.APPROVED
                : PaymentStatus.PENDING;

            await this.paymentsService.create({
              invoiceId: invoice.id,
              method: PaymentMethod.TRANSFER,
              slipUrl: `https://cdn.staysync.io/payments/${invoiceNo.toLowerCase()}.png`,
              status: paymentStatus,
            });
          }
        }
      } catch (error) {
        this.logger.error(`  ❌ Error creating hotel ${hotelData.name}:`, error.message);
      }
    }

    this.logger.log('');
    this.logger.log('📊 Admin Panel Test Data Summary:');
    this.logger.log(`  - Hotels: ${hotels.length}`);
    this.logger.log(
      `    • Active: ${hotels.filter((h) => h.subscriptionStatus === SubscriptionStatus.ACTIVE).length}`,
    );
    this.logger.log(
      `    • Trial: ${hotels.filter((h) => h.subscriptionStatus === SubscriptionStatus.TRIAL).length}`,
    );
    this.logger.log(
      `    • Pending: ${hotels.filter((h) => h.subscriptionStatus === SubscriptionStatus.PENDING).length}`,
    );
    this.logger.log(
      `    • Expired: ${hotels.filter((h) => h.subscriptionStatus === SubscriptionStatus.EXPIRED).length}`,
    );
    this.logger.log(`  - Upgrades: 1 (โรงแรมสุขใจ: Starter → Professional)`);
    this.logger.log(`  - Downgrades: 1 (Garden Resort: Enterprise → Professional)`);

    // Calculate MRR
    const activeHotels = hotels.filter((h) => h.subscriptionStatus === SubscriptionStatus.ACTIVE);
    const mrr = activeHotels.reduce((sum, h) => {
      const planPrice = Number(h.plan.price_monthly);
      const addonTotal = h.addons.reduce((s, a) => s + a.price, 0);
      return sum + planPrice + addonTotal;
    }, 0);
    this.logger.log(`  - MRR: ฿${mrr.toLocaleString()}`);

    this.logger.log('');
  }

  /**
   * 7️⃣ Seed Demo Guests
   * สร้างแขกตัวอย่าง (Thai + International names)
   */
  /**
   * Hotel-only seeders (rooms + bookings, hotel staff, housekeeping roster) must
   * skip Campground tenants — otherwise re-running the seeder plants hotel rooms
   * and housekeepers into a camp tenant registered in the same DB.
   * A tenant is CAMP when its latest subscription's plan is on the CAMP line,
   * or (no subscription yet) when it signed up as a campground.
   */
  private isCampTenant(tenant: any): boolean {
    const subs: any[] = Array.isArray(tenant?.subscriptions) ? [...tenant.subscriptions] : [];
    subs.sort((a, b) => new Date(b.created_at ?? 0).getTime() - new Date(a.created_at ?? 0).getTime());
    const plan = subs[0]?.plans_subscriptions_plan_idToplans;
    if (plan) {
      return (
        String(plan.system ?? '').toUpperCase() === 'CAMP' ||
        String(plan.code ?? '').toUpperCase().startsWith('CAMP')
      );
    }
    return String(tenant?.property_type ?? '').toLowerCase() === 'campground';
  }

  private async findHotelTenants(): Promise<any[]> {
    const all = await this.tenantsService.findAll();
    const hotels = all.filter((t) => !this.isCampTenant(t));
    const skipped = all.length - hotels.length;
    if (skipped > 0) this.logger.log(`  ⊘ Skipping ${skipped} campground tenant(s) (hotel-only seed)`);
    return hotels;
  }

  private async seedDemoGuests(): Promise<void> {
    this.logger.log('👥 Seeding Demo Guests...');

    // Get all tenants to assign guests per tenant
    const allTenants = await this.tenantsService.findAll();
    const defaultTenantId = allTenants.length > 0 ? allTenants[0].id : null;

    // รายชื่อแขกตัวอย่าง (Thai + International)
    const demoGuests = [
      {
        firstName: 'สมชาย',
        lastName: 'ใจดี',
        email: 'somchai.jaidia@example.com',
        phone: '+66-8-1111-1111',
        nationality: 'Thailand',
      },
      {
        firstName: 'สมหญิง',
        lastName: 'สวยงาม',
        email: 'somying.suyyam@example.com',
        phone: '+66-8-2222-2222',
        nationality: 'Thailand',
      },
      {
        firstName: 'วิชัย',
        lastName: 'ประสพ',
        email: 'vichai.prasop@example.com',
        phone: '+66-8-3333-3333',
        nationality: 'Thailand',
      },
      {
        firstName: 'นัฐญา',
        lastName: 'บัวบาน',
        email: 'nattaya.buaban@example.com',
        phone: '+66-8-4444-4444',
        nationality: 'Thailand',
      },
      {
        firstName: 'ประเทศ',
        lastName: 'อยู่สุข',
        email: 'prashet.yousuk@example.com',
        phone: '+66-8-5555-5555',
        nationality: 'Thailand',
      },
      {
        firstName: 'Michael',
        lastName: 'Johnson',
        email: 'michael.johnson@example.com',
        phone: '+1-213-555-1234',
        nationality: 'United States',
      },
      {
        firstName: 'Emma',
        lastName: 'Smith',
        email: 'emma.smith@example.com',
        phone: '+44-20-7123-4567',
        nationality: 'United Kingdom',
      },
      {
        firstName: 'Jean',
        lastName: 'Dubois',
        email: 'jean.dubois@example.com',
        phone: '+33-1-42-86-82-00',
        nationality: 'France',
      },
      {
        firstName: 'Marco',
        lastName: 'Rossi',
        email: 'marco.rossi@example.com',
        phone: '+39-06-1234-5678',
        nationality: 'Italy',
      },
      {
        firstName: 'Liu',
        lastName: 'Wei',
        email: 'liu.wei@example.com',
        phone: '+86-10-1234-5678',
        nationality: 'China',
      },
    ];

    let guestCount = 0;
    for (const guestData of demoGuests) {
      try {
        const existingGuest = await this.prisma.$queryRaw`
          SELECT id FROM guests WHERE email = ${guestData.email} LIMIT 1
        `;

        if (Array.isArray(existingGuest) && existingGuest.length === 0) {
          await this.prisma.$executeRaw`
            INSERT INTO guests (id, tenantId, firstName, lastName, email, phone, nationality, createdAt, updatedAt)
            VALUES (
              UUID(),
              ${defaultTenantId},
              ${guestData.firstName},
              ${guestData.lastName},
              ${guestData.email},
              ${guestData.phone},
              ${guestData.nationality},
              NOW(),
              NOW()
            )
          `;
          guestCount++;
        }
      } catch (error) {
        this.logger.warn(`    ⚠️  Could not create guest ${guestData.email}: ${error.message}`);
      }
    }

    this.logger.log(`  ✓ Created ${guestCount} demo guests`);
  }

  /**
   * 8️⃣ Seed Demo Bookings
   * สร้างการจองตัวอย่าง (confirmed, checked-in, completed - past 30 days)
   */
  private async seedDemoBookings(): Promise<void> {
    this.logger.log('📅 Seeding Demo Bookings...');

    try {
      // ดึง tenant ทั้งหมด
      const allTenants = await this.findHotelTenants();
      if (allTenants.length === 0) {
        this.logger.warn('  ⚠️ No tenants found, skipping demo bookings');
        return;
      }

      // ดึงแขกทั้งหมด
      const allGuests: any[] = await this.prisma
        .$queryRaw`SELECT id, firstName, lastName FROM guests LIMIT 50`;
      if (!Array.isArray(allGuests) || allGuests.length === 0) {
        this.logger.warn('  ⚠️ No guests found, skipping demo bookings');
        return;
      }

      let bookingCount = 0;
      const today = new Date();
      // เที่ยงคืนของวันนี้แบบ UTC — ใช้เทียบว่าการเข้าพักยังคร่อมวันนี้อยู่ไหม
      // ต้องเป็นฐานเดียวกับที่ checkIn/checkOut ถูกเขียน (midnight UTC) ไม่งั้นเพี้ยนไปหนึ่งวัน
      const todayUtcMidnight = new Date(`${today.toISOString().split('T')[0]}T00:00:00.000Z`);

      // สร้างการจองสำหรับแต่ละโรงแรม
      for (const tenant of allTenants) {
        // ดึง property สำหรับ tenant นี้ (Prisma)
        const property = await this.prisma.property.findFirst({
          where: { tenantId: tenant.id },
        });

        if (!property) {
          this.logger.warn(`  ⚠️ No property found for tenant ${tenant.name}, skipping bookings`);
          continue;
        }

        // ดึงห้องของโรงแรมนี้ โดยใช้ property.id ที่แท้จริง (ไม่ใช่ tenant.id)
        const rooms: any[] = await this.prisma.room.findMany({
          where: { propertyId: property.id },
          take: 10,
        });

        if (rooms.length === 0) {
          // สร้างห้องตัวอย่างถ้าไม่มี
          const roomTypes = ['Standard', 'Deluxe', 'Suite', 'Presidential'];
          const newRooms = [];
          for (let i = 1; i <= 4; i++) {
            const roomType = roomTypes[i - 1];
            const basePrice = 1000 + i * 500;
            const detail = ROOM_TYPE_SEED[roomType];

            const r = await this.prisma.room.create({
              data: {
                id: uuidv4(),
                propertyId: property.id,
                tenantId: property.tenantId,
                number: String(100 + i),
                type: roomType,
                floor: 1,
                price: basePrice,
                status: 'available',
                description: detail?.description ?? `${roomType} room`,
                size: detail?.size ?? null,
                bedType: detail?.bedType ?? null,
                maxOccupancy: detail?.maxOccupancy ?? 2,
                amenities: detail?.amenities ?? [],
                images: detail?.images ?? [],
              },
            });
            newRooms.push(r);
            bookingCount++;
          }
          rooms.push(...newRooms);
        }

        // สร้าง 3-5 การจองต่อโรงแรม
        const bookingsPerHotel = Math.floor(Math.random() * 3) + 3; // 3-5 bookings

        // สองใบแรกของทุกโรงแรมล็อกไว้ว่าต้องเป็นแขกที่นอนอยู่จริง "วันนี้"
        // วันที่สุ่มได้คือ -30..+30 ซึ่งตกในช่วง checked_in แค่ 4 ค่า (~6% ต่อใบ)
        // เดโมส่วนใหญ่จึงไม่มีแขกอยู่ในห้องเลยสักคน แล้วทุกอย่างที่ต้องมีคนอยู่ในห้อง
        // (มินิบาร์ ลงบิลห้อง เซ็นชื่อลงห้องจากหน้าร้าน) ก็เปิดมาเจอจอว่างเปล่า ทดสอบไม่ได้
        const forcedInHouse = Math.min(2, rooms.length);

        for (let b = 0; b < bookingsPerHotel && rooms.length > 0; b++) {
          const inHouse = b < forcedInHouse;
          const room = inHouse ? rooms[b] : rooms[Math.floor(Math.random() * rooms.length)];
          const guest = allGuests[Math.floor(Math.random() * allGuests.length)];

          // สร้างวันที่จอง — ใช้เวลามาตรฐาน Bangkok (14:00 เช็คอิน, 12:00 เช็คเอาท์)
          // เพื่อให้ availability check (overlap + cleaning buffer) ทำงานถูกต้อง
          // ห้าม use raw `new Date(today)` เพราะจะติด time ของวินาทีที่ seed รัน
          // ทำให้ scheduledCheckIn/Out ผิด และห้องดูเหมือนถูกจองทั้งวัน
          // เข้าเมื่อวาน อยู่ยาว 3 คืน — คร่อมวันนี้แน่นอน ไม่ว่าจะ seed ตอนกี่โมง
          const daysOffset = inHouse ? -1 : Math.floor(Math.random() * 60) - 30; // -30 to +30 days
          const nightCount = inHouse ? 3 : Math.floor(Math.random() * 4) + 1; // 1-4 nights

          // Build date-only strings (YYYY-MM-DD) based on today + offset (in UTC-safe way)
          const checkInBase = new Date(today);
          checkInBase.setUTCDate(checkInBase.getUTCDate() + daysOffset);
          const checkInDateStr = checkInBase.toISOString().split('T')[0];

          const checkOutBase = new Date(checkInBase);
          checkOutBase.setUTCDate(checkOutBase.getUTCDate() + nightCount);
          const checkOutDateStr = checkOutBase.toISOString().split('T')[0];

          // Standard Bangkok times for scheduled fields — single source of truth
          const scheduledCheckInDate = buildBangkokDateTime(checkInDateStr, DEFAULT_CHECK_IN_TIME);
          const scheduledCheckOutDate = buildBangkokDateTime(
            checkOutDateStr,
            DEFAULT_CHECK_OUT_TIME,
          );

          // Legacy checkIn/checkOut fields: store as midnight UTC for consistency
          const checkInDate = new Date(`${checkInDateStr}T00:00:00.000Z`);
          const checkOutDate = new Date(`${checkOutDateStr}T00:00:00.000Z`);

          // กำหนด status ตามวันที่
          let status = 'confirmed';
          if (daysOffset < -2)
            // สถานะหลังเช็คเอาต์ของจริงคือ checked_out — 'completed' ไม่มีในระบบ
            // หน้าจอ/สถิติ/ลงบัญชีย้อนหลังจึงมองไม่เห็นการจองเดโมพวกนี้
            status = 'checked_out'; // อดีตมากกว่า 2 วัน = เช็คเอาต์แล้ว
          else if (daysOffset <= 1)
            status = 'checked_in'; // ใน 1 วัน = checked_in
          else status = 'confirmed'; // อนาคต = confirmed

          const totalPrice = Number(room.price) * nightCount;

          try {
            const createdBooking = await this.prisma.booking.create({
              data: {
                id: uuidv4(),
                tenantId: tenant.id,
                property: { connect: { id: property.id } },
                room: { connect: { id: room.id } },
                guest: { connect: { id: guest.id } },
                guestFirstName: guest.firstName,
                guestLastName: guest.lastName,
                guestEmail: guest.email || 'guest@example.com',
                guestPhone: guest.phone || '+66-8-0000-0000',
                checkIn: checkInDate,
                checkOut: checkOutDate,
                scheduledCheckIn: scheduledCheckInDate,
                scheduledCheckOut: scheduledCheckOutDate,
                status: status,
                totalPrice: totalPrice,
                notes: 'Demo booking created by seeder',
              },
            });
            bookingCount++;

            // แขกที่ยังเช็คอินค้างอยู่ต้องทำให้ห้องเป็น "ไม่ว่าง" ด้วย
            // ตอนเช็คอินจริง bookings.service อัปเดตให้เอง แต่ seeder เขียน booking ตรงเข้าตาราง
            // จึงข้ามขั้นนั้นไป ผลคือจอจัดการห้องพักขึ้น "ว่าง" ทั้งที่มีคนนอนอยู่
            // ส่วนหน้าที่อ่านจาก booking (มินิบาร์ / ลงบิลห้อง) กลับเห็นแขก — สองจอเถียงกันเอง
            if (status === 'checked_in' && checkOutDate >= todayUtcMidnight) {
              await this.prisma.room.update({
                where: { id: room.id },
                data: { status: 'occupied' },
              });
            }

            // Create Audit Log for Activity Feed (WOW moment for dashboard)
            await this.prisma.auditLog
              .create({
                data: {
                  tenantId: tenant.id,
                  action: 'BOOKING_CREATE',
                  resource: 'BOOKING',
                  resourceId: createdBooking.id,
                  description: `สร้างการจองใหม่สำหรับคุณ ${guest.firstName} ${guest.lastName}`,
                  createdAt: new Date(new Date().getTime() - Math.random() * 86400000 * 2), // Last 48 hours
                },
              })
              .catch(() => {});
          } catch (error) {
            this.logger.warn(`    ⚠️  Could not create booking: ${error.message}`);
          }
        }
      }

      this.logger.log(`  ✓ Created ${bookingCount} demo bookings`);
    } catch (error) {
      this.logger.warn(`  ⚠️ Error seeding demo bookings: ${error.message}`);
    }
  }

  /**
   * 9️⃣ Seed Demo Reviews
   * สร้างรีวิวตัวอย่าง (3-5 reviews with ratings)
   */
  private async seedDemoReviews(): Promise<void> {
    this.logger.log('⭐ Seeding Demo Reviews...');

    try {
      // ดึง booking ที่เช็คเอาต์แล้ว
      const completedBookings: any[] = await this.prisma.$queryRaw`
        SELECT b.id, b.tenantId
        FROM bookings b
        LEFT JOIN reviews r ON r.bookingId = b.id
        WHERE b.status = 'checked_out' AND r.id IS NULL
          AND NOT EXISTS (SELECT 1 FROM reviews r2 WHERE r2.tenantId = b.tenantId)
        LIMIT 50
      `;

      if (!Array.isArray(completedBookings) || completedBookings.length === 0) {
        this.logger.warn('  ⚠️ No completed bookings found, skipping reviews');
        return;
      }

      const reviewTexts = [
        'Excellent service and cleanliness. The staff was very helpful and friendly.',
        'Great location with modern facilities. Will definitely come back.',
        'The room was spacious and comfortable. Breakfast was delicious.',
        'Outstanding hospitality. The team made our stay memorable.',
        'Perfect place for a weekend getaway. Highly recommended!',
        'Beautiful property with attention to detail. Loved the decor.',
        'Professional staff and great amenities. Value for money.',
        'Wonderful experience from check-in to check-out.',
        'The views from the room were breathtaking.',
        'Impeccable cleanliness and excellent customer service.',
      ];

      const ratings = [5, 5, 4, 5, 5, 4, 5, 5, 5, 4];

      let reviewCount = 0;
      for (let i = 0; i < Math.min(5, completedBookings.length); i++) {
        const booking = completedBookings[i];
        try {
          await this.prisma.$executeRaw`
            INSERT INTO reviews (
              id, tenantId, bookingId, rating, comment, createdAt, updatedAt
            )
            VALUES (
              UUID(),
              ${booking.tenantId},
              ${booking.id},
              ${ratings[i % ratings.length]},
              ${reviewTexts[i % reviewTexts.length]},
              NOW(),
              NOW()
            )
          `;
          reviewCount++;
        } catch (error) {
          this.logger.warn(`    ⚠️  Could not create review: ${error.message}`);
        }
      }

      this.logger.log(`  ✓ Created ${reviewCount} demo reviews`);
    } catch (error) {
      this.logger.warn(`  ⚠️ Error seeding demo reviews: ${error.message}`);
    }
  }

  /**
   * 🌐 เว็บไซต์โรงแรมเดโมของ Mountain View Resort (SUB-002, add-on WEBSITE_BUILDER)
   * - เติมข้อมูลที่พัก/ที่อยู่ให้ครบ (หน้าเว็บโชว์ตรง ๆ)
   * - การเข้าพักย้อนหลัง 14 ครั้ง + รีวิว (เฉลี่ย ~4.6) ผูกกับ property นี้
   * - website_sites สถานะ PUBLISHED — เนื้อหา/ธีม/SEO ผ่าน sanitize* ก่อนเขียนเสมอ
   * ไม่สร้างเว็บให้ SUB-003 (seaside) — ต้องว่างไว้ทดสอบ wizard สร้างเว็บ
   */
  private async seedMountainViewWebsite(): Promise<void> {
    this.logger.log('🌐 Seeding Mountain View hotel website...');

    try {
      const tenant = await this.prisma.tenants.findFirst({
        where: { name: 'Mountain View Resort (Premium Test)' },
        select: { id: true },
      });
      if (!tenant) {
        this.logger.warn('  ⚠️ Mountain View tenant not found, skipping website');
        return;
      }
      const property = await this.prisma.property.findFirst({
        where: { tenantId: tenant.id, isDefault: true, deletedAt: null },
      });
      if (!property) {
        this.logger.warn('  ⚠️ Mountain View property not found, skipping website');
        return;
      }
      if (await this.prisma.websiteSite.findFirst({ where: { propertyId: property.id } })) {
        this.logger.log('  ⊙ Website already exists for Mountain View');
        return;
      }

      // ── ข้อมูลที่พัก/ที่อยู่ (หน้าเว็บอ่านจาก property + tenants) ──
      const updatedProperty = await this.prisma.property.update({
        where: { id: property.id },
        data: {
          name: MOUNTAIN_VIEW_PROPERTY.name,
          location: MOUNTAIN_VIEW_PROPERTY.location,
          description: MOUNTAIN_VIEW_PROPERTY.description,
        },
      });
      await this.prisma.tenants.update({
        where: { id: tenant.id },
        data: {
          address: MOUNTAIN_VIEW_PROPERTY.tenantAddress,
          district: MOUNTAIN_VIEW_PROPERTY.district,
          province: MOUNTAIN_VIEW_PROPERTY.province,
          postal_code: MOUNTAIN_VIEW_PROPERTY.postalCode,
          description: MOUNTAIN_VIEW_PROPERTY.description,
        },
      });

      // ── การเข้าพักย้อนหลัง + รีวิว ──
      const rooms = await this.prisma.room.findMany({
        where: { tenantId: tenant.id, propertyId: property.id },
        select: { id: true, type: true, price: true },
      });
      if (rooms.length === 0) {
        this.logger.warn('  ⚠️ Mountain View has no rooms, skipping website');
        return;
      }

      const today = new Date();
      const featuredReviewIds: string[] = [];
      let reviewCount = 0;

      for (const seed of MOUNTAIN_VIEW_REVIEWS) {
        const room = rooms.find((r) => r.type === seed.roomType) ?? rooms[0];

        // วันที่แบบ date-only (UTC midnight) + เวลาเช็คอิน/เอาท์มาตรฐานไทย — เหมือน seedDemoBookings
        const checkInBase = new Date(today);
        checkInBase.setUTCDate(checkInBase.getUTCDate() - seed.daysAgo);
        const checkInStr = checkInBase.toISOString().split('T')[0];
        const checkOutBase = new Date(checkInBase);
        checkOutBase.setUTCDate(checkOutBase.getUTCDate() + seed.nights);
        const checkOutStr = checkOutBase.toISOString().split('T')[0];
        const scheduledCheckIn = buildBangkokDateTime(checkInStr, DEFAULT_CHECK_IN_TIME);
        const scheduledCheckOut = buildBangkokDateTime(checkOutStr, DEFAULT_CHECK_OUT_TIME);
        const totalPrice = Number(room.price) * seed.nights;

        const guest = await this.prisma.guest.create({
          data: {
            tenantId: tenant.id,
            firstName: seed.firstName,
            lastName: seed.lastName,
            email: seed.email,
            nationality: seed.nationality,
          },
        });

        const booking = await this.prisma.booking.create({
          data: {
            tenantId: tenant.id,
            property: { connect: { id: property.id } },
            room: { connect: { id: room.id } },
            guest: { connect: { id: guest.id } },
            guestFirstName: seed.firstName,
            guestLastName: seed.lastName,
            guestEmail: seed.email,
            checkIn: new Date(`${checkInStr}T00:00:00.000Z`),
            checkOut: new Date(`${checkOutStr}T00:00:00.000Z`),
            scheduledCheckIn,
            scheduledCheckOut,
            actualCheckIn: scheduledCheckIn,
            actualCheckOut: scheduledCheckOut,
            status: 'checked_out',
            totalPrice,
            grandTotal: totalPrice,
            amountPaid: totalPrice,
            paymentStatus: 'paid',
            paymentMethod: 'credit_card',
            adults: 2,
            numberOfGuests: 2,
            source: 'website',
            notes: 'Demo stay created by seeder (website reviews)',
          },
        });

        // รีวิวเขียนหลังเช็คเอาท์ 1 วัน
        const reviewAt = new Date(scheduledCheckOut.getTime() + 24 * 60 * 60 * 1000);
        const review = await this.prisma.review.create({
          data: {
            tenantId: tenant.id,
            bookingId: booking.id,
            rating: seed.rating,
            comment: seed.comment,
            createdAt: reviewAt,
            updatedAt: reviewAt,
          },
        });
        reviewCount++;
        if (seed.featured && seed.rating === 5) featuredReviewIds.push(review.id);
      }

      // ── เว็บไซต์ (เนื้อหาผ่าน sanitizer ให้ตรงกับที่ editor/API เขียนจริง) ──
      const hotelName = updatedProperty.name;
      const content = sanitizeSiteContent(
        buildMountainViewContent({
          featuredReviewIds,
          phone: updatedProperty.phone,
          email: updatedProperty.email,
        }),
        hotelName,
      );
      const theme = sanitizeTheme(MOUNTAIN_VIEW_THEME, 'classic');
      const seo = sanitizeSeo(MOUNTAIN_VIEW_SEO, hotelName);
      const asJson = <T>(v: T): Prisma.InputJsonValue => v as unknown as Prisma.InputJsonValue;

      const site = await this.prisma.websiteSite.create({
        data: {
          tenantId: tenant.id,
          propertyId: property.id,
          slug: 'mountain-view',
          status: 'PUBLISHED',
          templateKey: 'classic',
          defaultLang: 'th',
          theme: asJson(theme),
          seo: asJson(seo),
          draftContent: asJson(content),
          publishedContent: asJson(content),
          publishedTheme: asJson(theme),
          publishedSeo: asJson(seo),
          publishedAt: new Date(),
        },
      });

      // บัญชีรับเงินของโรงแรมเอง — เว็บใช้ PromptPay default ของ property สร้าง QR ให้แขก
      // (เบอร์ทดสอบ ไม่ใช่บัญชีจริง; PROMPTPAY_ID ใน env เป็นของแพลตฟอร์ม ห้ามใช้รับเงินแขก)
      if (!(await this.prisma.paymentAccount.findFirst({ where: { propertyId: property.id, kind: 'promptpay' } }))) {
        await this.prisma.paymentAccount.create({
          data: {
            propertyId: property.id,
            kind: 'promptpay',
            label: 'PromptPay หน้าเว็บ',
            promptpayId: '0812345678',
            accountName: MOUNTAIN_VIEW_PROPERTY.name,
            isDefault: true,
          },
        });
      }

      this.logger.log(
        `  ✓ Website ${site.slug} (${site.id}) + ${reviewCount} reviews, ${featuredReviewIds.length} featured`,
      );
    } catch (error) {
      this.logger.warn(`  ⚠️ Error seeding Mountain View website: ${(error as Error).message}`);
    }
  }

  /**
   * 🔟 Seed Hotel Staff (User table → login ผ่าน /login)
   * สร้างพนักงานตำแหน่งต่างๆ ให้แต่ละโรงแรม
   */
  private async seedHotelStaff(): Promise<void> {
    this.logger.log('👷 Seeding Hotel Staff (User table)...');

    // ดึง tenant ทั้งหมดที่มีอยู่
    const allTenants = await this.findHotelTenants();

    if (allTenants.length === 0) {
      this.logger.warn('  ⚠️ No tenants found, skipping hotel staff seeding');
      return;
    }

    // Staff templates สำหรับแต่ละโรงแรม - Reduced to only core roles
    const staffTemplates = [
      {
        role: 'manager',
        positionNameEn: 'General Manager',
        departmentCode: 'MGT',
        firstName: 'Michael',
        lastName: 'Manager',
      },
      {
        role: 'receptionist',
        positionNameEn: 'Front Desk Agent (Day Shift)',
        departmentCode: 'FO',
        firstName: 'Sarah',
        lastName: 'Reception',
      },
    ];

    const defaultPassword = process.env.SEED_STAFF_PASSWORD || 'StaffDev@2026!';
    const hashedPassword = await bcrypt.hash(defaultPassword, 10);
    let staffCount = 0;

    // Only seed staff for the first 2 tenants to keep user count low
    const tenantsToSeedStaff = allTenants.slice(0, 2);

    for (const tenant of tenantsToSeedStaff) {
      // Extract English name from parentheses if exists, or just use first 10 chars of name
      const match = tenant.name.match(/\(([^)]+)\)/);
      const engName = match ? match[1] : tenant.name;
      const tenantSlug = engName
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '')
        .substring(0, 10);

      this.logger.log(`  🏨 ${tenant.name}:`);

      const defaultProperty = await this.prisma.property.findFirst({
        where: { tenantId: tenant.id },
      });

      for (let i = 0; i < staffTemplates.length; i++) {
        const tpl = staffTemplates[i];
        const firstName = tpl.firstName;
        const lastName = tpl.lastName;
        const emailPrefix = `${tpl.role}${i > 0 ? i : ''}`;
        const email = `${emailPrefix}.${tenantSlug}@hotel.test`;

        try {
          const existingUser = await this.prisma.$queryRaw`
            SELECT id FROM users WHERE email = ${email} LIMIT 1
          `;

          if (Array.isArray(existingUser) && existingUser.length === 0) {
            const userId = uuidv4();
            await this.prisma.$executeRaw`
              INSERT INTO users (id, email, password, firstName, lastName, role, status, tenantId, createdAt, updatedAt)
              VALUES (
                ${userId},
                ${email},
                ${hashedPassword},
                ${firstName},
                ${lastName},
                ${tpl.role},
                'active',
                ${tenant.id},
                NOW(),
                NOW()
              )
            `;

            // สร้าง Employee record ด้วย
            try {
              const empCode = `EMP-${String(staffCount + 1).padStart(4, '0')}`;

              // Fetch department and position properly from HR master data
              let deptId = null;
              let posId = null;

              const dept = await (this.prisma.hrDepartment as any).findFirst({
                where: { tenantId: tenant.id, code: tpl.departmentCode },
              });
              if (dept) {
                deptId = dept.id;
                const pos = await (this.prisma.hrPosition as any).findFirst({
                  where: { tenantId: tenant.id, departmentId: deptId, nameEn: tpl.positionNameEn },
                });
                if (pos) {
                  posId = pos.id;
                }
              }

              await this.prisma.$executeRaw`
                INSERT INTO employees (id, tenantId, propertyId, firstName, lastName, email, employeeCode, department, position, departmentId, positionId, startDate, createdAt, updatedAt)
                VALUES (
                  UUID(),
                  ${tenant.id},
                  ${defaultProperty?.id || null},
                  ${firstName},
                  ${lastName},
                  ${email},
                  ${empCode},
                  ${dept ? dept.name : tpl.departmentCode},
                  ${posId ? tpl.positionNameEn : tpl.positionNameEn},
                  ${deptId},
                  ${posId},
                  '2024-01-01',
                  NOW(),
                  NOW()
                )
              `;
            } catch (err: any) {
              this.logger.warn(
                `    ⚠️  Could not create employee for staff (${email}): ${err.message}`,
              );
            }

            staffCount++;
          }
        } catch (error) {
          this.logger.warn(`    ⚠️  Could not create staff ${email}: ${error.message}`);
        }
      }

      this.logger.log(`    ✓ Staff created for ${tenant.name}`);
    }

    this.logger.log('');
    this.logger.log(`  Total staff created: ${staffCount}`);
    this.logger.log('');
    this.logger.log('══════════════════════════════════════════════════════');
    this.logger.log('🔑 Test Login Credentials:');
    this.logger.log('──────────────────────────────────────────────────────');
    this.logger.log('');
    this.logger.log('  📌 Platform Admin Login → POST /api/v1/auth/admin/login');
    this.logger.log('  ─────────────────────────────────────────────────');
    this.logger.log('  admin@hotelservices.com    / Admin@123     (Super Admin)');
    this.logger.log('  finance@hotelservices.com  / Finance@123   (Finance Admin)');
    this.logger.log('  support@hotelservices.com  / Support@123   (Support Admin)');
    this.logger.log('  ⚠️  Admin ต้อง login ผ่าน /auth/admin/login เท่านั้น!');
    this.logger.log('');
    this.logger.log('  📌 Hotel Owner/Staff Login → POST /api/v1/auth/login');
    this.logger.log('  ─────────────────────────────────────────────────');
    this.logger.log('  ⚠️  เฉพาะ subscription customers เท่านั้น (ห้าม admin roles)');
    this.logger.log('');
    this.logger.log('  🏨 Demo Hotel Owners:');
    this.logger.log('  premium.test@email.com      (Mountain View - Premium)');
    this.logger.log('  somchai@email.com           (Sukjai Hotel)');
    this.logger.log('  seaside@email.com           (Seaside Stay)');
    this.logger.log('  garden@email.com            (Garden Resort)');
    this.logger.log('  🏕️  premium.camp@email.com   (Pine Valley Camp - Camp Plus)');
    this.logger.log('  📌 Password: ดูที่ SEED_DEFAULT_PASSWORD ใน .env (ไม่แสดง log)');
    this.logger.log('');
    this.logger.log('  👷 Hotel Staff:');
    this.logger.log(`  manager*.hotel.test        (General Manager)`);
    this.logger.log(`  receptionist*.hotel.test   (Front Desk Agent)`);
    this.logger.log(`  📌 Staff password: ดูที่ SEED_STAFF_PASSWORD ใน .env (ไม่แสดง log)`);
    this.logger.log('');
    this.logger.log('  👥 Demo Guests (for booking tests):');
    this.logger.log('  somchai.jaidia@example.com (Somchai Jaidee - Thailand)');
    this.logger.log('  somying.suyyam@example.com (Somying Suyyam - Thailand)');
    this.logger.log('  michael.johnson@example.com (Michael Johnson - United States)');
    this.logger.log('');
    this.logger.log('  📊 Demo Data Summary:');
    this.logger.log('  - Subscription Plans: 3 (Starter, Professional, Enterprise)');
    this.logger.log('  - Features/Add-ons: 11 available modules');
    this.logger.log('  - Sample Hotels: 4 with various statuses');
    this.logger.log('  - Premium User: 1 (Mountain View - all add-ons)');
    this.logger.log('  - Demo Guests: 10 (Thai + International names)');
    this.logger.log('  - Sample Bookings: 10-20 (mix of statuses)');
    this.logger.log('  - Hotel Staff: 4 total (manager & receptionist for top 2 hotels)');
    this.logger.log('');
    this.logger.log('══════════════════════════════════════════════════════');
  }

  /**
   * 🧹 Seed Operational Staff (staff table → ทะเบียนพนักงานที่หน้ามอบหมายงานอ่าน)
   *
   * `staff` เป็นคนละตารางกับ `users` (บัญชีล็อกอิน) และ `employees` (ประวัติ HR)
   * ถ้าไม่หว่านตารางนี้ หน้ามอบหมายงานแม่บ้าน/ซ่อมบำรุงจะว่างเปล่าบน DB ใหม่ทุกครั้ง
   *
   * หว่านให้ครบทั้งสองเคสที่ระบบต้องรองรับ:
   *  - **ต่อ HR**: แถวทะเบียนผูก FK `employeeId` → `employees.id` และบัญชีล็อกอินผูกกลับ
   *    ด้วย `metadata.hrEmployeeId` + `users.employeeId` = รหัสพนักงาน
   *  - **ไม่ต่อ HR**: บัญชีล็อกอินที่ไม่มีประวัติ HR เลย แต่ยังมีแถวทะเบียนของตัวเอง
   *    (สภาพเดียวกับที่ปุ่ม "ซิงก์จากบัญชีผู้ใช้" สร้างให้)
   */
  private async seedOperationalStaff(): Promise<void> {
    this.logger.log('🧹 Seeding Operational Staff (staff table)...');

    const allTenants = await this.findHotelTenants();
    if (allTenants.length === 0) {
      this.logger.warn('  ⚠️ No tenants found, skipping operational staff seeding');
      return;
    }

    // แผนก HK/ENG ใน HR → บทบาทในทะเบียนปฏิบัติการ
    const rosterPlan = [
      { deptCode: 'HK', role: 'housekeeper', department: 'housekeeping', take: 4, accounts: 2 },
      { deptCode: 'ENG', role: 'technician', department: 'maintenance', take: 3, accounts: 1 },
    ] as const;

    // ผู้ใช้ระบบเทอร์มินัลใช้ role คนละคำกับทะเบียน (maintenance ↔ technician)
    const terminalRoleFor: Record<string, string> = {
      housekeeper: 'housekeeper',
      technician: 'maintenance',
    };
    const terminalPermissions: Record<string, string[]> = {
      housekeeper: ['housekeeping.view', 'housekeeping.manage', 'rooms.view'],
      maintenance: ['maintenance.view', 'maintenance.manage', 'rooms.view'],
    };

    const defaultPassword = process.env.SEED_STAFF_PASSWORD || 'StaffDev@2026!';
    const hashedPassword = await bcrypt.hash(defaultPassword, 10);
    const allowedSystems = JSON.stringify(['main', 'hotel-terminal']);

    let rosterCount = 0;
    let accountCount = 0;

    /** สร้างบัญชีล็อกอินถ้ายังไม่มี — email ของ users เป็น unique ทั้งระบบ */
    const createLogin = async (params: {
      tenantId: string;
      email: string;
      firstName: string;
      lastName: string;
      terminalRole: string;
      employeeCode: string | null;
      hrEmployeeId: string | null;
    }): Promise<void> => {
      const existing = await this.prisma.$queryRaw`
        SELECT id FROM users WHERE email = ${params.email} LIMIT 1
      `;
      if (Array.isArray(existing) && existing.length > 0) return;

      const metadata = JSON.stringify({
        hrEmployeeId: params.hrEmployeeId,
        propertyId: null,
        permissions: terminalPermissions[params.terminalRole] ?? [],
      });
      await this.prisma.$executeRaw`
        INSERT INTO users (id, email, password, firstName, lastName, role, status, tenantId, employeeId, allowedSystems, metadata, createdAt, updatedAt)
        VALUES (
          ${uuidv4()}, ${params.email}, ${hashedPassword}, ${params.firstName}, ${params.lastName},
          ${params.terminalRole}, 'active', ${params.tenantId}, ${params.employeeCode},
          ${allowedSystems}, ${metadata}, NOW(), NOW()
        )
      `;
      accountCount++;
    };

    /** สร้างแถวทะเบียนถ้ายังไม่มี — employeeId เป็น unique ห้ามผูกซ้ำคน */
    const createRosterRow = async (params: {
      tenantId: string;
      firstName: string;
      lastName: string;
      email: string;
      phone: string | null;
      role: string;
      department: string;
      employeeCode: string | null;
      hrEmployeeId: string | null;
    }): Promise<boolean> => {
      const existing = await this.prisma.$queryRaw`
        SELECT id FROM staff WHERE tenantId = ${params.tenantId} AND email = ${params.email} LIMIT 1
      `;
      if (Array.isArray(existing) && existing.length > 0) return false;

      if (params.hrEmployeeId) {
        const linked = await this.prisma.$queryRaw`
          SELECT id FROM staff WHERE employeeId = ${params.hrEmployeeId} LIMIT 1
        `;
        if (Array.isArray(linked) && linked.length > 0) return false;
      }

      await this.prisma.$executeRaw`
        INSERT INTO staff (id, tenantId, firstName, lastName, email, phone, role, department, employeeCode, status, employeeId, createdAt, updatedAt)
        VALUES (
          ${uuidv4()}, ${params.tenantId}, ${params.firstName}, ${params.lastName}, ${params.email},
          ${params.phone}, ${params.role}, ${params.department}, ${params.employeeCode}, 'active',
          ${params.hrEmployeeId}, NOW(3), NOW(3)
        )
      `;
      rosterCount++;
      return true;
    };

    for (const tenant of allTenants) {
      const match = tenant.name.match(/\(([^)]+)\)/);
      const engName = match ? match[1] : tenant.name;
      const tenantSlug = engName
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '')
        .substring(0, 10);

      for (const plan of rosterPlan) {
        let employees: Array<{
          id: string;
          firstName: string;
          lastName: string;
          email: string;
          phone: string | null;
          employeeCode: string | null;
        }> = [];
        try {
          employees = (await this.prisma.$queryRaw`
            SELECT e.id, e.firstName, e.lastName, e.email, e.phone, e.employeeCode
            FROM employees e
            JOIN hr_departments d ON e.departmentId = d.id
            WHERE e.tenantId = ${tenant.id} AND d.code = ${plan.deptCode}
            ORDER BY e.employeeCode
            LIMIT ${plan.take}
          `) as typeof employees;
        } catch (error: any) {
          this.logger.warn(
            `    ⚠️  Could not read ${plan.deptCode} employees for ${tenant.name}: ${error.message}`,
          );
          continue;
        }

        for (let i = 0; i < employees.length; i++) {
          const employee = employees[i];
          try {
            await createRosterRow({
              tenantId: tenant.id,
              firstName: employee.firstName,
              lastName: employee.lastName,
              email: employee.email,
              phone: employee.phone ?? null,
              role: plan.role,
              department: plan.department,
              employeeCode: employee.employeeCode ?? null,
              hrEmployeeId: employee.id,
            });

            // ให้บางคนล็อกอินเข้าเทอร์มินัลได้จริง จะได้ทดสอบสายงานครบวง
            if (i < plan.accounts) {
              await createLogin({
                tenantId: tenant.id,
                email: employee.email,
                firstName: employee.firstName,
                lastName: employee.lastName,
                terminalRole: terminalRoleFor[plan.role],
                employeeCode: employee.employeeCode ?? null,
                hrEmployeeId: employee.id,
              });
            }
          } catch (error: any) {
            this.logger.warn(
              `    ⚠️  Could not seed roster row for ${employee.email}: ${error.message}`,
            );
          }
        }
      }

      // เคส "ไม่เชื่อมระบบ HR": บัญชีแม่บ้านที่ไม่มีประวัติ HR แต่ยังมีแถวทะเบียนของตัวเอง
      const standaloneEmail = `housekeeper.${tenantSlug}@hotel.test`;
      try {
        await createLogin({
          tenantId: tenant.id,
          email: standaloneEmail,
          firstName: 'มาลี',
          lastName: 'ขยันงาน',
          terminalRole: 'housekeeper',
          employeeCode: `HK-LOCAL-${tenantSlug.toUpperCase().substring(0, 4)}`,
          hrEmployeeId: null,
        });
        await createRosterRow({
          tenantId: tenant.id,
          firstName: 'มาลี',
          lastName: 'ขยันงาน',
          email: standaloneEmail,
          phone: null,
          role: 'housekeeper',
          department: 'housekeeping',
          employeeCode: `HK-LOCAL-${tenantSlug.toUpperCase().substring(0, 4)}`,
          hrEmployeeId: null,
        });
      } catch (error: any) {
        this.logger.warn(
          `    ⚠️  Could not seed standalone housekeeper for ${tenant.name}: ${error.message}`,
        );
      }
    }

    this.logger.log(`  ✓ Operational roster rows created: ${rosterCount}`);
    this.logger.log(`  ✓ Terminal login accounts created: ${accountCount}`);
  }

  /**
   * 🏢 Seed HR Master Data สำหรับ Demo Tenants
   * - แผนก (Departments)
   * - ตำแหน่งงาน (Positions)
   * - ประเภทการลา (Leave Types)
   * - กะการทำงาน (Shift Types)
   * - ประเภทเบี้ยเลี้ยง (Allowance Types)
   * - ประเภทการหักเงิน (Deduction Types)
   */
  async seedHrMasterData(): Promise<void> {
    this.logger.log('👥 Seeding HR Master Data...');

    const allTenants = await this.tenantsService.findAll();
    if (allTenants.length === 0) {
      this.logger.warn('  ⚠️ No tenants found, skipping HR master data seeding');
      return;
    }

    // ─── ข้อมูลแผนก (Hotel Department Master Data) ─────────────────────────
    const departmentTemplates = [
      {
        name: 'ฝ่ายต้อนรับ',
        nameEn: 'Front Office',
        code: 'FO',
        color: '#8B5CF6',
        sortOrder: 1,
        description: 'บริการต้อนรับแขก เช็คอิน/เช็คเอาท์ คอนเซียจ',
      },
      {
        name: 'ฝ่ายซ่อมบำรุง / ทำความสะอาด',
        nameEn: 'Housekeeping & Maintenance',
        code: 'HK',
        color: '#10B981',
        sortOrder: 2,
        description: 'ทำความสะอาดห้องพัก พื้นที่ส่วนกลาง ซักรีด และซ่อมบำรุงทั่วไป',
      },
      {
        name: 'ฝ่ายอาหารและเครื่องดื่ม',
        nameEn: 'Food & Beverage',
        code: 'FB',
        color: '#F59E0B',
        sortOrder: 3,
        description: 'ร้านอาหาร บาร์ รูมเซอร์วิส จัดเลี้ยง',
      },
      {
        name: 'ฝ่ายวิศวกรรม',
        nameEn: 'Engineering',
        code: 'ENG',
        color: '#EF4444',
        sortOrder: 4,
        description: 'บำรุงรักษา ระบบไฟฟ้า ประปา HVAC ไอที',
      },
      {
        name: 'ฝ่ายทรัพยากรบุคคล',
        nameEn: 'Human Resources',
        code: 'HR',
        color: '#EC4899',
        sortOrder: 5,
        description: 'สรรหา ฝึกอบรม เงินเดือน สวัสดิการ',
      },
      {
        name: 'ฝ่ายการเงินและบัญชี',
        nameEn: 'Finance & Accounting',
        code: 'FIN',
        color: '#06B6D4',
        sortOrder: 6,
        description: 'บัญชี การเงิน จัดซื้อ คลังสินค้า',
      },
      {
        name: 'ฝ่ายขายและการตลาด',
        nameEn: 'Sales & Marketing',
        code: 'SM',
        color: '#F97316',
        sortOrder: 7,
        description: 'ขาย การตลาด ประชาสัมพันธ์ OTA จัดการ',
      },
      {
        name: 'ฝ่ายรักษาความปลอดภัย',
        nameEn: 'Security',
        code: 'SEC',
        color: '#6B7280',
        sortOrder: 8,
        description: 'รักษาความปลอดภัย ควบคุมการเข้าออก',
      },
      {
        name: 'ฝ่ายสปาและนันทนาการ',
        nameEn: 'Spa & Recreation',
        code: 'SPA',
        color: '#A78BFA',
        sortOrder: 9,
        description: 'สปา ฟิตเนส สระว่ายน้ำ กิจกรรมแขก',
      },
      {
        name: 'ฝ่ายบริหาร',
        nameEn: 'Management',
        code: 'MGT',
        color: '#1D4ED8',
        sortOrder: 10,
        description: 'ผู้บริหารระดับสูง ผู้จัดการทั่วไป',
      },
      // ─── แผนกของระบบย่อยอื่น (นอกเหนือจากงานโรงแรม) ─────────────────────
      {
        name: 'ฝ่ายคลังสินค้า',
        nameEn: 'Warehouse & Inventory',
        code: 'INV',
        color: '#0EA5E9',
        sortOrder: 11,
        description: 'รับ-จ่ายสินค้า ตรวจนับสต๊อก จัดการคลังและ Lots',
      },
      {
        name: 'ฝ่ายจัดซื้อ',
        nameEn: 'Procurement',
        code: 'PROC',
        color: '#14B8A6',
        sortOrder: 12,
        description: 'จัดซื้อจัดหา ขอใบเสนอราคา ออก PO ดูแลผู้ขาย',
      },
      {
        name: 'ฝ่ายต้นทุนและควบคุม',
        nameEn: 'Cost Control',
        code: 'COST',
        color: '#7C3AED',
        sortOrder: 13,
        description: 'วิเคราะห์ต้นทุน ควบคุมงบ ต้นทุนวัตถุดิบและการดำเนินงาน',
      },
      {
        name: 'ฝ่ายร้านอาหาร (POS)',
        nameEn: 'Restaurant Operations',
        code: 'POS',
        color: '#F43F5E',
        sortOrder: 14,
        description: 'ปฏิบัติการร้านอาหาร ครัว เสิร์ฟ และระบบ POS',
      },
    ];

    // ─── ข้อมูลตำแหน่งงานตามแผนก ────────────────────────────────────────────
    const positionTemplates: Record<
      string,
      Array<{ name: string; nameEn: string; level: number; sortOrder: number }>
    > = {
      FO: [
        { name: 'ผู้จัดการฝ่ายต้อนรับ', nameEn: 'Front Office Manager', level: 8, sortOrder: 1 },
        { name: 'ผู้จัดการเวร', nameEn: 'Duty Manager', level: 7, sortOrder: 2 },
        {
          name: 'พนักงานต้อนรับ (กะกลางวัน)',
          nameEn: 'Front Desk Agent (Day Shift)',
          level: 4,
          sortOrder: 3,
        },
        { name: 'พนักงานต้อนรับ (กะกลางคืน)', nameEn: 'Night Auditor', level: 4, sortOrder: 4 },
        { name: 'คอนเซียจ', nameEn: 'Concierge', level: 5, sortOrder: 5 },
        { name: 'หัวหน้าพนักงานยกกระเป๋า', nameEn: 'Bell Captain', level: 5, sortOrder: 6 },
        { name: 'พนักงานยกกระเป๋า', nameEn: 'Bellman', level: 3, sortOrder: 7 },
        { name: 'เจ้าหน้าที่ Reception', nameEn: 'Reservation Agent', level: 4, sortOrder: 8 },
        {
          name: 'เจ้าหน้าที่ Guest Relations',
          nameEn: 'Guest Relations Officer',
          level: 5,
          sortOrder: 9,
        },
      ],
      HK: [
        { name: 'หัวหน้าแม่บ้าน', nameEn: 'Executive Housekeeper', level: 8, sortOrder: 1 },
        { name: 'ผู้ช่วยหัวหน้าแม่บ้าน', nameEn: 'Assistant Housekeeper', level: 7, sortOrder: 2 },
        { name: 'หัวหน้าชั้น', nameEn: 'Floor Supervisor', level: 6, sortOrder: 3 },
        { name: 'แม่บ้านห้องพัก', nameEn: 'Room Attendant', level: 3, sortOrder: 4 },
        { name: 'พนักงานซักรีด', nameEn: 'Laundry Attendant', level: 3, sortOrder: 5 },
        {
          name: 'พนักงานทำความสะอาดพื้นที่ส่วนกลาง',
          nameEn: 'Public Area Cleaner',
          level: 2,
          sortOrder: 6,
        },
        { name: 'แม่บ้านหัวหน้าโซน', nameEn: 'Zone Housekeeper', level: 5, sortOrder: 7 },
      ],
      FB: [
        { name: 'ผู้จัดการอาหารและเครื่องดื่ม', nameEn: 'F&B Manager', level: 8, sortOrder: 1 },
        { name: 'ผู้จัดการร้านอาหาร', nameEn: 'Restaurant Manager', level: 7, sortOrder: 2 },
        { name: 'พ่อครัวใหญ่', nameEn: 'Head Chef', level: 8, sortOrder: 3 },
        { name: 'พ่อครัวแต่ละส่วน', nameEn: 'Chef de Partie', level: 6, sortOrder: 4 },
        { name: 'พ่อครัวผู้ช่วย', nameEn: 'Commis Chef', level: 4, sortOrder: 5 },
        { name: 'บาริสต้า', nameEn: 'Barista', level: 4, sortOrder: 6 },
        { name: 'บาร์เทนเดอร์', nameEn: 'Bartender', level: 4, sortOrder: 7 },
        { name: 'พนักงานเสิร์ฟ', nameEn: 'Waiter / Waitress', level: 3, sortOrder: 8 },
        { name: 'แคชเชียร์ร้านอาหาร', nameEn: 'F&B Cashier', level: 3, sortOrder: 9 },
        { name: 'พนักงานรูมเซอร์วิส', nameEn: 'Room Service Attendant', level: 3, sortOrder: 10 },
      ],
      ENG: [
        { name: 'หัวหน้าวิศวกร', nameEn: 'Chief Engineer', level: 8, sortOrder: 1 },
        { name: 'ผู้ช่วยวิศวกร', nameEn: 'Assistant Engineer', level: 7, sortOrder: 2 },
        { name: 'ช่างไฟฟ้า', nameEn: 'Electrician', level: 5, sortOrder: 3 },
        { name: 'ช่างประปา', nameEn: 'Plumber', level: 5, sortOrder: 4 },
        { name: 'ช่างปรับอากาศ (HVAC)', nameEn: 'HVAC Technician', level: 5, sortOrder: 5 },
        { name: 'ช่างเทคนิคไอที', nameEn: 'IT Technician', level: 6, sortOrder: 6 },
        { name: 'ช่างทั่วไป', nameEn: 'General Maintenance', level: 3, sortOrder: 7 },
      ],
      HR: [
        { name: 'ผู้จัดการฝ่าย HR', nameEn: 'HR Manager', level: 8, sortOrder: 1 },
        { name: 'เจ้าหน้าที่ HR', nameEn: 'HR Officer', level: 5, sortOrder: 2 },
        { name: 'เจ้าหน้าที่ฝึกอบรม', nameEn: 'Training Coordinator', level: 5, sortOrder: 3 },
        { name: 'เจ้าหน้าที่เงินเดือน', nameEn: 'Payroll Officer', level: 5, sortOrder: 4 },
        { name: 'เจ้าหน้าที่สรรหาบุคลากร', nameEn: 'Recruitment Officer', level: 5, sortOrder: 5 },
      ],
      FIN: [
        { name: 'ผู้ควบคุมการเงิน', nameEn: 'Financial Controller', level: 9, sortOrder: 1 },
        { name: 'หัวหน้าบัญชี', nameEn: 'Chief Accountant', level: 8, sortOrder: 2 },
        { name: 'นักบัญชี', nameEn: 'Accountant', level: 6, sortOrder: 3 },
        { name: 'เจ้าหน้าที่จัดซื้อ', nameEn: 'Purchasing Officer', level: 5, sortOrder: 4 },
        { name: 'เจ้าหน้าที่คลังสินค้า', nameEn: 'Store Keeper', level: 4, sortOrder: 5 },
      ],
      SM: [
        { name: 'ผู้จัดการฝ่ายขาย', nameEn: 'Sales Manager', level: 8, sortOrder: 1 },
        { name: 'เจ้าหน้าที่ขาย', nameEn: 'Sales Executive', level: 6, sortOrder: 2 },
        { name: 'เจ้าหน้าที่การตลาด', nameEn: 'Marketing Executive', level: 6, sortOrder: 3 },
        { name: 'เจ้าหน้าที่ประชาสัมพันธ์', nameEn: 'PR Coordinator', level: 5, sortOrder: 4 },
        {
          name: 'เจ้าหน้าที่ Revenue Management',
          nameEn: 'Revenue Manager',
          level: 7,
          sortOrder: 5,
        },
      ],
      SEC: [
        { name: 'ผู้จัดการรักษาความปลอดภัย', nameEn: 'Security Manager', level: 7, sortOrder: 1 },
        {
          name: 'หัวหน้าเวรรักษาความปลอดภัย',
          nameEn: 'Security Supervisor',
          level: 6,
          sortOrder: 2,
        },
        { name: 'พนักงานรักษาความปลอดภัย', nameEn: 'Security Officer', level: 3, sortOrder: 3 },
        { name: 'พนักงานควบคุม CCTV', nameEn: 'CCTV Operator', level: 4, sortOrder: 4 },
      ],
      SPA: [
        { name: 'ผู้จัดการสปา', nameEn: 'Spa Manager', level: 7, sortOrder: 1 },
        { name: 'นักบำบัด/นวดบำบัด', nameEn: 'Therapist', level: 5, sortOrder: 2 },
        { name: 'ผู้ฝึกสอนฟิตเนส', nameEn: 'Fitness Instructor', level: 5, sortOrder: 3 },
        { name: 'พนักงานต้อนรับสปา', nameEn: 'Spa Receptionist', level: 3, sortOrder: 4 },
        { name: 'พนักงานดูแลสระว่ายน้ำ', nameEn: 'Pool Attendant', level: 3, sortOrder: 5 },
      ],
      MGT: [
        { name: 'ผู้จัดการทั่วไป', nameEn: 'General Manager', level: 10, sortOrder: 1 },
        { name: 'ผู้จัดการโรงแรม (Resident)', nameEn: 'Resident Manager', level: 9, sortOrder: 2 },
        { name: 'ผู้อำนวยการฝ่าย', nameEn: 'Director of Operations', level: 9, sortOrder: 3 },
        {
          name: 'ผู้ช่วยผู้จัดการทั่วไป',
          nameEn: 'Assistant General Manager',
          level: 8,
          sortOrder: 4,
        },
      ],
      // ─── ตำแหน่งของระบบย่อยอื่น ───────────────────────────────────────
      INV: [
        { name: 'ผู้จัดการคลังสินค้า', nameEn: 'Warehouse Manager', level: 8, sortOrder: 1 },
        { name: 'หัวหน้าคลัง', nameEn: 'Inventory Supervisor', level: 6, sortOrder: 2 },
        { name: 'เจ้าหน้าที่คลังสินค้า', nameEn: 'Inventory Officer', level: 4, sortOrder: 3 },
        { name: 'พนักงานรับ-จ่ายสินค้า', nameEn: 'Stock Clerk', level: 3, sortOrder: 4 },
      ],
      PROC: [
        { name: 'ผู้จัดการฝ่ายจัดซื้อ', nameEn: 'Procurement Manager', level: 8, sortOrder: 1 },
        { name: 'หัวหน้าจัดซื้อ', nameEn: 'Purchasing Supervisor', level: 6, sortOrder: 2 },
        { name: 'เจ้าหน้าที่จัดซื้อ', nameEn: 'Purchasing Officer', level: 4, sortOrder: 3 },
      ],
      COST: [
        { name: 'ผู้จัดการต้นทุน', nameEn: 'Cost Controller', level: 8, sortOrder: 1 },
        { name: 'นักวิเคราะห์ต้นทุน', nameEn: 'Cost Analyst', level: 5, sortOrder: 2 },
      ],
      POS: [
        { name: 'ผู้จัดการร้านอาหาร', nameEn: 'Restaurant Manager', level: 8, sortOrder: 1 },
        { name: 'หัวหน้าเชฟ', nameEn: 'Head Chef', level: 7, sortOrder: 2 },
        { name: 'เชฟประจำสถานี', nameEn: 'Chef de Partie', level: 5, sortOrder: 3 },
        { name: 'พนักงานเสิร์ฟ', nameEn: 'Waiter/Waitress', level: 3, sortOrder: 4 },
        { name: 'แคชเชียร์ POS', nameEn: 'POS Cashier', level: 3, sortOrder: 5 },
      ],
    };

    // ─── ประเภทการลา ─────────────────────────────────────────────────────────
    const leaveTypeTemplates = [
      {
        name: 'ลาพักร้อน',
        nameEn: 'Annual Leave',
        code: 'ANNUAL',
        maxDaysPerYear: 15,
        isPaid: true,
        requiresDoc: false,
        color: '#10B981',
        sortOrder: 1,
        description: 'ลาพักร้อนประจำปี',
      },
      {
        name: 'ลาป่วย',
        nameEn: 'Sick Leave',
        code: 'SICK',
        maxDaysPerYear: 30,
        isPaid: true,
        requiresDoc: false,
        color: '#EF4444',
        sortOrder: 2,
        description: 'ลาเนื่องจากเจ็บป่วย',
      },
      {
        name: 'ลากิจ',
        nameEn: 'Personal Leave',
        code: 'PERSONAL',
        maxDaysPerYear: 3,
        isPaid: true,
        requiresDoc: false,
        color: '#F59E0B',
        sortOrder: 3,
        description: 'ลากิจส่วนตัว',
      },
      {
        name: 'ลาคลอด',
        nameEn: 'Maternity Leave',
        code: 'MATERNITY',
        maxDaysPerYear: 90,
        isPaid: true,
        requiresDoc: true,
        color: '#EC4899',
        sortOrder: 4,
        description: 'ลาคลอดบุตร (ตามกฎหมายแรงงาน)',
      },
      {
        name: 'ลาเพื่อดูแลภรรยาคลอด',
        nameEn: 'Paternity Leave',
        code: 'PATERNITY',
        maxDaysPerYear: 15,
        isPaid: true,
        requiresDoc: true,
        color: '#3B82F6',
        sortOrder: 5,
        description: 'ลาเพื่อดูแลภรรยาคลอด',
      },
      {
        name: 'ลาแต่งงาน',
        nameEn: 'Marriage Leave',
        code: 'MARRIAGE',
        maxDaysPerYear: 3,
        isPaid: true,
        requiresDoc: true,
        color: '#A78BFA',
        sortOrder: 6,
        description: 'ลาแต่งงาน',
      },
      {
        name: 'ลาไว้ทุกข์',
        nameEn: 'Bereavement Leave',
        code: 'BEREAVEMENT',
        maxDaysPerYear: 3,
        isPaid: true,
        requiresDoc: false,
        color: '#6B7280',
        sortOrder: 7,
        description: 'ลาไว้ทุกข์บุคคลในครอบครัว',
      },
      {
        name: 'ลาอบรม/สัมมนา',
        nameEn: 'Training Leave',
        code: 'TRAINING',
        maxDaysPerYear: null,
        isPaid: true,
        requiresDoc: false,
        color: '#06B6D4',
        sortOrder: 8,
        description: 'ลาเพื่อเข้ารับการอบรมหรือสัมมนา',
      },
      {
        name: 'ลาราชการทหาร',
        nameEn: 'Military Leave',
        code: 'MILITARY',
        maxDaysPerYear: 60,
        isPaid: true,
        requiresDoc: true,
        color: '#78716C',
        sortOrder: 9,
        description: 'ลาราชการทหาร (ตามกฎหมาย)',
      },
      {
        name: 'ลาไม่รับเงินเดือน',
        nameEn: 'Unpaid Leave',
        code: 'UNPAID',
        maxDaysPerYear: null,
        isPaid: false,
        requiresDoc: false,
        color: '#D1D5DB',
        sortOrder: 10,
        description: 'ลาโดยไม่รับเงินเดือน',
      },
    ];

    // ─── กะการทำงาน ──────────────────────────────────────────────────────────
    const shiftTypeTemplates = [
      {
        name: 'กะเช้า',
        nameEn: 'Morning Shift',
        code: 'MORNING',
        startTime: '07:00',
        endTime: '15:00',
        breakMinutes: 60,
        color: '#F59E0B',
        sortOrder: 1,
        description: 'กะทำงานช่วงเช้า 07:00-15:00 น.',
      },
      {
        name: 'กะบ่าย',
        nameEn: 'Afternoon Shift',
        code: 'AFTERNOON',
        startTime: '15:00',
        endTime: '23:00',
        breakMinutes: 60,
        color: '#8B5CF6',
        sortOrder: 2,
        description: 'กะทำงานช่วงบ่าย 15:00-23:00 น.',
      },
      {
        name: 'กะดึก',
        nameEn: 'Night Shift',
        code: 'NIGHT',
        startTime: '23:00',
        endTime: '07:00',
        breakMinutes: 60,
        color: '#1E40AF',
        sortOrder: 3,
        description: 'กะทำงานช่วงดึก 23:00-07:00 น.',
      },
      {
        name: 'เวลาทำการปกติ',
        nameEn: 'Office Hours',
        code: 'OFFICE',
        startTime: '09:00',
        endTime: '18:00',
        breakMinutes: 60,
        color: '#10B981',
        sortOrder: 4,
        description: 'เวลาทำการสำนักงาน 09:00-18:00 น.',
      },
      {
        name: 'กะแยก (Split Shift)',
        nameEn: 'Split Shift',
        code: 'SPLIT',
        startTime: '06:00',
        endTime: '22:00',
        breakMinutes: 240,
        color: '#EF4444',
        sortOrder: 5,
        description: 'ทำงานช่วงเช้า 06:00-10:00 และช่วงเย็น 18:00-22:00',
      },
      {
        name: 'ยืดหยุ่น',
        nameEn: 'Flexible Hours',
        code: 'FLEXIBLE',
        startTime: '08:00',
        endTime: '17:00',
        breakMinutes: 60,
        color: '#6B7280',
        sortOrder: 6,
        description: 'เวลาทำงานยืดหยุ่นตามตกลง',
      },
    ];

    // ─── ประเภทเบี้ยเลี้ยง ────────────────────────────────────────────────────
    const allowanceTypeTemplates = [
      {
        name: 'เซอร์วิสชาร์จ',
        nameEn: 'Service Charge',
        code: 'SERVICE_CHARGE',
        isTaxable: true,
        sortOrder: 1,
        description: 'ค่าบริการแบ่งให้พนักงาน',
      },
      {
        name: 'ค่าอาหาร',
        nameEn: 'Meal Allowance',
        code: 'MEAL',
        isTaxable: false,
        sortOrder: 2,
        description: 'เบี้ยเลี้ยงค่าอาหาร',
      },
      {
        name: 'ค่าเดินทาง',
        nameEn: 'Transportation Allowance',
        code: 'TRANSPORT',
        isTaxable: false,
        sortOrder: 3,
        description: 'ค่าใช้จ่ายการเดินทาง',
      },
      {
        name: 'ค่าที่พัก',
        nameEn: 'Housing Allowance',
        code: 'HOUSING',
        isTaxable: true,
        sortOrder: 4,
        description: 'เบี้ยเลี้ยงที่พักอาศัย',
      },
      {
        name: 'ค่าโทรศัพท์',
        nameEn: 'Phone Allowance',
        code: 'PHONE',
        isTaxable: false,
        sortOrder: 5,
        description: 'ค่าใช้จ่ายโทรศัพท์',
      },
      {
        name: 'ค่าล่วงเวลา',
        nameEn: 'Overtime Pay',
        code: 'OVERTIME',
        isTaxable: true,
        sortOrder: 6,
        description: 'ค่าจ้างการทำงานล่วงเวลา',
      },
      {
        name: 'เบี้ยกะ',
        nameEn: 'Shift Allowance',
        code: 'SHIFT',
        isTaxable: false,
        sortOrder: 7,
        description: 'เบี้ยเลี้ยงสำหรับการทำงานกะ',
      },
      {
        name: 'โบนัสประจำปี',
        nameEn: 'Annual Bonus',
        code: 'BONUS',
        isTaxable: true,
        sortOrder: 8,
        description: 'โบนัสประจำปีตามผลประกอบการ',
      },
      {
        name: 'ค่าคอมมิชชั่น',
        nameEn: 'Commission',
        code: 'COMMISSION',
        isTaxable: true,
        sortOrder: 9,
        description: 'ค่าคอมมิชชั่นจากการขาย',
      },
    ];

    // ─── ประเภทการหักเงิน ─────────────────────────────────────────────────────
    const deductionTypeTemplates = [
      {
        name: 'ภาษีเงินได้บุคคลธรรมดา',
        nameEn: 'Personal Income Tax',
        code: 'INCOME_TAX',
        isRequired: true,
        sortOrder: 1,
        description: 'ภาษีเงินได้หัก ณ ที่จ่าย (ตามกฎหมาย)',
      },
      {
        name: 'ประกันสังคม',
        nameEn: 'Social Security',
        code: 'SOCIAL_SECURITY',
        isRequired: true,
        sortOrder: 2,
        description: 'เงินสมทบกองทุนประกันสังคม 5% (สูงสุด 750 บาท/เดือน)',
      },
      {
        name: 'กองทุนสำรองเลี้ยงชีพ',
        nameEn: 'Provident Fund',
        code: 'PROVIDENT_FUND',
        isRequired: false,
        sortOrder: 3,
        description: 'เงินสะสมกองทุนสำรองเลี้ยงชีพ',
      },
      {
        name: 'เงินกู้พนักงาน',
        nameEn: 'Employee Loan',
        code: 'EMPLOYEE_LOAN',
        isRequired: false,
        sortOrder: 4,
        description: 'หักคืนเงินกู้จากโรงแรม',
      },
      {
        name: 'หักขาดงาน',
        nameEn: 'Absence Deduction',
        code: 'ABSENCE',
        isRequired: false,
        sortOrder: 5,
        description: 'หักเงินกรณีขาดงานโดยไม่มีเหตุ',
      },
      {
        name: 'หักมาสาย',
        nameEn: 'Late Deduction',
        code: 'LATE',
        isRequired: false,
        sortOrder: 6,
        description: 'หักเงินกรณีมาทำงานสาย',
      },
      {
        name: 'สหกรณ์ออมทรัพย์',
        nameEn: 'Cooperative Savings',
        code: 'COOPERATIVE',
        isRequired: false,
        sortOrder: 7,
        description: 'เงินสะสมสหกรณ์ออมทรัพย์พนักงาน',
      },
    ];

    // ─── Seed สำหรับแต่ละ Tenant ─────────────────────────────────────────────
    for (const tenant of allTenants) {
      this.logger.log(`  🏨 Seeding HR Master Data for: ${tenant.name}`);

      // Seed Departments & Positions
      const departmentMap: Record<string, string> = {};

      for (const deptTemplate of departmentTemplates) {
        try {
          const dept = await this.prisma.hrDepartment.upsert({
            where: { tenantId_code: { tenantId: tenant.id, code: deptTemplate.code } },
            update: {},
            create: {
              tenantId: tenant.id,
              name: deptTemplate.name,
              nameEn: deptTemplate.nameEn,
              code: deptTemplate.code,
              color: deptTemplate.color,
              description: deptTemplate.description,
              isActive: true,
              sortOrder: deptTemplate.sortOrder,
            },
          });
          departmentMap[deptTemplate.code] = dept.id;

          // Seed Positions for this department
          const positionList = positionTemplates[deptTemplate.code] ?? [];
          for (const posTemplate of positionList) {
            await this.prisma.hrPosition.upsert({
              where: {
                id: `${dept.id}-${posTemplate.nameEn.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
              },
              update: {},
              create: {
                id: `${dept.id}-${posTemplate.nameEn.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
                tenantId: tenant.id,
                departmentId: dept.id,
                name: posTemplate.name,
                nameEn: posTemplate.nameEn,
                level: posTemplate.level,
                isActive: true,
                sortOrder: posTemplate.sortOrder,
              },
            });
          }
        } catch {
          // Skip if already exists
        }
      }

      // Seed Leave Types
      for (const lt of leaveTypeTemplates) {
        await this.prisma.hrLeaveType.upsert({
          where: { tenantId_code: { tenantId: tenant.id, code: lt.code } },
          update: {},
          create: { tenantId: tenant.id, ...lt },
        });
      }

      // Seed Shift Types
      for (const st of shiftTypeTemplates) {
        await this.prisma.hrShiftType.upsert({
          where: { tenantId_code: { tenantId: tenant.id, code: st.code } },
          update: {},
          create: { tenantId: tenant.id, ...st },
        });
      }

      // Seed Allowance Types
      for (const at of allowanceTypeTemplates) {
        await this.prisma.hrAllowanceType.upsert({
          where: { tenantId_code: { tenantId: tenant.id, code: at.code } },
          update: {},
          create: { tenantId: tenant.id, ...at, isActive: true },
        });
      }

      // Seed Deduction Types
      for (const dt of deductionTypeTemplates) {
        await this.prisma.hrDeductionType.upsert({
          where: { tenantId_code: { tenantId: tenant.id, code: dt.code } },
          update: {},
          create: { tenantId: tenant.id, ...dt, isActive: true },
        });
      }

      this.logger.log(
        `    ✓ ${departmentTemplates.length} departments, ${leaveTypeTemplates.length} leave types, ${shiftTypeTemplates.length} shifts, ${allowanceTypeTemplates.length} allowances, ${deductionTypeTemplates.length} deductions`,
      );
    }

    this.logger.log('✅ HR Master Data seeded successfully!');
  }

  // ─── HR Seed Data for Mountain View Resort (SUB-002 Premium Account) ─────────

  /**
   * Seed complete HR data for premium.test@email.com (Mountain View Resort).
   * Creates employees with realistic Thai hotel data, attendance records for the
   * current month, and leave requests with mixed statuses — enabling full HR demo
   * without additional manual setup.
   */
  private async seedPremiumHrData(): Promise<void> {
    this.logger.log('👥 Seeding Premium HR Data (Mountain View Resort)...');

    // Find Mountain View Resort by owner email
    const ownerUser = await this.prisma.user.findUnique({
      where: { email: 'premium.test@email.com' },
    });
    if (!ownerUser?.tenantId) {
      this.logger.warn('  ⚠️  premium.test@email.com not found, skipping premium HR seed');
      return;
    }
    const tenantId = ownerUser.tenantId;

    const property = await this.prisma.property.findFirst({
      where: { tenantId },
    });

    // ─── Look up HR master data for this tenant ───────────────────────────────
    const [deptFO, deptHK, deptFB, deptHR, deptENG, deptMGT] = await Promise.all([
      this.prisma.hrDepartment.findUnique({ where: { tenantId_code: { tenantId, code: 'FO' } } }),
      this.prisma.hrDepartment.findUnique({ where: { tenantId_code: { tenantId, code: 'HK' } } }),
      this.prisma.hrDepartment.findUnique({ where: { tenantId_code: { tenantId, code: 'FB' } } }),
      this.prisma.hrDepartment.findUnique({ where: { tenantId_code: { tenantId, code: 'HR' } } }),
      this.prisma.hrDepartment.findUnique({ where: { tenantId_code: { tenantId, code: 'ENG' } } }),
      this.prisma.hrDepartment.findUnique({ where: { tenantId_code: { tenantId, code: 'MGT' } } }),
    ]);

    if (!deptFO || !deptHK || !deptFB || !deptHR) {
      this.logger.warn('  ⚠️  HR departments not found. Run seedHrMasterData first.');
      return;
    }

    // Helper to find position by nameEn in a department
    const findPosition = async (departmentId: string, nameEn: string) =>
      this.prisma.hrPosition.findFirst({ where: { tenantId, departmentId, nameEn } });

    const [posFOM, posFDA, posEHK, posRA, posHRM, posFBM, posChef, posGM, posChiefEng] =
      await Promise.all([
        findPosition(deptFO!.id, 'Front Office Manager'),
        findPosition(deptFO!.id, 'Front Desk Agent (Day Shift)'),
        findPosition(deptHK!.id, 'Executive Housekeeper'),
        findPosition(deptHK!.id, 'Room Attendant'),
        findPosition(deptHR!.id, 'HR Manager'),
        findPosition(deptFB!.id, 'F&B Manager'),
        findPosition(deptFB!.id, 'Chef de Partie'),
        deptMGT ? findPosition(deptMGT.id, 'General Manager') : Promise.resolve(null),
        deptENG ? findPosition(deptENG.id, 'Chief Engineer') : Promise.resolve(null),
      ]);

    // ─── Employee template data ──────────────────────────────────────────────
    const employeeTemplates = [
      {
        code: 'PM-0001',
        firstName: 'วิชัย',
        lastName: 'มณีรัตน์',
        nickname: 'ชัย',
        email: 'wichai.manee@mountain.hotel',
        phone: '081-234-5001',
        department: 'ฝ่ายบริหาร',
        departmentId: deptMGT?.id ?? deptFO!.id,
        position: 'ผู้จัดการทั่วไป',
        positionId: posGM?.id ?? null,
        baseSalary: 85000,
        initialSalary: 65000,
        allowance: 10000,
        overtime: 0,
        positionBonus: 15000,
        bankAccount: '123-4-56789-0',
        bankName: 'KBANK',
        gender: 'MALE',
        dateOfBirth: new Date('1975-03-15'),
        employmentType: 'FULLTIME',
        nationalId: '1100500123456',
        taxId: 'TX-1100500123456',
        socialSecurity: 'SS-1100500123456',
      },
      {
        code: 'PM-0002',
        firstName: 'นภาพร',
        lastName: 'ศรีสมบูรณ์',
        nickname: 'พร',
        email: 'napaporn.sri@mountain.hotel',
        phone: '081-234-5002',
        department: 'ฝ่ายต้อนรับ',
        departmentId: deptFO!.id,
        position: 'ผู้จัดการฝ่ายต้อนรับ',
        positionId: posFOM?.id ?? null,
        baseSalary: 45000,
        initialSalary: 35000,
        allowance: 5000,
        overtime: 0,
        positionBonus: 8000,
        bankAccount: '123-4-56789-1',
        bankName: 'SCB',
        gender: 'FEMALE',
        dateOfBirth: new Date('1985-07-22'),
        employmentType: 'FULLTIME',
        nationalId: '1100500234567',
        taxId: 'TX-1100500234567',
        socialSecurity: 'SS-1100500234567',
      },
      {
        code: 'PM-0003',
        firstName: 'สมชาย',
        lastName: 'ใจดี',
        nickname: 'ชาย',
        email: 'somchai.jaidee@mountain.hotel',
        phone: '081-234-5003',
        department: 'ฝ่ายต้อนรับ',
        departmentId: deptFO!.id,
        position: 'พนักงานต้อนรับ (กะกลางวัน)',
        positionId: posFDA?.id ?? null,
        baseSalary: 18000,
        initialSalary: 15000,
        allowance: 2000,
        overtime: 1500,
        positionBonus: 0,
        bankAccount: '123-4-56789-2',
        bankName: 'BBL',
        gender: 'MALE',
        dateOfBirth: new Date('1995-01-10'),
        employmentType: 'FULLTIME',
        nationalId: '1100500345678',
        taxId: 'TX-1100500345678',
        socialSecurity: 'SS-1100500345678',
      },
      {
        code: 'PM-0004',
        firstName: 'มาลี',
        lastName: 'รักษ์ดี',
        nickname: 'ลี',
        email: 'malee.rakdee@mountain.hotel',
        phone: '081-234-5004',
        department: 'ฝ่ายต้อนรับ',
        departmentId: deptFO!.id,
        position: 'พนักงานต้อนรับ (กะกลางวัน)',
        positionId: posFDA?.id ?? null,
        baseSalary: 17500,
        initialSalary: 15000,
        allowance: 2000,
        overtime: 1000,
        positionBonus: 0,
        bankAccount: '123-4-56789-3',
        bankName: 'KTB',
        gender: 'FEMALE',
        dateOfBirth: new Date('1997-11-05'),
        employmentType: 'FULLTIME',
        nationalId: '1100500456789',
        taxId: 'TX-1100500456789',
        socialSecurity: 'SS-1100500456789',
      },
      {
        code: 'PM-0005',
        firstName: 'รัตนา',
        lastName: 'แม่บ้านดี',
        nickname: 'นา',
        email: 'rattana.maebaan@mountain.hotel',
        phone: '081-234-5005',
        department: 'ฝ่ายแม่บ้าน',
        departmentId: deptHK!.id,
        position: 'หัวหน้าแม่บ้าน',
        positionId: posEHK?.id ?? null,
        baseSalary: 32000,
        initialSalary: 25000,
        allowance: 3000,
        overtime: 0,
        positionBonus: 5000,
        bankAccount: '123-4-56789-4',
        bankName: 'KBANK',
        gender: 'FEMALE',
        dateOfBirth: new Date('1980-06-18'),
        employmentType: 'FULLTIME',
        nationalId: '1100500567890',
        taxId: 'TX-1100500567890',
        socialSecurity: 'SS-1100500567890',
      },
      {
        code: 'PM-0006',
        firstName: 'สุนันท์',
        lastName: 'ทำความสะอาด',
        nickname: 'นัน',
        email: 'sunun.tam@mountain.hotel',
        phone: '081-234-5006',
        department: 'ฝ่ายแม่บ้าน',
        departmentId: deptHK!.id,
        position: 'แม่บ้านห้องพัก',
        positionId: posRA?.id ?? null,
        baseSalary: 13500,
        initialSalary: 12000,
        allowance: 1500,
        overtime: 2000,
        positionBonus: 0,
        bankAccount: '123-4-56789-5',
        bankName: 'GSB',
        gender: 'FEMALE',
        dateOfBirth: new Date('1992-09-28'),
        employmentType: 'FULLTIME',
        nationalId: '1100500678901',
        taxId: 'TX-1100500678901',
        socialSecurity: 'SS-1100500678901',
      },
      {
        code: 'PM-0007',
        firstName: 'ประภา',
        lastName: 'บุคลากรดี',
        nickname: 'ภา',
        email: 'prapa.hr@mountain.hotel',
        phone: '081-234-5007',
        department: 'ฝ่ายทรัพยากรบุคคล',
        departmentId: deptHR!.id,
        position: 'ผู้จัดการฝ่าย HR',
        positionId: posHRM?.id ?? null,
        baseSalary: 38000,
        initialSalary: 30000,
        allowance: 4000,
        overtime: 0,
        positionBonus: 6000,
        bankAccount: '123-4-56789-6',
        bankName: 'SCB',
        gender: 'FEMALE',
        dateOfBirth: new Date('1988-04-12'),
        employmentType: 'FULLTIME',
        nationalId: '1100500789012',
        taxId: 'TX-1100500789012',
        socialSecurity: 'SS-1100500789012',
      },
      {
        code: 'PM-0008',
        firstName: 'อนุชา',
        lastName: 'อาหารดี',
        nickname: 'ชา',
        email: 'anucha.fb@mountain.hotel',
        phone: '081-234-5008',
        department: 'ฝ่ายอาหารและเครื่องดื่ม',
        departmentId: deptFB!.id,
        position: 'ผู้จัดการอาหารและเครื่องดื่ม',
        positionId: posFBM?.id ?? null,
        baseSalary: 40000,
        initialSalary: 32000,
        allowance: 5000,
        overtime: 0,
        positionBonus: 7000,
        bankAccount: '123-4-56789-7',
        bankName: 'BAY',
        gender: 'MALE',
        dateOfBirth: new Date('1983-12-01'),
        employmentType: 'FULLTIME',
        nationalId: '1100500890123',
        taxId: 'TX-1100500890123',
        socialSecurity: 'SS-1100500890123',
      },
      {
        code: 'PM-0009',
        firstName: 'ไพศาล',
        lastName: 'ครัวเก่ง',
        nickname: 'ศาล',
        email: 'paisal.chef@mountain.hotel',
        phone: '081-234-5009',
        department: 'ฝ่ายอาหารและเครื่องดื่ม',
        departmentId: deptFB!.id,
        position: 'พ่อครัวแต่ละส่วน',
        positionId: posChef?.id ?? null,
        baseSalary: 22000,
        initialSalary: 18000,
        allowance: 2500,
        overtime: 3000,
        positionBonus: 0,
        bankAccount: '123-4-56789-8',
        bankName: 'KBANK',
        gender: 'MALE',
        dateOfBirth: new Date('1990-08-20'),
        employmentType: 'FULLTIME',
        nationalId: '1100500901234',
        taxId: 'TX-1100500901234',
        socialSecurity: 'SS-1100500901234',
      },
      {
        code: 'PM-0010',
        firstName: 'ธนกร',
        lastName: 'ช่างดี',
        nickname: 'กร',
        email: 'thanakorn.eng@mountain.hotel',
        phone: '081-234-5010',
        department: 'ฝ่ายวิศวกรรม',
        departmentId: deptENG?.id ?? deptFO!.id,
        position: 'หัวหน้าวิศวกร',
        positionId: posChiefEng?.id ?? null,
        baseSalary: 35000,
        initialSalary: 28000,
        allowance: 3500,
        overtime: 2000,
        positionBonus: 5000,
        bankAccount: '123-4-56789-9',
        bankName: 'TMBThanachart',
        gender: 'MALE',
        dateOfBirth: new Date('1987-02-14'),
        employmentType: 'FULLTIME',
        nationalId: '1100501012345',
        taxId: 'TX-1100501012345',
        socialSecurity: 'SS-1100501012345',
      },
    ];

    // ─── Create employees (upsert by email) ───────────────────────────────────
    const createdEmployees: any[] = [];
    for (const emp of employeeTemplates) {
      // Email is now unique per (tenantId, email) — must include tenantId in the lookup
      const existing = await (this.prisma.employee as any).findFirst({
        where: { tenantId, email: emp.email },
      });
      if (existing) {
        const updated = await (this.prisma.employee as any).update({
          where: { id: existing.id },
          data: {
            tenantId,
            firstName: emp.firstName,
            lastName: emp.lastName,
            nickname: emp.nickname,
            phone: emp.phone,
            department: emp.department,
            position: emp.position,
            departmentId: emp.departmentId,
            positionId: emp.positionId,
            propertyId: property?.id || null,
            baseSalary: emp.baseSalary,
            initialSalary: emp.initialSalary,
            allowance: emp.allowance,
            overtime: emp.overtime,
            positionBonus: emp.positionBonus,
            taxId: emp.taxId,
            socialSecurity: emp.socialSecurity,
            bankAccount: emp.bankAccount,
            bankName: emp.bankName,
            gender: emp.gender,
            dateOfBirth: emp.dateOfBirth,
            employmentType: emp.employmentType,
            nationalId: emp.nationalId,
            status: 'ACTIVE',
            employeeCode: emp.code,
          },
        });
        createdEmployees.push(updated);
      } else {
        const created = await (this.prisma.employee as any).create({
          data: {
            tenantId,
            email: emp.email,
            firstName: emp.firstName,
            lastName: emp.lastName,
            nickname: emp.nickname,
            phone: emp.phone,
            employeeCode: emp.code,
            department: emp.department,
            position: emp.position,
            departmentId: emp.departmentId,
            positionId: emp.positionId,
            propertyId: property?.id || null,
            baseSalary: emp.baseSalary,
            initialSalary: emp.initialSalary,
            allowance: emp.allowance,
            overtime: emp.overtime,
            positionBonus: emp.positionBonus,
            taxId: emp.taxId,
            socialSecurity: emp.socialSecurity,
            bankAccount: emp.bankAccount,
            bankName: emp.bankName,
            gender: emp.gender,
            dateOfBirth: emp.dateOfBirth,
            employmentType: emp.employmentType,
            nationalId: emp.nationalId,
            status: 'ACTIVE',
            startDate: new Date('2024-01-01'),
          },
        });
        createdEmployees.push(created);
      }
    }
    this.logger.log(`  ✓ ${createdEmployees.length} employees upserted`);

    // ─── Create attendance records for current month ──────────────────────────
    const today = new Date();
    const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
    let attendanceCount = 0;

    for (const emp of createdEmployees) {
      const cursor = new Date(monthStart);
      while (cursor <= today) {
        const dow = cursor.getDay();
        if (dow !== 0 && dow !== 6) {
          // skip weekends
          const dateOnly = new Date(cursor);
          dateOnly.setUTCHours(0, 0, 0, 0);

          const existing = await (this.prisma as any).hrAttendance.findUnique({
            where: { employeeId_date: { employeeId: emp.id, date: dateOnly } },
          });
          if (!existing) {
            // Vary: 80% present, 10% late, 5% absent, 5% on_leave
            const rand = Math.random();
            let status = 'present';
            let checkIn: Date | null = null;
            let checkOut: Date | null = null;
            let workMinutes: number | null = null;
            let overtimeMinutes: number | null = null;

            if (rand < 0.8) {
              status = 'present';
              checkIn = new Date(dateOnly);
              checkIn.setUTCHours(8, Math.floor(Math.random() * 30), 0);
              checkOut = new Date(dateOnly);
              checkOut.setUTCHours(17, Math.floor(Math.random() * 30), 0);
              workMinutes = 480;
              overtimeMinutes = Math.random() < 0.3 ? Math.floor(Math.random() * 90 + 30) : 0;
            } else if (rand < 0.9) {
              status = 'late';
              checkIn = new Date(dateOnly);
              checkIn.setUTCHours(9, Math.floor(Math.random() * 30 + 15), 0);
              checkOut = new Date(dateOnly);
              checkOut.setUTCHours(18, 30, 0);
              workMinutes = 450;
              overtimeMinutes = 0;
            } else if (rand < 0.95) {
              status = 'absent';
            } else {
              status = 'on_leave';
            }

            await (this.prisma as any).hrAttendance.create({
              data: {
                tenantId,
                employeeId: emp.id,
                date: dateOnly,
                status,
                checkIn,
                checkOut,
                workMinutes,
                overtimeMinutes,
              },
            });
            attendanceCount++;
          }
        }
        cursor.setDate(cursor.getDate() + 1);
      }
    }
    this.logger.log(`  ✓ ${attendanceCount} attendance records created`);

    // ─── Create sample leave requests ─────────────────────────────────────────
    const annualLeaveType = await (this.prisma as any).hrLeaveType.findFirst({
      where: { tenantId, code: 'ANNUAL' },
    });
    const sickLeaveType = await (this.prisma as any).hrLeaveType.findFirst({
      where: { tenantId, code: 'SICK' },
    });

    if (annualLeaveType && sickLeaveType && createdEmployees.length >= 3) {
      const leaveRequests = [
        {
          employeeId: createdEmployees[2].id, // สมชาย
          leaveTypeId: annualLeaveType.id,
          startDate: new Date(today.getFullYear(), today.getMonth(), 15),
          endDate: new Date(today.getFullYear(), today.getMonth(), 17),
          totalDays: 3,
          reason: 'พักผ่อนประจำปี ท่องเที่ยวกับครอบครัว',
          status: 'approved',
          approvedBy: ownerUser.id,
          approvedAt: new Date(),
        },
        {
          employeeId: createdEmployees[5].id, // สุนันท์
          leaveTypeId: sickLeaveType.id,
          startDate: new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1),
          endDate: new Date(today.getFullYear(), today.getMonth(), today.getDate() + 2),
          totalDays: 2,
          reason: 'ไม่สบาย มีไข้',
          status: 'pending',
        },
        {
          employeeId: createdEmployees[3].id, // มาลี
          leaveTypeId: annualLeaveType.id,
          startDate: new Date(today.getFullYear(), today.getMonth(), 5),
          endDate: new Date(today.getFullYear(), today.getMonth(), 5),
          totalDays: 1,
          reason: 'ธุระส่วนตัว',
          status: 'rejected',
          rejectedBy: ownerUser.id,
          rejectedAt: new Date(),
          rejectReason: 'ช่วงนั้นพนักงานน้อย ขอให้เลื่อนออกไป',
        },
      ];

      let leaveCount = 0;
      for (const lr of leaveRequests) {
        const existing = await (this.prisma as any).hrLeaveRequest.findFirst({
          where: { tenantId, employeeId: lr.employeeId, startDate: lr.startDate },
        });
        if (!existing) {
          await (this.prisma as any).hrLeaveRequest.create({ data: { tenantId, ...lr } });
          leaveCount++;
        }
      }
      this.logger.log(`  ✓ ${leaveCount} leave requests created`);
    }

    this.logger.log('✅ Premium HR Data seeded successfully!');
  }

  /**
   * Seed Employee records for every tenant across all departments.
   * สร้างพนักงานตัวอย่างครบทุกแผนก (Front Office, Housekeeping, F&B, Engineering,
   * HR, Finance, Sales, Security, Spa, Management) พร้อมข้อมูลตำแหน่งและช่าง (ENG)
   * หลายประเภท เพื่อให้ demo ระบบ HR ได้อย่างสมบูรณ์
   */
  private async seedEmployeesForAllTenants(): Promise<void> {
    this.logger.log('👨‍💼 Seeding Employees for all tenants...');

    const allTenants = await this.tenantsService.findAll();
    if (allTenants.length === 0) {
      this.logger.warn('  ⚠️ No tenants found, skipping employee seeding');
      return;
    }

    // Employee templates per department code
    // Each template uses nameEn to look up the position from seedHrMasterData
    const employeeTemplatesByDept: Record<
      string,
      Array<{
        codePrefix: string;
        firstName: string;
        lastName: string;
        nickname: string;
        emailPrefix: string;
        positionNameEn: string;
        gender: string;
        dateOfBirth: Date;
        employmentType: string;
        baseSalary: number;
        initialSalary: number;
        allowance: number;
        overtime: number;
        positionBonus: number;
        bankName: string;
      }>
    > = {
      MGT: [
        {
          codePrefix: 'MGT-001',
          firstName: 'ธีระพล',
          lastName: 'วิชาการ',
          nickname: 'เติ้ล',
          emailPrefix: 'teeraphol.gm',
          positionNameEn: 'General Manager',
          gender: 'MALE',
          dateOfBirth: new Date('1972-04-10'),
          employmentType: 'FULLTIME',
          baseSalary: 95000,
          initialSalary: 70000,
          allowance: 12000,
          overtime: 0,
          positionBonus: 18000,
          bankName: 'KBANK',
        },
        {
          codePrefix: 'MGT-002',
          firstName: 'ศิริพร',
          lastName: 'บริหารดี',
          nickname: 'อ้อม',
          emailPrefix: 'siriporn.agm',
          positionNameEn: 'Assistant General Manager',
          gender: 'FEMALE',
          dateOfBirth: new Date('1978-09-25'),
          employmentType: 'FULLTIME',
          baseSalary: 72000,
          initialSalary: 55000,
          allowance: 8000,
          overtime: 0,
          positionBonus: 12000,
          bankName: 'SCB',
        },
      ],
      FO: [
        {
          codePrefix: 'FO-001',
          firstName: 'กนกวรรณ',
          lastName: 'ต้อนรับดี',
          nickname: 'กนก',
          emailPrefix: 'kanokwan.fom',
          positionNameEn: 'Front Office Manager',
          gender: 'FEMALE',
          dateOfBirth: new Date('1983-06-12'),
          employmentType: 'FULLTIME',
          baseSalary: 45000,
          initialSalary: 35000,
          allowance: 5000,
          overtime: 0,
          positionBonus: 8000,
          bankName: 'SCB',
        },
        {
          codePrefix: 'FO-002',
          firstName: 'พีรพัฒน์',
          lastName: 'เวรกลางวัน',
          nickname: 'เพชร',
          emailPrefix: 'peeraphat.fd',
          positionNameEn: 'Front Desk Agent (Day Shift)',
          gender: 'MALE',
          dateOfBirth: new Date('1996-03-20'),
          employmentType: 'FULLTIME',
          baseSalary: 18000,
          initialSalary: 15000,
          allowance: 2000,
          overtime: 1500,
          positionBonus: 0,
          bankName: 'KTB',
        },
        {
          codePrefix: 'FO-003',
          firstName: 'ณิชา',
          lastName: 'กลางคืนดี',
          nickname: 'นิค',
          emailPrefix: 'nicha.night',
          positionNameEn: 'Night Auditor',
          gender: 'FEMALE',
          dateOfBirth: new Date('1994-11-08'),
          employmentType: 'FULLTIME',
          baseSalary: 19000,
          initialSalary: 16000,
          allowance: 2500,
          overtime: 2500,
          positionBonus: 0,
          bankName: 'BBL',
        },
        {
          codePrefix: 'FO-004',
          firstName: 'สุเมธ',
          lastName: 'คอนเซียจ',
          nickname: 'เมธ',
          emailPrefix: 'sumet.concierge',
          positionNameEn: 'Concierge',
          gender: 'MALE',
          dateOfBirth: new Date('1990-07-15'),
          employmentType: 'FULLTIME',
          baseSalary: 22000,
          initialSalary: 18000,
          allowance: 2000,
          overtime: 1000,
          positionBonus: 0,
          bankName: 'KBANK',
        },
        {
          codePrefix: 'FO-005',
          firstName: 'วรรณิกา',
          lastName: 'รับจอง',
          nickname: 'ว่าน',
          emailPrefix: 'wannika.res',
          positionNameEn: 'Reservation Agent',
          gender: 'FEMALE',
          dateOfBirth: new Date('1998-02-28'),
          employmentType: 'FULLTIME',
          baseSalary: 17500,
          initialSalary: 15000,
          allowance: 1500,
          overtime: 800,
          positionBonus: 0,
          bankName: 'GSB',
        },
        {
          codePrefix: 'FO-006',
          firstName: 'ชลธิชา',
          lastName: 'เกสต์รีเลชัน',
          nickname: 'ชล',
          emailPrefix: 'cholticha.gro',
          positionNameEn: 'Guest Relations Officer',
          gender: 'FEMALE',
          dateOfBirth: new Date('1995-05-19'),
          employmentType: 'FULLTIME',
          baseSalary: 21000,
          initialSalary: 18000,
          allowance: 2000,
          overtime: 500,
          positionBonus: 0,
          bankName: 'BAY',
        },
      ],
      HK: [
        {
          codePrefix: 'HK-001',
          firstName: 'จินตนา',
          lastName: 'ดูแลห้อง',
          nickname: 'จิ๋ว',
          emailPrefix: 'jintana.ehk',
          positionNameEn: 'Executive Housekeeper',
          gender: 'FEMALE',
          dateOfBirth: new Date('1979-08-30'),
          employmentType: 'FULLTIME',
          baseSalary: 32000,
          initialSalary: 25000,
          allowance: 3000,
          overtime: 0,
          positionBonus: 5000,
          bankName: 'KBANK',
        },
        {
          codePrefix: 'HK-002',
          firstName: 'สุภาวดี',
          lastName: 'ชั้นหนึ่ง',
          nickname: 'พิ',
          emailPrefix: 'supawadee.sup',
          positionNameEn: 'Floor Supervisor',
          gender: 'FEMALE',
          dateOfBirth: new Date('1987-01-14'),
          employmentType: 'FULLTIME',
          baseSalary: 22000,
          initialSalary: 18000,
          allowance: 2000,
          overtime: 500,
          positionBonus: 2000,
          bankName: 'SCB',
        },
        {
          codePrefix: 'HK-003',
          firstName: 'ลำดวน',
          lastName: 'ทำห้อง',
          nickname: 'ดวน',
          emailPrefix: 'lamduan.ra',
          positionNameEn: 'Room Attendant',
          gender: 'FEMALE',
          dateOfBirth: new Date('1993-10-05'),
          employmentType: 'FULLTIME',
          baseSalary: 13500,
          initialSalary: 12000,
          allowance: 1500,
          overtime: 2000,
          positionBonus: 0,
          bankName: 'GSB',
        },
        {
          codePrefix: 'HK-004',
          firstName: 'อรวรรณ',
          lastName: 'ซักรีด',
          nickname: 'อ้อ',
          emailPrefix: 'orawan.laundry',
          positionNameEn: 'Laundry Attendant',
          gender: 'FEMALE',
          dateOfBirth: new Date('1991-04-22'),
          employmentType: 'FULLTIME',
          baseSalary: 13000,
          initialSalary: 11500,
          allowance: 1200,
          overtime: 1800,
          positionBonus: 0,
          bankName: 'KTB',
        },
        {
          codePrefix: 'HK-005',
          firstName: 'ปรีดา',
          lastName: 'พื้นที่กลาง',
          nickname: 'ดา',
          emailPrefix: 'preeda.pa',
          positionNameEn: 'Public Area Cleaner',
          gender: 'MALE',
          dateOfBirth: new Date('1989-12-11'),
          employmentType: 'FULLTIME',
          baseSalary: 12500,
          initialSalary: 11000,
          allowance: 1000,
          overtime: 2200,
          positionBonus: 0,
          bankName: 'BBL',
        },
      ],
      FB: [
        {
          codePrefix: 'FB-001',
          firstName: 'นิรันดร์',
          lastName: 'อาหารเลิศ',
          nickname: 'ดร',
          emailPrefix: 'niran.fbm',
          positionNameEn: 'F&B Manager',
          gender: 'MALE',
          dateOfBirth: new Date('1980-03-17'),
          employmentType: 'FULLTIME',
          baseSalary: 42000,
          initialSalary: 33000,
          allowance: 5000,
          overtime: 0,
          positionBonus: 7000,
          bankName: 'SCB',
        },
        {
          codePrefix: 'FB-002',
          firstName: 'ชาญชัย',
          lastName: 'ครัวเชฟ',
          nickname: 'ชาญ',
          emailPrefix: 'chanchai.chef',
          positionNameEn: 'Head Chef',
          gender: 'MALE',
          dateOfBirth: new Date('1977-11-22'),
          employmentType: 'FULLTIME',
          baseSalary: 55000,
          initialSalary: 42000,
          allowance: 6000,
          overtime: 0,
          positionBonus: 8000,
          bankName: 'KBANK',
        },
        {
          codePrefix: 'FB-003',
          firstName: 'สุชาติ',
          lastName: 'เชฟส่วน',
          nickname: 'ติ',
          emailPrefix: 'suchat.cdp',
          positionNameEn: 'Chef de Partie',
          gender: 'MALE',
          dateOfBirth: new Date('1988-07-09'),
          employmentType: 'FULLTIME',
          baseSalary: 24000,
          initialSalary: 19000,
          allowance: 2500,
          overtime: 3000,
          positionBonus: 0,
          bankName: 'BAY',
        },
        {
          codePrefix: 'FB-004',
          firstName: 'พัชรา',
          lastName: 'บาริสต้า',
          nickname: 'แพท',
          emailPrefix: 'patchara.barista',
          positionNameEn: 'Barista',
          gender: 'FEMALE',
          dateOfBirth: new Date('1999-06-30'),
          employmentType: 'FULLTIME',
          baseSalary: 15500,
          initialSalary: 14000,
          allowance: 1500,
          overtime: 1200,
          positionBonus: 0,
          bankName: 'GSB',
        },
        {
          codePrefix: 'FB-005',
          firstName: 'ปัณณ์',
          lastName: 'เสิร์ฟดี',
          nickname: 'ปัน',
          emailPrefix: 'pan.waiter',
          positionNameEn: 'Waiter / Waitress',
          gender: 'MALE',
          dateOfBirth: new Date('2000-09-14'),
          employmentType: 'FULLTIME',
          baseSalary: 14000,
          initialSalary: 12500,
          allowance: 1500,
          overtime: 1500,
          positionBonus: 0,
          bankName: 'KTB',
        },
        {
          codePrefix: 'FB-006',
          firstName: 'สิริกาญจน์',
          lastName: 'รูมเซอร์วิส',
          nickname: 'เกด',
          emailPrefix: 'sirikarn.rs',
          positionNameEn: 'Room Service Attendant',
          gender: 'FEMALE',
          dateOfBirth: new Date('1997-01-03'),
          employmentType: 'FULLTIME',
          baseSalary: 14500,
          initialSalary: 13000,
          allowance: 1500,
          overtime: 1800,
          positionBonus: 0,
          bankName: 'SCB',
        },
      ],
      ENG: [
        {
          codePrefix: 'ENG-001',
          firstName: 'ประกิต',
          lastName: 'ช่างใหญ่',
          nickname: 'กิต',
          emailPrefix: 'prakit.chief',
          positionNameEn: 'Chief Engineer',
          gender: 'MALE',
          dateOfBirth: new Date('1975-05-28'),
          employmentType: 'FULLTIME',
          baseSalary: 45000,
          initialSalary: 36000,
          allowance: 5000,
          overtime: 0,
          positionBonus: 7000,
          bankName: 'KBANK',
        },
        {
          codePrefix: 'ENG-002',
          firstName: 'พิสิฐ',
          lastName: 'ช่างรอง',
          nickname: 'พิ',
          emailPrefix: 'pisit.aeng',
          positionNameEn: 'Assistant Engineer',
          gender: 'MALE',
          dateOfBirth: new Date('1984-02-19'),
          employmentType: 'FULLTIME',
          baseSalary: 35000,
          initialSalary: 28000,
          allowance: 4000,
          overtime: 1500,
          positionBonus: 4000,
          bankName: 'SCB',
        },
        {
          codePrefix: 'ENG-003',
          firstName: 'อาทิตย์',
          lastName: 'ช่างไฟฟ้า',
          nickname: 'ท้า',
          emailPrefix: 'artit.elec',
          positionNameEn: 'Electrician',
          gender: 'MALE',
          dateOfBirth: new Date('1990-08-14'),
          employmentType: 'FULLTIME',
          baseSalary: 22000,
          initialSalary: 18000,
          allowance: 2500,
          overtime: 3500,
          positionBonus: 0,
          bankName: 'KTB',
        },
        {
          codePrefix: 'ENG-004',
          firstName: 'วันชัย',
          lastName: 'ช่างประปา',
          nickname: 'ชัย',
          emailPrefix: 'wanchai.plumb',
          positionNameEn: 'Plumber',
          gender: 'MALE',
          dateOfBirth: new Date('1988-11-30'),
          employmentType: 'FULLTIME',
          baseSalary: 21000,
          initialSalary: 17500,
          allowance: 2500,
          overtime: 3000,
          positionBonus: 0,
          bankName: 'BBL',
        },
        {
          codePrefix: 'ENG-005',
          firstName: 'สุรศักดิ์',
          lastName: 'ช่างแอร์',
          nickname: 'ศักดิ์',
          emailPrefix: 'surasak.hvac',
          positionNameEn: 'HVAC Technician',
          gender: 'MALE',
          dateOfBirth: new Date('1986-04-07'),
          employmentType: 'FULLTIME',
          baseSalary: 23000,
          initialSalary: 19000,
          allowance: 2500,
          overtime: 4000,
          positionBonus: 0,
          bankName: 'GSB',
        },
        {
          codePrefix: 'ENG-006',
          firstName: 'ปรเมศร์',
          lastName: 'ช่างไอที',
          nickname: 'เมศ',
          emailPrefix: 'paramet.it',
          positionNameEn: 'IT Technician',
          gender: 'MALE',
          dateOfBirth: new Date('1993-01-25'),
          employmentType: 'FULLTIME',
          baseSalary: 26000,
          initialSalary: 22000,
          allowance: 3000,
          overtime: 2000,
          positionBonus: 0,
          bankName: 'SCB',
        },
        {
          codePrefix: 'ENG-007',
          firstName: 'บุญยง',
          lastName: 'ช่างทั่วไป',
          nickname: 'บุญ',
          emailPrefix: 'bunyong.maint',
          positionNameEn: 'General Maintenance',
          gender: 'MALE',
          dateOfBirth: new Date('1991-06-18'),
          employmentType: 'FULLTIME',
          baseSalary: 14500,
          initialSalary: 12500,
          allowance: 1500,
          overtime: 3500,
          positionBonus: 0,
          bankName: 'KTB',
        },
      ],
      HR: [
        {
          codePrefix: 'HR-001',
          firstName: 'ดวงฤดี',
          lastName: 'บุคลากร',
          nickname: 'ดวง',
          emailPrefix: 'duangrudee.hrm',
          positionNameEn: 'HR Manager',
          gender: 'FEMALE',
          dateOfBirth: new Date('1982-09-03'),
          employmentType: 'FULLTIME',
          baseSalary: 38000,
          initialSalary: 30000,
          allowance: 4000,
          overtime: 0,
          positionBonus: 6000,
          bankName: 'SCB',
        },
        {
          codePrefix: 'HR-002',
          firstName: 'ภัทรพล',
          lastName: 'เจ้าหน้าที่ HR',
          nickname: 'แฝด',
          emailPrefix: 'pattarapon.hr',
          positionNameEn: 'HR Officer',
          gender: 'MALE',
          dateOfBirth: new Date('1996-12-15'),
          employmentType: 'FULLTIME',
          baseSalary: 20000,
          initialSalary: 17000,
          allowance: 2000,
          overtime: 500,
          positionBonus: 0,
          bankName: 'KBANK',
        },
        {
          codePrefix: 'HR-003',
          firstName: 'ธัญญา',
          lastName: 'เงินเดือน',
          nickname: 'ญา',
          emailPrefix: 'tanya.payroll',
          positionNameEn: 'Payroll Officer',
          gender: 'FEMALE',
          dateOfBirth: new Date('1990-03-27'),
          employmentType: 'FULLTIME',
          baseSalary: 22000,
          initialSalary: 18500,
          allowance: 2000,
          overtime: 0,
          positionBonus: 0,
          bankName: 'BBL',
        },
      ],
      FIN: [
        {
          codePrefix: 'FIN-001',
          firstName: 'ชัชพล',
          lastName: 'ผู้ควบคุมการเงิน',
          nickname: 'ชัช',
          emailPrefix: 'chatchapon.fc',
          positionNameEn: 'Financial Controller',
          gender: 'MALE',
          dateOfBirth: new Date('1973-07-11'),
          employmentType: 'FULLTIME',
          baseSalary: 70000,
          initialSalary: 55000,
          allowance: 8000,
          overtime: 0,
          positionBonus: 12000,
          bankName: 'KBANK',
        },
        {
          codePrefix: 'FIN-002',
          firstName: 'ฉันทนา',
          lastName: 'บัญชีดี',
          nickname: 'ฉัน',
          emailPrefix: 'chantana.acc',
          positionNameEn: 'Accountant',
          gender: 'FEMALE',
          dateOfBirth: new Date('1986-10-20'),
          employmentType: 'FULLTIME',
          baseSalary: 25000,
          initialSalary: 20000,
          allowance: 2500,
          overtime: 0,
          positionBonus: 0,
          bankName: 'SCB',
        },
        {
          codePrefix: 'FIN-003',
          firstName: 'วิโรจน์',
          lastName: 'จัดซื้อ',
          nickname: 'โรจน์',
          emailPrefix: 'wiroj.purchase',
          positionNameEn: 'Purchasing Officer',
          gender: 'MALE',
          dateOfBirth: new Date('1991-08-05'),
          employmentType: 'FULLTIME',
          baseSalary: 20000,
          initialSalary: 16500,
          allowance: 2000,
          overtime: 1000,
          positionBonus: 0,
          bankName: 'KTB',
        },
      ],
      SM: [
        {
          codePrefix: 'SM-001',
          firstName: 'ณัฐวุฒิ',
          lastName: 'ขายดี',
          nickname: 'วุฒิ',
          emailPrefix: 'nattawut.sm',
          positionNameEn: 'Sales Manager',
          gender: 'MALE',
          dateOfBirth: new Date('1981-05-16'),
          employmentType: 'FULLTIME',
          baseSalary: 48000,
          initialSalary: 38000,
          allowance: 6000,
          overtime: 0,
          positionBonus: 10000,
          bankName: 'SCB',
        },
        {
          codePrefix: 'SM-002',
          firstName: 'ทิพวรรณ',
          lastName: 'การตลาด',
          nickname: 'ทิพ',
          emailPrefix: 'thipwan.mkt',
          positionNameEn: 'Marketing Executive',
          gender: 'FEMALE',
          dateOfBirth: new Date('1993-02-08'),
          employmentType: 'FULLTIME',
          baseSalary: 26000,
          initialSalary: 22000,
          allowance: 3000,
          overtime: 0,
          positionBonus: 0,
          bankName: 'KBANK',
        },
        {
          codePrefix: 'SM-003',
          firstName: 'สัญญา',
          lastName: 'รายได้ดี',
          nickname: 'ยา',
          emailPrefix: 'sanya.rev',
          positionNameEn: 'Revenue Manager',
          gender: 'MALE',
          dateOfBirth: new Date('1985-09-21'),
          employmentType: 'FULLTIME',
          baseSalary: 38000,
          initialSalary: 30000,
          allowance: 4000,
          overtime: 0,
          positionBonus: 6000,
          bankName: 'BBL',
        },
      ],
      SEC: [
        {
          codePrefix: 'SEC-001',
          firstName: 'ศิลปิน',
          lastName: 'รปภ.ใหญ่',
          nickname: 'ศิล',
          emailPrefix: 'sillapin.secm',
          positionNameEn: 'Security Manager',
          gender: 'MALE',
          dateOfBirth: new Date('1976-12-04'),
          employmentType: 'FULLTIME',
          baseSalary: 32000,
          initialSalary: 26000,
          allowance: 3500,
          overtime: 0,
          positionBonus: 4000,
          bankName: 'KTB',
        },
        {
          codePrefix: 'SEC-002',
          firstName: 'สงกรานต์',
          lastName: 'รักษาความปลอดภัย',
          nickname: 'กรานต์',
          emailPrefix: 'songkran.sec',
          positionNameEn: 'Security Officer',
          gender: 'MALE',
          dateOfBirth: new Date('1995-04-13'),
          employmentType: 'FULLTIME',
          baseSalary: 14000,
          initialSalary: 12500,
          allowance: 1500,
          overtime: 3000,
          positionBonus: 0,
          bankName: 'GSB',
        },
        {
          codePrefix: 'SEC-003',
          firstName: 'มนัส',
          lastName: 'ดู CCTV',
          nickname: 'นัส',
          emailPrefix: 'manas.cctv',
          positionNameEn: 'CCTV Operator',
          gender: 'MALE',
          dateOfBirth: new Date('1993-07-29'),
          employmentType: 'FULLTIME',
          baseSalary: 16000,
          initialSalary: 14000,
          allowance: 1500,
          overtime: 2500,
          positionBonus: 0,
          bankName: 'SCB',
        },
      ],
      SPA: [
        {
          codePrefix: 'SPA-001',
          firstName: 'ศิริลักษณ์',
          lastName: 'สปาดี',
          nickname: 'ลักษณ์',
          emailPrefix: 'sirilak.spam',
          positionNameEn: 'Spa Manager',
          gender: 'FEMALE',
          dateOfBirth: new Date('1984-11-17'),
          employmentType: 'FULLTIME',
          baseSalary: 36000,
          initialSalary: 28000,
          allowance: 4000,
          overtime: 0,
          positionBonus: 5000,
          bankName: 'SCB',
        },
        {
          codePrefix: 'SPA-002',
          firstName: 'นวลพรรณ',
          lastName: 'นวดบำบัด',
          nickname: 'นวล',
          emailPrefix: 'nuanpan.ther',
          positionNameEn: 'Therapist',
          gender: 'FEMALE',
          dateOfBirth: new Date('1992-03-12'),
          employmentType: 'FULLTIME',
          baseSalary: 20000,
          initialSalary: 17000,
          allowance: 2000,
          overtime: 1500,
          positionBonus: 0,
          bankName: 'KBANK',
        },
        {
          codePrefix: 'SPA-003',
          firstName: 'เอกชัย',
          lastName: 'ฟิตเนสโค้ช',
          nickname: 'เอก',
          emailPrefix: 'ekkachai.fit',
          positionNameEn: 'Fitness Instructor',
          gender: 'MALE',
          dateOfBirth: new Date('1989-06-04'),
          employmentType: 'FULLTIME',
          baseSalary: 21000,
          initialSalary: 17500,
          allowance: 2000,
          overtime: 1000,
          positionBonus: 0,
          bankName: 'BBL',
        },
        {
          codePrefix: 'SPA-004',
          firstName: 'พิมพ์ชนก',
          lastName: 'รับสปา',
          nickname: 'พิม',
          emailPrefix: 'pimchanok.rec',
          positionNameEn: 'Spa Receptionist',
          gender: 'FEMALE',
          dateOfBirth: new Date('1998-08-22'),
          employmentType: 'FULLTIME',
          baseSalary: 15000,
          initialSalary: 13500,
          allowance: 1500,
          overtime: 800,
          positionBonus: 0,
          bankName: 'GSB',
        },
      ],
    };

    const deptCodes = Object.keys(employeeTemplatesByDept);
    let totalCreated = 0;

    for (const tenant of allTenants) {
      this.logger.log(`  🏨 Seeding employees for tenant: ${tenant.name}`);

      const property = await this.prisma.property.findFirst({ where: { tenantId: tenant.id } });

      // Find all departments for this tenant
      const departments = await this.prisma.hrDepartment.findMany({
        where: { tenantId: tenant.id, code: { in: deptCodes } },
      });

      if (departments.length === 0) {
        this.logger.warn(
          `    ⚠️ No HR departments found for ${tenant.name}, run seedHrMasterData first`,
        );
        continue;
      }

      const deptMap = new Map(departments.map((d) => [d.code, d]));
      let tenantCount = 0;

      for (const [deptCode, templates] of Object.entries(employeeTemplatesByDept)) {
        const dept = deptMap.get(deptCode);
        if (!dept) continue;

        for (const tmpl of templates) {
          const email = `${tmpl.emailPrefix}@${tenant.id.slice(0, 8)}.hotel`;

          // Look up position
          const position = await this.prisma.hrPosition.findFirst({
            where: { tenantId: tenant.id, departmentId: dept.id, nameEn: tmpl.positionNameEn },
          });

          // Upsert employee (unique on tenantId + email)
          const existing = await (this.prisma as any).employee.findFirst({
            where: { tenantId: tenant.id, email },
          });

          const employeeData = {
            tenantId: tenant.id,
            firstName: tmpl.firstName,
            lastName: tmpl.lastName,
            nickname: tmpl.nickname,
            phone: `08${Math.floor(Math.random() * 10)}-${Math.floor(100 + Math.random() * 900)}-${Math.floor(1000 + Math.random() * 9000)}`,
            email,
            employeeCode: `${tmpl.codePrefix}`,
            department: dept.name,
            position: position?.name ?? tmpl.positionNameEn,
            departmentId: dept.id,
            positionId: position?.id ?? null,
            propertyId: property?.id ?? null,
            baseSalary: tmpl.baseSalary,
            initialSalary: tmpl.initialSalary,
            allowance: tmpl.allowance,
            overtime: tmpl.overtime,
            positionBonus: tmpl.positionBonus,
            bankName: tmpl.bankName,
            gender: tmpl.gender,
            dateOfBirth: tmpl.dateOfBirth,
            employmentType: tmpl.employmentType,
            status: 'ACTIVE',
          };

          if (existing) {
            await (this.prisma as any).employee.update({
              where: { id: existing.id },
              data: employeeData,
            });
          } else {
            await (this.prisma as any).employee.create({
              data: { ...employeeData, startDate: new Date('2024-01-01') },
            });
            tenantCount++;
            totalCreated++;
          }
        }
      }

      this.logger.log(`    ✓ ${tenantCount} new employees created for ${tenant.name}`);
    }

    this.logger.log(
      `✅ Employee seeding complete — ${totalCreated} new employees across all tenants`,
    );
  }

  /**
   * Seed HR Performance reviews for premium.test@email.com (Mountain View Resort).
   * Creates one review per employee for the most recent completed quarter with
   * realistic Thai-hotel scoring data.
   */
  private async seedHrPerformanceData(): Promise<void> {
    this.logger.log('📊 Seeding HR Performance Data (Mountain View Resort)...');

    const ownerUser = await this.prisma.user.findUnique({
      where: { email: 'premium.test@email.com' },
    });
    if (!ownerUser?.tenantId) {
      this.logger.warn('  ⚠️  premium.test@email.com not found — skipping performance seed');
      return;
    }
    const tenantId = ownerUser.tenantId;

    const employees = await (this.prisma as any).employee.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'asc' },
      select: { id: true, firstName: true, lastName: true },
    });

    if (employees.length === 0) {
      this.logger.warn('  ⚠️  No employees found — skipping performance seed');
      return;
    }

    // Determine the most-recently completed quarter
    const now = new Date();
    const curQ = Math.floor(now.getMonth() / 3) + 1; // 1-4
    let targetQ = curQ - 1;
    let targetYear = now.getFullYear();
    if (targetQ === 0) {
      targetQ = 4;
      targetYear -= 1;
    }
    const period = `${targetYear}-Q${targetQ}`;

    // Quarter end dates for reviewDate
    const qEndMonths: Record<number, number> = { 1: 2, 2: 5, 3: 8, 4: 11 }; // 0-indexed months
    const reviewDate = new Date(targetYear, qEndMonths[targetQ], 28);

    // Per-employee score profiles (cycling if more employees than profiles)
    const scoreProfiles = [
      {
        work: 92,
        attendance: 95,
        teamwork: 88,
        service: 90,
        status: 'approved',
        strengths: 'ทำงานได้ดีเยี่ยม มีความรับผิดชอบสูง บริการแขกได้อย่างมืออาชีพ',
        improvements: 'ควรพัฒนาทักษะภาษาอังกฤษเพิ่มเติม',
        goals: 'เป้าหมาย UPSELL rate 15% ในไตรมาสหน้า',
      },
      {
        work: 78,
        attendance: 82,
        teamwork: 85,
        service: 80,
        status: 'approved',
        strengths: 'ทำงานเป็นทีมได้ดี มีความสามัคคี',
        improvements: 'ควรพัฒนาความรวดเร็วในการทำงาน',
        goals: 'เพิ่มคะแนน guest satisfaction 5%',
      },
      {
        work: 88,
        attendance: 90,
        teamwork: 92,
        service: 86,
        status: 'approved',
        strengths: 'สื่อสารกับแขกได้ดี ยิ้มแย้มแจ่มใสเสมอ',
        improvements: 'ควรเรียนรู้ระบบ PMS เพิ่มเติม',
        goals: 'ผ่านการอบรม front desk excellence',
      },
      {
        work: 65,
        attendance: 70,
        teamwork: 72,
        service: 68,
        status: 'submitted',
        strengths: 'มีความพยายามและตั้งใจทำงาน',
        improvements: 'ควรปรับปรุงเรื่องเวลาการทำงาน ลดการมาสาย',
        goals: 'ลดอัตราการมาสายให้เหลือ 0% ในไตรมาสหน้า',
      },
      {
        work: 95,
        attendance: 98,
        teamwork: 94,
        service: 96,
        status: 'approved',
        strengths: 'พนักงานดีเด่น ทำงานได้ครบถ้วน รวดเร็ว และถูกต้อง',
        improvements: 'สามารถพัฒนาทักษะผู้นำทีมได้มากขึ้น',
        goals: 'เป็น mentor ให้พนักงานใหม่',
      },
      {
        work: 75,
        attendance: 80,
        teamwork: 78,
        service: 76,
        status: 'approved',
        strengths: 'มีความรู้ด้านอาหารและเครื่องดื่มดี',
        improvements: 'ควรพัฒนาการสื่อสารกับแขกต่างชาติ',
        goals: 'เรียนภาษาอังกฤษอย่างน้อย 1 คอร์ส',
      },
      {
        work: 82,
        attendance: 85,
        teamwork: 80,
        service: 84,
        status: 'submitted',
        strengths: 'ทักษะเทคนิคดี รู้จักระบบดี',
        improvements: 'ควรพัฒนา soft skill การบริการ',
        goals: 'ผ่านการอบรม customer excellence',
      },
      {
        work: 70,
        attendance: 75,
        teamwork: 73,
        service: 72,
        status: 'draft',
        strengths: 'มีความอดทนในการทำงาน',
        improvements: 'ควรปรับปรุงคุณภาพงาน',
        goals: 'เพิ่มคะแนนคุณภาพงาน 10%',
      },
      {
        work: 88,
        attendance: 92,
        teamwork: 87,
        service: 89,
        status: 'approved',
        strengths: 'บริการแขกได้อย่างยอดเยี่ยม มีทักษะการขายดี',
        improvements: 'ควรพัฒนาทักษะด้าน IT',
        goals: 'เพิ่มยอดขาย in-room dining 20%',
      },
      {
        work: 80,
        attendance: 83,
        teamwork: 82,
        service: 81,
        status: 'approved',
        strengths: 'ทำงานสม่ำเสมอและน่าเชื่อถือ',
        improvements: 'ควรริเริ่มสิ่งใหม่มากขึ้น',
        goals: 'เสนอโปรเจ็กต์ใหม่อย่างน้อย 1 อย่าง',
      },
    ];

    function deriveGrade(score: number): string {
      if (score >= 90) return 'A';
      if (score >= 80) return 'B+';
      if (score >= 70) return 'B';
      if (score >= 60) return 'C+';
      if (score >= 50) return 'C';
      return 'D';
    }

    let createdCount = 0;
    for (let i = 0; i < employees.length; i++) {
      const emp = employees[i];
      const profile = scoreProfiles[i % scoreProfiles.length];
      const scoreOverall =
        Math.round(
          (profile.work * 0.3 +
            profile.attendance * 0.2 +
            profile.teamwork * 0.2 +
            profile.service * 0.3) *
            100,
        ) / 100;
      const grade = deriveGrade(scoreOverall);

      // ตรวจสอบ unique constraint ใหม่: (employeeId, period, cycleId=null) สำหรับ legacy records
      const existing = await (this.prisma as any).hrPerformance.findFirst({
        where: { tenantId, employeeId: emp.id, period, cycleId: null },
      });
      if (!existing) {
        await (this.prisma as any).hrPerformance.create({
          data: {
            tenantId,
            employeeId: emp.id,
            cycleId: null, // legacy record — ไม่ผ่าน Cycle
            templateId: null, // legacy record — ใช้ fixed scores
            period,
            periodType: 'quarterly',
            reviewDate,
            reviewerName: 'ผู้จัดการ HR',
            scoreWork: profile.work,
            scoreAttendance: profile.attendance,
            scoreTeamwork: profile.teamwork,
            scoreService: profile.service,
            scoreOverall,
            grade,
            status: profile.status,
            strengths: profile.strengths,
            improvements: profile.improvements,
            goals: profile.goals,
            ...(profile.status === 'approved' ? { approvedAt: new Date() } : {}),
          },
        });
        createdCount++;
      }
    }
    this.logger.log(`  ✓ ${createdCount} performance records created for period ${period}`);
    this.logger.log('✅ HR Performance Data seeded successfully!');
  }

  // ─────────────────────────────────────────────────────────────────────────────
  /**
   * Seed KPI Templates (system defaults — isDefault = true, tenantId = null)
   * ครอบคลุม 6 แผนกหลักของโรงแรม:
   *   Front Desk / Housekeeping / F&B / Kitchen / Maintenance / HR
   * แต่ละ template มี 5 KPI items ที่น้ำหนักรวม = 100%
   * idempotent: ข้ามถ้า template ชื่อเดิมมีอยู่แล้ว (isDefault = true)
   */
  private async seedKpiTemplates(): Promise<void> {
    this.logger.log('🎯 Seeding KPI Templates...');

    interface KpiItemSeed {
      name: string;
      nameEn: string;
      description: string;
      weight: number;
      sortOrder: number;
    }

    interface KpiTemplateSeed {
      name: string;
      nameEn: string;
      departmentCode: string;
      periodType: string;
      description: string;
      items: KpiItemSeed[];
    }

    const templates: KpiTemplateSeed[] = [
      // ── Front Desk ──────────────────────────────────────────────────────────
      {
        name: 'พนักงานต้อนรับ (Front Desk)',
        nameEn: 'Front Desk KPI',
        departmentCode: 'FD',
        periodType: 'quarterly',
        description: 'เกณฑ์ประเมินสำหรับพนักงานต้อนรับ เน้นการบริการแขกและความรวดเร็ว',
        items: [
          {
            name: 'คุณภาพการบริการแขก',
            nameEn: 'Guest Service Quality',
            description: 'ความพึงพอใจของแขกจาก feedback และ guest score',
            weight: 30,
            sortOrder: 1,
          },
          {
            name: 'ความตรงต่อเวลา',
            nameEn: 'Punctuality & Attendance',
            description: 'อัตราการมาทำงานตรงเวลา ไม่ขาดงานโดยไม่มีเหตุผล',
            weight: 20,
            sortOrder: 2,
          },
          {
            name: 'ความรู้ด้านระบบ PMS',
            nameEn: 'PMS & System Knowledge',
            description: 'ความสามารถใช้ระบบ PMS check-in/out, booking management',
            weight: 20,
            sortOrder: 3,
          },
          {
            name: 'ทักษะสื่อสาร',
            nameEn: 'Communication Skills',
            description: 'ทักษะภาษาและการสื่อสารกับแขกชาวไทยและต่างชาติ',
            weight: 20,
            sortOrder: 4,
          },
          {
            name: 'การทำงานเป็นทีม',
            nameEn: 'Teamwork & Collaboration',
            description: 'ความร่วมมือกับเพื่อนร่วมงาน ส่งต่องานได้อย่างราบรื่น',
            weight: 10,
            sortOrder: 5,
          },
        ],
      },
      // ── Housekeeping ────────────────────────────────────────────────────────
      {
        name: 'แม่บ้าน (Housekeeping)',
        nameEn: 'Housekeeping KPI',
        departmentCode: 'HK',
        periodType: 'quarterly',
        description: 'เกณฑ์ประเมินสำหรับแม่บ้านและหัวหน้าแม่บ้าน เน้นคุณภาพและความเร็ว',
        items: [
          {
            name: 'คุณภาพการทำความสะอาด',
            nameEn: 'Cleaning Quality',
            description: 'ผลการตรวจห้องพักโดย supervisor มาตรฐาน 5 stars',
            weight: 35,
            sortOrder: 1,
          },
          {
            name: 'ความเร็วในการทำห้อง',
            nameEn: 'Room Turnaround Speed',
            description: 'เวลาเฉลี่ยการทำห้องเทียบกับมาตรฐาน SLA',
            weight: 25,
            sortOrder: 2,
          },
          {
            name: 'ความตรงต่อเวลา',
            nameEn: 'Punctuality & Attendance',
            description: 'อัตราการมาทำงานตรงเวลา ไม่ขาดงานโดยไม่มีเหตุผล',
            weight: 20,
            sortOrder: 3,
          },
          {
            name: 'การใช้สินค้าคงคลัง',
            nameEn: 'Inventory Management',
            description: 'การใช้ amenities และ supplies อย่างประหยัดและถูกต้อง',
            weight: 10,
            sortOrder: 4,
          },
          {
            name: 'ทัศนคติและความร่วมมือ',
            nameEn: 'Attitude & Teamwork',
            description: 'ความสุภาพต่อแขก ทัศนคติดี ทำงานร่วมกับทีมได้ดี',
            weight: 10,
            sortOrder: 5,
          },
        ],
      },
      // ── F&B Service ─────────────────────────────────────────────────────────
      {
        name: 'พนักงานเสิร์ฟ (F&B Service)',
        nameEn: 'F&B Service KPI',
        departmentCode: 'FB',
        periodType: 'quarterly',
        description: 'เกณฑ์ประเมินสำหรับพนักงานร้านอาหารและบาร์',
        items: [
          {
            name: 'การบริการลูกค้า',
            nameEn: 'Customer Service',
            description: 'คะแนน feedback จากลูกค้า ความรวดเร็ว ความสุภาพ',
            weight: 30,
            sortOrder: 1,
          },
          {
            name: 'ความรู้เมนูและเครื่องดื่ม',
            nameEn: 'Menu & Beverage Knowledge',
            description: 'ความสามารถแนะนำเมนู อธิบาย ingredients ได้ถูกต้อง',
            weight: 25,
            sortOrder: 2,
          },
          {
            name: 'ความตรงต่อเวลา',
            nameEn: 'Punctuality & Attendance',
            description: 'อัตราการมาทำงานตรงเวลา ไม่ขาดงานโดยไม่มีเหตุผล',
            weight: 20,
            sortOrder: 3,
          },
          {
            name: 'ยอดขาย Upsell',
            nameEn: 'Upsell Performance',
            description: 'ยอดขาย upsell เครื่องดื่มพรีเมียมและ dessert เทียบกับ target',
            weight: 15,
            sortOrder: 4,
          },
          {
            name: 'มาตรฐานความสะอาด',
            nameEn: 'Hygiene Standards',
            description: 'การรักษาความสะอาดสถานที่ อุปกรณ์ และ uniform',
            weight: 10,
            sortOrder: 5,
          },
        ],
      },
      // ── Kitchen ─────────────────────────────────────────────────────────────
      {
        name: 'ครัว (Kitchen)',
        nameEn: 'Kitchen / Chef KPI',
        departmentCode: 'KT',
        periodType: 'quarterly',
        description: 'เกณฑ์ประเมินสำหรับพ่อครัวและผู้ช่วย',
        items: [
          {
            name: 'คุณภาพอาหาร',
            nameEn: 'Food Quality',
            description: 'มาตรฐานรสชาติ การจัดจาน ตรงกับ recipe specification',
            weight: 35,
            sortOrder: 1,
          },
          {
            name: 'มาตรฐานสุขอนามัย',
            nameEn: 'Food Safety & Hygiene',
            description: 'การปฏิบัติตาม food safety standard HACCP',
            weight: 25,
            sortOrder: 2,
          },
          {
            name: 'ความเร็วในการปรุงอาหาร',
            nameEn: 'Cooking Speed',
            description: 'เวลาส่งอาหารเทียบกับ SLA ของร้าน',
            weight: 20,
            sortOrder: 3,
          },
          {
            name: 'การจัดการวัตถุดิบ',
            nameEn: 'Ingredient Management',
            description: 'การใช้วัตถุดิบอย่างประหยัด ลด food waste',
            weight: 10,
            sortOrder: 4,
          },
          {
            name: 'การทำงานเป็นทีม',
            nameEn: 'Teamwork',
            description: 'ความร่วมมือในครัว รับผิดชอบหน้าที่ของตัวเอง',
            weight: 10,
            sortOrder: 5,
          },
        ],
      },
      // ── Maintenance ─────────────────────────────────────────────────────────
      {
        name: 'ซ่อมบำรุง (Maintenance)',
        nameEn: 'Maintenance KPI',
        departmentCode: 'MT',
        periodType: 'quarterly',
        description: 'เกณฑ์ประเมินสำหรับช่างซ่อมบำรุงและทีม engineering',
        items: [
          {
            name: 'ความเร็วในการซ่อม',
            nameEn: 'Repair Response Time',
            description: 'เวลาตั้งแต่รับ work order ถึงเสร็จเทียบกับ SLA',
            weight: 30,
            sortOrder: 1,
          },
          {
            name: 'คุณภาพงานซ่อม',
            nameEn: 'Repair Quality',
            description: 'อัตราการกลับมาซ่อมซ้ำ (ต่ำ = ดี) และคุณภาพผลงาน',
            weight: 30,
            sortOrder: 2,
          },
          {
            name: 'ความตรงต่อเวลา',
            nameEn: 'Punctuality & Attendance',
            description: 'อัตราการมาทำงานตรงเวลา พร้อมรับ on-call',
            weight: 20,
            sortOrder: 3,
          },
          {
            name: 'การบำรุงรักษาเชิงป้องกัน',
            nameEn: 'Preventive Maintenance',
            description: 'ความสม่ำเสมอในการทำ PM schedule ตามแผน',
            weight: 10,
            sortOrder: 4,
          },
          {
            name: 'ความปลอดภัย',
            nameEn: 'Safety Compliance',
            description: 'การปฏิบัติตามมาตรฐานความปลอดภัยในการทำงาน',
            weight: 10,
            sortOrder: 5,
          },
        ],
      },
      // ── HR / Admin ──────────────────────────────────────────────────────────
      {
        name: 'HR และธุรการ',
        nameEn: 'HR & Administration KPI',
        departmentCode: 'HR',
        periodType: 'quarterly',
        description: 'เกณฑ์ประเมินสำหรับทีม HR และธุรการ',
        items: [
          {
            name: 'ความถูกต้องของเอกสาร',
            nameEn: 'Documentation Accuracy',
            description: 'ความถูกต้องครบถ้วนของเอกสาร HR สัญญาจ้าง payroll',
            weight: 30,
            sortOrder: 1,
          },
          {
            name: 'ความตรงต่อเวลา',
            nameEn: 'Punctuality & Attendance',
            description: 'อัตราการมาทำงานตรงเวลา ไม่ขาดงานโดยไม่มีเหตุผล',
            weight: 20,
            sortOrder: 2,
          },
          {
            name: 'การพัฒนาบุคลากร',
            nameEn: 'Employee Development',
            description: 'จัดการฝึกอบรม orientation และ development program ได้ตามแผน',
            weight: 20,
            sortOrder: 3,
          },
          {
            name: 'ความพึงพอใจพนักงาน',
            nameEn: 'Employee Satisfaction',
            description: 'ผลสำรวจ engagement score ของทีม',
            weight: 20,
            sortOrder: 4,
          },
          {
            name: 'การทำงานเชิงรุก',
            nameEn: 'Proactiveness',
            description: 'ริเริ่มปรับปรุง process หรือเสนอ initiative ใหม่',
            weight: 10,
            sortOrder: 5,
          },
        ],
      },
    ];

    let templatesCreated = 0;
    let itemsCreated = 0;

    for (const tpl of templates) {
      // idempotent check — ข้ามถ้ามีชื่อเดิมอยู่แล้วใน system defaults
      const existing = await (this.prisma as any).hrKpiTemplate.findFirst({
        where: { name: tpl.name, tenantId: null, isDefault: true },
      });

      if (existing) {
        this.logger.log(`  ↷ Skipped (already exists): ${tpl.name}`);
        continue;
      }

      await (this.prisma as any).hrKpiTemplate.create({
        data: {
          tenantId: null,
          name: tpl.name,
          nameEn: tpl.nameEn,
          departmentCode: tpl.departmentCode,
          periodType: tpl.periodType,
          description: tpl.description,
          isDefault: true,
          isActive: true,
          sortOrder: templatesCreated,
          items: {
            create: tpl.items.map((item) => ({
              name: item.name,
              nameEn: item.nameEn,
              description: item.description,
              weight: item.weight,
              minScore: 0,
              maxScore: 100,
              sortOrder: item.sortOrder,
            })),
          },
        },
      });

      templatesCreated++;
      itemsCreated += tpl.items.length;
      this.logger.log(`  ✓ ${tpl.name} (${tpl.items.length} KPI items)`);
    }

    this.logger.log(
      `✅ KPI Templates seeded: ${templatesCreated} templates, ${itemsCreated} items`,
    );
  }

  /**
   * 15️⃣ Seed Restaurant & POS demo data for Mountain View Resort (premium.test@email.com)
   *
   * Creates:
   *  - 1 Restaurant (Main Restaurant — CASUAL)
   *  - 1 Bar (Lobby Bar — BAR)
   *  - Tables for both venues (numbered, with zone layout)
   *  - Menu categories: อาหารเช้า, อาหารจานหลัก, ของหวาน, เครื่องดื่ม, ค็อกเทล
   *  - ~25 menu items with realistic Thai prices
   *
   * All records are idempotent — safe to run multiple times via db:refresh.
   */
  private async seedRestaurantData(): Promise<void> {
    this.logger.log('🍽️  Seeding Restaurant & POS demo data (Mountain View Resort)...');

    // ── Look up premium tenant ─────────────────────────────────────────────
    const ownerUser = await this.prisma.user.findUnique({
      where: { email: 'premium.test@email.com' },
    });
    if (!ownerUser?.tenantId) {
      this.logger.warn('  ⚠️  premium.test@email.com not found, skipping restaurant seed');
      return;
    }
    const tenantId = ownerUser.tenantId;

    const property = await this.prisma.property.findFirst({ where: { tenantId } });
    const propertyId = property?.id ?? null;

    // ── Helper: upsert restaurant by code ────────────────────────────────────
    const upsertRestaurant = async (data: {
      code: string;
      name: string;
      type: string;
      description?: string;
      location?: string;
      capacity?: number;
      openTime?: string;
      closeTime?: string;
    }) => {
      // Codes are unique per tenant now, so the lookup has to name the tenant
      // too — otherwise seeding a second tenant would find the first one's row.
      const existing = await this.prisma.restaurant.findFirst({
        where: { code: data.code, tenantId },
      });
      if (existing) return existing;
      return this.prisma.restaurant.create({
        data: {
          tenantId,
          propertyId,
          code: data.code,
          name: data.name,
          type: data.type as any,
          description: data.description,
          location: data.location,
          capacity: data.capacity,
          openTime: data.openTime,
          closeTime: data.closeTime,
          isActive: true,
        },
      });
    };

    // ── 1. Create venues ──────────────────────────────────────────────────────
    const mainRestaurant = await upsertRestaurant({
      code: 'MVR-MAIN',
      name: 'Mountain View Restaurant',
      type: 'CASUAL',
      description: 'ร้านอาหารหลักของ Mountain View Resort เสิร์ฟอาหารไทยและนานาชาติ',
      location: 'ชั้น 1 อาคารหลัก',
      capacity: 80,
      openTime: '06:00',
      closeTime: '22:00',
    });

    const lobbyBar = await upsertRestaurant({
      code: 'MVR-BAR',
      name: 'Summit Lobby Bar',
      type: 'BAR',
      description: 'บาร์บรรยากาศสบาย วิวภูเขา เครื่องดื่มคัดสรร',
      location: 'ล็อบบี้ ชั้น 1',
      capacity: 30,
      openTime: '10:00',
      closeTime: '00:00',
    });

    // ── 2. Create tables ──────────────────────────────────────────────────────
    const existingTables = await this.prisma.restaurantTable.count({
      where: { tenantId, restaurantId: mainRestaurant.id },
    });

    if (existingTables === 0) {
      const mainTables = [
        // Zone: Indoor
        {
          tableNumber: 'A1',
          capacity: 2,
          zone: 'Indoor',
          shape: 'SQUARE',
          positionX: 1,
          positionY: 1,
        },
        {
          tableNumber: 'A2',
          capacity: 2,
          zone: 'Indoor',
          shape: 'SQUARE',
          positionX: 2,
          positionY: 1,
        },
        {
          tableNumber: 'A3',
          capacity: 4,
          zone: 'Indoor',
          shape: 'RECTANGLE',
          positionX: 3,
          positionY: 1,
        },
        {
          tableNumber: 'A4',
          capacity: 4,
          zone: 'Indoor',
          shape: 'RECTANGLE',
          positionX: 4,
          positionY: 1,
        },
        {
          tableNumber: 'B1',
          capacity: 6,
          zone: 'Indoor',
          shape: 'RECTANGLE',
          positionX: 1,
          positionY: 2,
        },
        {
          tableNumber: 'B2',
          capacity: 6,
          zone: 'Indoor',
          shape: 'RECTANGLE',
          positionX: 2,
          positionY: 2,
        },
        {
          tableNumber: 'B3',
          capacity: 8,
          zone: 'Indoor',
          shape: 'RECTANGLE',
          positionX: 3,
          positionY: 2,
        },
        // Zone: Terrace
        {
          tableNumber: 'T1',
          capacity: 2,
          zone: 'Terrace',
          shape: 'ROUND',
          positionX: 1,
          positionY: 4,
        },
        {
          tableNumber: 'T2',
          capacity: 2,
          zone: 'Terrace',
          shape: 'ROUND',
          positionX: 2,
          positionY: 4,
        },
        {
          tableNumber: 'T3',
          capacity: 4,
          zone: 'Terrace',
          shape: 'ROUND',
          positionX: 3,
          positionY: 4,
        },
        {
          tableNumber: 'T4',
          capacity: 4,
          zone: 'Terrace',
          shape: 'ROUND',
          positionX: 4,
          positionY: 4,
        },
        // Zone: Private Dining
        {
          tableNumber: 'P1',
          capacity: 10,
          zone: 'Private',
          shape: 'OVAL',
          positionX: 1,
          positionY: 6,
        },
      ];

      await this.prisma.restaurantTable.createMany({
        data: mainTables.map((t) => ({
          id: uuidv4(),
          tenantId,
          restaurantId: mainRestaurant.id,
          tableNumber: t.tableNumber,
          capacity: t.capacity,
          zone: t.zone,
          shape: t.shape as any,
          positionX: t.positionX,
          positionY: t.positionY,
          isActive: true,
        })),
      });
      this.logger.log(`  ✓ Created ${mainTables.length} tables for ${mainRestaurant.name}`);
    } else {
      this.logger.log(`  ⊙ Tables already exist for ${mainRestaurant.name}, skipping`);
    }

    const existingBarTables = await this.prisma.restaurantTable.count({
      where: { tenantId, restaurantId: lobbyBar.id },
    });

    if (existingBarTables === 0) {
      const barTables = [
        { tableNumber: 'BAR1', capacity: 2, zone: 'Bar Counter', shape: 'RECTANGLE' },
        { tableNumber: 'BAR2', capacity: 2, zone: 'Bar Counter', shape: 'RECTANGLE' },
        { tableNumber: 'L1', capacity: 4, zone: 'Lounge', shape: 'ROUND' },
        { tableNumber: 'L2', capacity: 4, zone: 'Lounge', shape: 'ROUND' },
        { tableNumber: 'L3', capacity: 2, zone: 'Lounge', shape: 'ROUND' },
      ];

      await this.prisma.restaurantTable.createMany({
        data: barTables.map((t) => ({
          id: uuidv4(),
          tenantId,
          restaurantId: lobbyBar.id,
          tableNumber: t.tableNumber,
          capacity: t.capacity,
          zone: t.zone,
          shape: t.shape as any,
          isActive: true,
        })),
      });
      this.logger.log(`  ✓ Created ${barTables.length} tables for ${lobbyBar.name}`);
    } else {
      this.logger.log(`  ⊙ Tables already exist for ${lobbyBar.name}, skipping`);
    }

    // ── 3. Create Menu Categories ─────────────────────────────────────────────
    const existingCats = await this.prisma.menuCategory.count({
      where: { tenantId, restaurantId: mainRestaurant.id },
    });

    if (existingCats > 0) {
      this.logger.log(`  ⊙ Menu categories already exist, skipping`);
      return;
    }

    const categorySeed = [
      {
        name: 'อาหารเช้า',
        description: 'เมนูอาหารเช้าเสิร์ฟเวลา 06:00-10:30 น.',
        displayOrder: 1,
        items: [
          {
            name: 'ข้าวต้มปลา',
            description: 'ข้าวต้มปลาช่อนสด ขิง ต้นหอม น้ำปลา',
            price: 120,
            preparationTime: 10,
            isAvailable: true,
          },
          {
            name: 'โจ๊กหมูสับ',
            description: 'โจ๊กข้าวหอมมะลิ หมูสับนุ่ม ขิง ต้นหอม',
            price: 110,
            preparationTime: 8,
            isAvailable: true,
          },
          {
            name: 'ไข่กระทะ',
            description: 'ไข่ดาว 2 ฟอง เสิร์ฟพร้อมขนมปังปิ้ง แยม เนย',
            price: 90,
            preparationTime: 7,
            isAvailable: true,
          },
          {
            name: 'American Breakfast',
            description: 'ไข่คน เบคอน ไส้กรอก มะเขือเทศ เห็ด ถั่วอบ',
            price: 280,
            preparationTime: 15,
            isAvailable: true,
          },
          {
            name: 'Continental Breakfast',
            description: 'ขนมปังปิ้ง ครัวซองต์ ผลไม้ โยเกิร์ต',
            price: 220,
            preparationTime: 5,
            isAvailable: true,
          },
        ],
      },
      {
        name: 'อาหารจานหลัก',
        description: 'อาหารไทยและนานาชาติ',
        displayOrder: 2,
        items: [
          {
            name: 'ผัดไทยกุ้งสด',
            description: 'ผัดไทยกุ้งแม่น้ำสด เส้นจันทร์ ถั่วงอก ต้นหอม',
            price: 220,
            preparationTime: 15,
            isSpicy: false,
            isAvailable: true,
          },
          {
            name: 'ต้มยำกุ้ง',
            description: 'ต้มยำกุ้งน้ำข้น กุ้งแม่น้ำ เห็ดฟาง ตะไคร้ ใบมะกรูด',
            price: 280,
            preparationTime: 20,
            isSpicy: true,
            spicyLevel: 3,
            isAvailable: true,
          },
          {
            name: 'แกงเขียวหวานไก่',
            description: 'แกงเขียวหวานไก่บ้าน กะทิสด มะเขือเปราะ',
            price: 180,
            preparationTime: 20,
            isSpicy: true,
            spicyLevel: 2,
            isAvailable: true,
          },
          {
            name: 'ข้าวมันไก่',
            description: 'ข้าวมันไก่ต้มซอสขิง น้ำซุปใส แตงกวา ต้นหอม',
            price: 160,
            preparationTime: 12,
            isAvailable: true,
          },
          {
            name: 'สเต็กเนื้อออสเตรเลีย',
            description: 'เนื้อออสเตรเลีย 200g ย่างตามสั่ง มันฝรั่งบด ผักย่าง',
            price: 580,
            preparationTime: 25,
            isAvailable: true,
          },
          {
            name: 'Grilled Salmon',
            description: 'แซลมอนย่าง ซอส Lemon Dill เสิร์ฟพร้อมผักนึ่ง',
            price: 420,
            preparationTime: 20,
            isGlutenFree: true,
            isAvailable: true,
          },
        ],
      },
      {
        name: 'ของหวาน',
        description: 'ขนมหวานไทยและเดสเสิร์ตนานาชาติ',
        displayOrder: 3,
        items: [
          {
            name: 'ข้าวเหนียวมะม่วง',
            description: 'ข้าวเหนียวมะม่วงน้ำดอกไม้ กะทิสด งาขาว',
            price: 160,
            preparationTime: 5,
            isVegetarian: true,
            isAvailable: true,
          },
          {
            name: 'ทับทิมกรอบ',
            description: 'ทับทิมกรอบในน้ำกะทิ น้ำแข็ง',
            price: 120,
            preparationTime: 5,
            isVegetarian: true,
            isAvailable: true,
          },
          {
            name: 'Chocolate Lava Cake',
            description: 'เค้กช็อกโกแลตหน้าละลาย ไอศกรีมวนิลา',
            price: 190,
            preparationTime: 15,
            isVegetarian: true,
            isAvailable: true,
          },
          {
            name: 'Crème Brûlée',
            description: 'คัสตาร์ดวนิลาหน้าน้ำตาลไหม้',
            price: 175,
            preparationTime: 3,
            isVegetarian: true,
            isGlutenFree: true,
            isAvailable: true,
          },
        ],
      },
      {
        name: 'เครื่องดื่ม',
        description: 'เครื่องดื่มร้อน เย็น และผลไม้ปั่น',
        displayOrder: 4,
        // หมวดเครื่องดื่มต้องลงรายได้เป็น BEVERAGE ไม่ใช่ค่า default FOOD — สมุด
        // รายได้แยกอาหารกับเครื่องดื่มเพื่อคิด Food Cost% ถ้าชาไทยไปกองรวมกับ
        // ข้าวผัด ตัวหารจะโตขึ้นแล้วเปอร์เซ็นต์ต้นทุนอาหารจะดูดีเกินจริง
        revenueType: RevenueType.BEVERAGE,
        restaurantId: mainRestaurant.id,
        items: [
          {
            name: 'ชาไทยเย็น',
            description: 'ชาไทยเข้มข้น นมข้น น้ำแข็ง',
            price: 80,
            preparationTime: 3,
            isVegetarian: true,
            isAvailable: true,
          },
          {
            name: 'กาแฟดำร้อน',
            description: 'เอสเปรสโซ่คัดพิเศษจากดอยช้าง',
            price: 90,
            preparationTime: 5,
            isVegetarian: true,
            isAvailable: true,
          },
          {
            name: 'Latte',
            description: 'เอสเปรสโซ่ + นมสด ตามสั่งร้อน/เย็น',
            price: 120,
            preparationTime: 5,
            isVegetarian: true,
            isAvailable: true,
          },
          {
            name: 'น้ำผลไม้ปั่นสด',
            description: 'เลือกได้: สตรอว์เบอรี่ มะม่วง ฝรั่ง ส้ม',
            price: 110,
            preparationTime: 5,
            isVegetarian: true,
            isVegan: true,
            isGlutenFree: true,
            isAvailable: true,
          },
          {
            name: 'มะพร้าวน้ำหอม',
            description: 'มะพร้าวน้ำหอมสด เนื้อมะพร้าวอ่อน',
            price: 90,
            preparationTime: 2,
            isVegetarian: true,
            isVegan: true,
            isGlutenFree: true,
            isAvailable: true,
          },
        ],
      },
      {
        // ของสำเร็จรูป: หยิบจากตู้ ไม่ผ่านครัว และนับสต๊อกในตัวเมนูเอง
        // (โหมดนี้ใช้ได้โดยไม่ต้องซื้อ INVENTORY_MODULE — ร้านที่ซื้อแล้วค่อยย้ายไป
        // ผูก inventoryItemId ให้คลังกลางเป็นเจ้าของยอดแทน)
        name: 'ของสำเร็จรูป & ของทานเล่น',
        description: 'น้ำดื่ม เครื่องดื่มกระป๋อง ไอศกรีม ขนม — หยิบเสิร์ฟได้ทันที',
        displayOrder: 6,
        revenueType: RevenueType.RETAIL_GOODS,
        items: [
          {
            name: 'น้ำดื่ม 600 มล.',
            description: 'น้ำดื่มบรรจุขวด',
            price: 20,
            cost: 7,
            preparationTime: 0,
            isVegetarian: true,
            isVegan: true,
            isGlutenFree: true,
            isAvailable: true,
            itemKind: 'READY_MADE',
            trackStock: true,
            stockQty: 120,
            lowStockThreshold: 24,
          },
          {
            name: 'โค้กกระป๋อง',
            description: 'น้ำอัดลมกระป๋อง 325 มล. แช่เย็น',
            price: 30,
            cost: 14,
            preparationTime: 0,
            isVegetarian: true,
            isAvailable: true,
            itemKind: 'READY_MADE',
            trackStock: true,
            stockQty: 72,
            lowStockThreshold: 12,
          },
          {
            name: 'ไอศกรีมแท่ง',
            description: 'ไอศกรีมแท่งจากตู้แช่หน้าร้าน',
            price: 35,
            cost: 18,
            preparationTime: 0,
            isVegetarian: true,
            isAvailable: true,
            itemKind: 'READY_MADE',
            trackStock: true,
            stockQty: 48,
            lowStockThreshold: 10,
          },
          {
            name: 'ขนมถุง',
            description: 'ขนมขบเคี้ยวบรรจุถุง',
            price: 25,
            cost: 12,
            preparationTime: 0,
            isVegetarian: true,
            isAvailable: true,
            itemKind: 'READY_MADE',
            trackStock: true,
            stockQty: 60,
            lowStockThreshold: 12,
          },
        ],
      },
    ];

    let categoryCount = 0;
    let itemCount = 0;

    for (const catData of categorySeed) {
      const category = await this.prisma.menuCategory.create({
        data: {
          tenantId,
          restaurantId: mainRestaurant.id,
          name: catData.name,
          description: catData.description,
          displayOrder: catData.displayOrder,
          revenueType: catData.revenueType ?? RevenueType.FOOD,
          isActive: true,
        },
      });
      categoryCount++;

      for (let i = 0; i < catData.items.length; i++) {
        const item = catData.items[i];
        const created = await this.prisma.menuItem.create({
          data: {
            tenantId,
            restaurantId: mainRestaurant.id,
            categoryId: category.id,
            name: item.name,
            description: item.description,
            price: item.price,
            preparationTime: item.preparationTime,
            isVegetarian: (item as any).isVegetarian ?? false,
            isVegan: (item as any).isVegan ?? false,
            isGlutenFree: (item as any).isGlutenFree ?? false,
            isSpicy: (item as any).isSpicy ?? false,
            spicyLevel: (item as any).spicyLevel ?? null,
            isAvailable: item.isAvailable,
            displayOrder: i + 1,
            itemKind: (item as any).itemKind ?? 'COOKED',
            // ของสำเร็จรูปต้องมีต้นทุน ไม่งั้นรายงานกำไรอ่านเป็น 100% ทุกตัว
            cost: (item as any).cost ?? null,
            trackStock: (item as any).trackStock ?? false,
            stockQty: (item as any).stockQty ?? 0,
            lowStockThreshold: (item as any).lowStockThreshold ?? null,
          },
        });

        // ยอดยกมาต้องมีบรรทัดในสมุดเดินสต๊อก ไม่งั้นหน้าประวัติจะโชว์ยอดที่อธิบายที่มาไม่ได้
        if (created.trackStock && created.stockQty > 0) {
          await this.prisma.menuItemStockMovement.create({
            data: {
              tenantId,
              menuItemId: created.id,
              type: 'OPENING',
              quantity: created.stockQty,
              balanceAfter: created.stockQty,
              unitCost: created.cost ?? undefined,
              referenceType: 'manual',
              note: 'ยอดยกมาตอนเปิดร้าน (ข้อมูลตัวอย่าง)',
              createdBy: 'seeder',
            },
          });
        }

        itemCount++;
      }
    }

    // ── Bar menu ──────────────────────────────────────────────────────────────
    const existingBarCats = await this.prisma.menuCategory.count({
      where: { tenantId, restaurantId: lobbyBar.id },
    });

    if (existingBarCats === 0) {
      const barCocktails = await this.prisma.menuCategory.create({
        data: {
          tenantId,
          restaurantId: lobbyBar.id,
          name: 'ค็อกเทลและเครื่องดื่มแอลกอฮอล์',
          description: 'ค็อกเทลทำสด ไวน์ เบียร์ สปิริต',
          displayOrder: 1,
          revenueType: RevenueType.BEVERAGE,
          isActive: true,
        },
      });
      categoryCount++;

      const barItems = [
        {
          name: 'Mountain Breeze',
          description: 'Vodka, Blue Curacao, Lime Juice, Soda',
          price: 280,
          preparationTime: 5,
        },
        {
          name: 'Thai Mojito',
          description: 'White Rum, Mint, Lime, Lemongrass, Soda',
          price: 260,
          preparationTime: 7,
        },
        {
          name: 'Sunset Spritz',
          description: 'Aperol, Prosecco, Orange Slice',
          price: 320,
          preparationTime: 5,
        },
        {
          name: 'เบียร์สด (Chang / Singha)',
          description: 'เบียร์สดแก้วใหญ่ เย็นสดชื่น',
          price: 120,
          preparationTime: 2,
        },
        {
          name: 'House Wine (แดง/ขาว)',
          description: 'House wine แก้ว เลือกแดงหรือขาว',
          price: 220,
          preparationTime: 1,
        },
      ];

      for (let i = 0; i < barItems.length; i++) {
        const item = barItems[i];
        await this.prisma.menuItem.create({
          data: {
            tenantId,
            restaurantId: lobbyBar.id,
            categoryId: barCocktails.id,
            name: item.name,
            description: item.description,
            price: item.price,
            preparationTime: item.preparationTime,
            isAvailable: true,
            displayOrder: i + 1,
          },
        });
        itemCount++;
      }
    }

    // ── POS staff accounts ────────────────────────────────────────────────────
    // Each staff member gets allowedSystems scoped to their role:
    //   waiter / chef / cashier → ["pos"] only
    //   restaurant_manager → ["main","pos"]
    const posStaff = [
      {
        email: 'waiter1@mountainviewresort.test',
        firstName: 'สมชาย',
        lastName: 'ใจดี',
        role: 'waiter',
        employeeId: 'MVR-W001',
        allowedSystems: '["pos"]',
      },
      {
        email: 'waiter2@mountainviewresort.test',
        firstName: 'สมหญิง',
        lastName: 'รักงาน',
        role: 'waiter',
        employeeId: 'MVR-W002',
        allowedSystems: '["pos"]',
      },
      {
        email: 'chef1@mountainviewresort.test',
        firstName: 'วิชัย',
        lastName: 'ฝีมือดี',
        role: 'chef',
        employeeId: 'MVR-C001',
        allowedSystems: '["pos"]',
      },
      {
        email: 'cashier1@mountainviewresort.test',
        firstName: 'นภา',
        lastName: 'คล่องแคล่ว',
        role: 'cashier',
        employeeId: 'MVR-CA001',
        allowedSystems: '["pos"]',
      },
      {
        email: 'restaurant.manager@mountainviewresort.test',
        firstName: 'ประสิทธิ์',
        lastName: 'บริหารเก่ง',
        role: 'restaurant_manager',
        employeeId: 'MVR-M001',
        allowedSystems: '["main","pos"]',
      },
    ];

    const hashedPosPassword = await bcrypt.hash('pos123456', 10);
    let posCreated = 0;
    let posUpdated = 0;

    for (const staff of posStaff) {
      const existing = await this.prisma.user.findUnique({ where: { email: staff.email } });
      if (!existing) {
        await this.prisma.user.create({
          data: {
            email: staff.email,
            password: hashedPosPassword,
            firstName: staff.firstName,
            lastName: staff.lastName,
            role: staff.role,
            employeeId: staff.employeeId,
            tenantId,
            status: 'active',
            allowedSystems: staff.allowedSystems,
          } as any,
        });
        posCreated++;
      } else {
        // Ensure allowedSystems is correct on re-seed
        await this.prisma.user.update({
          where: { id: existing.id },
          data: {
            tenantId,
            allowedSystems: staff.allowedSystems,
            password: hashedPosPassword,
          } as any,
        });
        posUpdated++;
      }
    }

    this.logger.log(
      `  ✓ POS staff: ${posCreated} created, ${posUpdated} updated` +
        ` (password: pos123456, systems: waiter/chef/cashier → POS only, manager → main+POS)`,
    );

    // ── HR Terminal staff accounts ────────────────────────────────────────────
    // Login via POST /auth/hr/login → systemContext="hr".
    // Permissions reuse the warehousePermissions column (same as accounting-users).
    const hrStaff = [
      {
        email: 'hr.manager@mountainviewresort.test',
        firstName: 'อารยา',
        lastName: 'บริหารคน',
        role: 'hr_manager',
        employeeId: 'MVR-HR001',
        permissions: HR_DEFAULT_PERMISSIONS.hr_manager,
      },
      {
        email: 'payroll@mountainviewresort.test',
        firstName: 'เกศรา',
        lastName: 'จ่ายตรง',
        role: 'payroll_officer',
        employeeId: 'MVR-HR002',
        permissions: HR_DEFAULT_PERMISSIONS.payroll_officer,
      },
    ];

    const hashedHrPassword = await bcrypt.hash('hr123456', 10);
    let hrCreated = 0;
    let hrUpdated = 0;

    for (const staff of hrStaff) {
      const existing = await this.prisma.user.findUnique({ where: { email: staff.email } });
      if (!existing) {
        await this.prisma.user.create({
          data: {
            email: staff.email,
            password: hashedHrPassword,
            firstName: staff.firstName,
            lastName: staff.lastName,
            role: staff.role,
            employeeId: staff.employeeId,
            tenantId,
            status: 'active',
            allowedSystems: '["main","hr"]',
            warehousePermissions: JSON.stringify(staff.permissions),
          } as any,
        });
        hrCreated++;
      } else {
        await this.prisma.user.update({
          where: { id: existing.id },
          data: {
            tenantId,
            allowedSystems: '["main","hr"]',
            password: hashedHrPassword,
            warehousePermissions: JSON.stringify(staff.permissions),
          } as any,
        });
        hrUpdated++;
      }
    }

    this.logger.log(
      `  ✓ HR staff: ${hrCreated} created, ${hrUpdated} updated` +
        ` (password: hr123456, systems: main+HR, login via /auth/hr/login)`,
    );

    // ── Backfill allowedSystems for existing hotel owner/admins ───────────────
    // tenant_admin and manager (non-restaurant) who were created before this migration
    // should be allowed into both systems.
    await (this.prisma.user.updateMany as any)({
      where: {
        tenantId,
        role: { in: ['tenant_admin', 'manager', 'receptionist'] },
        allowedSystems: '["main"]', // only update users still on default
      },
      data: { allowedSystems: '["main","pos"]' },
    }).catch(() => {
      // allowedSystems column may not exist yet — ignore (will work after db:refresh)
    });

    this.logger.log(
      `✅ Restaurant seed complete: 2 venues, ${categoryCount} categories, ${itemCount} menu items`,
    );
  }

  /**
   * Clear all data (ระวัง! ใช้สำหรับ development เท่านั้น)
   */
  async clear(): Promise<void> {
    this.logger.warn('🗑️ Clearing all data...');
    this.logger.warn('⚠️ Clear function not implemented. Use migration revert instead.');
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // INVENTORY MANAGEMENT SEEDER
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Seed Inventory data for demo tenants that have INVENTORY_MODULE add-on.
   * Creates: item categories, inventory items, suppliers, warehouses,
   * room-type amenity templates, and demo stock balances.
   */
  /**
   * Canonical cooking-ingredient catalogue for the premium demo tenant.
   * These become tracked InventoryItems (kitchen warehouse) and are the ONLY
   * ingredients recipes/the mockup button may reference — so every ingredient
   * shows as in-stock ("นับสต๊อก") rather than free-text ("นอกคลัง").
   * Names intentionally match the frontend mock-recipe ingredient names so the
   * "Mockup Recipe" button links them automatically.
   */
  private cookingIngredientCatalog(): Array<{
    sku: string;
    name: string;
    catCode: string;
    unit: string;
    reorderPoint: number;
    reorderQty: number;
    minStock: number;
    isPerishable: boolean;
    shelfLifeDays: number | null;
    qty: number;
    avgCost: number;
  }> {
    const veg = 'CAT-FB-VEG';
    const dry = 'CAT-FB-DRY';
    const meat = 'CAT-FB-MEAT';
    const dairy = 'CAT-FB-DAIRY';
    // [sku, name, catCode, unit, reorderPoint, reorderQty, minStock, perishable, shelfLifeDays, qty, avgCost]
    const rows: Array<
      [string, string, string, string, number, number, number, boolean, number | null, number, number]
    > = [
      // — ผักและผลไม้ (CAT-FB-VEG) —
      ['ING-PAPAYA', 'มะละกอดิบ', veg, 'KG', 3, 8, 2, true, 14, 8, 25],
      ['ING-TOMATO-CHERRY', 'มะเขือเทศราชินี', veg, 'KG', 2, 5, 1, true, 10, 5, 40],
      ['ING-LONGBEAN', 'ถั่วฝักยาว', veg, 'KG', 2, 4, 1, true, 7, 4, 30],
      ['ING-GARLIC', 'กระเทียม', veg, 'KG', 2, 6, 1, false, 60, 6, 90],
      ['ING-CHILI', 'พริกขี้หนู', veg, 'KG', 1, 3, 0.5, true, 10, 3, 120],
      ['ING-CHILI-SUAN', 'พริกขี้หนูสวน', veg, 'KG', 1, 2, 0.5, true, 10, 2, 150],
      ['ING-LIME', 'มะนาว', veg, 'KG', 2, 5, 1, true, 14, 5, 60],
      ['ING-SPRING-ONION', 'ต้นหอม', veg, 'KG', 1, 3, 0.5, true, 7, 3, 40],
      ['ING-BEANSPROUT', 'ถั่วงอก', veg, 'KG', 2, 4, 1, true, 3, 4, 25],
      ['ING-LEMONGRASS', 'ตะไคร้', veg, 'KG', 1, 3, 0.5, true, 14, 3, 35],
      ['ING-GALANGAL', 'ข่า', veg, 'KG', 1, 2, 0.5, true, 21, 2, 45],
      ['ING-KAFFIR-LEAF', 'ใบมะกรูด', veg, 'KG', 0.5, 1, 0.2, true, 14, 1, 120],
      ['ING-EGGPLANT-THAI', 'มะเขือไทย', veg, 'KG', 1, 3, 0.5, true, 10, 3, 35],
      ['ING-EGGPLANT-PEA', 'มะเขือพวง', veg, 'KG', 0.5, 1, 0.2, true, 7, 1, 80],
      ['ING-BASIL-SWEET', 'ใบโหระพา', veg, 'KG', 0.5, 1, 0.2, true, 5, 1, 60],
      ['ING-BASIL-HOLY', 'ใบกะเพรา', veg, 'KG', 0.5, 1, 0.2, true, 5, 1, 70],
      ['ING-BELLPEPPER', 'พริกหยวก', veg, 'KG', 1, 3, 0.5, true, 14, 3, 60],
      ['ING-MANGO-RIPE', 'มะม่วงสุก', veg, 'KG', 3, 6, 1, true, 7, 6, 80],
      ['ING-ONION', 'หัวหอมใหญ่', veg, 'KG', 2, 5, 1, false, 30, 5, 35],
      ['ING-POTATO', 'มันฝรั่ง', veg, 'KG', 3, 6, 1, false, 30, 6, 40],
      ['ING-MUSHROOM-STRAW', 'เห็ดฟาง', veg, 'KG', 1, 3, 0.5, true, 4, 3, 90],
      ['ING-GINGER', 'ขิง', veg, 'KG', 1, 3, 0.5, false, 21, 3, 50],
      ['ING-CORIANDER', 'ผักชี', veg, 'KG', 0.5, 1, 0.2, true, 5, 1, 80],
      ['ING-SHALLOT', 'หอมแดง', veg, 'KG', 2, 4, 1, false, 30, 4, 60],
      // — ของแห้ง / เครื่องปรุง (CAT-FB-DRY) —
      ['ING-NOODLE-CHAN', 'เส้นจันท์', dry, 'KG', 4, 10, 2, false, 180, 10, 55],
      ['ING-STICKY-RICE', 'ข้าวเหนียว', dry, 'KG', 8, 20, 4, false, 365, 20, 40],
      ['ING-JASMINE-RICE', 'ข้าวสาร', dry, 'KG', 10, 30, 5, false, 365, 30, 45],
      ['ING-PEANUT-ROASTED', 'ถั่วลิสงคั่ว', dry, 'KG', 2, 5, 1, false, 120, 5, 90],
      ['ING-DRIED-SHRIMP', 'กุ้งแห้ง', dry, 'KG', 1, 3, 0.5, false, 120, 3, 320],
      ['ING-SESAME-WHITE', 'งาขาวคั่ว', dry, 'KG', 1, 2, 0.5, false, 120, 2, 150],
      ['ING-SUGAR-WHITE', 'น้ำตาลทราย', dry, 'KG', 5, 15, 3, false, 365, 15, 28],
      ['ING-PALM-SUGAR', 'น้ำตาลปี๊บ', dry, 'KG', 3, 8, 2, false, 365, 8, 55],
      ['ING-SALT', 'เกลือ', dry, 'KG', 4, 10, 2, false, 730, 10, 15],
      ['ING-PEPPER-BLACK', 'พริกไทยดำ', dry, 'KG', 1, 2, 0.5, false, 365, 2, 400],
      ['ING-FISH-SAUCE', 'น้ำปลา', dry, 'L', 4, 12, 2, false, 365, 12, 45],
      ['ING-SOY-LIGHT', 'ซีอิ๊วขาว', dry, 'L', 3, 8, 2, false, 365, 8, 40],
      ['ING-SOY-DARK', 'ซีอิ๊วดำ', dry, 'L', 2, 6, 1, false, 365, 6, 45],
      ['ING-OYSTER-SAUCE', 'น้ำมันหอย', dry, 'L', 2, 6, 1, false, 365, 6, 90],
      ['ING-VEG-OIL', 'น้ำมันพืช', dry, 'L', 5, 15, 3, false, 365, 15, 55],
      ['ING-TAMARIND', 'น้ำมะขามเปียก', dry, 'KG', 2, 4, 1, false, 180, 4, 70],
      ['ING-CURRY-GREEN', 'พริกแกงเขียวหวาน', dry, 'KG', 1, 3, 0.5, false, 120, 3, 120],
      ['ING-CURRY-MASSAMAN', 'พริกแกงมัสมั่น', dry, 'KG', 1, 3, 0.5, false, 120, 3, 130],
      ['ING-COCONUT-MILK', 'กะทิ', dry, 'L', 8, 20, 4, false, 180, 20, 45],
      ['ING-COFFEE-ROAST', 'กาแฟคั่วบด', dry, 'KG', 2, 4, 1, false, 180, 4, 350],
      ['ING-THAI-TEA', 'ชาไทย', dry, 'KG', 2, 4, 1, false, 180, 4, 180],
      // — เนื้อสัตว์และอาหารทะเล (CAT-FB-MEAT) —
      ['ING-SHRIMP-RIVER', 'กุ้งแม่น้ำ', meat, 'KG', 3, 6, 1, true, 3, 6, 450],
      ['ING-CHICKEN', 'เนื้อไก่', meat, 'KG', 4, 8, 2, true, 3, 8, 85],
      ['ING-PORK-MINCED', 'หมูสับ', meat, 'KG', 3, 6, 1, true, 3, 6, 120],
      ['ING-FISH-FILLET', 'เนื้อปลา', meat, 'KG', 2, 5, 1, true, 3, 5, 150],
      ['ING-SQUID', 'ปลาหมึก', meat, 'KG', 2, 4, 1, true, 3, 4, 220],
      ['ING-MUSSEL', 'หอยแมลงภู่', meat, 'KG', 2, 4, 1, true, 2, 4, 120],
      ['ING-TOFU-FIRM', 'เต้าหู้แข็ง', meat, 'KG', 2, 5, 1, true, 7, 5, 45],
      ['ING-LAMB-SHOULDER', 'เนื้อแกะ', meat, 'KG', 2, 4, 1, true, 3, 4, 480],
      // — ผลิตภัณฑ์นมและไข่ (CAT-FB-DAIRY) —
      ['ING-EGG', 'ไข่ไก่', dairy, 'PIECE', 48, 120, 24, true, 21, 120, 4],
      ['ING-BUTTER', 'เนย', dairy, 'KG', 2, 4, 1, true, 60, 4, 220],
      ['ING-MILK-FRESH', 'นมสด', dairy, 'L', 4, 12, 2, true, 10, 12, 35],
      ['ING-CONDENSED-MILK', 'นมข้นหวาน', dairy, 'L', 3, 9, 1.5, false, 365, 9, 58],
    ];
    return rows.map((r) => ({
      sku: r[0],
      name: r[1],
      catCode: r[2],
      unit: r[3],
      reorderPoint: r[4],
      reorderQty: r[5],
      minStock: r[6],
      isPerishable: r[7],
      shelfLifeDays: r[8],
      qty: r[9],
      avgCost: r[10],
    }));
  }

  /**
   * Seed MenuItemRecipe + RecipeIngredient for the premium demo tenant's menu,
   * linking every ingredient to a tracked InventoryItem (itemId) seeded by
   * seedInventoryData. Runs AFTER seedInventoryData so the items exist. Scoped
   * strictly to premium.test@email.com. Idempotent (skips menu items that
   * already have a recipe).
   */
  private async seedRestaurantRecipes(): Promise<void> {
    this.logger.log('🍳 Seeding restaurant recipes (inventory-linked)...');

    const ownerUser = await this.prisma.user.findFirst({
      where: { email: 'premium.test@email.com' },
    });
    if (!ownerUser?.tenantId) {
      this.logger.warn('  ⚠️  premium.test@email.com not found, skipping recipe seed');
      return;
    }
    const tenantId = ownerUser.tenantId;

    const mainRestaurant = await this.prisma.restaurant.findFirst({
      where: { tenantId, code: 'MVR-MAIN' },
    });
    if (!mainRestaurant) {
      this.logger.warn('  ⚠️  Main restaurant (MVR-MAIN) not found, skipping recipe seed');
      return;
    }

    // Inventory item lookup by SKU (the source of truth for itemId links).
    const invItems = await this.prisma.inventoryItem.findMany({
      where: { tenantId },
      select: { id: true, sku: true, name: true, unit: true },
    });
    const itemBySku = new Map(invItems.map((it) => [it.sku, it]));

    // menuName → recipe. Every ingredient references a cooking-ingredient SKU so
    // it is inventory-backed. Menu names must match seedRestaurantData exactly.
    type Ing = { sku: string; quantity: number; unit: string; notes?: string };
    const recipes: Array<{
      menu: string;
      servings: number;
      instructions: string;
      notes: string;
      ingredients: Ing[];
    }> = [
      {
        menu: 'ผัดไทยกุ้งสด',
        servings: 2,
        instructions:
          '1. แช่เส้นจันท์ในน้ำอุ่นจนนุ่ม สะเด็ดน้ำ\n2. ผัดกุ้งจนสุก ตักพัก\n3. ผัดเส้นกับน้ำผัดไท (มะขาม+น้ำตาล+ซีอิ๊ว)\n4. เขี่ยเส้น ทอดไข่แล้วคลุก\n5. ใส่ถั่วงอก ต้นหอม โรยถั่วลิสง',
        notes: 'ใช้เส้นจันท์เบอร์ 3 ไฟแรงได้ wok hei',
        ingredients: [
          { sku: 'ING-NOODLE-CHAN', quantity: 200, unit: 'กรัม', notes: 'แช่น้ำอุ่นก่อนผัด' },
          { sku: 'ING-SHRIMP-RIVER', quantity: 150, unit: 'กรัม', notes: 'ปอกเปลือก ผ่าหลัง' },
          { sku: 'ING-EGG', quantity: 2, unit: 'ฟอง' },
          { sku: 'ING-BEANSPROUT', quantity: 80, unit: 'กรัม' },
          { sku: 'ING-SPRING-ONION', quantity: 20, unit: 'กรัม', notes: 'หั่นท่อน' },
          { sku: 'ING-PEANUT-ROASTED', quantity: 30, unit: 'กรัม', notes: 'ป่น' },
          { sku: 'ING-TAMARIND', quantity: 45, unit: 'กรัม' },
          { sku: 'ING-SUGAR-WHITE', quantity: 15, unit: 'กรัม' },
          { sku: 'ING-SOY-LIGHT', quantity: 30, unit: 'มล.' },
          { sku: 'ING-VEG-OIL', quantity: 45, unit: 'มล.' },
        ],
      },
      {
        menu: 'ต้มยำกุ้ง',
        servings: 2,
        instructions:
          '1. ต้มน้ำใส่ตะไคร้ ข่า ใบมะกรูด\n2. ใส่กุ้ง เคี่ยวจนสุก\n3. ใส่เห็ดฟาง\n4. ปรุงรสน้ำปลา มะนาว พริก\n5. ปิดไฟ โรยผักชี',
        notes: 'ใส่มะนาวตอนปิดไฟ กันขม',
        ingredients: [
          { sku: 'ING-SHRIMP-RIVER', quantity: 200, unit: 'กรัม' },
          { sku: 'ING-LEMONGRASS', quantity: 20, unit: 'กรัม', notes: 'ทุบ หั่นท่อน' },
          { sku: 'ING-GALANGAL', quantity: 15, unit: 'กรัม' },
          { sku: 'ING-KAFFIR-LEAF', quantity: 3, unit: 'กรัม', notes: 'ฉีก' },
          { sku: 'ING-MUSHROOM-STRAW', quantity: 100, unit: 'กรัม', notes: 'ผ่าครึ่ง' },
          { sku: 'ING-CHILI-SUAN', quantity: 10, unit: 'กรัม', notes: 'ทุบ' },
          { sku: 'ING-FISH-SAUCE', quantity: 30, unit: 'มล.' },
          { sku: 'ING-LIME', quantity: 40, unit: 'มล.', notes: 'คั้นน้ำ' },
          { sku: 'ING-CORIANDER', quantity: 5, unit: 'กรัม' },
        ],
      },
      {
        menu: 'แกงเขียวหวานไก่',
        servings: 3,
        instructions:
          '1. เคี่ยวกะทิจนแตกมัน ผัดพริกแกง\n2. ใส่ไก่ ผัดจนสุก\n3. เติมกะทิ+น้ำ เคี่ยว 10 นาที\n4. ใส่มะเขือ เคี่ยวต่อ\n5. ปรุงรส ใส่ใบโหระพา',
        notes: 'ใส่ใบโหระพาหลังปิดไฟ',
        ingredients: [
          { sku: 'ING-CHICKEN', quantity: 300, unit: 'กรัม', notes: 'หั่นพอดีคำ' },
          { sku: 'ING-CURRY-GREEN', quantity: 45, unit: 'กรัม' },
          { sku: 'ING-COCONUT-MILK', quantity: 400, unit: 'มล.', notes: 'แบ่ง 2 ส่วน' },
          { sku: 'ING-EGGPLANT-THAI', quantity: 100, unit: 'กรัม', notes: 'หั่นครึ่ง' },
          { sku: 'ING-EGGPLANT-PEA', quantity: 50, unit: 'กรัม' },
          { sku: 'ING-BASIL-SWEET', quantity: 10, unit: 'กรัม' },
          { sku: 'ING-FISH-SAUCE', quantity: 30, unit: 'มล.' },
          { sku: 'ING-PALM-SUGAR', quantity: 10, unit: 'กรัม' },
        ],
      },
      {
        menu: 'ข้าวมันไก่',
        servings: 2,
        instructions:
          '1. หุงข้าวกับน้ำมันไก่ กระเทียม ขิง\n2. ต้มไก่จนสุก แช่น้ำเย็น\n3. สับไก่ จัดจานคู่ข้าว\n4. เสิร์ฟพร้อมน้ำจิ้มและซุป',
        notes: 'ข้าวต้องหอมมันแต่ไม่เละ',
        ingredients: [
          { sku: 'ING-JASMINE-RICE', quantity: 300, unit: 'กรัม' },
          { sku: 'ING-CHICKEN', quantity: 350, unit: 'กรัม' },
          { sku: 'ING-GARLIC', quantity: 20, unit: 'กรัม' },
          { sku: 'ING-GINGER', quantity: 20, unit: 'กรัม' },
          { sku: 'ING-VEG-OIL', quantity: 30, unit: 'มล.' },
          { sku: 'ING-SOY-LIGHT', quantity: 30, unit: 'มล.' },
          { sku: 'ING-CORIANDER', quantity: 5, unit: 'กรัม' },
        ],
      },
      {
        menu: 'ข้าวต้มปลา',
        servings: 1,
        instructions:
          '1. ต้มข้าวสวยกับน้ำซุปจนเดือด\n2. ใส่เนื้อปลา ขิงซอย\n3. ปรุงรสน้ำปลา\n4. โรยต้นหอม ผักชี พริกไทย',
        notes: 'ปลาสดลวกพอสุก เนื้อไม่แข็ง',
        ingredients: [
          { sku: 'ING-JASMINE-RICE', quantity: 150, unit: 'กรัม', notes: 'ข้าวสวย' },
          { sku: 'ING-FISH-FILLET', quantity: 150, unit: 'กรัม', notes: 'หั่นชิ้น' },
          { sku: 'ING-GINGER', quantity: 15, unit: 'กรัม', notes: 'ซอย' },
          { sku: 'ING-GARLIC', quantity: 10, unit: 'กรัม', notes: 'เจียว' },
          { sku: 'ING-SPRING-ONION', quantity: 10, unit: 'กรัม' },
          { sku: 'ING-CORIANDER', quantity: 5, unit: 'กรัม' },
          { sku: 'ING-FISH-SAUCE', quantity: 15, unit: 'มล.' },
        ],
      },
      {
        menu: 'โจ๊กหมูสับ',
        servings: 1,
        instructions:
          '1. เคี่ยวข้าวจนเป็นโจ๊กเนียน\n2. ปั้นหมูสับหยอดลงต้ม\n3. ตอกไข่\n4. โรยขิงซอย ต้นหอม พริกไทย',
        notes: 'คนบ่อย ๆ กันข้าวติดก้นหม้อ',
        ingredients: [
          { sku: 'ING-JASMINE-RICE', quantity: 120, unit: 'กรัม' },
          { sku: 'ING-PORK-MINCED', quantity: 150, unit: 'กรัม' },
          { sku: 'ING-EGG', quantity: 1, unit: 'ฟอง' },
          { sku: 'ING-GINGER', quantity: 15, unit: 'กรัม', notes: 'ซอย' },
          { sku: 'ING-SPRING-ONION', quantity: 10, unit: 'กรัม' },
          { sku: 'ING-SOY-LIGHT', quantity: 15, unit: 'มล.' },
          { sku: 'ING-PEPPER-BLACK', quantity: 1, unit: 'กรัม' },
        ],
      },
      {
        menu: 'ไข่กระทะ',
        servings: 1,
        instructions:
          '1. ตั้งกระทะร้อน ใส่น้ำมัน\n2. ตอกไข่ ใส่หมูสับ\n3. ปรุงรส โรยต้นหอม พริกไทย\n4. เสิร์ฟร้อนในกระทะ',
        notes: 'ไข่แดงเยิ้มกำลังดี',
        ingredients: [
          { sku: 'ING-EGG', quantity: 2, unit: 'ฟอง' },
          { sku: 'ING-PORK-MINCED', quantity: 50, unit: 'กรัม' },
          { sku: 'ING-SPRING-ONION', quantity: 10, unit: 'กรัม' },
          { sku: 'ING-VEG-OIL', quantity: 15, unit: 'มล.' },
          { sku: 'ING-PEPPER-BLACK', quantity: 0.5, unit: 'กรัม' },
        ],
      },
      {
        // English-named variant present in some seeded menus (demo parity).
        menu: 'Som Tum Thai',
        servings: 1,
        instructions:
          '1. โขลกกระเทียม พริก\n2. ใส่มะเขือเทศ ถั่วฝักยาว โขลกเบา ๆ\n3. ใส่มะละกอขูด คลุกเคล้า\n4. ปรุงรสน้ำปลา มะนาว น้ำตาลปี๊บ กุ้งแห้ง\n5. โรยถั่วลิสงคั่ว',
        notes: 'มะละกอสดกรอบ ใส่มะนาวท้ายสุดรักษาสี',
        ingredients: [
          { sku: 'ING-PAPAYA', quantity: 200, unit: 'กรัม', notes: 'ขูดเส้น' },
          { sku: 'ING-TOMATO-CHERRY', quantity: 50, unit: 'กรัม', notes: 'ผ่าครึ่ง' },
          { sku: 'ING-LONGBEAN', quantity: 30, unit: 'กรัม', notes: 'หั่นท่อน' },
          { sku: 'ING-DRIED-SHRIMP', quantity: 15, unit: 'กรัม' },
          { sku: 'ING-PEANUT-ROASTED', quantity: 20, unit: 'กรัม' },
          { sku: 'ING-GARLIC', quantity: 10, unit: 'กรัม' },
          { sku: 'ING-CHILI', quantity: 5, unit: 'กรัม', notes: 'ปรับตามชอบ' },
          { sku: 'ING-FISH-SAUCE', quantity: 22, unit: 'มล.' },
          { sku: 'ING-PALM-SUGAR', quantity: 15, unit: 'กรัม' },
          { sku: 'ING-LIME', quantity: 30, unit: 'มล.', notes: 'คั้นน้ำ' },
        ],
      },
      {
        // English-named variant present in some seeded menus (demo parity).
        menu: 'Massaman Lamb',
        servings: 4,
        instructions:
          '1. ผัดพริกแกงมัสมั่นกับกะทิจนหอม\n2. ใส่เนื้อแกะ ผัดจนผิวเหลือง\n3. เติมกะทิ+น้ำ เคี่ยวไฟอ่อน 45 นาที\n4. ใส่มันฝรั่ง หัวหอม ถั่วลิสง เคี่ยวต่อ\n5. ปรุงรสน้ำปลา น้ำตาลปี๊บ น้ำมะขาม จนซอสข้น',
        notes: 'เคี่ยวไฟอ่อนนาน ๆ เนื้อนุ่มละลาย',
        ingredients: [
          { sku: 'ING-LAMB-SHOULDER', quantity: 600, unit: 'กรัม', notes: 'หั่นชิ้นใหญ่' },
          { sku: 'ING-CURRY-MASSAMAN', quantity: 60, unit: 'กรัม' },
          { sku: 'ING-COCONUT-MILK', quantity: 400, unit: 'มล.' },
          { sku: 'ING-POTATO', quantity: 200, unit: 'กรัม', notes: 'หั่นสี่เหลี่ยม' },
          { sku: 'ING-ONION', quantity: 100, unit: 'กรัม', notes: 'หั่น 4 ส่วน' },
          { sku: 'ING-PEANUT-ROASTED', quantity: 50, unit: 'กรัม' },
          { sku: 'ING-TAMARIND', quantity: 30, unit: 'กรัม' },
          { sku: 'ING-PALM-SUGAR', quantity: 22, unit: 'กรัม' },
          { sku: 'ING-FISH-SAUCE', quantity: 30, unit: 'มล.' },
        ],
      },
      {
        menu: 'ข้าวเหนียวมะม่วง',
        servings: 2,
        instructions:
          '1. แช่ข้าวเหนียวข้ามคืน แล้วนึ่ง\n2. ต้มกะทิ+เกลือ+น้ำตาล\n3. ราดกะทิลงข้าวเหนียวร้อน พัก 15 นาที\n4. จัดจานคู่มะม่วง โรยงา',
        notes: 'มะม่วงน้ำดอกไม้สุกกำลังดี',
        ingredients: [
          { sku: 'ING-STICKY-RICE', quantity: 200, unit: 'กรัม', notes: 'แช่น้ำข้ามคืน' },
          { sku: 'ING-MANGO-RIPE', quantity: 200, unit: 'กรัม', notes: 'หั่นชิ้น' },
          { sku: 'ING-COCONUT-MILK', quantity: 250, unit: 'มล.' },
          { sku: 'ING-SUGAR-WHITE', quantity: 45, unit: 'กรัม' },
          { sku: 'ING-SALT', quantity: 3, unit: 'กรัม' },
          { sku: 'ING-SESAME-WHITE', quantity: 5, unit: 'กรัม', notes: 'โรยหน้า' },
        ],
      },
      {
        menu: 'ชาไทยเย็น',
        servings: 1,
        instructions:
          '1. ชงชาไทยกับน้ำร้อน กรองใบชา\n2. เติมน้ำตาลและนมข้น คนละลาย\n3. ใส่น้ำแข็ง ราดนมสด',
        notes: 'ชาเข้มข้นก่อนใส่น้ำแข็ง',
        ingredients: [
          { sku: 'ING-THAI-TEA', quantity: 20, unit: 'กรัม' },
          { sku: 'ING-SUGAR-WHITE', quantity: 30, unit: 'กรัม' },
          { sku: 'ING-CONDENSED-MILK', quantity: 30, unit: 'มล.' },
          { sku: 'ING-MILK-FRESH', quantity: 50, unit: 'มล.', notes: 'ราดหน้า' },
        ],
      },
      {
        menu: 'กาแฟดำร้อน',
        servings: 1,
        instructions: '1. บดกาแฟ ชงกับน้ำร้อน\n2. เติมน้ำตาลตามชอบ',
        notes: 'อัตราส่วน 1:15 กาแฟต่อน้ำ',
        ingredients: [
          { sku: 'ING-COFFEE-ROAST', quantity: 18, unit: 'กรัม' },
          { sku: 'ING-SUGAR-WHITE', quantity: 5, unit: 'กรัม', notes: 'ตามชอบ' },
        ],
      },
      {
        menu: 'Latte',
        servings: 1,
        instructions:
          '1. สกัดช็อตเอสเพรสโซ่จากกาแฟบด\n2. สตีมนมสดให้เป็นไมโครโฟม\n3. เทนมลงบนช็อต',
        notes: 'นมสดเย็นสตีมฟองละเอียด',
        ingredients: [
          { sku: 'ING-COFFEE-ROAST', quantity: 18, unit: 'กรัม' },
          { sku: 'ING-MILK-FRESH', quantity: 200, unit: 'มล.' },
        ],
      },
    ];

    let recipeCount = 0;
    let relinkedCount = 0;
    let ingredientCount = 0;
    let missingItemWarnings = 0;
    for (const rec of recipes) {
      const menuItem = await this.prisma.menuItem.findFirst({
        where: { tenantId, restaurantId: mainRestaurant.id, name: rec.menu },
      });
      if (!menuItem) {
        this.logger.warn(`  ⚠️  Menu item "${rec.menu}" not found, skipping recipe`);
        continue;
      }

      const existingRecipe = await this.prisma.menuItemRecipe.findUnique({
        where: { menuItemId: menuItem.id },
        include: { ingredients: { select: { itemId: true } } },
      });

      let recipeId: string;
      if (existingRecipe) {
        // Leave a fully inventory-linked recipe alone (may be curated/edited).
        // Upgrade a stale free-text one ("นอกคลัง", e.g. old FE mockup) to be
        // inventory-linked so nothing stays untracked for the demo tenant.
        const fullyLinked =
          existingRecipe.ingredients.length > 0 &&
          existingRecipe.ingredients.every((i) => i.itemId);
        if (fullyLinked) {
          continue;
        }
        await this.prisma.recipeIngredient.deleteMany({
          where: { recipeId: existingRecipe.id },
        });
        await this.prisma.menuItemRecipe.update({
          where: { id: existingRecipe.id },
          data: {
            servings: rec.servings,
            instructions: rec.instructions,
            notes: rec.notes,
          },
        });
        recipeId = existingRecipe.id;
        relinkedCount++;
      } else {
        const created = await this.prisma.menuItemRecipe.create({
          data: {
            menuItemId: menuItem.id,
            servings: rec.servings,
            instructions: rec.instructions,
            notes: rec.notes,
          },
        });
        recipeId = created.id;
        recipeCount++;
      }

      const rows = rec.ingredients
        .map((ing, idx) => {
          const item = itemBySku.get(ing.sku);
          if (!item) {
            missingItemWarnings++;
            this.logger.warn(
              `  ⚠️  Ingredient SKU ${ing.sku} for "${rec.menu}" has no inventory item`,
            );
            return null;
          }
          // The readiness calc (recipe-readiness.service) divides raw stock qty
          // by raw recipe qty WITHOUT any unit conversion, so both must share the
          // item's stocking unit. Recipes are authored in culinary units
          // (กรัม/มล.); convert to the item's base unit (KG/L → ÷1000) and label
          // it with that unit so "ทำได้กี่จาน" and stock deduction are correct.
          const conv = this.toStockUnit(ing.quantity, ing.unit, item.unit ?? '');
          return {
            recipeId,
            name: item.name,
            itemId: item.id,
            quantity: conv.quantity,
            unit: conv.unit,
            wastagePercent: 0,
            notes: ing.notes ?? null,
            displayOrder: idx + 1,
          };
        })
        .filter((r): r is NonNullable<typeof r> => r !== null);

      if (rows.length > 0) {
        await this.prisma.recipeIngredient.createMany({ data: rows });
        ingredientCount += rows.length;
      }
    }

    this.logger.log(
      `  ✓ ${recipeCount} new + ${relinkedCount} re-linked recipes / ` +
        `${ingredientCount} inventory-linked ingredients seeded` +
        (missingItemWarnings ? ` (${missingItemWarnings} missing item warnings)` : ''),
    );
  }

  /**
   * Convert a culinary recipe quantity into the item's stocking unit so the
   * readiness calc (which does no unit conversion) stays correct.
   *   กรัม → KG, มล. → L : ÷1000, labelled with the item's unit.
   *   Anything already in the item's base (ฟอง↔PIECE, matching unit) is kept
   *   as-is with the recipe's own label for readability.
   * Quantities are rounded to 3 decimals (RecipeIngredient.quantity is
   * Decimal(10,3)).
   */
  private toStockUnit(
    qty: number,
    recipeUnit: string,
    itemUnit: string,
  ): { quantity: number; unit: string } {
    const u = (itemUnit || '').toUpperCase();
    const r = recipeUnit || '';
    if ((u === 'KG' || u === 'L') && (r === 'กรัม' || r === 'มล.')) {
      return { quantity: Math.round((qty / 1000) * 1000) / 1000, unit: u };
    }
    return { quantity: qty, unit: recipeUnit || itemUnit };
  }

  private async seedInventoryData(): Promise<void> {
    this.logger.log('📦 Seeding Inventory data...');

    // Only seed for the premium demo tenant (SUB-002)
    const allTenants = await this.tenantsService.findAll();
    const tenant = allTenants.find(
      (t) =>
        (t as any).name_en === 'Mountain View Resort' ||
        (t as any).slug === 'mountain' ||
        t.name === 'Mountain View Resort (Premium Test)',
    );
    if (!tenant) {
      this.logger.warn('  ⚠️ Demo tenant (mountain) not found — skipping inventory seed');
      return;
    }

    const property = await this.prisma.property.findFirst({
      where: { tenantId: tenant.id },
    });
    if (!property) {
      this.logger.warn('  ⚠️ No property found for demo tenant — skipping inventory seed');
      return;
    }

    const tenantId = tenant.id;
    const propertyId = property.id;

    // ── 1. Item Categories (hierarchical) ────────────────────────────────────
    const categoryDefs = [
      { code: 'CAT-FB', name: 'F&B วัตถุดิบ', parentCode: null },
      { code: 'CAT-FB-DRY', name: 'ของแห้ง', parentCode: 'CAT-FB' },
      { code: 'CAT-FB-VEG', name: 'ผักและผลไม้', parentCode: 'CAT-FB' },
      { code: 'CAT-FB-BEV', name: 'เครื่องดื่ม', parentCode: 'CAT-FB' },
      { code: 'CAT-FB-MEAT', name: 'เนื้อสัตว์และอาหารทะเล', parentCode: 'CAT-FB' },
      { code: 'CAT-FB-DAIRY', name: 'ผลิตภัณฑ์นมและไข่', parentCode: 'CAT-FB' },
      { code: 'CAT-RETAIL', name: 'สินค้าร้านค้า / Mini Mart', parentCode: null },
      { code: 'CAT-RETAIL-DRINK', name: 'เครื่องดื่มร้านค้า', parentCode: 'CAT-RETAIL' },
      { code: 'CAT-RETAIL-SNACK', name: 'ขนมและของทานเล่น', parentCode: 'CAT-RETAIL' },
      { code: 'CAT-RETAIL-DAILY', name: 'ของใช้จำเป็น', parentCode: 'CAT-RETAIL' },
      { code: 'CAT-RETAIL-SOUV', name: 'ของฝากและสินค้ารีสอร์ต', parentCode: 'CAT-RETAIL' },
      { code: 'CAT-ROOM', name: 'ของใช้ห้องพัก', parentCode: null },
      { code: 'CAT-ROOM-BED', name: 'ผ้าปูและผ้าห่ม', parentCode: 'CAT-ROOM' },
      { code: 'CAT-ROOM-AMEN', name: 'Amenities', parentCode: 'CAT-ROOM' },
      { code: 'CAT-CLEAN', name: 'น้ำยาทำความสะอาด', parentCode: null },
      { code: 'CAT-MAINT', name: 'อุปกรณ์ซ่อมบำรุง', parentCode: null },
      { code: 'CAT-STAFF', name: 'อุปกรณ์พนักงาน (Staff Equipment)', parentCode: null },
      { code: 'CAT-RENTAL', name: 'อุปกรณ์ให้เช่า (ลานกางเต็นท์)', parentCode: null },
    ];

    const categoryMap: Record<string, string> = {};
    for (const cat of categoryDefs) {
      const parentId = cat.parentCode ? categoryMap[cat.parentCode] : null;
      const existing = await this.prisma.itemCategory.findFirst({
        where: { tenantId, code: cat.code },
      });
      if (!existing) {
        const created = await this.prisma.itemCategory.create({
          data: {
            tenantId,
            code: cat.code,
            name: cat.name,
            parentId,
            isActive: true,
            sortOrder: 0,
          },
        });
        categoryMap[cat.code] = created.id;
        this.logger.log(`  ✓ Category: ${cat.name}`);
      } else {
        categoryMap[cat.code] = existing.id;
      }
    }

    // ── 2. Suppliers ─────────────────────────────────────────────────────────
    const supplierDefs = [
      {
        code: 'SUP-MAKRO',
        name: 'แม็คโคร (Makro)',
        contactPerson: 'จัดซื้อส่วนกลาง',
        email: 'order@makro.co.th',
        phone: '02-999-9999',
        paymentTerms: 'NET30',
        leadTimeDays: 2,
      },
      {
        code: 'SUP-BIGC',
        name: 'บิ๊กซี ซัพพลาย',
        contactPerson: 'ฝ่ายขายส่ง',
        email: 'wholesale@bigc.co.th',
        phone: '02-888-8888',
        paymentTerms: 'COD',
        leadTimeDays: 1,
      },
      {
        code: 'SUP-CLEAN',
        name: 'บริษัท ซัพพลายคลีน จำกัด',
        contactPerson: 'คุณสมหวัง',
        email: 'sales@supplyclean.th',
        phone: '086-111-2222',
        paymentTerms: 'NET15',
        leadTimeDays: 3,
      },
      {
        code: 'SUP-HOTEL',
        name: 'Hotel Amenities TH',
        contactPerson: 'คุณนารี',
        email: 'info@hotelamenities.th',
        phone: '088-555-6666',
        paymentTerms: 'NET30',
        leadTimeDays: 5,
      },
      {
        code: 'SUP-RETAIL',
        name: 'Village Mini Mart Wholesale',
        contactPerson: 'คุณมินตรา',
        email: 'retail@supply-village.th',
        phone: '081-234-5678',
        paymentTerms: 'COD',
        leadTimeDays: 1,
      },
    ];

    const supplierMap: Record<string, string> = {};
    for (const sup of supplierDefs) {
      const existing = await this.prisma.supplier.findFirst({
        where: { tenantId, code: sup.code },
      });
      if (!existing) {
        const created = await this.prisma.supplier.create({
          data: { tenantId, ...sup, isActive: true },
        });
        supplierMap[sup.code] = created.id;
        this.logger.log(`  ✓ Supplier: ${sup.name}`);
      } else {
        supplierMap[sup.code] = existing.id;
      }
    }

    // ── 3. Warehouses ─────────────────────────────────────────────────────────
    const warehouseDefs = [
      { code: 'WH-MAIN', name: 'คลังกลาง', type: 'GENERAL', isDefault: true },
      { code: 'WH-KITCH', name: 'คลังครัว', type: 'KITCHEN', isDefault: false },
      { code: 'WH-HK', name: 'คลัง Housekeeping', type: 'HOUSEKEEPING', isDefault: false },
      { code: 'WH-MAINT', name: 'คลังช่างซ่อม', type: 'MAINTENANCE', isDefault: false },
      { code: 'WH-RETAIL', name: 'คลังร้านขายของ', type: 'GENERAL', isDefault: false },
    ];

    const warehouseMap: Record<string, string> = {};
    for (const wh of warehouseDefs) {
      const existing = await this.prisma.warehouse.findFirst({
        where: { tenantId, propertyId, code: wh.code },
      });
      if (!existing) {
        const created = await this.prisma.warehouse.create({
          data: { tenantId, propertyId, ...wh, type: wh.type as WarehouseType, isActive: true },
        });
        warehouseMap[wh.code] = created.id;
        this.logger.log(`  ✓ Warehouse: ${wh.name}`);
      } else {
        warehouseMap[wh.code] = existing.id;
      }
    }

    // ── 4. Inventory Items ────────────────────────────────────────────────────
    // Cooking raw materials (วัตถุดิบปรุงอาหาร) — the single source of truth that
    // recipe ingredients (seedRestaurantRecipes) link to via itemId, and that the
    // menu-detail "Mockup Recipe" button draws from so every ingredient is
    // in-stock ("นับสต๊อก") instead of free-text ("นอกคลัง"). Premium tenant only.
    const cookingIngredients = this.cookingIngredientCatalog();
    const itemDefs = [
      // — Cooking raw ingredients (kitchen) —
      ...cookingIngredients.map((c) => ({
        sku: c.sku,
        name: c.name,
        catCode: c.catCode,
        unit: c.unit,
        reorderPoint: c.reorderPoint,
        reorderQty: c.reorderQty,
        minStock: c.minStock,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: c.isPerishable,
        supplierCode: 'SUP-MAKRO',
        unitPrice: c.avgCost,
        defaultShelfLifeDays: c.shelfLifeDays,
        barcode: null as string | null,
        brand: null as string | null,
      })),
      // Room Amenities
      {
        sku: 'SOAP-75G',
        name: 'สบู่ก้อน 75g',
        catCode: 'CAT-ROOM-AMEN',
        unit: 'PIECE',
        reorderPoint: 200,
        reorderQty: 500,
        minStock: 50,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-HOTEL',
        unitPrice: 18,
      },
      {
        sku: 'SHAMP-30ML',
        name: 'แชมพู 30ml',
        catCode: 'CAT-ROOM-AMEN',
        unit: 'BOTTLE',
        reorderPoint: 150,
        reorderQty: 400,
        minStock: 30,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-HOTEL',
        unitPrice: 22,
      },
      {
        sku: 'COND-30ML',
        name: 'ครีมนวด 30ml',
        catCode: 'CAT-ROOM-AMEN',
        unit: 'BOTTLE',
        reorderPoint: 150,
        reorderQty: 400,
        minStock: 30,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-HOTEL',
        unitPrice: 22,
      },
      {
        sku: 'TOWEL-BATH',
        name: 'ผ้าเช็ดตัว',
        catCode: 'CAT-ROOM-BED',
        unit: 'PIECE',
        reorderPoint: 100,
        reorderQty: 200,
        minStock: 50,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-HOTEL',
        unitPrice: 120,
      },
      {
        sku: 'TOWEL-FACE',
        name: 'ผ้าเช็ดหน้า',
        catCode: 'CAT-ROOM-BED',
        unit: 'PIECE',
        reorderPoint: 100,
        reorderQty: 200,
        minStock: 50,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-HOTEL',
        unitPrice: 60,
      },
      {
        sku: 'SHEET-STD',
        name: 'ผ้าปูที่นอน (Standard)',
        catCode: 'CAT-ROOM-BED',
        unit: 'SET',
        reorderPoint: 30,
        reorderQty: 60,
        minStock: 15,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-HOTEL',
        unitPrice: 350,
      },
      // F&B Dry goods
      {
        sku: 'RICE-25KG',
        name: 'ข้าวหอมมะลิ 25kg',
        catCode: 'CAT-FB-DRY',
        unit: 'BAG',
        reorderPoint: 10,
        reorderQty: 20,
        minStock: 5,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: true,
        defaultShelfLifeDays: 365,
        supplierCode: 'SUP-MAKRO',
        unitPrice: 780,
      },
      {
        sku: 'FLOUR-1KG',
        name: 'แป้งอเนกประสงค์ 1kg',
        catCode: 'CAT-FB-DRY',
        unit: 'KG',
        reorderPoint: 20,
        reorderQty: 50,
        minStock: 5,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: true,
        defaultShelfLifeDays: 180,
        supplierCode: 'SUP-MAKRO',
        unitPrice: 32,
      },
      {
        sku: 'OIL-5L',
        name: 'น้ำมันพืช 5 ลิตร',
        catCode: 'CAT-FB-DRY',
        unit: 'BOTTLE',
        reorderPoint: 10,
        reorderQty: 24,
        minStock: 3,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: true,
        defaultShelfLifeDays: 365,
        supplierCode: 'SUP-MAKRO',
        unitPrice: 220,
      },
      {
        sku: 'SUGAR-1KG',
        name: 'น้ำตาลทราย 1kg',
        catCode: 'CAT-FB-DRY',
        unit: 'KG',
        reorderPoint: 10,
        reorderQty: 30,
        minStock: 5,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: true,
        defaultShelfLifeDays: 730,
        supplierCode: 'SUP-MAKRO',
        unitPrice: 28,
      },
      // Beverages
      {
        sku: 'WATER-600',
        name: 'น้ำดื่ม 600ml (ลัง 24)',
        catCode: 'CAT-FB-BEV',
        unit: 'BOX',
        reorderPoint: 20,
        reorderQty: 50,
        minStock: 10,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: true,
        defaultShelfLifeDays: 365,
        supplierCode: 'SUP-MAKRO',
        unitPrice: 90,
      },
      {
        sku: 'COLA-330',
        name: 'น้ำอัดลม 330ml (ลัง 24)',
        catCode: 'CAT-FB-BEV',
        unit: 'BOX',
        reorderPoint: 10,
        reorderQty: 20,
        minStock: 5,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: true,
        defaultShelfLifeDays: 365,
        supplierCode: 'SUP-BIGC',
        unitPrice: 180,
      },
      // Retail / Mini Mart products
      {
        sku: 'RT-WATER-600',
        name: 'น้ำดื่ม 600ml',
        catCode: 'CAT-RETAIL-DRINK',
        unit: 'BOTTLE',
        barcode: '8850001000011',
        brand: 'StaySync',
        reorderPoint: 48,
        reorderQty: 120,
        minStock: 24,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: true,
        defaultShelfLifeDays: 365,
        supplierCode: 'SUP-RETAIL',
        unitPrice: 6,
      },
      {
        sku: 'RT-SPARKLING-LEMON',
        name: 'โซดามะนาว 325ml',
        catCode: 'CAT-RETAIL-DRINK',
        unit: 'CAN',
        barcode: '8850001000028',
        brand: 'Fresh Pop',
        reorderPoint: 24,
        reorderQty: 72,
        minStock: 12,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: true,
        defaultShelfLifeDays: 365,
        supplierCode: 'SUP-RETAIL',
        unitPrice: 14,
      },
      {
        sku: 'RT-ICED-TEA',
        name: 'ชาเย็นพร้อมดื่ม 350ml',
        catCode: 'CAT-RETAIL-DRINK',
        unit: 'BOTTLE',
        barcode: '8850001000035',
        brand: 'Thai Tea Co.',
        reorderPoint: 24,
        reorderQty: 72,
        minStock: 12,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: true,
        defaultShelfLifeDays: 180,
        supplierCode: 'SUP-RETAIL',
        unitPrice: 18,
      },
      {
        sku: 'RT-CHIPS-SALT',
        name: 'มันฝรั่งทอดรสเกลือ 50g',
        catCode: 'CAT-RETAIL-SNACK',
        unit: 'BAG',
        barcode: '8850002000010',
        brand: 'Crispy Hill',
        reorderPoint: 20,
        reorderQty: 60,
        minStock: 10,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: true,
        defaultShelfLifeDays: 180,
        supplierCode: 'SUP-RETAIL',
        unitPrice: 16,
      },
      {
        sku: 'RT-NUTS-CASHEW',
        name: 'เม็ดมะม่วงหิมพานต์อบ 40g',
        catCode: 'CAT-RETAIL-SNACK',
        unit: 'BAG',
        barcode: '8850002000027',
        brand: 'Mountain Snack',
        reorderPoint: 15,
        reorderQty: 45,
        minStock: 8,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: true,
        defaultShelfLifeDays: 240,
        supplierCode: 'SUP-RETAIL',
        unitPrice: 28,
      },
      {
        sku: 'RT-COOKIE-BOX',
        name: 'คุกกี้กล่องเล็ก',
        catCode: 'CAT-RETAIL-SNACK',
        unit: 'BOX',
        barcode: '8850002000034',
        brand: 'Resort Bakery',
        reorderPoint: 12,
        reorderQty: 36,
        minStock: 6,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: true,
        defaultShelfLifeDays: 90,
        supplierCode: 'SUP-RETAIL',
        unitPrice: 45,
      },
      {
        sku: 'RT-TOOTHBRUSH',
        name: 'แปรงสีฟันพกพา',
        catCode: 'CAT-RETAIL-DAILY',
        unit: 'PIECE',
        barcode: '8850003000019',
        brand: 'Travel Kit',
        reorderPoint: 15,
        reorderQty: 50,
        minStock: 8,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-RETAIL',
        unitPrice: 12,
      },
      {
        sku: 'RT-TOOTHPASTE',
        name: 'ยาสีฟันหลอดเล็ก 40g',
        catCode: 'CAT-RETAIL-DAILY',
        unit: 'PIECE',
        barcode: '8850003000026',
        brand: 'Travel Kit',
        reorderPoint: 15,
        reorderQty: 50,
        minStock: 8,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-RETAIL',
        unitPrice: 18,
      },
      {
        sku: 'RT-RAINCOAT',
        name: 'เสื้อกันฝนพกพา',
        catCode: 'CAT-RETAIL-DAILY',
        unit: 'PIECE',
        barcode: '8850003000033',
        brand: 'Travel Care',
        reorderPoint: 10,
        reorderQty: 30,
        minStock: 5,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-RETAIL',
        unitPrice: 22,
      },
      {
        sku: 'RT-REPELLENT',
        name: 'สเปรย์กันยุง 60ml',
        catCode: 'CAT-RETAIL-DAILY',
        unit: 'BOTTLE',
        barcode: '8850003000040',
        brand: 'Outdoor Safe',
        reorderPoint: 12,
        reorderQty: 36,
        minStock: 6,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-RETAIL',
        unitPrice: 42,
      },
      {
        sku: 'RT-POSTCARD-MV',
        name: 'โปสการ์ด Mountain View',
        catCode: 'CAT-RETAIL-SOUV',
        unit: 'PIECE',
        barcode: '8850004000018',
        brand: 'Mountain View',
        reorderPoint: 20,
        reorderQty: 100,
        minStock: 10,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-RETAIL',
        unitPrice: 8,
      },
      {
        sku: 'RT-MAGNET-MV',
        name: 'แม่เหล็กติดตู้เย็น Mountain View',
        catCode: 'CAT-RETAIL-SOUV',
        unit: 'PIECE',
        barcode: '8850004000025',
        brand: 'Mountain View',
        reorderPoint: 15,
        reorderQty: 60,
        minStock: 8,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-RETAIL',
        unitPrice: 25,
      },
      // Cleaning Supplies
      {
        sku: 'DETERGENT',
        name: 'น้ำยาซักผ้า 5L',
        catCode: 'CAT-CLEAN',
        unit: 'BOTTLE',
        reorderPoint: 10,
        reorderQty: 24,
        minStock: 3,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-CLEAN',
        unitPrice: 180,
      },
      {
        sku: 'FLOOR-CLN',
        name: 'น้ำยาถูพื้น 5L',
        catCode: 'CAT-CLEAN',
        unit: 'BOTTLE',
        reorderPoint: 8,
        reorderQty: 20,
        minStock: 2,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-CLEAN',
        unitPrice: 150,
      },
      {
        sku: 'TOILET-CLN',
        name: 'น้ำยาล้างห้องน้ำ 750ml',
        catCode: 'CAT-CLEAN',
        unit: 'BOTTLE',
        reorderPoint: 20,
        reorderQty: 48,
        minStock: 5,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-CLEAN',
        unitPrice: 65,
      },
      // Maintenance Parts
      {
        sku: 'BULB-E27',
        name: 'หลอดไฟ LED E27 9W',
        catCode: 'CAT-MAINT',
        unit: 'PIECE',
        reorderPoint: 20,
        reorderQty: 50,
        minStock: 10,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-BIGC',
        unitPrice: 85,
      },
      {
        sku: 'FILTER-AC',
        name: 'ฟิลเตอร์แอร์',
        catCode: 'CAT-MAINT',
        unit: 'PIECE',
        reorderPoint: 10,
        reorderQty: 20,
        minStock: 5,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-BIGC',
        unitPrice: 120,
      },
      // Staff Equipment (สำหรับทดสอบ recruitment → เบิกอุปกรณ์พนักงานใหม่)
      {
        sku: 'UNI-POLO-S',
        name: 'เสื้อยูนิฟอร์มโปโล (S)',
        catCode: 'CAT-STAFF',
        unit: 'PIECE',
        reorderPoint: 10,
        reorderQty: 20,
        minStock: 5,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-HOTEL',
        unitPrice: 350,
      },
      {
        sku: 'UNI-POLO-M',
        name: 'เสื้อยูนิฟอร์มโปโล (M)',
        catCode: 'CAT-STAFF',
        unit: 'PIECE',
        reorderPoint: 10,
        reorderQty: 20,
        minStock: 5,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-HOTEL',
        unitPrice: 350,
      },
      {
        sku: 'UNI-POLO-L',
        name: 'เสื้อยูนิฟอร์มโปโล (L)',
        catCode: 'CAT-STAFF',
        unit: 'PIECE',
        reorderPoint: 10,
        reorderQty: 20,
        minStock: 5,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-HOTEL',
        unitPrice: 350,
      },
      {
        sku: 'UNI-SUIT-FO',
        name: 'ชุดสูทพนักงานต้อนรับ',
        catCode: 'CAT-STAFF',
        unit: 'SET',
        reorderPoint: 5,
        reorderQty: 10,
        minStock: 2,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-HOTEL',
        unitPrice: 1500,
      },
      {
        sku: 'NAME-TAG',
        name: 'ป้ายชื่อพนักงาน',
        catCode: 'CAT-STAFF',
        unit: 'PIECE',
        reorderPoint: 15,
        reorderQty: 30,
        minStock: 5,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-HOTEL',
        unitPrice: 60,
      },
      {
        sku: 'APRON-STD',
        name: 'ผ้ากันเปื้อน',
        catCode: 'CAT-STAFF',
        unit: 'PIECE',
        reorderPoint: 10,
        reorderQty: 20,
        minStock: 3,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-HOTEL',
        unitPrice: 120,
      },
      {
        sku: 'SAFETY-SHOE',
        name: 'รองเท้าเซฟตี้',
        catCode: 'CAT-STAFF',
        unit: 'PAIR',
        reorderPoint: 5,
        reorderQty: 10,
        minStock: 2,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-BIGC',
        unitPrice: 450,
      },
      {
        sku: 'STAFF-CAP',
        name: 'หมวกพนักงานครัว',
        catCode: 'CAT-STAFF',
        unit: 'PIECE',
        reorderPoint: 10,
        reorderQty: 20,
        minStock: 3,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-HOTEL',
        unitPrice: 80,
      },
      // ── Rental Equipment (ลานกางเต็นท์ — ให้ลูกค้าเช่า) ──────────────────────
      {
        sku: 'RENT-TENT-4P',
        name: 'เต็นท์โดม 4 คน (ให้เช่า)',
        catCode: 'CAT-RENTAL',
        unit: 'SET',
        reorderPoint: 5,
        reorderQty: 5,
        minStock: 2,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-BIGC',
        unitPrice: 2200,
      },
      {
        sku: 'RENT-SLEEPBAG',
        name: 'ถุงนอน (ให้เช่า)',
        catCode: 'CAT-RENTAL',
        unit: 'PIECE',
        reorderPoint: 10,
        reorderQty: 10,
        minStock: 4,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-BIGC',
        unitPrice: 650,
      },
      {
        sku: 'RENT-CHAIR',
        name: 'เก้าอี้สนามพับได้ (ให้เช่า)',
        catCode: 'CAT-RENTAL',
        unit: 'PIECE',
        reorderPoint: 12,
        reorderQty: 12,
        minStock: 6,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-BIGC',
        unitPrice: 420,
      },
      {
        sku: 'RENT-TABLE',
        name: 'โต๊ะพับแคมป์ปิ้ง (ให้เช่า)',
        catCode: 'CAT-RENTAL',
        unit: 'PIECE',
        reorderPoint: 6,
        reorderQty: 6,
        minStock: 2,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-BIGC',
        unitPrice: 780,
      },
      {
        sku: 'RENT-LANTERN',
        name: 'โคมไฟ LED แคมป์ (ให้เช่า)',
        catCode: 'CAT-RENTAL',
        unit: 'PIECE',
        reorderPoint: 10,
        reorderQty: 10,
        minStock: 4,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-BIGC',
        unitPrice: 350,
      },
      {
        sku: 'RENT-STOVE',
        name: 'เตาแก๊สปิคนิคพกพา (ให้เช่า)',
        catCode: 'CAT-RENTAL',
        unit: 'PIECE',
        reorderPoint: 6,
        reorderQty: 6,
        minStock: 2,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-MAKRO',
        unitPrice: 590,
      },
      {
        sku: 'RENT-COOLER',
        name: 'กระติกน้ำแข็ง 25L (ให้เช่า)',
        catCode: 'CAT-RENTAL',
        unit: 'PIECE',
        reorderPoint: 5,
        reorderQty: 5,
        minStock: 2,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-MAKRO',
        unitPrice: 850,
      },
      {
        sku: 'RENT-COOKSET',
        name: 'ชุดเครื่องครัวแคมป์ปิ้ง (ให้เช่า)',
        catCode: 'CAT-RENTAL',
        unit: 'SET',
        reorderPoint: 6,
        reorderQty: 6,
        minStock: 2,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-MAKRO',
        unitPrice: 690,
      },
      {
        sku: 'RENT-TARP',
        name: 'ฟลายชีท/ผ้าใบกันฝน (ให้เช่า)',
        catCode: 'CAT-RENTAL',
        unit: 'PIECE',
        reorderPoint: 8,
        reorderQty: 8,
        minStock: 3,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-BIGC',
        unitPrice: 480,
      },
      {
        sku: 'RENT-MATTRESS',
        name: 'ที่นอนปิคนิคเป่าลม (ให้เช่า)',
        catCode: 'CAT-RENTAL',
        unit: 'PIECE',
        reorderPoint: 8,
        reorderQty: 8,
        minStock: 3,
        costMethod: 'WEIGHTED_AVG',
        isPerishable: false,
        supplierCode: 'SUP-BIGC',
        unitPrice: 560,
      },
    ];

    // Max-stock ceilings (for the OVERSTOCK / "เหลือเยอะเกิน" classification on
    // the retail Stock Balance dashboard). Only items with a ceiling set can be
    // flagged overstocked; the rest are treated as having no upper bound.
    const maxStockBySku: Record<string, number> = {
      'RT-WATER-600': 120,
      'RT-SPARKLING-LEMON': 120,
      'RT-ICED-TEA': 120,
      'RT-CHIPS-SALT': 120,
      'RT-NUTS-CASHEW': 90,
      'RT-COOKIE-BOX': 72,
      'RT-TOOTHBRUSH': 120,
      'RT-TOOTHPASTE': 120,
      'RT-RAINCOAT': 60,
      'RT-REPELLENT': 72,
      'RT-POSTCARD-MV': 80,
      'RT-MAGNET-MV': 120,
    };

    // ราคาขายหน้าร้านของสินค้าสำเร็จรูป — ใช้ตั้งราคาเมนูตอนกด "สร้างเป็นเมนู"
    // และเป็นตัวตั้งกำไรต่อชิ้นบนหน้า "สินค้าหน้าร้าน"
    //
    // ของฝากสองตัว (RT-POSTCARD-MV / RT-MAGNET-MV) จงใจไม่ตั้งราคา เพื่อให้ตัวนับ
    // "ยังไม่ได้ตั้งราคาขาย" มีของให้ชี้จริง ไม่ใช่ศูนย์ตลอดเวลา
    const retailSellingPriceBySku: Record<string, number> = {
      'RT-WATER-600': 20,
      'RT-SPARKLING-LEMON': 35,
      'RT-ICED-TEA': 40,
      'RT-CHIPS-SALT': 35,
      'RT-NUTS-CASHEW': 60,
      'RT-COOKIE-BOX': 90,
      'RT-TOOTHBRUSH': 30,
      'RT-TOOTHPASTE': 40,
      'RT-RAINCOAT': 50,
      'RT-REPELLENT': 90,
    };

    const itemMap: Record<string, string> = {};
    let itemCount = 0;
    for (const item of itemDefs) {
      const catId = categoryMap[item.catCode];
      const maxStock = maxStockBySku[item.sku] ?? null;
      // ของในหมวดร้านค้าคือของที่หยิบขายได้เลย ที่เหลือเป็นวัตถุดิบ/ของใช้ภายใน
      const itemType = item.catCode.startsWith('CAT-RETAIL') ? 'FINISHED_GOOD' : 'RAW_MATERIAL';
      const sellingPrice = retailSellingPriceBySku[item.sku] ?? null;
      const existing = await this.prisma.inventoryItem.findFirst({
        where: { tenantId, sku: item.sku },
      });
      let itemId: string;
      if (!existing) {
        const created = await this.prisma.inventoryItem.create({
          data: {
            tenantId,
            sku: item.sku,
            name: item.name,
            categoryId: catId,
            unit: item.unit as any,
            itemType: itemType as any,
            sellingPrice,
            costMethod: item.costMethod as any,
            reorderPoint: item.reorderPoint,
            reorderQty: item.reorderQty,
            minStock: item.minStock,
            maxStock,
            barcode: item.barcode ?? null,
            brand: item.brand ?? null,
            isPerishable: item.isPerishable,
            defaultShelfLifeDays: item.defaultShelfLifeDays ?? null,
            isActive: true,
          },
        });
        itemId = created.id;
        itemCount++;
      } else {
        itemId = existing.id;
        // Keep demo ceilings in sync even when re-seeding without a wipe.
        if (maxStock != null && existing.maxStock !== maxStock) {
          await this.prisma.inventoryItem.update({
            where: { id: itemId },
            data: { maxStock },
          });
        }
        // เดิมทุกแถวเป็น RAW_MATERIAL ตาม default ของ migration — ซีดซ้ำโดยไม่ล้าง DB
        // ต้องเลื่อนของหมวดร้านค้าขึ้นเป็นของสำเร็จรูป ไม่งั้นหน้า "สินค้าหน้าร้าน" ว่างเปล่า
        if (existing.itemType !== itemType || (sellingPrice != null && existing.sellingPrice == null)) {
          await this.prisma.inventoryItem.update({
            where: { id: itemId },
            data: { itemType: itemType as any, sellingPrice: sellingPrice ?? undefined },
          });
        }
      }
      itemMap[item.sku] = itemId;

      // Link supplier to item
      const suppId = supplierMap[item.supplierCode];
      if (suppId) {
        const existingLink = await this.prisma.itemSupplier.findFirst({
          where: { itemId, supplierId: suppId },
        });
        if (!existingLink) {
          await this.prisma.itemSupplier.create({
            data: {
              itemId,
              supplierId: suppId,
              unitPrice: item.unitPrice,
              currency: 'THB',
              isPreferred: true,
            },
          });
        }
      }
    }
    this.logger.log(`  ✓ ${itemCount} inventory items seeded`);

    // ── 5. Warehouse Stocks (initial balances) ────────────────────────────────
    const stockDefs: Array<{ sku: string; whCode: string; qty: number; avgCost: number }> = [
      // Cooking raw ingredients — all stocked in the kitchen warehouse so recipes
      // can deduct + compute "ทำได้กี่จาน".
      ...cookingIngredients.map((c) => ({
        sku: c.sku,
        whCode: 'WH-KITCH',
        qty: c.qty,
        avgCost: c.avgCost,
      })),
      // Housekeeping warehouse stocks
      { sku: 'SOAP-75G', whCode: 'WH-HK', qty: 320, avgCost: 18 },
      { sku: 'SHAMP-30ML', whCode: 'WH-HK', qty: 280, avgCost: 22 },
      { sku: 'COND-30ML', whCode: 'WH-HK', qty: 260, avgCost: 22 },
      { sku: 'TOWEL-BATH', whCode: 'WH-HK', qty: 180, avgCost: 120 },
      { sku: 'TOWEL-FACE', whCode: 'WH-HK', qty: 180, avgCost: 60 },
      { sku: 'SHEET-STD', whCode: 'WH-HK', qty: 45, avgCost: 350 },
      { sku: 'DETERGENT', whCode: 'WH-HK', qty: 18, avgCost: 180 },
      { sku: 'TOILET-CLN', whCode: 'WH-HK', qty: 32, avgCost: 65 },
      // Kitchen warehouse stocks
      { sku: 'RICE-25KG', whCode: 'WH-KITCH', qty: 15, avgCost: 780 },
      { sku: 'FLOUR-1KG', whCode: 'WH-KITCH', qty: 25, avgCost: 32 },
      { sku: 'OIL-5L', whCode: 'WH-KITCH', qty: 12, avgCost: 220 },
      { sku: 'SUGAR-1KG', whCode: 'WH-KITCH', qty: 20, avgCost: 28 },
      { sku: 'WATER-600', whCode: 'WH-KITCH', qty: 35, avgCost: 90 },
      { sku: 'COLA-330', whCode: 'WH-KITCH', qty: 15, avgCost: 180 },
      // Retail shop warehouse stocks — จงใจตั้งให้หลากหลายสถานะเพื่อโชว์
      // Stock Balance Dashboard: OVERSTOCK 🔵 / LOW 🟠 / OUT 🔴 / OK 🟢
      { sku: 'RT-WATER-600', whCode: 'WH-RETAIL', qty: 144, avgCost: 6 }, // 🔵 OVERSTOCK (max 120)
      { sku: 'RT-SPARKLING-LEMON', whCode: 'WH-RETAIL', qty: 60, avgCost: 14 }, // 🟢 OK
      { sku: 'RT-ICED-TEA', whCode: 'WH-RETAIL', qty: 18, avgCost: 18 }, // 🟠 LOW (RP 24) + lot ใกล้หมดอายุ
      { sku: 'RT-CHIPS-SALT', whCode: 'WH-RETAIL', qty: 48, avgCost: 16 }, // 🟢 OK + lot ใกล้หมดอายุ
      { sku: 'RT-NUTS-CASHEW', whCode: 'WH-RETAIL', qty: 12, avgCost: 28 }, // 🟠 LOW (RP 15)
      { sku: 'RT-COOKIE-BOX', whCode: 'WH-RETAIL', qty: 10, avgCost: 45 }, // 🟠 LOW (RP 12) + lot หมดอายุแล้ว
      { sku: 'RT-TOOTHBRUSH', whCode: 'WH-RETAIL', qty: 50, avgCost: 12 }, // 🟢 OK
      { sku: 'RT-TOOTHPASTE', whCode: 'WH-RETAIL', qty: 50, avgCost: 18 }, // 🟢 OK
      { sku: 'RT-RAINCOAT', whCode: 'WH-RETAIL', qty: 0, avgCost: 22 }, // 🔴 OUT_OF_STOCK
      { sku: 'RT-REPELLENT', whCode: 'WH-RETAIL', qty: 8, avgCost: 42 }, // 🟠 LOW (RP 12)
      { sku: 'RT-POSTCARD-MV', whCode: 'WH-RETAIL', qty: 100, avgCost: 8 }, // 🔵 OVERSTOCK (max 80)
      { sku: 'RT-MAGNET-MV', whCode: 'WH-RETAIL', qty: 60, avgCost: 25 }, // 🟢 OK
      // Maintenance warehouse stocks
      { sku: 'BULB-E27', whCode: 'WH-MAINT', qty: 35, avgCost: 85 },
      { sku: 'FILTER-AC', whCode: 'WH-MAINT', qty: 12, avgCost: 120 },
      { sku: 'FLOOR-CLN', whCode: 'WH-MAINT', qty: 10, avgCost: 150 },
      // Staff equipment stocks (คลังกลาง) — SAFETY-SHOE จงใจให้น้อยเพื่อทดสอบ 🔴 ต้องสั่งซื้อ + auto-PR
      { sku: 'UNI-POLO-S', whCode: 'WH-MAIN', qty: 15, avgCost: 350 },
      { sku: 'UNI-POLO-M', whCode: 'WH-MAIN', qty: 25, avgCost: 350 },
      { sku: 'UNI-POLO-L', whCode: 'WH-MAIN', qty: 20, avgCost: 350 },
      { sku: 'UNI-SUIT-FO', whCode: 'WH-MAIN', qty: 8, avgCost: 1500 },
      { sku: 'NAME-TAG', whCode: 'WH-MAIN', qty: 40, avgCost: 60 },
      { sku: 'APRON-STD', whCode: 'WH-MAIN', qty: 18, avgCost: 120 },
      { sku: 'SAFETY-SHOE', whCode: 'WH-MAIN', qty: 1, avgCost: 450 },
      { sku: 'STAFF-CAP', whCode: 'WH-MAIN', qty: 15, avgCost: 80 },
      // Rental equipment stocks (WH-MAIN) — อุปกรณ์ลานกางเต็นท์ให้ลูกค้าเช่า
      { sku: 'RENT-TENT-4P', whCode: 'WH-MAIN', qty: 8, avgCost: 2200 },
      { sku: 'RENT-SLEEPBAG', whCode: 'WH-MAIN', qty: 20, avgCost: 650 },
      { sku: 'RENT-CHAIR', whCode: 'WH-MAIN', qty: 24, avgCost: 420 },
      { sku: 'RENT-TABLE', whCode: 'WH-MAIN', qty: 10, avgCost: 780 },
      { sku: 'RENT-LANTERN', whCode: 'WH-MAIN', qty: 18, avgCost: 350 },
      { sku: 'RENT-STOVE', whCode: 'WH-MAIN', qty: 10, avgCost: 590 },
      { sku: 'RENT-COOLER', whCode: 'WH-MAIN', qty: 8, avgCost: 850 },
      { sku: 'RENT-COOKSET', whCode: 'WH-MAIN', qty: 10, avgCost: 690 },
      { sku: 'RENT-TARP', whCode: 'WH-MAIN', qty: 12, avgCost: 480 },
      { sku: 'RENT-MATTRESS', whCode: 'WH-MAIN', qty: 12, avgCost: 560 },
    ];

    let stockCount = 0;
    for (const stock of stockDefs) {
      const itemId = itemMap[stock.sku];
      const warehouseId = warehouseMap[stock.whCode];
      if (!itemId || !warehouseId) continue;

      // Upsert so re-seeding refreshes the demo balances (needed for the
      // LOW/OUT/OVERSTOCK showcase to stay correct without a full DB wipe).
      await this.prisma.warehouseStock.upsert({
        where: { warehouseId_itemId: { warehouseId, itemId } },
        create: {
          warehouseId,
          itemId,
          quantity: stock.qty,
          avgCost: stock.avgCost,
          totalValue: stock.qty * stock.avgCost,
        },
        update: {
          quantity: stock.qty,
          avgCost: stock.avgCost,
          totalValue: stock.qty * stock.avgCost,
        },
      });
      stockCount++;
    }
    this.logger.log(`  ✓ ${stockCount} warehouse stock records seeded`);

    // ── 5b. Inventory Lots (FEFO demo: หลาย lot + lot ใกล้หมดอายุ/หมดอายุแล้ว) ──
    // มอบข้อมูลให้แท็บ "ใกล้หมดอายุ" + KPI nearExpiry/expired ของ Stock Balance
    // Dashboard มีของจริงให้ดู. remainingQty ของแต่ละ lot รวมแล้ว = ยอดสต็อกในคลัง
    // (จำลอง First-Expired-First-Out)
    const lotToday = new Date();
    lotToday.setHours(0, 0, 0, 0);
    const shiftDays = (base: Date, d: number): Date => {
      const next = new Date(base);
      next.setDate(next.getDate() + d);
      return next;
    };

    const lotDefs: Array<{
      sku: string;
      whCode: string;
      suffix: string;
      qty: number;
      unitCost: number;
      expiresInDays: number;
      receivedDaysAgo: number;
      status?: InventoryLotStatus;
    }> = [
      // RT-WATER-600 (144) — 2 lot สุขภาพดี
      { sku: 'RT-WATER-600', whCode: 'WH-RETAIL', suffix: 'A', qty: 80, unitCost: 6, expiresInDays: 200, receivedDaysAgo: 60 },
      { sku: 'RT-WATER-600', whCode: 'WH-RETAIL', suffix: 'B', qty: 64, unitCost: 6, expiresInDays: 330, receivedDaysAgo: 10 },
      // RT-SPARKLING-LEMON (60) — 2 lot
      { sku: 'RT-SPARKLING-LEMON', whCode: 'WH-RETAIL', suffix: 'A', qty: 30, unitCost: 14, expiresInDays: 150, receivedDaysAgo: 40 },
      { sku: 'RT-SPARKLING-LEMON', whCode: 'WH-RETAIL', suffix: 'B', qty: 30, unitCost: 14, expiresInDays: 300, receivedDaysAgo: 5 },
      // RT-ICED-TEA (18, LOW) — lot ใกล้หมดอายุด่วน + lot ปกติ
      { sku: 'RT-ICED-TEA', whCode: 'WH-RETAIL', suffix: 'A', qty: 6, unitCost: 18, expiresInDays: 5, receivedDaysAgo: 80 }, // 🔴 เหลือ 5 วัน
      { sku: 'RT-ICED-TEA', whCode: 'WH-RETAIL', suffix: 'B', qty: 12, unitCost: 18, expiresInDays: 60, receivedDaysAgo: 20 },
      // RT-CHIPS-SALT (48) — lot ใกล้หมดอายุ + lot ปกติ
      { sku: 'RT-CHIPS-SALT', whCode: 'WH-RETAIL', suffix: 'A', qty: 18, unitCost: 16, expiresInDays: 12, receivedDaysAgo: 70 }, // 🟠 เหลือ 12 วัน
      { sku: 'RT-CHIPS-SALT', whCode: 'WH-RETAIL', suffix: 'B', qty: 30, unitCost: 16, expiresInDays: 90, receivedDaysAgo: 15 },
      // RT-NUTS-CASHEW (12, LOW) — lot เดียว
      { sku: 'RT-NUTS-CASHEW', whCode: 'WH-RETAIL', suffix: 'A', qty: 12, unitCost: 28, expiresInDays: 120, receivedDaysAgo: 30 },
      // RT-COOKIE-BOX (10, LOW) — lot หมดอายุแล้ว + lot ใกล้หมดอายุ
      { sku: 'RT-COOKIE-BOX', whCode: 'WH-RETAIL', suffix: 'A', qty: 4, unitCost: 45, expiresInDays: -3, receivedDaysAgo: 95, status: InventoryLotStatus.EXPIRED }, // ⛔ หมดอายุแล้ว 3 วัน
      { sku: 'RT-COOKIE-BOX', whCode: 'WH-RETAIL', suffix: 'B', qty: 6, unitCost: 45, expiresInDays: 20, receivedDaysAgo: 25 }, // 🟠 เหลือ 20 วัน
    ];

    let lotCount = 0;
    for (const lot of lotDefs) {
      const itemId = itemMap[lot.sku];
      const warehouseId = warehouseMap[lot.whCode];
      if (!itemId || !warehouseId) continue;

      const lotNumber = `LOT-${lot.sku}-${lot.suffix}`;
      const existing = await this.prisma.inventoryLot.findFirst({
        where: { tenantId, lotNumber },
      });
      if (existing) continue;

      const receivedDate = shiftDays(lotToday, -lot.receivedDaysAgo);
      await this.prisma.inventoryLot.create({
        data: {
          tenantId,
          itemId,
          warehouseId,
          lotNumber,
          batchNumber: `${lot.sku}-${lot.suffix}`,
          receivedDate,
          manufactureDate: receivedDate,
          expiryDate: shiftDays(lotToday, lot.expiresInDays),
          initialQty: lot.qty,
          remainingQty: lot.qty,
          unitCost: lot.unitCost,
          status: lot.status ?? InventoryLotStatus.ACTIVE,
          notes: 'Seed demo lot (Stock Balance showcase)',
        },
      });
      lotCount++;
    }
    this.logger.log(`  ✓ ${lotCount} inventory lots seeded (multi-lot + near/expired demo)`);

    // ── 6. Room Type Amenity Templates ────────────────────────────────────────
    // Define what gets auto-deducted per room type per housekeeping task
    const templateDefs = [
      // Standard room checkout
      { roomType: 'standard', taskType: 'checkout', sku: 'SOAP-75G', qty: 2 },
      { roomType: 'standard', taskType: 'checkout', sku: 'SHAMP-30ML', qty: 1 },
      { roomType: 'standard', taskType: 'checkout', sku: 'COND-30ML', qty: 1 },
      { roomType: 'standard', taskType: 'checkout', sku: 'TOWEL-BATH', qty: 1 },
      { roomType: 'standard', taskType: 'checkout', sku: 'TOWEL-FACE', qty: 1 },
      // Deluxe room checkout
      { roomType: 'deluxe', taskType: 'checkout', sku: 'SOAP-75G', qty: 2 },
      { roomType: 'deluxe', taskType: 'checkout', sku: 'SHAMP-30ML', qty: 2 },
      { roomType: 'deluxe', taskType: 'checkout', sku: 'COND-30ML', qty: 2 },
      { roomType: 'deluxe', taskType: 'checkout', sku: 'TOWEL-BATH', qty: 2 },
      { roomType: 'deluxe', taskType: 'checkout', sku: 'TOWEL-FACE', qty: 2 },
      // Suite checkout
      { roomType: 'suite', taskType: 'checkout', sku: 'SOAP-75G', qty: 4 },
      { roomType: 'suite', taskType: 'checkout', sku: 'SHAMP-30ML', qty: 3 },
      { roomType: 'suite', taskType: 'checkout', sku: 'COND-30ML', qty: 3 },
      { roomType: 'suite', taskType: 'checkout', sku: 'TOWEL-BATH', qty: 3 },
      { roomType: 'suite', taskType: 'checkout', sku: 'TOWEL-FACE', qty: 3 },
      // Daily turndown
      { roomType: 'standard', taskType: 'daily', sku: 'TOILET-CLN', qty: 1 },
      { roomType: 'deluxe', taskType: 'daily', sku: 'TOILET-CLN', qty: 1 },
    ];

    let templateCount = 0;
    for (const tmpl of templateDefs) {
      const itemId = itemMap[tmpl.sku];
      const warehouseId = warehouseMap['WH-HK'];
      if (!itemId) continue;
      const existing = await this.prisma.roomTypeAmenityTemplate.findFirst({
        where: { tenantId, roomType: tmpl.roomType, taskType: tmpl.taskType, itemId },
      });
      if (!existing) {
        await this.prisma.roomTypeAmenityTemplate.create({
          data: {
            tenantId,
            roomType: tmpl.roomType,
            taskType: tmpl.taskType,
            itemId,
            quantity: tmpl.qty,
            warehouseId,
            isActive: true,
          },
        });
        templateCount++;
      }
    }
    this.logger.log(`  ✓ ${templateCount} room type amenity templates seeded`);

    this.logger.log(`✅ Inventory seed complete: warehouses, ${itemDefs.length} items, templates`);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // PURCHASE REQUISITION & SUPPLIER QUOTES SEEDER
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Seed Purchase Requisition (PR), Supplier Quotes, and Price Comparison data.
   * Depends on: seedInventoryData() (needs suppliers, items, warehouses).
   */
  private async seedPurchaseRequisitionData(): Promise<void> {
    this.logger.log('📋 Seeding Purchase Requisition & Supplier Quotes data...');

    // ── Find tenant (same as inventory seeder — Mountain View Resort SUB-002)
    const ownerUser = await this.prisma.user.findUnique({
      where: { email: 'premium.test@email.com' },
    });
    if (!ownerUser?.tenantId) {
      this.logger.warn('  ⚠️ premium.test@email.com not found — skipping PR seed');
      return;
    }
    const tenantId = ownerUser.tenantId;
    const userId = ownerUser.id;

    const property = await this.prisma.property.findFirst({
      where: { tenantId },
    });
    if (!property) {
      this.logger.warn('  ⚠️ No property for demo tenant — skipping PR seed');
      return;
    }
    const propertyId = property.id;

    // ── Load existing inventory data
    const suppliers = await this.prisma.supplier.findMany({ where: { tenantId, deletedAt: null } });
    const items = await this.prisma.inventoryItem.findMany({ where: { tenantId } });
    const warehouses = await this.prisma.warehouse.findMany({ where: { tenantId } });

    if (suppliers.length < 2 || items.length < 3 || warehouses.length === 0) {
      this.logger.warn('  ⚠️ Insufficient inventory data — skipping PR seed');
      return;
    }

    const mainWarehouse = warehouses.find((w) => w.code === 'WH-MAIN') || warehouses[0];

    // Helper: find item by SKU prefix
    const findItem = (skuPrefix: string) => items.find((i) => i.sku.startsWith(skuPrefix));
    const findSupplier = (code: string) => suppliers.find((s) => s.code === code);

    // ── Generate document number
    const generateDocNumber = async (prefix: string, docType: string): Promise<string> => {
      const now = new Date();
      const ym = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`;
      const seq = await this.prisma.documentSequence.upsert({
        where: { tenantId_docType_yearMonth: { tenantId, docType, yearMonth: ym } },
        update: { lastNumber: { increment: 1 } },
        create: { tenantId, docType, prefix, yearMonth: ym, lastNumber: 1 },
      });
      return `${prefix}-${ym}-${String(seq.lastNumber).padStart(4, '0')}`;
    };

    // ══════════════════════════════════════════════════════════════════════════
    // PR-1: ใบขอซื้อวัสดุห้องพัก — สถานะ PO_CREATED (completed workflow)
    // ══════════════════════════════════════════════════════════════════════════
    const soapItem = findItem('SOAP');
    const shampooItem = findItem('SHMP');
    const towelItem = findItem('TWL-200');
    const supHotel = findSupplier('SUP-HOTEL');
    const supMakro = findSupplier('SUP-MAKRO');

    if (soapItem && shampooItem && towelItem && supHotel && supMakro) {
      const pr1Number = await generateDocNumber('PR', 'PURCHASE_REQUISITION');
      const pr1 = await this.prisma.purchaseRequisition.create({
        data: {
          tenantId,
          propertyId,
          prNumber: pr1Number,
          status: PurchaseRequisitionStatus.PO_CREATED,
          priority: 'HIGH',
          requiredDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
          purpose: 'เติมสต็อกวัสดุห้องพักประจำเดือน',
          department: 'แม่บ้าน (Housekeeping)',
          notes: 'สต็อกสบู่และแชมพูเหลือน้อย ต้องเติมก่อนสิ้นเดือน',
          requestedBy: userId,
          approvedBy: userId,
          approvedAt: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000),
        },
      });

      // PR-1 Items
      await this.prisma.purchaseRequisitionItem.createMany({
        data: [
          {
            purchaseRequisitionId: pr1.id,
            itemId: soapItem.id,
            quantity: 200,
            estimatedUnitPrice: 15,
            estimatedTotalPrice: 3000,
          },
          {
            purchaseRequisitionId: pr1.id,
            itemId: shampooItem.id,
            quantity: 200,
            estimatedUnitPrice: 25,
            estimatedTotalPrice: 5000,
          },
          {
            purchaseRequisitionId: pr1.id,
            itemId: towelItem.id,
            quantity: 50,
            estimatedUnitPrice: 150,
            estimatedTotalPrice: 7500,
          },
        ],
      });

      // Supplier Quotes for PR-1 (2 suppliers competed)
      const sq1Hotel = await this.prisma.supplierQuote.create({
        data: {
          tenantId,
          purchaseRequisitionId: pr1.id,
          supplierId: supHotel.id,
          quoteNumber: 'QT-HOTEL-2604-001',
          status: SupplierQuoteStatus.SELECTED,
          quotedDate: new Date(Date.now() - 4 * 24 * 60 * 60 * 1000),
          validUntil: new Date(Date.now() + 26 * 24 * 60 * 60 * 1000),
          deliveryDays: 5,
          paymentTerms: 'NET30',
          subtotal: 14500,
          taxAmount: 1015,
          discountAmount: 500,
          totalAmount: 15015,
          receivedAt: new Date(Date.now() - 4 * 24 * 60 * 60 * 1000),
          selectedAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000),
        },
      });

      // Quote items for Hotel Amenities
      await this.prisma.supplierQuoteItem.createMany({
        data: [
          {
            supplierQuoteId: sq1Hotel.id,
            itemId: soapItem.id,
            quantity: 200,
            unitPrice: 12,
            discount: 0,
            taxRate: 7,
            totalPrice: 2568,
          },
          {
            supplierQuoteId: sq1Hotel.id,
            itemId: shampooItem.id,
            quantity: 200,
            unitPrice: 20,
            discount: 0,
            taxRate: 7,
            totalPrice: 4280,
          },
          {
            supplierQuoteId: sq1Hotel.id,
            itemId: towelItem.id,
            quantity: 50,
            unitPrice: 140,
            discount: 500,
            taxRate: 7,
            totalPrice: 7167,
          },
        ],
      });

      const sq1Makro = await this.prisma.supplierQuote.create({
        data: {
          tenantId,
          purchaseRequisitionId: pr1.id,
          supplierId: supMakro.id,
          quoteNumber: 'QT-MAKRO-2604-088',
          status: SupplierQuoteStatus.REJECTED,
          quotedDate: new Date(Date.now() - 4 * 24 * 60 * 60 * 1000),
          validUntil: new Date(Date.now() + 26 * 24 * 60 * 60 * 1000),
          deliveryDays: 2,
          paymentTerms: 'NET30',
          subtotal: 16000,
          taxAmount: 1120,
          discountAmount: 0,
          totalAmount: 17120,
          receivedAt: new Date(Date.now() - 4 * 24 * 60 * 60 * 1000),
          rejectedAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000),
          rejectionReason: 'ราคาสูงกว่าคู่แข่ง',
        },
      });

      await this.prisma.supplierQuoteItem.createMany({
        data: [
          {
            supplierQuoteId: sq1Makro.id,
            itemId: soapItem.id,
            quantity: 200,
            unitPrice: 18,
            discount: 0,
            taxRate: 7,
            totalPrice: 3852,
          },
          {
            supplierQuoteId: sq1Makro.id,
            itemId: shampooItem.id,
            quantity: 200,
            unitPrice: 28,
            discount: 0,
            taxRate: 7,
            totalPrice: 5992,
          },
          {
            supplierQuoteId: sq1Makro.id,
            itemId: towelItem.id,
            quantity: 50,
            unitPrice: 160,
            discount: 0,
            taxRate: 7,
            totalPrice: 8560,
          },
        ],
      });

      // Price Comparison for PR-1
      await this.prisma.priceComparison.create({
        data: {
          tenantId,
          purchaseRequisitionId: pr1.id,
          comparisonNumber: await generateDocNumber('PC', 'PRICE_COMPARISON'),
          selectedQuoteId: sq1Hotel.id,
          selectionReason: 'ราคาต่ำกว่า ส่วนลดผ้าเช็ดหน้า และเป็นซัพพลายเออร์เฉพาะทาง',
          comparedBy: userId,
          comparedAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000),
          approvedBy: userId,
          approvedAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000),
        },
      });

      // PO created from this PR
      const po1Number = await generateDocNumber('PO', 'PURCHASE_ORDER');
      await this.prisma.purchaseOrder.create({
        data: {
          tenantId,
          propertyId,
          poNumber: po1Number,
          supplierId: supHotel.id,
          warehouseId: mainWarehouse.id,
          status: PurchaseOrderStatus.APPROVED,
          expectedDate: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000),
          subtotal: 14500,
          taxAmount: 1015,
          totalAmount: 15015,
          requestedBy: userId,
          approvedBy: userId,
          approvedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
          quotationNumber: 'QT-HOTEL-2604-001',
          quotationDate: new Date(Date.now() - 4 * 24 * 60 * 60 * 1000),
          purchaseRequisitionId: pr1.id,
          notes: 'สร้างจาก PR ' + pr1Number,
          items: {
            create: [
              {
                itemId: soapItem.id,
                quantity: 200,
                unitPrice: 12,
                discount: 0,
                taxRate: 7,
                totalPrice: 2568,
              },
              {
                itemId: shampooItem.id,
                quantity: 200,
                unitPrice: 20,
                discount: 0,
                taxRate: 7,
                totalPrice: 4280,
              },
              {
                itemId: towelItem.id,
                quantity: 50,
                unitPrice: 140,
                discount: 5,
                taxRate: 7,
                totalPrice: 7167,
              },
            ],
          },
        },
      });

      this.logger.log(`  ✓ PR-1 (${pr1Number}): วัสดุห้องพัก — PO_CREATED + 2 quotes + comparison`);
    }

    // ══════════════════════════════════════════════════════════════════════════
    // PR-2: ใบขอซื้อน้ำยาทำความสะอาด — สถานะ QUOTES_RECEIVED (ready to compare)
    // ══════════════════════════════════════════════════════════════════════════
    const detergentItem = findItem('DET');
    const floorCleanItem = findItem('FLR-CLN');
    const toiletCleanItem = findItem('TLT-CLN');
    const supClean = findSupplier('SUP-CLEAN');
    const supBigc = findSupplier('SUP-BIGC');

    if (detergentItem && floorCleanItem && supClean && supBigc) {
      const pr2Number = await generateDocNumber('PR', 'PURCHASE_REQUISITION');
      const pr2 = await this.prisma.purchaseRequisition.create({
        data: {
          tenantId,
          propertyId,
          prNumber: pr2Number,
          status: PurchaseRequisitionStatus.QUOTES_RECEIVED,
          priority: 'NORMAL',
          requiredDate: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
          purpose: 'สั่งซื้อน้ำยาทำความสะอาดรอบ Q2',
          department: 'แม่บ้าน (Housekeeping)',
          notes: 'เตรียมสต็อกสำหรับไตรมาสที่ 2',
          requestedBy: userId,
          approvedBy: userId,
          approvedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
        },
      });

      const pr2Items = [
        {
          purchaseRequisitionId: pr2.id,
          itemId: detergentItem.id,
          quantity: 30,
          estimatedUnitPrice: 250,
          estimatedTotalPrice: 7500,
        },
        {
          purchaseRequisitionId: pr2.id,
          itemId: floorCleanItem.id,
          quantity: 20,
          estimatedUnitPrice: 180,
          estimatedTotalPrice: 3600,
        },
      ];
      if (toiletCleanItem) {
        pr2Items.push({
          purchaseRequisitionId: pr2.id,
          itemId: toiletCleanItem.id,
          quantity: 25,
          estimatedUnitPrice: 120,
          estimatedTotalPrice: 3000,
        });
      }
      await this.prisma.purchaseRequisitionItem.createMany({ data: pr2Items });

      // Quote from SupplyClean — lower price
      const sq2Clean = await this.prisma.supplierQuote.create({
        data: {
          tenantId,
          purchaseRequisitionId: pr2.id,
          supplierId: supClean.id,
          quoteNumber: 'QT-SC-2604-045',
          status: SupplierQuoteStatus.RECEIVED,
          quotedDate: new Date(Date.now() - 1 * 24 * 60 * 60 * 1000),
          validUntil: new Date(Date.now() + 29 * 24 * 60 * 60 * 1000),
          deliveryDays: 3,
          paymentTerms: 'NET15',
          subtotal: 12800,
          taxAmount: 896,
          discountAmount: 800,
          totalAmount: 12896,
          receivedAt: new Date(Date.now() - 1 * 24 * 60 * 60 * 1000),
        },
      });

      const sq2CleanItems = [
        {
          supplierQuoteId: sq2Clean.id,
          itemId: detergentItem.id,
          quantity: 30,
          unitPrice: 230,
          discount: 5,
          taxRate: 7,
          totalPrice: 7009.5,
        },
        {
          supplierQuoteId: sq2Clean.id,
          itemId: floorCleanItem.id,
          quantity: 20,
          unitPrice: 165,
          discount: 0,
          taxRate: 7,
          totalPrice: 3531,
        },
      ];
      if (toiletCleanItem) {
        sq2CleanItems.push({
          supplierQuoteId: sq2Clean.id,
          itemId: toiletCleanItem.id,
          quantity: 25,
          unitPrice: 110,
          discount: 0,
          taxRate: 7,
          totalPrice: 2942.5,
        });
      }
      await this.prisma.supplierQuoteItem.createMany({ data: sq2CleanItems });

      // Quote from BigC — faster delivery but higher price
      const sq2Bigc = await this.prisma.supplierQuote.create({
        data: {
          tenantId,
          purchaseRequisitionId: pr2.id,
          supplierId: supBigc.id,
          quoteNumber: 'QT-BIGC-2604-112',
          status: SupplierQuoteStatus.RECEIVED,
          quotedDate: new Date(Date.now() - 1 * 24 * 60 * 60 * 1000),
          validUntil: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
          deliveryDays: 1,
          paymentTerms: 'COD',
          subtotal: 14500,
          taxAmount: 1015,
          discountAmount: 0,
          totalAmount: 15515,
          receivedAt: new Date(Date.now() - 1 * 24 * 60 * 60 * 1000),
        },
      });

      const sq2BigcItems = [
        {
          supplierQuoteId: sq2Bigc.id,
          itemId: detergentItem.id,
          quantity: 30,
          unitPrice: 270,
          discount: 0,
          taxRate: 7,
          totalPrice: 8667,
        },
        {
          supplierQuoteId: sq2Bigc.id,
          itemId: floorCleanItem.id,
          quantity: 20,
          unitPrice: 200,
          discount: 0,
          taxRate: 7,
          totalPrice: 4280,
        },
      ];
      if (toiletCleanItem) {
        sq2BigcItems.push({
          supplierQuoteId: sq2Bigc.id,
          itemId: toiletCleanItem.id,
          quantity: 25,
          unitPrice: 130,
          discount: 0,
          taxRate: 7,
          totalPrice: 3477.5,
        });
      }
      await this.prisma.supplierQuoteItem.createMany({ data: sq2BigcItems });

      this.logger.log(
        `  ✓ PR-2 (${pr2Number}): น้ำยาทำความสะอาด — QUOTES_RECEIVED (2 quotes, ready to compare)`,
      );
    }

    // ══════════════════════════════════════════════════════════════════════════
    // PR-3: ใบขอซื้อวัตถุดิบอาหาร — สถานะ APPROVED (waiting for quotes)
    // ══════════════════════════════════════════════════════════════════════════
    const riceItem = findItem('RICE');
    const flourItem = findItem('FLOUR');
    const oilItem = findItem('OIL');
    const sugarItem = findItem('SUGAR');

    if (riceItem && flourItem) {
      const pr3Number = await generateDocNumber('PR', 'PURCHASE_REQUISITION');
      const pr3 = await this.prisma.purchaseRequisition.create({
        data: {
          tenantId,
          propertyId,
          prNumber: pr3Number,
          status: PurchaseRequisitionStatus.APPROVED,
          priority: 'NORMAL',
          requiredDate: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000),
          purpose: 'สั่งซื้อวัตถุดิบอาหารประจำสัปดาห์',
          department: 'ครัว (Kitchen)',
          notes: 'สต็อกข้าวสารเหลือน้อยกว่า reorder point',
          requestedBy: userId,
          approvedBy: userId,
          approvedAt: new Date(),
        },
      });

      const pr3Items = [
        {
          purchaseRequisitionId: pr3.id,
          itemId: riceItem.id,
          quantity: 10,
          estimatedUnitPrice: 45,
          estimatedTotalPrice: 450,
        },
        {
          purchaseRequisitionId: pr3.id,
          itemId: flourItem.id,
          quantity: 5,
          estimatedUnitPrice: 35,
          estimatedTotalPrice: 175,
        },
      ];
      if (oilItem)
        pr3Items.push({
          purchaseRequisitionId: pr3.id,
          itemId: oilItem.id,
          quantity: 8,
          estimatedUnitPrice: 65,
          estimatedTotalPrice: 520,
        });
      if (sugarItem)
        pr3Items.push({
          purchaseRequisitionId: pr3.id,
          itemId: sugarItem.id,
          quantity: 5,
          estimatedUnitPrice: 30,
          estimatedTotalPrice: 150,
        });

      await this.prisma.purchaseRequisitionItem.createMany({ data: pr3Items });

      this.logger.log(
        `  ✓ PR-3 (${pr3Number}): วัตถุดิบอาหาร — APPROVED (ready to request quotes)`,
      );
    }

    // ══════════════════════════════════════════════════════════════════════════
    // PR-4: ใบขอซื้ออุปกรณ์ซ่อมบำรุง — สถานะ DRAFT
    // ══════════════════════════════════════════════════════════════════════════
    const bulbItem = findItem('LED');
    const filterItem = findItem('AC-FLT');

    if (bulbItem && filterItem) {
      const pr4Number = await generateDocNumber('PR', 'PURCHASE_REQUISITION');
      const pr4 = await this.prisma.purchaseRequisition.create({
        data: {
          tenantId,
          propertyId,
          prNumber: pr4Number,
          status: PurchaseRequisitionStatus.DRAFT,
          priority: 'LOW',
          requiredDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
          purpose: 'เตรียมสต็อกอุปกรณ์ซ่อมบำรุงล่วงหน้า',
          department: 'ช่างซ่อมบำรุง (Maintenance)',
          requestedBy: userId,
        },
      });

      await this.prisma.purchaseRequisitionItem.createMany({
        data: [
          {
            purchaseRequisitionId: pr4.id,
            itemId: bulbItem.id,
            quantity: 50,
            estimatedUnitPrice: 85,
            estimatedTotalPrice: 4250,
          },
          {
            purchaseRequisitionId: pr4.id,
            itemId: filterItem.id,
            quantity: 20,
            estimatedUnitPrice: 350,
            estimatedTotalPrice: 7000,
          },
        ],
      });

      this.logger.log(`  ✓ PR-4 (${pr4Number}): อุปกรณ์ซ่อมบำรุง — DRAFT`);
    }

    this.logger.log('✅ Purchase Requisition & Supplier Quotes seed complete');
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // COST ACCOUNTING SEEDER
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Seed Cost Accounting data for demo tenants that have COST_ACCOUNTING_MODULE.
   * Creates: USALI cost centers, standard cost types, sample cost entries,
   * and budget entries for current month.
   */
  private async seedCostAccountingData(): Promise<void> {
    this.logger.log('📊 Seeding Cost Accounting data...');

    const allTenants2 = await this.tenantsService.findAll();
    const tenant = allTenants2.find(
      (t) =>
        (t as any).name_en === 'Mountain View Resort' ||
        (t as any).slug === 'mountain' ||
        t.name === 'Mountain View Resort (Premium Test)',
    );
    if (!tenant) {
      this.logger.warn('  ⚠️ Demo tenant not found — skipping cost accounting seed');
      return;
    }
    const property = await this.prisma.property.findFirst({
      where: { tenantId: tenant.id },
    });
    if (!property) {
      this.logger.warn('  ⚠️ No property found — skipping cost accounting seed');
      return;
    }

    const tenantId = tenant.id;
    const propertyId = property.id;
    const now = new Date();
    const currentPeriod = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

    // ── 1. Cost Centers (USALI standard) ─────────────────────────────────────
    const centerDefs = [
      { code: 'CC-ROOMS', name: 'Rooms Division', type: 'ROOMS', sortOrder: 1 },
      { code: 'CC-FB', name: 'Food & Beverage', type: 'FOOD_BEVERAGE', sortOrder: 2 },
      { code: 'CC-ADMIN', name: 'Administrative & General', type: 'ADMIN_GENERAL', sortOrder: 3 },
      { code: 'CC-SM', name: 'Sales & Marketing', type: 'SALES_MARKETING', sortOrder: 4 },
      {
        code: 'CC-MAINT',
        name: 'Property Operations & Maint',
        type: 'MAINTENANCE_DEPT',
        sortOrder: 5,
      },
      { code: 'CC-ENERGY', name: 'Energy / Utilities', type: 'ENERGY', sortOrder: 6 },
    ];

    const centerMap: Record<string, string> = {};
    for (const cc of centerDefs) {
      const existing = await this.prisma.costCenter.findFirst({
        where: { tenantId, propertyId, code: cc.code },
      });
      if (!existing) {
        const created = await this.prisma.costCenter.create({
          data: { tenantId, propertyId, ...cc, type: cc.type as CostCenterType, isActive: true },
        });
        centerMap[cc.code] = created.id;
        this.logger.log(`  ✓ Cost Center: ${cc.name}`);
      } else {
        centerMap[cc.code] = existing.id;
      }
    }

    // ── 2. Cost Types ─────────────────────────────────────────────────────────
    const typeDefs = [
      // Material
      { code: 'CT-AMEN', name: 'Room Amenities', category: 'MATERIAL', sortOrder: 1 },
      { code: 'CT-INGR', name: 'F&B Ingredients', category: 'MATERIAL', sortOrder: 2 },
      { code: 'CT-PARTS', name: 'Maintenance Parts', category: 'MATERIAL', sortOrder: 3 },
      { code: 'CT-CLEAN', name: 'Cleaning Supplies', category: 'MATERIAL', sortOrder: 4 },
      { code: 'CT-EQUIP', name: 'Staff Equipment', category: 'MATERIAL', sortOrder: 16 },
      // Labor
      { code: 'CT-SAL', name: 'Staff Salary', category: 'LABOR', sortOrder: 5 },
      { code: 'CT-BEN', name: 'Staff Benefits', category: 'LABOR', sortOrder: 6 },
      { code: 'CT-OT', name: 'Overtime Pay', category: 'LABOR', sortOrder: 7 },
      // Overhead
      { code: 'CT-ELEC', name: 'Electricity', category: 'OVERHEAD', sortOrder: 8 },
      { code: 'CT-WATER', name: 'Water & Sewage', category: 'OVERHEAD', sortOrder: 9 },
      { code: 'CT-DEPR', name: 'Depreciation', category: 'OVERHEAD', sortOrder: 10 },
      { code: 'CT-INS', name: 'Insurance', category: 'OVERHEAD', sortOrder: 11 },
      { code: 'CT-RENT', name: 'Rent / Lease', category: 'OVERHEAD', sortOrder: 12 },
      // Revenue
      { code: 'CT-RREV', name: 'Room Revenue', category: 'REVENUE', sortOrder: 13 },
      { code: 'CT-FBREV', name: 'F&B Revenue', category: 'REVENUE', sortOrder: 14 },
      { code: 'CT-OREV', name: 'Other Revenue', category: 'REVENUE', sortOrder: 15 },
    ];

    const typeMap: Record<string, string> = {};
    for (const ct of typeDefs) {
      const existing = await this.prisma.costType.findFirst({
        where: { tenantId, code: ct.code },
      });
      if (!existing) {
        const created = await this.prisma.costType.create({
          data: { tenantId, ...ct, category: ct.category as CostCategory, isActive: true },
        });
        typeMap[ct.code] = created.id;
      } else {
        typeMap[ct.code] = existing.id;
      }
    }
    this.logger.log(`  ✓ ${typeDefs.length} cost types seeded`);

    // ── 3. Sample Cost Entries (current month) ────────────────────────────────
    const entriesExist = await this.prisma.costEntry.findFirst({
      where: { tenantId, propertyId, period: currentPeriod },
    });
    if (!entriesExist) {
      const entryDefs = [
        // Rooms Division costs
        {
          centerCode: 'CC-ROOMS',
          typeCode: 'CT-AMEN',
          amount: 18500,
          desc: 'Room amenities consumption',
        },
        {
          centerCode: 'CC-ROOMS',
          typeCode: 'CT-CLEAN',
          amount: 8200,
          desc: 'Cleaning supplies - rooms',
        },
        {
          centerCode: 'CC-ROOMS',
          typeCode: 'CT-SAL',
          amount: 95000,
          desc: 'Housekeeping staff salary',
        },
        {
          centerCode: 'CC-ROOMS',
          typeCode: 'CT-RREV',
          amount: 485000,
          desc: 'Room revenue this month',
        },
        // F&B costs
        { centerCode: 'CC-FB', typeCode: 'CT-INGR', amount: 62000, desc: 'F&B ingredient cost' },
        { centerCode: 'CC-FB', typeCode: 'CT-SAL', amount: 72000, desc: 'F&B staff salary' },
        {
          centerCode: 'CC-FB',
          typeCode: 'CT-FBREV',
          amount: 195000,
          desc: 'F&B revenue this month',
        },
        // Admin costs
        { centerCode: 'CC-ADMIN', typeCode: 'CT-SAL', amount: 85000, desc: 'Admin staff salary' },
        {
          centerCode: 'CC-ADMIN',
          typeCode: 'CT-BEN',
          amount: 12000,
          desc: 'Staff benefits & insurance',
        },
        // Maintenance
        {
          centerCode: 'CC-MAINT',
          typeCode: 'CT-PARTS',
          amount: 15500,
          desc: 'Maintenance parts used',
        },
        {
          centerCode: 'CC-MAINT',
          typeCode: 'CT-SAL',
          amount: 38000,
          desc: 'Maintenance staff salary',
        },
        // Energy
        { centerCode: 'CC-ENERGY', typeCode: 'CT-ELEC', amount: 52000, desc: 'Electricity bill' },
        {
          centerCode: 'CC-ENERGY',
          typeCode: 'CT-WATER',
          amount: 8500,
          desc: 'Water & sewage bill',
        },
      ];

      for (const entry of entryDefs) {
        const costCenterId = centerMap[entry.centerCode];
        const costTypeId = typeMap[entry.typeCode];
        if (!costCenterId || !costTypeId) continue;
        await this.prisma.costEntry.create({
          data: {
            tenantId,
            propertyId,
            costCenterId,
            costTypeId,
            amount: entry.amount,
            period: currentPeriod,
            description: entry.desc,
            sourceType: 'manual',
            isAutoPosted: false,
            status: 'posted',
            createdBy: 'seeder',
          },
        });
      }
      this.logger.log(`  ✓ ${entryDefs.length} sample cost entries seeded for ${currentPeriod}`);
    } else {
      this.logger.log(`  ⊙ Cost entries already exist for period ${currentPeriod}`);
    }

    // ── 4. Cost Budgets (current month) ───────────────────────────────────────
    const budgetsExist = await this.prisma.costBudget.findFirst({
      where: { tenantId, propertyId, period: currentPeriod },
    });
    if (!budgetsExist) {
      const budgetDefs = [
        { centerCode: 'CC-ROOMS', typeCode: 'CT-AMEN', budget: 20000 },
        { centerCode: 'CC-ROOMS', typeCode: 'CT-CLEAN', budget: 10000 },
        { centerCode: 'CC-ROOMS', typeCode: 'CT-SAL', budget: 100000 },
        { centerCode: 'CC-FB', typeCode: 'CT-INGR', budget: 60000 },
        { centerCode: 'CC-FB', typeCode: 'CT-SAL', budget: 70000 },
        { centerCode: 'CC-ADMIN', typeCode: 'CT-SAL', budget: 90000 },
        { centerCode: 'CC-MAINT', typeCode: 'CT-PARTS', budget: 20000 },
        { centerCode: 'CC-MAINT', typeCode: 'CT-SAL', budget: 40000 },
        { centerCode: 'CC-ENERGY', typeCode: 'CT-ELEC', budget: 55000 },
        { centerCode: 'CC-ENERGY', typeCode: 'CT-WATER', budget: 10000 },
      ];

      for (const b of budgetDefs) {
        const costCenterId = centerMap[b.centerCode];
        const costTypeId = typeMap[b.typeCode];
        if (!costCenterId || !costTypeId) continue;
        await this.prisma.costBudget.create({
          data: {
            tenantId,
            propertyId,
            costCenterId,
            costTypeId,
            period: currentPeriod,
            budgetAmount: b.budget,
            actualAmount: 0,
            variance: 0,
            variancePercent: 0,
            createdBy: 'seeder',
          },
        });
      }
      this.logger.log(`  ✓ ${budgetDefs.length} budget entries seeded for ${currentPeriod}`);
    } else {
      this.logger.log(`  ⊙ Budgets already exist for period ${currentPeriod}`);
    }

    this.logger.log('✅ Cost accounting seed complete: cost centers, types, entries, budgets');
  }

  /**
   * Seed Procurement Users + Approval Flow templates for Mountain View Resort.
   *
   * Creates 6 procurement accounts (manager, buyers, approvers, receiver) and
   * 3 default approval flow templates (PR / Price Comparison / PO). All records
   * are idempotent — re-running the seed updates in place.
   */
  private async seedProcurementUsersAndFlows(): Promise<void> {
    this.logger.log('🛒 Seeding Procurement Users & Approval Flows...');

    const ownerUser = await this.prisma.user.findUnique({
      where: { email: 'premium.test@email.com' },
    });
    if (!ownerUser?.tenantId) {
      this.logger.warn('  ⚠️ premium.test@email.com not found — skipping procurement seed');
      return;
    }
    const tenantId = ownerUser.tenantId;

    // ── 1. Procurement user accounts ────────────────────────────────────────
    const hashedPassword = await bcrypt.hash('procure123', 10);

    interface ProcUserSeed {
      email: string;
      firstName: string;
      lastName: string;
      role: 'procurement_manager' | 'buyer' | 'approver' | 'receiver';
      employeeId: string;
      approvalLimit: number | null;
      permissions: string[];
    }

    const procurementUsers: ProcUserSeed[] = [
      {
        email: 'procurement.manager@mountainviewresort.test',
        firstName: 'ธนพล',
        lastName: 'จัดซื้อเก่ง',
        role: 'procurement_manager',
        employeeId: 'MVR-PRC-M01',
        approvalLimit: null, // unlimited
        permissions: [
          'pr.create',
          'pr.approve',
          'rfq.create',
          'quote.compare',
          'po.create',
          'po.approve',
          'supplier.manage',
          'grn.view',
          'report.view',
          'approval-flow.manage',
          'user.manage',
        ],
      },
      {
        email: 'buyer1@mountainviewresort.test',
        firstName: 'สุดา',
        lastName: 'ต่อรองดี',
        role: 'buyer',
        employeeId: 'MVR-PRC-B01',
        approvalLimit: 50_000,
        permissions: [
          'pr.create',
          'rfq.create',
          'quote.compare',
          'po.create',
          'supplier.view',
          'report.view',
        ],
      },
      {
        email: 'buyer2@mountainviewresort.test',
        firstName: 'อรุณ',
        lastName: 'ซื้อคุ้ม',
        role: 'buyer',
        employeeId: 'MVR-PRC-B02',
        approvalLimit: 50_000,
        permissions: [
          'pr.create',
          'rfq.create',
          'quote.compare',
          'po.create',
          'supplier.view',
          'report.view',
        ],
      },
      {
        email: 'approver1@mountainviewresort.test',
        firstName: 'ชลธี',
        lastName: 'ผู้อนุมัติ',
        role: 'approver',
        employeeId: 'MVR-PRC-A01',
        approvalLimit: 500_000,
        permissions: ['pr.approve', 'po.approve', 'quote.compare', 'report.view'],
      },
      {
        email: 'approver2@mountainviewresort.test',
        firstName: 'มาลี',
        lastName: 'ตรวจละเอียด',
        role: 'approver',
        employeeId: 'MVR-PRC-A02',
        approvalLimit: 1_000_000,
        permissions: ['pr.approve', 'po.approve', 'quote.compare', 'report.view'],
      },
      {
        email: 'receiver1@mountainviewresort.test',
        firstName: 'วิชัย',
        lastName: 'รับของ',
        role: 'receiver',
        employeeId: 'MVR-PRC-R01',
        approvalLimit: 0,
        permissions: ['grn.create', 'grn.view', 'qc.inspect'],
      },
    ];

    let created = 0;
    let updated = 0;
    const userByEmail: Record<string, { id: string; role: string }> = {};

    for (const u of procurementUsers) {
      const allowedSystems = '["main","procurement"]';
      const existing = await this.prisma.user.findUnique({ where: { email: u.email } });
      if (!existing) {
        const fresh = await this.prisma.user.create({
          data: {
            email: u.email,
            password: hashedPassword,
            firstName: u.firstName,
            lastName: u.lastName,
            role: u.role,
            tenantId,
            status: 'active',
            employeeId: u.employeeId,
            allowedSystems,
            approvalLimit: u.approvalLimit === null ? null : (u.approvalLimit as unknown as any),
            procurementPermissions: JSON.stringify(u.permissions),
          } as any,
        });
        userByEmail[u.email] = { id: fresh.id, role: u.role };
        created++;
      } else {
        const refreshed = await this.prisma.user.update({
          where: { id: existing.id },
          data: {
            tenantId,
            password: hashedPassword,
            firstName: u.firstName,
            lastName: u.lastName,
            role: u.role,
            employeeId: u.employeeId,
            status: 'active',
            allowedSystems,
            approvalLimit: u.approvalLimit === null ? null : (u.approvalLimit as unknown as any),
            procurementPermissions: JSON.stringify(u.permissions),
          } as any,
        });
        userByEmail[u.email] = { id: refreshed.id, role: u.role };
        updated++;
      }
    }

    this.logger.log(
      `  ✓ Procurement users: ${created} created, ${updated} updated ` +
        `(password: procure123, systems: main+procurement)`,
    );

    // ── 2. Approval Flow templates ──────────────────────────────────────────
    const approverA = userByEmail['approver1@mountainviewresort.test'];
    const approverB = userByEmail['approver2@mountainviewresort.test'];
    const manager = userByEmail['procurement.manager@mountainviewresort.test'];

    if (!approverA || !approverB || !manager) {
      this.logger.warn('  ⚠️ Approver/manager users missing — skipping approval flow seed');
      return;
    }

    interface FlowStepSeed {
      stepOrder: number;
      name: string;
      approverType: 'SPECIFIC_USER' | 'ROLE' | 'DEPARTMENT_HEAD';
      approverRole?: string | null;
      approverUserIds?: string[];
      minApprovals?: number;
      isParallel?: boolean;
      slaHours?: number | null;
    }
    interface FlowSeed {
      name: string;
      description: string;
      documentType: 'PURCHASE_REQUISITION' | 'PRICE_COMPARISON' | 'PURCHASE_ORDER';
      minAmount: number;
      maxAmount: number | null;
      isDefault: boolean;
      steps: FlowStepSeed[];
    }

    const flows: FlowSeed[] = [
      {
        name: 'Flow อนุมัติ PR (มาตรฐาน)',
        description: 'Flow อนุมัติใบขอซื้อ (PR) แบบ sequential 2 ขั้น',
        documentType: 'PURCHASE_REQUISITION',
        minAmount: 0,
        maxAmount: 500_000,
        isDefault: true,
        steps: [
          {
            stepOrder: 1,
            name: 'หัวหน้าแผนกจัดซื้ออนุมัติ',
            approverType: 'SPECIFIC_USER',
            approverUserIds: [manager.id],
            slaHours: 24,
          },
          {
            stepOrder: 2,
            name: 'ผู้อนุมัติขั้นสุดท้าย',
            approverType: 'SPECIFIC_USER',
            approverUserIds: [approverA.id, approverB.id],
            minApprovals: 1,
            isParallel: true,
            slaHours: 48,
          },
        ],
      },
      {
        name: 'Flow เปรียบเทียบราคา (Price Comparison)',
        description: 'Flow อนุมัติใบเปรียบเทียบราคาผู้ขาย — 1 ขั้น',
        documentType: 'PRICE_COMPARISON',
        minAmount: 0,
        maxAmount: 1_000_000,
        isDefault: true,
        steps: [
          {
            stepOrder: 1,
            name: 'หัวหน้าจัดซื้ออนุมัติการเลือกผู้ขาย',
            approverType: 'SPECIFIC_USER',
            approverUserIds: [manager.id],
            slaHours: 24,
          },
        ],
      },
      {
        name: 'Flow อนุมัติใบสั่งซื้อ (PO)',
        description: 'Flow อนุมัติใบสั่งซื้อ — 2 ขั้น sequential',
        documentType: 'PURCHASE_ORDER',
        minAmount: 0,
        maxAmount: null,
        isDefault: true,
        steps: [
          {
            stepOrder: 1,
            name: 'Approver ระดับแผนก',
            approverType: 'SPECIFIC_USER',
            approverUserIds: [approverA.id],
            slaHours: 24,
          },
          {
            stepOrder: 2,
            name: 'ผู้มีอำนาจอนุมัติ PO',
            approverType: 'SPECIFIC_USER',
            approverUserIds: [approverB.id, manager.id],
            minApprovals: 1,
            isParallel: true,
            slaHours: 48,
          },
        ],
      },
    ];

    let flowsCreated = 0;
    let flowsUpdated = 0;

    for (const f of flows) {
      const existing = await (this.prisma as any).approvalFlow.findFirst({
        where: { tenantId, name: f.name, documentType: f.documentType },
      });

      if (existing) {
        // Full replace of steps
        await (this.prisma as any).approvalFlowStep.deleteMany({
          where: { flowId: existing.id },
        });
        await (this.prisma as any).approvalFlow.update({
          where: { id: existing.id },
          data: {
            description: f.description,
            minAmount: f.minAmount as unknown as any,
            maxAmount: f.maxAmount === null ? null : (f.maxAmount as unknown as any),
            isActive: true,
            isDefault: f.isDefault,
            steps: {
              create: f.steps.map((s) => ({
                stepOrder: s.stepOrder,
                name: s.name,
                approverType: s.approverType,
                approverRole: s.approverRole ?? null,
                minApprovals: s.minApprovals ?? 1,
                isParallel: s.isParallel ?? false,
                slaHours: s.slaHours ?? null,
                approvers:
                  s.approverType === 'SPECIFIC_USER' && s.approverUserIds
                    ? {
                        create: s.approverUserIds.map((userId, idx) => ({
                          userId,
                          order: idx,
                        })),
                      }
                    : undefined,
              })),
            },
          },
        });
        flowsUpdated++;
      } else {
        await (this.prisma as any).approvalFlow.create({
          data: {
            tenantId,
            name: f.name,
            description: f.description,
            documentType: f.documentType,
            minAmount: f.minAmount as unknown as any,
            maxAmount: f.maxAmount === null ? null : (f.maxAmount as unknown as any),
            isActive: true,
            isDefault: f.isDefault,
            createdBy: manager.id,
            steps: {
              create: f.steps.map((s) => ({
                stepOrder: s.stepOrder,
                name: s.name,
                approverType: s.approverType,
                approverRole: s.approverRole ?? null,
                minApprovals: s.minApprovals ?? 1,
                isParallel: s.isParallel ?? false,
                slaHours: s.slaHours ?? null,
                approvers:
                  s.approverType === 'SPECIFIC_USER' && s.approverUserIds
                    ? {
                        create: s.approverUserIds.map((userId, idx) => ({
                          userId,
                          order: idx,
                        })),
                      }
                    : undefined,
              })),
            },
          },
        });
        flowsCreated++;
      }
    }

    this.logger.log(
      `  ✓ Approval flows: ${flowsCreated} created, ${flowsUpdated} updated (PR / Price Comparison / PO)`,
    );
    this.logger.log('✅ Procurement users & approval flows seeded successfully');
  }

  /**
   * Map แผนก HR เดิม → cost center ที่มี (เฟส 0 recruitment-inventory-cost integration)
   * — ตั้งเฉพาะแผนกที่ยังไม่ได้ map ไม่ทับค่าที่ตั้งเองแล้ว
   */
  private async seedDepartmentCostCenterMapping(): Promise<void> {
    this.logger.log('🔗 Mapping HR departments → cost centers...');

    // mapping ตาม USALI: แผนกที่ไม่เข้าหมวดใดใช้ CC-ADMIN เป็น fallback
    const deptToCenter: Record<string, string> = {
      FO: 'CC-ROOMS',
      HK: 'CC-ROOMS',
      FB: 'CC-FB',
      POS: 'CC-FB',
      ENG: 'CC-MAINT',
      SM: 'CC-SM',
    };
    const FALLBACK_CENTER = 'CC-ADMIN';

    const allTenants = await this.tenantsService.findAll();
    let mapped = 0;
    for (const tenant of allTenants) {
      const costCenters = await this.prisma.costCenter.findMany({
        where: { tenantId: tenant.id, isActive: true },
        select: { id: true, code: true },
      });
      if (costCenters.length === 0) continue;

      const centerByCode = new Map(costCenters.map((c) => [c.code, c.id]));
      const departments = await this.prisma.hrDepartment.findMany({
        where: { tenantId: tenant.id, costCenterId: null },
        select: { id: true, code: true },
      });
      for (const dept of departments) {
        const centerId =
          centerByCode.get(deptToCenter[dept.code] ?? FALLBACK_CENTER) ??
          centerByCode.get(FALLBACK_CENTER);
        if (!centerId) continue;
        await this.prisma.hrDepartment.update({
          where: { id: dept.id },
          data: { costCenterId: centerId },
        });
        mapped++;
      }
    }
    this.logger.log(`  ✓ Department → cost center mapping: ${mapped} departments mapped`);
  }

  /**
   * Seed default operating-cost categories (Platform-level)
   * — ไม่ทับ category เดิมเมื่อรันซ้ำ
   */
  private async seedOpCostCategories(): Promise<void> {
    this.logger.log('🌱 Seeding operating-cost categories...');

    const defaults = [
      {
        code: 'infrastructure',
        name: 'ค่าโครงสร้างพื้นฐาน',
        nameEn: 'Infrastructure',
        color: '#3b82f6',
        icon: 'server',
        isCogs: true,
        sortOrder: 1,
      },
      {
        code: 'third_party',
        name: 'บริการภายนอก',
        nameEn: 'Third-party APIs',
        color: '#06b6d4',
        icon: 'plug',
        isCogs: true,
        sortOrder: 2,
      },
      {
        code: 'software',
        name: 'ซอฟต์แวร์/ใบอนุญาต',
        nameEn: 'Software & Tools',
        color: '#8b5cf6',
        icon: 'package',
        isCogs: false,
        sortOrder: 3,
      },
      {
        code: 'marketing',
        name: 'การตลาด',
        nameEn: 'Marketing',
        color: '#ec4899',
        icon: 'megaphone',
        isCogs: false,
        sortOrder: 4,
      },
      {
        code: 'people',
        name: 'บุคลากร',
        nameEn: 'People',
        color: '#f59e0b',
        icon: 'users',
        isCogs: false,
        sortOrder: 5,
      },
      {
        code: 'operations',
        name: 'ดำเนินงานอื่น ๆ',
        nameEn: 'Operations',
        color: '#64748b',
        icon: 'briefcase',
        isCogs: false,
        sortOrder: 6,
      },
    ];

    let created = 0;
    let skipped = 0;
    for (const c of defaults) {
      const existing = await this.prisma.opCostCategory.findUnique({
        where: { code: c.code },
      });
      if (existing) {
        skipped++;
        continue;
      }
      await this.prisma.opCostCategory.create({ data: c });
      created++;
    }

    this.logger.log(`  ✓ Operating-cost categories: ${created} created, ${skipped} skipped`);
  }

  /**
   * 🧑‍💼 Seed a full recruitment → probation pipeline for the premium tenant
   * (design §7.4). Creates two manpower requests:
   *   • MPR-SEED-COMPLETE — driven all the way to a hired employee with an
   *     active probation round + 30/60/90 checkpoints and a first-day issuance.
   *   • MPR-SEED-RECRUITING — mid-pipeline: budget approved, recruiting, with
   *     candidates and a scheduled interview.
   * Idempotent: keyed on the sentinel requestNo values.
   */
  private async seedRecruitmentPipeline(): Promise<void> {
    this.logger.log('🧑‍💼 Seeding recruitment → probation pipeline...');
    const db = this.prisma as any;

    const ownerUser = await this.prisma.user.findUnique({
      where: { email: 'premium.test@email.com' },
    });
    if (!ownerUser?.tenantId) {
      this.logger.warn('  ⚠️  premium.test@email.com not found, skipping recruitment seed');
      return;
    }
    const tenantId = ownerUser.tenantId;
    const userId = ownerUser.id;

    const existing = await db.hrManpowerRequest.findFirst({
      where: { tenantId, requestNo: 'MPR-SEED-COMPLETE' },
    });
    if (existing) {
      this.logger.log('  ✓ Recruitment pipeline already seeded, skipping');
      return;
    }

    const property = await this.prisma.property.findFirst({ where: { tenantId } });
    const deptFO = await this.prisma.hrDepartment.findUnique({
      where: { tenantId_code: { tenantId, code: 'FO' } },
    });

    // Fully-approved 3-step chain (dept_head → hr → owner).
    const approvedChain = (decidedBy: string) =>
      (['dept_head', 'hr', 'owner'] as const).map((role, i) => ({
        level: i + 1,
        role,
        approverId: decidedBy,
        status: 'approved',
        decidedAt: new Date().toISOString(),
        note: null,
      }));

    const today = new Date();
    const daysFromNow = (d: number) => {
      const x = new Date(today);
      x.setDate(x.getDate() + d);
      return x;
    };

    // ─── 1) COMPLETE pipeline → hired + probation ─────────────────────────────
    const complete = await db.hrManpowerRequest.create({
      data: {
        tenantId,
        requestNo: 'MPR-SEED-COMPLETE',
        propertyId: property?.id ?? null,
        departmentId: deptFO?.id ?? null,
        positionTitle: 'พนักงานต้อนรับส่วนหน้า (Front Desk Agent)',
        headcount: 1,
        employmentType: 'FULLTIME',
        reason: 'expansion — เพิ่มอัตราช่วงไฮซีซั่น',
        jobDescription: 'ต้อนรับและเช็คอิน-เอาท์แขก ดูแล walk-in และโทรศัพท์',
        expectedStartDate: daysFromNow(-20),
        salaryRangeMin: 18000,
        salaryRangeMax: 24000,
        budgetTotal: 26000,
        budgetNote: 'รวมค่า onboarding + ยูนิฟอร์ม',
        budgetApprovedAt: daysFromNow(-40),
        budgetChain: approvedChain(userId),
        status: 'probation',
        approvalChain: approvedChain(userId),
        currentApprovalLevel: 3,
        requestedBy: userId,
      },
    });

    const equip = await db.hrEquipmentRequest.create({
      data: {
        tenantId,
        manpowerRequestId: complete.id,
        items: [
          { name: 'ยูนิฟอร์ม', qty: 2, estimatedCost: 1200, note: 'set บน-ล่าง' },
          { name: 'บัตรพนักงาน + สายคล้อง', qty: 1, estimatedCost: 150 },
          { name: 'หูฟัง headset', qty: 1, estimatedCost: 900 },
        ],
        totalCost: 3450,
        status: 'approved',
        approvalChain: approvedChain(userId),
        requestedBy: userId,
      },
    });

    const hiredCandidate = await db.hrCandidate.create({
      data: {
        tenantId,
        manpowerRequestId: complete.id,
        firstName: 'ศิริพร',
        lastName: 'ใจดี',
        email: 'siriporn.jaidee@example.com',
        phone: '081-555-2001',
        source: 'referral',
        expectedSalary: 21000,
        status: 'hired',
        note: 'แนะนำโดยพนักงานเดิม สัมภาษณ์ผ่านสองรอบ',
      },
    });

    await db.hrInterview.createMany({
      data: [
        {
          tenantId,
          candidateId: hiredCandidate.id,
          round: 1,
          scheduledAt: daysFromNow(-35),
          location: 'ห้องประชุม HR',
          interviewerIds: [userId],
          status: 'completed',
          score: 82,
          result: 'next_round',
          feedback: 'บุคลิกดี สื่อสารชัดเจน',
        },
        {
          tenantId,
          candidateId: hiredCandidate.id,
          round: 2,
          scheduledAt: daysFromNow(-30),
          location: 'ห้อง GM',
          interviewerIds: [userId],
          status: 'completed',
          score: 88,
          result: 'pass',
          feedback: 'ผ่าน เสนอจ้างได้',
        },
      ],
    });

    // Hired employee (PROBATION) + hire record + issuance + probation round.
    const employee = await this.prisma.employee.create({
      data: {
        tenantId,
        firstName: hiredCandidate.firstName,
        lastName: hiredCandidate.lastName,
        email: hiredCandidate.email,
        phone: hiredCandidate.phone,
        employeeCode: 'EMP-SEED-FD01',
        department: 'Front Office',
        departmentId: deptFO?.id ?? null,
        position: 'Front Desk Agent',
        propertyId: property?.id ?? null,
        baseSalary: 21000,
        employmentType: 'FULLTIME',
        status: 'PROBATION',
        startDate: daysFromNow(-20),
      },
    });

    const hireRecord = await db.hrHireRecord.create({
      data: {
        tenantId,
        candidateId: hiredCandidate.id,
        employeeId: employee.id,
        offeredSalary: 21000,
        startDate: daysFromNow(-20),
        startTime: '08:30',
        probationDays: 90,
        offerStatus: 'accepted',
        offerSentAt: daysFromNow(-28),
        acceptedAt: daysFromNow(-26),
      },
    });

    await db.hrEquipmentIssuance.create({
      data: {
        tenantId,
        equipmentRequestId: equip.id,
        employeeId: employee.id,
        items: [
          { name: 'ยูนิฟอร์ม', qty: 2, serialNo: null, issued: true },
          { name: 'บัตรพนักงาน + สายคล้อง', qty: 1, serialNo: 'ID-2026-0001', issued: true },
          { name: 'หูฟัง headset', qty: 1, serialNo: 'HS-2026-0001', issued: true },
        ],
        status: 'issued',
        issuedBy: userId,
        issuedAt: daysFromNow(-20),
        acknowledgedAt: daysFromNow(-20),
      },
    });

    const startDate = daysFromNow(-20);
    const round = await db.hrProbationRound.create({
      data: {
        tenantId,
        employeeId: employee.id,
        hireRecordId: hireRecord.id,
        startDate,
        dueDate: daysFromNow(70),
        status: 'active',
      },
    });

    for (const days of [30, 60, 90]) {
      const due = new Date(startDate);
      due.setDate(due.getDate() + days);
      await db.hrProbationCheckpoint.create({
        data: {
          tenantId,
          roundId: round.id,
          label: `${days} วัน`,
          dueDate: due,
          status: days === 30 ? 'done' : 'pending',
          score: days === 30 ? 80 : null,
          strengths: days === 30 ? 'เรียนรู้ระบบ PMS ได้เร็ว' : null,
          improvements: days === 30 ? 'ฝึกภาษาอังกฤษเพิ่ม' : null,
          reviewerId: days === 30 ? userId : null,
          reviewedAt: days === 30 ? daysFromNow(10) : null,
        },
      });
    }

    // ─── 2) RECRUITING pipeline → candidates + scheduled interview ────────────
    const recruiting = await db.hrManpowerRequest.create({
      data: {
        tenantId,
        requestNo: 'MPR-SEED-RECRUITING',
        propertyId: property?.id ?? null,
        departmentId: deptFO?.id ?? null,
        positionTitle: 'พนักงานทำความสะอาด (Room Attendant)',
        headcount: 2,
        employmentType: 'FULLTIME',
        reason: 'replacement — พนักงานลาออก 2 ตำแหน่ง',
        expectedStartDate: daysFromNow(30),
        salaryRangeMin: 15000,
        salaryRangeMax: 18000,
        budgetTotal: 40000,
        budgetApprovedAt: daysFromNow(-5),
        budgetChain: approvedChain(userId),
        status: 'recruiting',
        approvalChain: approvedChain(userId),
        currentApprovalLevel: 3,
        requestedBy: userId,
      },
    });

    const c1 = await db.hrCandidate.create({
      data: {
        tenantId,
        manpowerRequestId: recruiting.id,
        firstName: 'มานพ',
        lastName: 'รักงาน',
        phone: '082-555-3001',
        source: 'walk_in',
        expectedSalary: 16000,
        status: 'interview_scheduled',
      },
    });
    await db.hrCandidate.create({
      data: {
        tenantId,
        manpowerRequestId: recruiting.id,
        firstName: 'ดวงใจ',
        lastName: 'ขยันดี',
        phone: '083-555-3002',
        source: 'job_board',
        expectedSalary: 15500,
        status: 'screening',
      },
    });

    await db.hrInterview.create({
      data: {
        tenantId,
        candidateId: c1.id,
        round: 1,
        scheduledAt: daysFromNow(2),
        location: 'ห้องประชุม HK',
        interviewerIds: [userId],
        status: 'scheduled',
      },
    });

    this.logger.log('  ✓ Recruitment pipeline seeded: 2 requests (complete + recruiting)');
  }
}

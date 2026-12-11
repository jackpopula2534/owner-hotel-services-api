import { Body, Controller, Get, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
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
import { RentalBillingService } from './rental-billing.service';
import { RentalLineService } from './rental-line.service';
import { RENTAL_MANAGE_ROLES, RENTAL_OPS_ROLES, RENTAL_READ_ROLES } from './rental-roles';

interface RequestUser {
  id?: string;
  sub?: string;
  tenantId?: string;
}

@ApiTags('rental')
@ApiBearerAuth('JWT-auth')
@Controller({ path: 'rental', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard)
export class RentalBillingController {
  constructor(
    private readonly service: RentalBillingService,
    private readonly line: RentalLineService,
  ) {}

  @Get('overview')
  @Roles(...RENTAL_READ_ROLES)
  @ApiOperation({ summary: 'ภาพรวมรอบบิล: สถานะบิลรายห้อง + KPI' })
  @ApiResponse({ status: 200, description: 'Overview' })
  overview(@Query() query: PeriodQueryDto, @CurrentUser() user: RequestUser) {
    return this.service.overview(query, user?.tenantId);
  }

  @Get('utility-rates')
  @Roles(...RENTAL_READ_ROLES)
  @ApiOperation({ summary: 'อัตราค่าน้ำ-ไฟของรอบบิล พร้อมผลตรวจตามประกาศ สคบ.' })
  @ApiResponse({ status: 200, description: 'Rates' })
  listRates(@Query() query: PeriodQueryDto, @CurrentUser() user: RequestUser) {
    return this.service.listRates(query, user?.tenantId);
  }

  @Put('utility-rates')
  @Roles(...RENTAL_MANAGE_ROLES)
  @ApiOperation({ summary: 'ตั้งอัตราค่าน้ำ/ค่าไฟ (คิดตามจริงจากบิลหลัก หรืออัตราคงที่)' })
  @ApiResponse({
    status: 200,
    description: 'Rate saved (compliance.ok = false เมื่อเกินต้นทุนจริง)',
  })
  upsertRate(@Body() dto: UpsertUtilityRateDto, @CurrentUser() user: RequestUser) {
    return this.service.upsertRate(dto, user?.tenantId);
  }

  @Get('meter-readings')
  @Roles(...RENTAL_READ_ROLES)
  @ApiOperation({ summary: 'ใบจดมิเตอร์ของรอบบิล (ทุกห้อง + ค่าครั้งก่อน)' })
  @ApiResponse({ status: 200, description: 'Meter sheet' })
  meterSheet(@Query() query: PeriodQueryDto, @CurrentUser() user: RequestUser) {
    return this.service.meterSheet(query, user?.tenantId);
  }

  @Put('meter-readings')
  @Roles(...RENTAL_OPS_ROLES)
  @ApiOperation({ summary: 'บันทึกเลขมิเตอร์ (ระบบคำนวณหน่วยและเตือนค่าผิดปกติ)' })
  @ApiResponse({ status: 200, description: 'Saved readings + per-room errors' })
  saveReadings(@Body() dto: SaveMeterReadingsDto, @CurrentUser() user: RequestUser) {
    return this.service.saveReadings(dto, user?.tenantId, user?.id ?? user?.sub);
  }

  @Post('billing-runs')
  @Roles(...RENTAL_OPS_ROLES)
  @ApiOperation({ summary: 'ออกบิลทั้งตึกของรอบบิล (ข้ามห้องที่ออกแล้ว/ขาดเลขมิเตอร์)' })
  @ApiResponse({ status: 201, description: 'Billing run result' })
  async runBilling(@Body() dto: RunBillingDto, @CurrentUser() user: RequestUser) {
    const result = await this.service.runBilling(dto, user?.tenantId);
    // LINE pushes go out in the background — a slow LINE API never holds the run.
    void this.line.notifyBillsIssued(result.invoiceIds, user?.tenantId).catch(() => undefined);
    return result;
  }

  @Get('invoices')
  @Roles(...RENTAL_READ_ROLES)
  @ApiOperation({ summary: 'รายการบิลค่าเช่า' })
  @ApiResponse({ status: 200, description: 'Invoices' })
  listInvoices(@Query() query: InvoiceQueryDto, @CurrentUser() user: RequestUser) {
    return this.service.listInvoices(query, user?.tenantId);
  }

  @Get('invoices/:id')
  @Roles(...RENTAL_READ_ROLES)
  @ApiOperation({ summary: 'รายละเอียดบิล + บัญชี PromptPay ของอาคาร' })
  @ApiResponse({ status: 200, description: 'Invoice' })
  getInvoice(@Param('id') id: string, @CurrentUser() user: RequestUser) {
    return this.service.getInvoice(id, user?.tenantId);
  }

  @Post('invoices/:id/payments')
  @Roles(...RENTAL_OPS_ROLES)
  @ApiOperation({ summary: 'บันทึกรับชำระ (คิดค่าปรับจ่ายช้าตามสัญญา)' })
  @ApiResponse({ status: 201, description: 'Invoice paid' })
  recordPayment(
    @Param('id') id: string,
    @Body() dto: RecordPaymentDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.service.recordPayment(id, dto, user?.tenantId);
  }

  @Post('invoices/:id/slip/approve')
  @Roles(...RENTAL_OPS_ROLES)
  @ApiOperation({ summary: 'อนุมัติสลิปจากพอร์ทัลผู้เช่า (บันทึกรับชำระตามยอดในสลิป)' })
  @ApiResponse({ status: 201, description: 'Invoice paid' })
  approveSlip(
    @Param('id') id: string,
    @Body() dto: ApproveSlipDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.service.approveSlip(id, dto, user?.tenantId);
  }

  @Post('invoices/:id/slip/reject')
  @Roles(...RENTAL_OPS_ROLES)
  @ApiOperation({ summary: 'ตีกลับสลิป — ผู้เช่าเห็นเหตุผลและส่งใหม่ได้' })
  @ApiResponse({ status: 201, description: 'Invoice back to unpaid' })
  rejectSlip(
    @Param('id') id: string,
    @Body() dto: RejectSlipDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.service.rejectSlip(id, dto, user?.tenantId);
  }

  @Post('invoices/:id/void')
  @Roles(...RENTAL_MANAGE_ROLES)
  @ApiOperation({ summary: 'ยกเลิกบิล (ออกใหม่ได้ในรอบบิลถัดไปของการกดออกบิล)' })
  @ApiResponse({ status: 201, description: 'Invoice voided' })
  voidInvoice(
    @Param('id') id: string,
    @Body() dto: VoidInvoiceDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.service.voidInvoice(id, dto, user?.tenantId);
  }
}

import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { PERIOD_PATTERN, RATE_MODES, UTILITIES } from '../rental-billing.util';

const PERIOD_MESSAGE = 'period ต้องอยู่ในรูปแบบ YYYY-MM';
const PAYMENT_METHODS = ['promptpay', 'transfer', 'cash'] as const;
const LEASE_STATUSES = ['active', 'ended'] as const;
const INVOICE_STATUSES = ['unpaid', 'overdue', 'reviewing', 'paid', 'void'] as const;

// ─── Query ────────────────────────────────────────────────────────────────

export class PropertyQueryDto {
  @ApiProperty({ description: 'อาคาร (properties.id)' })
  @IsString()
  @MaxLength(191)
  propertyId!: string;
}

export class PeriodQueryDto extends PropertyQueryDto {
  @ApiProperty({ example: '2026-12' })
  @Matches(PERIOD_PATTERN, { message: PERIOD_MESSAGE })
  period!: string;
}

export class ReportRangeQueryDto extends PropertyQueryDto {
  @ApiProperty({ example: '2026-07', description: 'เดือนเริ่มต้น (รวม)' })
  @Matches(PERIOD_PATTERN, { message: PERIOD_MESSAGE })
  from!: string;

  @ApiProperty({ example: '2026-12', description: 'เดือนสิ้นสุด (รวม) — ช่วงยาวสุด 24 เดือน' })
  @Matches(PERIOD_PATTERN, { message: PERIOD_MESSAGE })
  to!: string;
}

export class LeaseWatchQueryDto extends PropertyQueryDto {
  @ApiPropertyOptional({
    example: 60,
    description: 'สัญญาที่จะหมดอายุภายในกี่วัน (ค่าเริ่มต้น 60)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  withinDays?: number;
}

export class ResidentQueryDto extends PropertyQueryDto {
  @ApiPropertyOptional({ description: 'ค้นจากชื่อหรือเบอร์โทร' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

export class LeaseQueryDto extends PropertyQueryDto {
  @ApiPropertyOptional({ enum: LEASE_STATUSES })
  @IsOptional()
  @IsIn(LEASE_STATUSES)
  status?: (typeof LEASE_STATUSES)[number];
}

export class InvoiceQueryDto extends PropertyQueryDto {
  @ApiPropertyOptional({ example: '2026-12' })
  @IsOptional()
  @Matches(PERIOD_PATTERN, { message: PERIOD_MESSAGE })
  period?: string;

  @ApiPropertyOptional({ enum: INVOICE_STATUSES })
  @IsOptional()
  @IsIn(INVOICE_STATUSES)
  status?: (typeof INVOICE_STATUSES)[number];
}

// ─── Residents ──────────────────────────────────────────────────────────────

export class ResidentFieldsDto {
  @ApiProperty({ example: 'สมชาย' })
  @IsString()
  @MaxLength(100)
  firstName!: string;

  @ApiPropertyOptional({ example: 'ใจดี' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  lastName?: string;

  @ApiPropertyOptional({ example: '0812345678' })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  phone?: string;

  @ApiPropertyOptional({ example: 'somchai@example.com' })
  @IsOptional()
  @IsEmail()
  @MaxLength(191)
  email?: string;

  @ApiPropertyOptional({ description: 'เลขบัตรประชาชน/พาสปอร์ต (ข้อมูลส่วนบุคคล)' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  idCardNo?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;
}

export class CreateResidentDto extends ResidentFieldsDto {
  @ApiProperty()
  @IsString()
  @MaxLength(191)
  propertyId!: string;
}

export class UpdateResidentDto extends PartialType(ResidentFieldsDto) {}

// ─── Leases ───────────────────────────────────────────────────────────────

export class CreateLeaseDto {
  @ApiProperty()
  @IsString()
  @MaxLength(191)
  propertyId!: string;

  @ApiProperty()
  @IsString()
  @MaxLength(191)
  roomId!: string;

  @ApiPropertyOptional({ description: 'ผู้เช่าที่มีอยู่แล้ว — หรือส่ง newResident แทน' })
  @IsOptional()
  @IsUUID()
  residentId?: string;

  @ApiPropertyOptional({ type: ResidentFieldsDto, description: 'สร้างผู้เช่าใหม่พร้อมสัญญา' })
  @IsOptional()
  @ValidateNested()
  @Type(() => ResidentFieldsDto)
  newResident?: ResidentFieldsDto;

  @ApiProperty({ example: '2026-12-01' })
  @IsDateString()
  startDate!: string;

  @ApiPropertyOptional({ example: '2027-11-30' })
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiProperty({ example: 3500 })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  monthlyRent!: number;

  @ApiPropertyOptional({ example: 3500 })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  deposit?: number;

  @ApiPropertyOptional({ example: 3500 })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  advanceRent?: number;

  @ApiPropertyOptional({ example: 200 })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  commonFee?: number;

  @ApiPropertyOptional({ example: 0 })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  parkingFee?: number;

  @ApiPropertyOptional({ example: 5, description: 'วันครบกำหนดชำระ (1-28) ของเดือนถัดจากรอบบิล' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(28)
  billingDueDay?: number;

  @ApiPropertyOptional({
    default: true,
    description: 'คิดค่าเช่าตามจำนวนวันในเดือนที่ย้ายเข้า/ย้ายออก',
  })
  @IsOptional()
  @IsBoolean()
  prorate?: boolean;

  @ApiPropertyOptional({ example: 50 })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  lateFeePerDay?: number;

  @ApiPropertyOptional({ example: 500 })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  lateFeeMax?: number;

  @ApiPropertyOptional({ example: 10250, description: 'เลขมิเตอร์ไฟ ณ วันเข้าอยู่' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  electricMeterStart?: number;

  @ApiPropertyOptional({ example: 412, description: 'เลขมิเตอร์น้ำ ณ วันเข้าอยู่' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  waterMeterStart?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;
}

export class DepositDeductionDto {
  @ApiProperty({ example: 'ทาสีผนังใหม่' })
  @IsString()
  @MaxLength(200)
  description!: string;

  @ApiProperty({ example: 1500 })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  amount!: number;
}

export class EndLeaseDto {
  @ApiProperty({ example: '2027-03-31' })
  @IsDateString()
  moveOutDate!: string;

  @ApiPropertyOptional({ type: [DepositDeductionDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => DepositDeductionDto)
  deductions?: DepositDeductionDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;
}

// ─── Utility rates & meters ───────────────────────────────────────────────

export class UpsertUtilityRateDto {
  @ApiProperty()
  @IsString()
  @MaxLength(191)
  propertyId!: string;

  @ApiProperty({ example: '2026-12' })
  @Matches(PERIOD_PATTERN, { message: PERIOD_MESSAGE })
  period!: string;

  @ApiProperty({ enum: UTILITIES })
  @IsIn(UTILITIES)
  utility!: (typeof UTILITIES)[number];

  @ApiProperty({
    enum: RATE_MODES,
    description: 'at_cost = คิดตามจริงจากบิลหลัก, flat = อัตราที่ตั้งเอง',
  })
  @IsIn(RATE_MODES)
  mode!: (typeof RATE_MODES)[number];

  @ApiPropertyOptional({ example: 18045.5, description: 'ยอดบิลหลักจากการไฟฟ้า/ประปา' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  masterBillAmount?: number;

  @ApiPropertyOptional({ example: 4000, description: 'หน่วยรวมในบิลหลัก' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  masterBillUnits?: number;

  @ApiPropertyOptional({ example: 4.5, description: 'อัตราต่อหน่วย (โหมด flat)' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  ratePerUnit?: number;
}

export class MeterReadingInputDto {
  @ApiProperty()
  @IsString()
  @MaxLength(191)
  roomId!: string;

  @ApiProperty({ enum: UTILITIES })
  @IsIn(UTILITIES)
  utility!: (typeof UTILITIES)[number];

  @ApiProperty({ example: 10362 })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  currentValue!: number;

  @ApiPropertyOptional({ description: 'รูปมิเตอร์ (URL ที่อัปโหลดแล้ว)' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  photoUrl?: string;
}

export class SaveMeterReadingsDto {
  @ApiProperty()
  @IsString()
  @MaxLength(191)
  propertyId!: string;

  @ApiProperty({ example: '2026-12' })
  @Matches(PERIOD_PATTERN, { message: PERIOD_MESSAGE })
  period!: string;

  @ApiProperty({ type: [MeterReadingInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @ValidateNested({ each: true })
  @Type(() => MeterReadingInputDto)
  readings!: MeterReadingInputDto[];
}

// ─── Billing & payments ───────────────────────────────────────────────────

export class RunBillingDto {
  @ApiProperty()
  @IsString()
  @MaxLength(191)
  propertyId!: string;

  @ApiProperty({ example: '2026-12' })
  @Matches(PERIOD_PATTERN, { message: PERIOD_MESSAGE })
  period!: string;
}

export class RecordPaymentDto {
  @ApiProperty({ example: 4313.4 })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  amount!: number;

  @ApiProperty({ enum: PAYMENT_METHODS })
  @IsIn(PAYMENT_METHODS)
  method!: (typeof PAYMENT_METHODS)[number];

  @ApiPropertyOptional({ description: 'เลขอ้างอิงการโอน' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  reference?: string;

  @ApiPropertyOptional({ description: 'URL สลิปที่อัปโหลดแล้ว' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  slipUrl?: string;

  @ApiPropertyOptional({ example: '2027-01-04T10:30:00+07:00' })
  @IsOptional()
  @IsDateString()
  paidAt?: string;

  @ApiPropertyOptional({ description: 'ยกเว้นค่าปรับจ่ายช้า' })
  @IsOptional()
  @IsBoolean()
  waiveLateFee?: boolean;
}

export class VoidInvoiceDto {
  @ApiProperty({ example: 'ออกบิลผิดห้อง' })
  @IsString()
  @MaxLength(200)
  reason!: string;
}

// ─── Slip review & tenant portal ──────────────────────────────────────────

export class ApproveSlipDto {
  @ApiPropertyOptional({ enum: PAYMENT_METHODS, default: 'promptpay' })
  @IsOptional()
  @IsIn(PAYMENT_METHODS)
  method?: (typeof PAYMENT_METHODS)[number];

  @ApiPropertyOptional({ description: 'ยกเว้นค่าปรับจ่ายช้า' })
  @IsOptional()
  @IsBoolean()
  waiveLateFee?: boolean;
}

export class RejectSlipDto {
  @ApiProperty({ example: 'ยอดในสลิปไม่ตรงกับบิล' })
  @IsString()
  @MaxLength(200)
  reason!: string;
}

export class PortalSlipDto {
  @ApiPropertyOptional({ example: 4204, description: 'ยอดที่โอนตามสลิป (ไม่ส่ง = ยอดบิล)' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  amount?: number;
}

export const REPAIR_CATEGORIES = [
  'plumbing',
  'electrical',
  'ac',
  'appliance',
  'furniture',
  'pest',
  'other',
] as const;

export class PortalRepairDto {
  @ApiProperty({ enum: REPAIR_CATEGORIES })
  @IsIn(REPAIR_CATEGORIES)
  category!: (typeof REPAIR_CATEGORIES)[number];

  @ApiProperty({ example: 'ก๊อกน้ำในห้องน้ำรั่ว' })
  @IsString()
  @MaxLength(120)
  title!: string;

  @ApiPropertyOptional({ example: 'น้ำหยดตลอดเวลา เริ่มเมื่อวาน' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;
}

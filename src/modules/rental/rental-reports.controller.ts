import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { LeaseWatchQueryDto, PropertyQueryDto, ReportRangeQueryDto } from './dto/rental.dto';
import { RentalReportsService } from './rental-reports.service';
import { RENTAL_READ_ROLES } from './rental-roles';

interface RequestUser {
  tenantId?: string;
}

@ApiTags('rental')
@ApiBearerAuth('JWT-auth')
@Controller({ path: 'rental/reports', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard)
export class RentalReportsController {
  constructor(private readonly service: RentalReportsService) {}

  @Get('summary')
  @Roles(...RENTAL_READ_ROLES)
  @ApiOperation({ summary: 'รายรับรายเดือน แยกหมวด + ค่าน้ำไฟเทียบบิลหลัก (สูงสุด 24 เดือน)' })
  @ApiResponse({ status: 200, description: 'Monthly revenue summary' })
  @ApiResponse({ status: 400, description: 'ช่วงเดือนไม่ถูกต้อง' })
  summary(@Query() query: ReportRangeQueryDto, @CurrentUser() user: RequestUser) {
    return this.service.summary(query, user?.tenantId);
  }

  @Get('arrears')
  @Roles(...RENTAL_READ_ROLES)
  @ApiOperation({ summary: 'ลูกหนี้ค้างชำระรายห้อง แยกอายุหนี้' })
  @ApiResponse({ status: 200, description: 'Receivables aging' })
  arrears(@Query() query: PropertyQueryDto, @CurrentUser() user: RequestUser) {
    return this.service.arrears(query, user?.tenantId);
  }

  @Get('leases')
  @Roles(...RENTAL_READ_ROLES)
  @ApiOperation({ summary: 'สัญญาใกล้หมดอายุ เงินประกันที่ถืออยู่ และห้องว่าง' })
  @ApiResponse({ status: 200, description: 'Lease watch-list' })
  leaseWatch(@Query() query: LeaseWatchQueryDto, @CurrentUser() user: RequestUser) {
    return this.service.leaseWatch(query, user?.tenantId);
  }
}

import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import {
  CreateLeaseDto,
  CreateResidentDto,
  EndLeaseDto,
  LeaseQueryDto,
  ResidentQueryDto,
  UpdateResidentDto,
} from './dto/rental.dto';
import { RentalLeasesService } from './rental-leases.service';
import { RENTAL_MANAGE_ROLES, RENTAL_READ_ROLES } from './rental-roles';

interface RequestUser {
  tenantId?: string;
}

@ApiTags('rental')
@ApiBearerAuth('JWT-auth')
@Controller({ path: 'rental', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard)
export class RentalLeasesController {
  constructor(private readonly service: RentalLeasesService) {}

  @Get('residents')
  @Roles(...RENTAL_READ_ROLES)
  @ApiOperation({ summary: 'รายชื่อผู้เช่าของอาคาร (เลขบัตรแสดงแบบปิดบัง)' })
  @ApiResponse({ status: 200, description: 'Residents' })
  listResidents(@Query() query: ResidentQueryDto, @CurrentUser() user: RequestUser) {
    return this.service.listResidents(query, user?.tenantId);
  }

  @Post('residents')
  @Roles(...RENTAL_MANAGE_ROLES)
  @ApiOperation({ summary: 'เพิ่มผู้เช่า' })
  @ApiResponse({ status: 201, description: 'Resident created' })
  createResident(@Body() dto: CreateResidentDto, @CurrentUser() user: RequestUser) {
    return this.service.createResident(dto, user?.tenantId);
  }

  @Patch('residents/:id')
  @Roles(...RENTAL_MANAGE_ROLES)
  @ApiOperation({ summary: 'แก้ไขข้อมูลผู้เช่า' })
  @ApiResponse({ status: 200, description: 'Resident updated' })
  updateResident(
    @Param('id') id: string,
    @Body() dto: UpdateResidentDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.service.updateResident(id, dto, user?.tenantId);
  }

  @Post('residents/:id/portal-link')
  @Roles(...RENTAL_MANAGE_ROLES)
  @ApiOperation({ summary: 'ออกลิงก์พอร์ทัลผู้เช่า (ลิงก์เดิมใช้ไม่ได้ทันที)' })
  @ApiResponse({ status: 201, description: '{ token, issuedAt } — token แสดงครั้งเดียว' })
  issuePortalLink(@Param('id') id: string, @CurrentUser() user: RequestUser) {
    return this.service.issuePortalLink(id, user?.tenantId);
  }

  @Get('leases')
  @Roles(...RENTAL_READ_ROLES)
  @ApiOperation({ summary: 'สัญญาเช่าของอาคาร' })
  @ApiResponse({ status: 200, description: 'Leases' })
  listLeases(@Query() query: LeaseQueryDto, @CurrentUser() user: RequestUser) {
    return this.service.listLeases(query, user?.tenantId);
  }

  @Get('leases/:id')
  @Roles(...RENTAL_READ_ROLES)
  @ApiOperation({ summary: 'รายละเอียดสัญญาเช่า' })
  @ApiResponse({ status: 200, description: 'Lease' })
  getLease(@Param('id') id: string, @CurrentUser() user: RequestUser) {
    return this.service.getLease(id, user?.tenantId);
  }

  @Post('leases')
  @Roles(...RENTAL_MANAGE_ROLES)
  @ApiOperation({ summary: 'ทำสัญญาเช่า (ห้องเปลี่ยนเป็น occupied)' })
  @ApiResponse({ status: 201, description: 'Lease created' })
  @ApiResponse({ status: 409, description: 'ห้องมีสัญญาที่ยังไม่สิ้นสุด' })
  createLease(@Body() dto: CreateLeaseDto, @CurrentUser() user: RequestUser) {
    return this.service.createLease(dto, user?.tenantId);
  }

  @Post('leases/:id/end')
  @Roles(...RENTAL_MANAGE_ROLES)
  @ApiOperation({ summary: 'ย้ายออก — สิ้นสุดสัญญาและคำนวณเงินประกันคืน' })
  @ApiResponse({ status: 201, description: 'Lease ended' })
  endLease(@Param('id') id: string, @Body() dto: EndLeaseDto, @CurrentUser() user: RequestUser) {
    return this.service.endLease(id, dto, user?.tenantId);
  }
}

import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { ApiConsumes, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../../common/decorators/public.decorator';
import { UploadableFile } from '../../common/storage/storage.service';
import { PortalRepairDto, PortalSlipDto } from './dto/rental.dto';
import { RentalPortalService } from './rental-portal.service';

/**
 * Public tenant portal — the private link token is the only credential, so
 * every route is rate-limited and answers "invalid link" the same way for a
 * wrong token as for a resident who moved out.
 */
@ApiTags('rental-portal (public)')
@Public()
@Controller({ path: 'rental-portal', version: '1' })
export class RentalPortalController {
  constructor(private readonly service: RentalPortalService) {}

  @Get(':token')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'พอร์ทัลผู้เช่า: บิล PromptPay และงานซ่อมของห้อง' })
  @ApiResponse({ status: 200, description: 'Portal data' })
  @ApiResponse({ status: 404, description: 'ลิงก์ใช้ไม่ได้' })
  getPortal(@Param('token') token: string) {
    return this.service.getPortal(token);
  }

  @Post(':token/invoices/:invoiceId/slip')
  @HttpCode(201)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'ผู้เช่าส่งสลิป (รูป JPG/PNG/WebP ไม่เกิน 5MB) — รอเจ้าของตรวจ' })
  @ApiResponse({ status: 201, description: '{ received: true }' })
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      fileFilter: (_req, file, cb) => {
        if (!/^image\/(jpeg|jpg|png|webp)$/.test(file.mimetype)) {
          return cb(new BadRequestException('อนุญาตเฉพาะไฟล์ภาพ (JPG, PNG, WebP) เท่านั้น'), false);
        }
        cb(null, true);
      },
      limits: { fileSize: 5 * 1024 * 1024 },
    }),
  )
  submitSlip(
    @Param('token') token: string,
    @Param('invoiceId') invoiceId: string,
    @Body() dto: PortalSlipDto,
    @UploadedFile() file?: UploadableFile,
  ) {
    return this.service.submitSlip(token, invoiceId, dto, file);
  }

  @Post(':token/line-link')
  @HttpCode(201)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'ขอรหัสเชื่อม LINE (ส่ง "เชื่อมหอพัก <รหัส>" หา LINE OA ของหอ)' })
  @ApiResponse({ status: 201, description: '{ code, command, expiresAt, oaName, oaBasicId }' })
  @ApiResponse({ status: 404, description: 'หอพักยังไม่ได้เชื่อม LINE OA' })
  issueLineLink(@Param('token') token: string) {
    return this.service.issueLineLink(token);
  }

  @Post(':token/repairs')
  @HttpCode(201)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'ผู้เช่าแจ้งซ่อม — สร้างงานในระบบซ่อมบำรุง' })
  @ApiResponse({ status: 201, description: 'Maintenance task' })
  createRepair(@Param('token') token: string, @Body() dto: PortalRepairDto) {
    return this.service.createRepair(token, dto);
  }
}

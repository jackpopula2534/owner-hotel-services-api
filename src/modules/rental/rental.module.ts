import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { MessagingModule } from '../messaging/messaging.module';
import { RentalBillingController } from './rental-billing.controller';
import { RentalBillingService } from './rental-billing.service';
import { RentalLeasesController } from './rental-leases.controller';
import { RentalLeasesService } from './rental-leases.service';
import { RentalLineService } from './rental-line.service';
import { RentalPortalController } from './rental-portal.controller';
import { RentalPortalService } from './rental-portal.service';
import { RentalReportsController } from './rental-reports.controller';
import { RentalReportsService } from './rental-reports.service';

/**
 * RentalModule — ระบบหอพัก / อพาร์ตเมนต์รายเดือน (RentSync, product line RENTAL)
 * ใช้ Property (อาคาร) + Room (ห้องเช่า) ร่วมกับระบบโรงแรม:
 * ผู้เช่า → สัญญาเช่า → จดมิเตอร์ → ออกบิลทั้งตึก → รับชำระ
 */
@Module({
  imports: [PrismaModule, MessagingModule],
  controllers: [
    RentalLeasesController,
    RentalBillingController,
    RentalPortalController,
    RentalReportsController,
  ],
  providers: [
    RentalLeasesService,
    RentalBillingService,
    RentalPortalService,
    RentalLineService,
    RentalReportsService,
  ],
  exports: [RentalLeasesService, RentalBillingService],
})
export class RentalModule {}

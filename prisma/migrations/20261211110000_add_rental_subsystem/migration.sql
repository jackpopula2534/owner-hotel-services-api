-- RENTAL sub-system (RentSync) — หอพัก / อพาร์ตเมนต์รายเดือน
-- Reuses `properties` (อาคาร) + `rooms` (ห้องเช่า); adds residents, leases,
-- utility rates, meter readings and monthly invoices.

-- CreateTable
CREATE TABLE `rental_residents` (
    `id` VARCHAR(191) NOT NULL,
    `tenantId` VARCHAR(36) NULL,
    `propertyId` VARCHAR(191) NOT NULL,
    `firstName` VARCHAR(100) NOT NULL,
    `lastName` VARCHAR(100) NULL,
    `phone` VARCHAR(30) NULL,
    `email` VARCHAR(191) NULL,
    `idCardNo` VARCHAR(20) NULL,
    `lineUserId` VARCHAR(64) NULL,
    `note` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `rental_residents_tenantId_idx`(`tenantId`),
    INDEX `rental_residents_propertyId_idx`(`propertyId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `rental_leases` (
    `id` VARCHAR(191) NOT NULL,
    `tenantId` VARCHAR(36) NULL,
    `propertyId` VARCHAR(191) NOT NULL,
    `roomId` VARCHAR(191) NOT NULL,
    `residentId` VARCHAR(191) NOT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'active',
    `startDate` DATE NOT NULL,
    `endDate` DATE NULL,
    `movedOutAt` DATE NULL,
    `monthlyRent` DECIMAL(10, 2) NOT NULL,
    `deposit` DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
    `advanceRent` DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
    `depositRefunded` DECIMAL(10, 2) NULL,
    `depositDeductions` JSON NULL,
    `commonFee` DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
    `parkingFee` DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
    `billingDueDay` INTEGER NOT NULL DEFAULT 5,
    `lateFeePerDay` DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
    `lateFeeMax` DECIMAL(10, 2) NULL,
    `electricMeterStart` DECIMAL(12, 2) NULL,
    `waterMeterStart` DECIMAL(12, 2) NULL,
    `note` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `rental_leases_tenantId_idx`(`tenantId`),
    INDEX `rental_leases_propertyId_status_idx`(`propertyId`, `status`),
    INDEX `rental_leases_roomId_status_idx`(`roomId`, `status`),
    INDEX `rental_leases_residentId_idx`(`residentId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `rental_utility_rates` (
    `id` VARCHAR(191) NOT NULL,
    `tenantId` VARCHAR(36) NULL,
    `propertyId` VARCHAR(191) NOT NULL,
    `period` VARCHAR(7) NOT NULL,
    `utility` VARCHAR(10) NOT NULL,
    `mode` VARCHAR(10) NOT NULL DEFAULT 'at_cost',
    `masterBillAmount` DECIMAL(12, 2) NULL,
    `masterBillUnits` DECIMAL(12, 2) NULL,
    `costPerUnit` DECIMAL(10, 4) NULL,
    `ratePerUnit` DECIMAL(10, 4) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `rental_utility_rates_tenantId_idx`(`tenantId`),
    UNIQUE INDEX `rental_utility_rates_propertyId_period_utility_key`(`propertyId`, `period`, `utility`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `rental_meter_readings` (
    `id` VARCHAR(191) NOT NULL,
    `tenantId` VARCHAR(36) NULL,
    `propertyId` VARCHAR(191) NOT NULL,
    `roomId` VARCHAR(191) NOT NULL,
    `period` VARCHAR(7) NOT NULL,
    `utility` VARCHAR(10) NOT NULL,
    `previousValue` DECIMAL(12, 2) NOT NULL,
    `currentValue` DECIMAL(12, 2) NOT NULL,
    `units` DECIMAL(12, 2) NOT NULL,
    `photoUrl` VARCHAR(500) NULL,
    `flagged` BOOLEAN NOT NULL DEFAULT false,
    `flagReason` VARCHAR(200) NULL,
    `readById` VARCHAR(36) NULL,
    `readAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `rental_meter_readings_tenantId_idx`(`tenantId`),
    INDEX `rental_meter_readings_propertyId_period_idx`(`propertyId`, `period`),
    UNIQUE INDEX `rental_meter_readings_roomId_period_utility_key`(`roomId`, `period`, `utility`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `rental_invoices` (
    `id` VARCHAR(191) NOT NULL,
    `tenantId` VARCHAR(36) NULL,
    `propertyId` VARCHAR(191) NOT NULL,
    `roomId` VARCHAR(191) NOT NULL,
    `leaseId` VARCHAR(191) NOT NULL,
    `period` VARCHAR(7) NOT NULL,
    `invoiceNo` VARCHAR(40) NOT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'unpaid',
    `issueDate` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `dueDate` DATE NOT NULL,
    `subtotal` DECIMAL(12, 2) NOT NULL,
    `lateFee` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    `total` DECIMAL(12, 2) NOT NULL,
    `paidAmount` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    `paidAt` DATETIME(3) NULL,
    `paymentMethod` VARCHAR(20) NULL,
    `paymentRef` VARCHAR(100) NULL,
    `slipUrl` VARCHAR(500) NULL,
    `voidReason` VARCHAR(200) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `rental_invoices_tenantId_idx`(`tenantId`),
    INDEX `rental_invoices_propertyId_period_idx`(`propertyId`, `period`),
    INDEX `rental_invoices_status_idx`(`status`),
    INDEX `rental_invoices_leaseId_period_idx`(`leaseId`, `period`),
    UNIQUE INDEX `rental_invoices_propertyId_invoiceNo_key`(`propertyId`, `invoiceNo`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `rental_invoice_items` (
    `id` VARCHAR(191) NOT NULL,
    `tenantId` VARCHAR(36) NULL,
    `invoiceId` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(20) NOT NULL,
    `description` VARCHAR(200) NOT NULL,
    `quantity` DECIMAL(12, 2) NOT NULL DEFAULT 1.00,
    `unitPrice` DECIMAL(12, 4) NOT NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `sortOrder` INTEGER NOT NULL DEFAULT 0,

    INDEX `rental_invoice_items_tenantId_idx`(`tenantId`),
    INDEX `rental_invoice_items_invoiceId_idx`(`invoiceId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `rental_residents` ADD CONSTRAINT `rental_residents_propertyId_fkey` FOREIGN KEY (`propertyId`) REFERENCES `properties`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `rental_leases` ADD CONSTRAINT `rental_leases_propertyId_fkey` FOREIGN KEY (`propertyId`) REFERENCES `properties`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `rental_leases` ADD CONSTRAINT `rental_leases_roomId_fkey` FOREIGN KEY (`roomId`) REFERENCES `rooms`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `rental_leases` ADD CONSTRAINT `rental_leases_residentId_fkey` FOREIGN KEY (`residentId`) REFERENCES `rental_residents`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `rental_meter_readings` ADD CONSTRAINT `rental_meter_readings_roomId_fkey` FOREIGN KEY (`roomId`) REFERENCES `rooms`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `rental_invoices` ADD CONSTRAINT `rental_invoices_leaseId_fkey` FOREIGN KEY (`leaseId`) REFERENCES `rental_leases`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `rental_invoice_items` ADD CONSTRAINT `rental_invoice_items_invoiceId_fkey` FOREIGN KEY (`invoiceId`) REFERENCES `rental_invoices`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

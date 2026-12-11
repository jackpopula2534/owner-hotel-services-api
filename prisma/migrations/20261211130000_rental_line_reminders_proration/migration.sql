-- Rental: LINE linking for residents, reminder bookkeeping, pro-rated rent.

-- AlterTable
ALTER TABLE `rental_residents` ADD COLUMN `lineLinkCode` VARCHAR(12) NULL,
    ADD COLUMN `lineLinkCodeExpiresAt` DATETIME(3) NULL,
    ADD COLUMN `lineLinkedAt` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `rental_leases` ADD COLUMN `prorate` BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE `rental_invoices` ADD COLUMN `lastReminderAt` DATETIME(3) NULL,
    ADD COLUMN `reminderCount` INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE UNIQUE INDEX `rental_residents_lineLinkCode_key` ON `rental_residents`(`lineLinkCode`);

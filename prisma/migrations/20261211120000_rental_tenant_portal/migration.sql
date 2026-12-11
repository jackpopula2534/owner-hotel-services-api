-- Rental tenant portal: private link per resident + slip review on invoices.

-- AlterTable
ALTER TABLE `rental_residents` ADD COLUMN `portalTokenHash` VARCHAR(64) NULL,
    ADD COLUMN `portalTokenIssuedAt` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `rental_invoices` ADD COLUMN `slipSubmittedAt` DATETIME(3) NULL,
    ADD COLUMN `slipAmount` DECIMAL(12, 2) NULL,
    ADD COLUMN `slipRejectedReason` VARCHAR(200) NULL;

-- CreateIndex
CREATE UNIQUE INDEX `rental_residents_portalTokenHash_key` ON `rental_residents`(`portalTokenHash`);

-- CreateEnum
CREATE TYPE "TaxMode" AS ENUM ('NATIVE_UAE_VAT', 'DEMO_SIMULATED_VAT');

-- AlterTable
ALTER TABLE "Deal" ADD COLUMN     "simulatedVatAmount" DECIMAL(18,2) NOT NULL DEFAULT 0.00,
ADD COLUMN     "taxMode" "TaxMode" NOT NULL DEFAULT 'NATIVE_UAE_VAT';

-- AlterTable
ALTER TABLE "DealProduct" ADD COLUMN     "simulatedVatAmount" DECIMAL(18,2) NOT NULL DEFAULT 0.00;

-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN     "simulatedVatAmount" DECIMAL(18,2) NOT NULL DEFAULT 0.00,
ADD COLUMN     "taxMode" "TaxMode" NOT NULL DEFAULT 'NATIVE_UAE_VAT';

-- AlterTable
ALTER TABLE "Milestone" ADD COLUMN     "simulatedVatAmount" DECIMAL(18,2) NOT NULL DEFAULT 0.00,
ADD COLUMN     "taxMode" "TaxMode" NOT NULL DEFAULT 'NATIVE_UAE_VAT';

-- AlterTable
ALTER TABLE "SalesOrder" ADD COLUMN     "simulatedVatAmount" DECIMAL(18,2) NOT NULL DEFAULT 0.00,
ADD COLUMN     "taxMode" "TaxMode" NOT NULL DEFAULT 'NATIVE_UAE_VAT';

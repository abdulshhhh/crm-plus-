-- AlterTable
ALTER TABLE "ApiLog" ADD COLUMN "crmDealId" TEXT;

-- CreateIndex
CREATE INDEX "ApiLog_crmDealId_idx" ON "ApiLog"("crmDealId");

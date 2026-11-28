-- AlterEnum
ALTER TYPE "InvoiceStatus" ADD VALUE 'DELETED';

-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN     "deletedAt" TIMESTAMP(3),
ADD COLUMN     "deletedReason" TEXT;

-- AlterTable
ALTER TABLE "OAuthConnection" ADD COLUMN     "organizationId" TEXT;

-- AlterTable
ALTER TABLE "OutboxEvent" ADD COLUMN     "lockExpiresAt" TIMESTAMP(3),
ADD COLUMN     "lockedBy" TEXT;

-- CreateIndex
CREATE INDEX "Invoice_deletedAt_idx" ON "Invoice"("deletedAt");

-- CreateIndex
CREATE INDEX "OAuthConnection_provider_organizationId_idx" ON "OAuthConnection"("provider", "organizationId");

-- CreateIndex
CREATE INDEX "OutboxEvent_status_lockExpiresAt_idx" ON "OutboxEvent"("status", "lockExpiresAt");

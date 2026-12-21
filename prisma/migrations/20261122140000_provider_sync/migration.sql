-- AlterTable
ALTER TABLE "PresidentSivSubmission" ADD COLUMN     "externalError" TEXT,
ADD COLUMN     "importedReceipts" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "lastSyncedAt" TIMESTAMP(3),
ADD COLUMN     "nextSyncAt" TIMESTAMP(3),
ADD COLUMN     "supplierAmountCents" INTEGER,
ADD COLUMN     "syncError" TEXT;

-- CreateIndex
CREATE INDEX "PresidentSivSubmission_nextSyncAt_idx" ON "PresidentSivSubmission"("nextSyncAt");


-- AlterTable
ALTER TABLE "WhatsAppFile" ADD COLUMN     "sha256" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppFile_draftId_sha256_key" ON "WhatsAppFile"("draftId", "sha256");

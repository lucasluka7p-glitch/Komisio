ALTER TABLE "WhatsAppOutbox" ADD COLUMN "nextAttemptAt" TIMESTAMP(3);
ALTER TABLE "SupplierMessage" ADD COLUMN "nextAttemptAt" TIMESTAMP(3);
CREATE INDEX "WhatsAppOutbox_status_nextAttemptAt_idx" ON "WhatsAppOutbox"("status", "nextAttemptAt");
CREATE INDEX "WhatsAppOutbox_bindingId_status_createdAt_idx" ON "WhatsAppOutbox"("bindingId", "status", "createdAt");

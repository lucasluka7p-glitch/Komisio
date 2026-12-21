ALTER TABLE "WorkflowSettings" ADD COLUMN "whatsappAutoSubmit" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "PresidentSivConnection" ADD COLUMN "accountingCustomerId" TEXT, ADD COLUMN "accountingCustomerName" TEXT, ADD COLUMN "billingCustomers" JSONB NOT NULL DEFAULT '[]', ADD COLUMN "billingEnabled" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "billingCheckedAt" TIMESTAMP(3);
ALTER TABLE "PresidentSivSubmission" ADD COLUMN "responseHttpStatus" INTEGER, ADD COLUMN "responseCode" TEXT;
ALTER TABLE "WhatsAppDraft" ADD COLUMN "autoCheckVersion" INTEGER NOT NULL DEFAULT -1, ADD COLUMN "replacesOrderId" TEXT;
CREATE UNIQUE INDEX "WhatsAppDraft_replacesOrderId_key" ON "WhatsAppDraft"("replacesOrderId");
CREATE TABLE "ProviderCancellation" (
 "id" TEXT NOT NULL, "orderId" TEXT NOT NULL, "requestedBy" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'PENDING', "attempts" INTEGER NOT NULL DEFAULT 0, "lockedAt" TIMESTAMP(3), "error" TEXT, "nextCheckAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "ProviderCancellation_pkey" PRIMARY KEY ("id"), CONSTRAINT "ProviderCancellation_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ProviderCancellation_orderId_key" ON "ProviderCancellation"("orderId");
CREATE INDEX "ProviderCancellation_status_nextCheckAt_idx" ON "ProviderCancellation"("status","nextCheckAt");
ALTER TABLE "ProviderCancellation" ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN REVOKE ALL ON "ProviderCancellation" FROM anon; END IF;
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN REVOKE ALL ON "ProviderCancellation" FROM authenticated; END IF;
END $$;
-- Preserve recorded pre-creation rejections; never infer the fate of an uncertain network send.
UPDATE "PresidentSivSubmission" s SET "responseHttpStatus"=409,"responseCode"='ACCOUNTING_CUSTOMER_REQUIRED',"status"=CASE WHEN o.status='CANCELLED' THEN 'CANCELLED' ELSE 'REJECTED' END,"reviewRequired"=false
FROM "AuditLog" a,"Order" o WHERE a."targetId"=s.id AND o.id=s."orderId" AND a.action='PRESIDENTSIV_SUBMISSION_UNCONFIRMED' AND a.details->>'httpStatus'='409' AND a.details->>'code'='ACCOUNTING_CUSTOMER_REQUIRED' AND s.status IN ('UNKNOWN','NEEDS_REVIEW') AND s."externalReference" IS NULL;

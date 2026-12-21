-- CreateEnum
CREATE TYPE "OrderBillingMode" AS ENUM ('PREPAID', 'DIRECT');

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "billingMode" "OrderBillingMode" NOT NULL DEFAULT 'PREPAID';

-- CreateTable
CREATE TABLE "WorkflowSettings" (
    "id" TEXT NOT NULL DEFAULT 'platform',
    "directProcessing" BOOLEAN NOT NULL DEFAULT false,
    "supplierEnabled" BOOLEAN NOT NULL DEFAULT false,
    "supplierBotId" TEXT,
    "supplierGroupId" TEXT,
    "supplierGroupName" TEXT,
    "supplierVersion" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,
    "sendingAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkflowSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupplierDispatch" (
    "id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "botId" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "groupName" TEXT NOT NULL,
    "configVersion" INTEGER NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'INITIAL',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupplierDispatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupplierMessage" (
    "id" TEXT NOT NULL,
    "dispatchId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "reference" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "documentId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lockedAt" TIMESTAMP(3),
    "error" TEXT,
    "providerMessageId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "SupplierMessage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SupplierDispatch_reference_key" ON "SupplierDispatch"("reference");

-- CreateIndex
CREATE INDEX "SupplierDispatch_orderId_createdAt_idx" ON "SupplierDispatch"("orderId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SupplierMessage_reference_key" ON "SupplierMessage"("reference");

-- CreateIndex
CREATE INDEX "SupplierMessage_status_createdAt_idx" ON "SupplierMessage"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SupplierMessage_dispatchId_position_key" ON "SupplierMessage"("dispatchId", "position");

-- AddForeignKey
ALTER TABLE "WorkflowSettings" ADD CONSTRAINT "WorkflowSettings_supplierBotId_fkey" FOREIGN KEY ("supplierBotId") REFERENCES "WhatsAppBot"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierDispatch" ADD CONSTRAINT "SupplierDispatch_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierDispatch" ADD CONSTRAINT "SupplierDispatch_botId_fkey" FOREIGN KEY ("botId") REFERENCES "WhatsAppBot"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierMessage" ADD CONSTRAINT "SupplierMessage_dispatchId_fkey" FOREIGN KEY ("dispatchId") REFERENCES "SupplierDispatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierMessage" ADD CONSTRAINT "SupplierMessage_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Historical orders keep PREPAID and every existing ledger entry is preserved.
ALTER TABLE "Order" DROP CONSTRAINT "Order_priceCents_mode";
ALTER TABLE "Order" ADD CONSTRAINT "Order_priceCents_mode" CHECK (
  "priceCents" > 0 OR ("billingMode"='DIRECT' AND "priceCents"=0) OR
  ("requiresQuote" AND "priceCents"=0 AND "status"::text IN ('AWAITING_QUOTE','CANCELLED'))
);
ALTER TABLE "Order" ADD CONSTRAINT "Order_direct_no_charge" CHECK (
  "billingMode"<>'DIRECT' OR ("priceCents"=0 AND NOT "requiresQuote" AND "paidAt" IS NULL)
);
ALTER TABLE "WorkflowSettings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SupplierDispatch" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SupplierMessage" ENABLE ROW LEVEL SECURITY;
-- Only the application backend may manage supplier targets, packets or delivery history.
DO $$ DECLARE role_name text; BEGIN
 FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
   EXECUTE format('REVOKE ALL ON TABLE public."WorkflowSettings", public."SupplierDispatch", public."SupplierMessage" FROM %I', role_name);
  END IF;
 END LOOP;
END $$;

-- CreateEnum
CREATE TYPE "ProcessingDestination" AS ENUM ('WHATSAPP_GROUP', 'PRESIDENTSIV');

-- AlterTable
ALTER TABLE "WorkflowSettings" ADD COLUMN     "processingDestination" "ProcessingDestination" NOT NULL DEFAULT 'WHATSAPP_GROUP';

-- CreateTable
CREATE TABLE "PresidentSivConnection" (
    "id" TEXT NOT NULL DEFAULT 'platform',
    "tokenEncrypted" TEXT NOT NULL,
    "cookiesEncrypted" TEXT,
    "windowId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'DISCONNECTED',
    "lastError" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "configVersion" INTEGER NOT NULL DEFAULT 1,
    "sendingAt" TIMESTAMP(3),
    "checkedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PresidentSivConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PresidentSivSubmission" (
    "id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "configVersion" INTEGER NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "demarcheType" TEXT,
    "clientName" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "sourceFields" JSONB NOT NULL DEFAULT '{}',
    "overrides" JSONB NOT NULL DEFAULT '{}',
    "documentIds" JSONB NOT NULL DEFAULT '[]',
    "missing" JSONB NOT NULL DEFAULT '[]',
    "issues" JSONB NOT NULL DEFAULT '[]',
    "reviewRequired" BOOLEAN NOT NULL DEFAULT false,
    "error" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lockedAt" TIMESTAMP(3),
    "externalReference" TEXT,
    "externalStatus" TEXT,
    "submittedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PresidentSivSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PresidentSivSubmission_reference_key" ON "PresidentSivSubmission"("reference");

-- CreateIndex
CREATE INDEX "PresidentSivSubmission_status_createdAt_idx" ON "PresidentSivSubmission"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PresidentSivSubmission_orderId_configVersion_key" ON "PresidentSivSubmission"("orderId", "configVersion");

-- AddForeignKey
ALTER TABLE "PresidentSivSubmission" ADD CONSTRAINT "PresidentSivSubmission_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "PresidentSivConnection" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PresidentSivSubmission" ENABLE ROW LEVEL SECURITY;
DO $$ DECLARE role_name text; BEGIN
 FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
 EXECUTE format('REVOKE ALL ON TABLE public."PresidentSivConnection", public."PresidentSivSubmission" FROM %I',role_name);
 END IF; END LOOP; END $$;

CREATE UNIQUE INDEX "PresidentSivSubmission_configVersion_externalReference_key" ON "PresidentSivSubmission"("configVersion", "externalReference");

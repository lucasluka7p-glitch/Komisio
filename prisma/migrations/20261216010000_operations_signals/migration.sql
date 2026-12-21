CREATE TABLE "OperationsSignal" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "subject" TEXT,
    "status" INTEGER,
    "elapsedMs" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OperationsSignal_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "OperationsSignal_createdAt_idx" ON "OperationsSignal"("createdAt");
ALTER TABLE "OperationsSignal" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "OperationsSignal" FROM PUBLIC;
DO $$
BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN REVOKE ALL ON "OperationsSignal" FROM anon; END IF;
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN REVOKE ALL ON "OperationsSignal" FROM authenticated; END IF;
END $$;

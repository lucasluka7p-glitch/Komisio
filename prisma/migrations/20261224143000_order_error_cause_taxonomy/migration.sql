-- P1-1: Taxonomie des 9 causes d'erreur des dossiers Komisio
-- Migration rétrocompatible (100 % champs nullables ou défauts constants, sans réécriture de table).
-- À N'APPLIQUER EN PRODUCTION QU'APRÈS VALIDATION EXPLICITE DE FAHIM.

CREATE TYPE "OrderErrorCause" AS ENUM (
  'RESELLER_HUMAN_ERROR',
  'OCR_ERROR',
  'HOLDER_MISMATCH',
  'MISSING_OR_INVALID_DOCUMENT',
  'LEGITIMATE_SIV24_REFUSAL',
  'KOMISIO_BUG',
  'DUPLICATE_RETRY_ATTEMPT',
  'ABANDONED_ORDER',
  'CORRECTED_AND_ACCEPTED'
);

CREATE TYPE "ErrorCauseConfidence" AS ENUM (
  'AUTO_CONFIRMED',
  'AUTO_PRESUMED',
  'MANUAL_VERIFIED'
);

ALTER TABLE "Order"
  ADD COLUMN "errorCause" "OrderErrorCause",
  ADD COLUMN "errorCauseConfidence" "ErrorCauseConfidence",
  ADD COLUMN "errorCauseRule" TEXT,
  ADD COLUMN "errorCauseSignals" JSONB,
  ADD COLUMN "errorCauseUpdatedAt" TIMESTAMP(3),
  ADD COLUMN "errorCauseLockedByHuman" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "errorCauseReviewedById" TEXT,
  ADD COLUMN "errorCauseVersion" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "rootOrderId" TEXT,
  ADD COLUMN "underlyingErrorCause" "OrderErrorCause";

ALTER TABLE "Order"
  ADD CONSTRAINT "Order_rootOrderId_fkey"
  FOREIGN KEY ("rootOrderId") REFERENCES "Order"("id")
  ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;

ALTER TABLE "Order"
  VALIDATE CONSTRAINT "Order_rootOrderId_fkey";

ALTER TABLE "Order"
  ADD CONSTRAINT "Order_errorCause_confidence_chk"
  CHECK ("errorCause" IS NULL OR "errorCauseConfidence" IS NOT NULL) NOT VALID;

ALTER TABLE "Order"
  VALIDATE CONSTRAINT "Order_errorCause_confidence_chk";

ALTER TABLE "PresidentSivSubmission"
  ADD COLUMN "errorCause" "OrderErrorCause",
  ADD COLUMN "errorCauseConfidence" "ErrorCauseConfidence",
  ADD COLUMN "errorCauseRule" TEXT,
  ADD COLUMN "errorCauseSignals" JSONB,
  ADD COLUMN "errorCauseUpdatedAt" TIMESTAMP(3),
  ADD COLUMN "firstFailureHttpStatus" INTEGER,
  ADD COLUMN "firstFailureCode" TEXT;

-- Index partiels (CDC P1-1 section 1.4)
CREATE INDEX "Order_errorCause_createdAt_idx"
  ON "Order" ("errorCause", "createdAt")
  WHERE "errorCause" IS NOT NULL;

CREATE INDEX "Order_rootOrderId_idx"
  ON "Order" ("rootOrderId")
  WHERE "rootOrderId" IS NOT NULL;

-- File de revue humaine
CREATE INDEX "Order_errorCause_review_idx"
  ON "Order" ("errorCauseUpdatedAt")
  WHERE "errorCauseConfidence" = 'AUTO_PRESUMED' AND "errorCauseLockedByHuman" = false;

CREATE INDEX "PresidentSivSubmission_errorCause_createdAt_idx"
  ON "PresidentSivSubmission" ("errorCause", "createdAt")
  WHERE "errorCause" IS NOT NULL;

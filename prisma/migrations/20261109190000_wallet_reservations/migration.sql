-- Additive migration: historical payments remain settled; no existing balance is changed.
ALTER TYPE "LedgerKind" ADD VALUE 'ORDER_HOLD';
ALTER TYPE "LedgerKind" ADD VALUE 'ORDER_CAPTURE';
ALTER TYPE "LedgerKind" ADD VALUE 'ORDER_RELEASE';
CREATE TYPE "WalletReservationStatus" AS ENUM ('RESERVED', 'CAPTURED', 'RELEASED');
ALTER TABLE "LedgerEntry" ADD COLUMN "reservedDeltaCents" INTEGER NOT NULL DEFAULT 0;
CREATE TABLE "OrderWalletReservation" (
  "orderId" TEXT NOT NULL PRIMARY KEY REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "amountCents" INTEGER NOT NULL CHECK ("amountCents" >= 100),
  "status" "WalletReservationStatus" NOT NULL DEFAULT 'RESERVED',
  "reservedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "capturedAt" TIMESTAMP(3),
  "releasedAt" TIMESTAMP(3),
  CONSTRAINT "OrderWalletReservation_lifecycle" CHECK (
    ("status"='RESERVED' AND "capturedAt" IS NULL AND "releasedAt" IS NULL) OR
    ("status"='CAPTURED' AND "capturedAt" IS NOT NULL AND "releasedAt" IS NULL) OR
    ("status"='RELEASED' AND "releasedAt" IS NOT NULL AND "capturedAt" IS NULL)
  )
);
CREATE INDEX "OrderWalletReservation_userId_status_idx" ON "OrderWalletReservation"("userId", "status");
ALTER TABLE "OrderWalletReservation" ENABLE ROW LEVEL SECURITY;
-- Server-only wallet operations. No public Data API policies are granted.
ALTER TABLE "WhatsAppDraft" ADD COLUMN "number" INTEGER;
UPDATE "WhatsAppDraft" AS d SET "number"=o."number" FROM "Order" AS o WHERE d."orderId"=o."id";
UPDATE "WhatsAppDraft" SET "number"=nextval('"Order_number_seq"'::regclass) WHERE "number" IS NULL;
ALTER TABLE "WhatsAppDraft" ALTER COLUMN "number" SET NOT NULL;
ALTER TABLE "WhatsAppDraft" ALTER COLUMN "number" SET DEFAULT nextval('"Order_number_seq"'::regclass);
CREATE UNIQUE INDEX "WhatsAppDraft_number_key" ON "WhatsAppDraft"("number");
ALTER TABLE "WhatsAppOutbox" ADD COLUMN "quoteOrderId" TEXT, ADD COLUMN "quoteVersion" INTEGER;
CREATE INDEX "WhatsAppOutbox_quoteOrderId_status_sentAt_idx" ON "WhatsAppOutbox"("quoteOrderId", "status", "sentAt");

-- Protect terminal funding states even while old and new app instances overlap at deployment.
CREATE FUNCTION public.komisio_check_order_reservation() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE target_id TEXT; funding RECORD;
BEGIN
  IF TG_TABLE_NAME='Order' THEN target_id:=NEW."id"; ELSE target_id:=NEW."orderId"; END IF;
  SELECT o."status" AS order_status,o."paidAt" AS paid_at,o."priceCents" AS price_cents,o."userId" AS owner_id,
         r."status" AS reservation_status,r."amountCents" AS amount_cents,r."userId" AS reservation_owner
    INTO funding FROM public."Order" o JOIN public."OrderWalletReservation" r ON r."orderId"=o."id"
    WHERE o."id"=target_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF funding.owner_id<>funding.reservation_owner OR funding.price_cents<>funding.amount_cents
    OR (funding.reservation_status='RESERVED' AND (funding.order_status NOT IN ('PROCESSING','ACTION_REQUIRED') OR funding.paid_at IS NOT NULL))
    OR (funding.reservation_status='CAPTURED' AND (funding.order_status<>'COMPLETED' OR funding.paid_at IS NULL))
    OR (funding.reservation_status='RELEASED' AND funding.order_status<>'CANCELLED') THEN
    RAISE EXCEPTION 'Inconsistent order reservation lifecycle' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.komisio_check_order_reservation() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER "Order_reservation_lifecycle"
  AFTER INSERT OR UPDATE ON "Order" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.komisio_check_order_reservation();
CREATE CONSTRAINT TRIGGER "OrderWalletReservation_order_lifecycle"
  AFTER INSERT OR UPDATE ON "OrderWalletReservation" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.komisio_check_order_reservation();

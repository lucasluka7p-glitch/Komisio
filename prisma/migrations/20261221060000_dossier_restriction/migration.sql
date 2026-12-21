CREATE TABLE "DossierRestriction" (
 "orderId" TEXT PRIMARY KEY REFERENCES "Order"("id"),
 "draftId" TEXT UNIQUE NOT NULL REFERENCES "WhatsAppDraft"("id"),
 "userId" TEXT NOT NULL REFERENCES "User"("id"),
 "bindingId" TEXT NOT NULL REFERENCES "WhatsAppBinding"("id"),
 "botId" TEXT NOT NULL, "groupId" TEXT NOT NULL,
 "receiptId" TEXT UNIQUE REFERENCES "Document"("id"), "receiptSha256" TEXT,
 CHECK (("receiptId" IS NULL) = ("receiptSha256" IS NULL)),
 "revokedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE "DossierRestriction" ENABLE ROW LEVEL SECURITY;

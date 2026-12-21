BEGIN;
-- DropIndex
DROP INDEX "WhatsAppBinding_phone_conversation_key";

-- AlterTable
ALTER TABLE "WhatsAppBinding" ADD COLUMN     "botId" TEXT NOT NULL DEFAULT 'primary';

-- CreateTable
CREATE TABLE "WhatsAppBot" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "resetVersion" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhatsAppBot_pkey" PRIMARY KEY ("id")
);

-- The bot registry is server-only. No public role may list or change account routing.
ALTER TABLE "WhatsAppBot" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "WhatsAppBot" FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON "WhatsAppBot" FROM anon; END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON "WhatsAppBot" FROM authenticated; END IF;
END $$;
INSERT INTO "WhatsAppBot" ("id", "name", "enabled", "updatedAt") VALUES ('primary', 'Numéro principal', true, CURRENT_TIMESTAMP);

-- CreateIndex
CREATE INDEX "WhatsAppBinding_botId_active_idx" ON "WhatsAppBinding"("botId", "active");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppBinding_botId_phone_conversation_key" ON "WhatsAppBinding"("botId", "phone", "conversation");

-- AddForeignKey
ALTER TABLE "WhatsAppBinding" ADD CONSTRAINT "WhatsAppBinding_botId_fkey" FOREIGN KEY ("botId") REFERENCES "WhatsAppBot"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


COMMIT;

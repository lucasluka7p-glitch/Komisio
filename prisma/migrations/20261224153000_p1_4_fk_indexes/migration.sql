-- P1-4 : Indexation des 15 clés étrangères non couvertes (advisor Supabase unindexed_foreign_keys)
--
-- Alignement Prisma + SQL idempotent (CREATE INDEX IF NOT EXISTS) :
--  * Sans CONCURRENTLY ici car `prisma migrate deploy` exécute chaque migration dans une
--    transaction Postgres (incompatible avec CREATE INDEX CONCURRENTLY).
--  * Les noms d'index correspondent exactement au runbook zéro-verrou de Komi-Ops
--    (`CREATE INDEX CONCURRENTLY IF NOT EXISTS` hors transaction) : si le runbook est exécuté
--    en production avant `prisma migrate deploy`, `IF NOT EXISTS` laisse les index en place
--    sans erreur ni reconstruction.
--  * NON appliquée en production par cette PR.

-- Priorité HAUTE (préventive)
CREATE INDEX IF NOT EXISTS "WhatsAppInbound_bindingId_idx" ON "WhatsAppInbound"("bindingId");

-- Priorité MOYENNE
CREATE INDEX IF NOT EXISTS "Document_orderId_idx" ON "Document"("orderId");
CREATE INDEX IF NOT EXISTS "ClientServicePrice_serviceId_idx" ON "ClientServicePrice"("serviceId");
CREATE INDEX IF NOT EXISTS "AuditLog_actorId_idx" ON "AuditLog"("actorId");

-- Priorité BASSE
CREATE INDEX IF NOT EXISTS "WhatsAppDraft_serviceId_idx" ON "WhatsAppDraft"("serviceId");
CREATE INDEX IF NOT EXISTS "Order_serviceId_idx" ON "Order"("serviceId");
CREATE INDEX IF NOT EXISTS "WhatsAppBinding_userId_idx" ON "WhatsAppBinding"("userId");
CREATE INDEX IF NOT EXISTS "Document_serviceId_idx" ON "Document"("serviceId");
CREATE INDEX IF NOT EXISTS "LedgerEntry_orderId_idx" ON "LedgerEntry"("orderId");
CREATE INDEX IF NOT EXISTS "SupplierMessage_documentId_idx" ON "SupplierMessage"("documentId");
CREATE INDEX IF NOT EXISTS "SupplierDispatch_botId_idx" ON "SupplierDispatch"("botId");
CREATE INDEX IF NOT EXISTS "WorkflowSettings_supplierBotId_idx" ON "WorkflowSettings"("supplierBotId");
CREATE INDEX IF NOT EXISTS "Payment_orderId_idx" ON "Payment"("orderId");
CREATE INDEX IF NOT EXISTS "DossierRestriction_bindingId_idx" ON "DossierRestriction"("bindingId");
CREATE INDEX IF NOT EXISTS "DossierRestriction_userId_idx" ON "DossierRestriction"("userId");

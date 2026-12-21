-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "deliveryLabel" TEXT NOT NULL DEFAULT 'SIV24';

-- AlterTable
ALTER TABLE "Document" ADD COLUMN     "publishedAt" TIMESTAMP(3);


-- Preserve existing completed deliveries; new uploads stay private until publication.
UPDATE "Document" AS d SET "publishedAt"=d."createdAt"
FROM "Order" AS o WHERE d."orderId"=o.id AND d.kind='DELIVERABLE' AND o.status='COMPLETED';

-- Final documents belong to the reseller's dossier, including older admin uploads.
UPDATE "Document" AS d SET "ownerId"=o."userId"
FROM "Order" AS o WHERE d."orderId"=o.id AND d.kind='DELIVERABLE' AND d."ownerId"<>o."userId";

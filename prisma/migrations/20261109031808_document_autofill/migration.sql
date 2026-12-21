-- AlterTable
ALTER TABLE "Document" ADD COLUMN     "detectedKeys" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "WhatsAppDraft" ADD COLUMN     "ocrState" JSONB NOT NULL DEFAULT '{}';

-- AlterTable
ALTER TABLE "WhatsAppFile" ADD COLUMN     "detectedKeys" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "extraction" JSONB NOT NULL DEFAULT '{}';

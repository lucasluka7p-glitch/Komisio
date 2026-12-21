-- AlterEnum
ALTER TYPE "DocumentKind" ADD VALUE 'PROVIDER_FEEDBACK';

-- AlterTable
ALTER TABLE "PresidentSivSubmission" ADD COLUMN     "feedbackState" JSONB NOT NULL DEFAULT '{}';

-- AlterTable
ALTER TABLE "WhatsAppOutbox" ADD COLUMN     "feedbackKey" TEXT,
ADD COLUMN     "feedbackSubmissionId" TEXT;


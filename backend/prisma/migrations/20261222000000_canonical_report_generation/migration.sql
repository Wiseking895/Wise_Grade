-- Canonical Wise Grade report generation (additive, non-destructive).
-- Existing batches, versions, PDFs and audit history are preserved. Legacy
-- duplicate rows are consolidated at runtime into one canonical row by
-- setting status = SUPERSEDED and canonicalBatchId; nothing is deleted.

ALTER TYPE "ReportBatchStatus" ADD VALUE IF NOT EXISTS 'SUPERSEDED';

ALTER TABLE "ReportGenerationBatch"
  ADD COLUMN IF NOT EXISTS "canonicalKey" VARCHAR(320),
  ADD COLUMN IF NOT EXISTS "canonicalBatchId" UUID,
  ADD COLUMN IF NOT EXISTS "supersededAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "supersededReason" VARCHAR(200),
  ADD COLUMN IF NOT EXISTS "sourceFingerprint" VARCHAR(64);

CREATE UNIQUE INDEX IF NOT EXISTS "ReportGenerationBatch_canonicalKey_key"
  ON "ReportGenerationBatch"("canonicalKey");
CREATE INDEX IF NOT EXISTS "ReportGenerationBatch_canonicalBatchId_idx"
  ON "ReportGenerationBatch"("canonicalBatchId");
CREATE INDEX IF NOT EXISTS "ReportGenerationBatch_schoolId_canonicalKey_idx"
  ON "ReportGenerationBatch"("schoolId", "canonicalKey");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'ReportGenerationBatch_canonicalBatchId_fkey'
  ) THEN
    ALTER TABLE "ReportGenerationBatch"
      ADD CONSTRAINT "ReportGenerationBatch_canonicalBatchId_fkey"
      FOREIGN KEY ("canonicalBatchId") REFERENCES "ReportGenerationBatch"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

ALTER TABLE "ReportCardVersion"
  ADD COLUMN IF NOT EXISTS "generationActorType" VARCHAR(40),
  ADD COLUMN IF NOT EXISTS "generationActorName" VARCHAR(200),
  ADD COLUMN IF NOT EXISTS "sourceFingerprint" VARCHAR(64);

CREATE INDEX IF NOT EXISTS "ReportCardVersion_schoolId_sourceFingerprint_idx"
  ON "ReportCardVersion"("schoolId", "sourceFingerprint");

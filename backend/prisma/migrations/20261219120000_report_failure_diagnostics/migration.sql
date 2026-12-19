-- Additive failure diagnostics and soft-clear support for ReportGenerationFailure.
-- Existing rows are classified from their stored code so legacy eligibility
-- failures remain visible and safely retryable after tolerant generation.

ALTER TABLE "ReportGenerationFailure"
ADD COLUMN "stage" VARCHAR(40),
ADD COLUMN "category" VARCHAR(40),
ADD COLUMN "retryable" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "missingInput" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "attemptCount" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN "lastAttemptAt" TIMESTAMP(3),
ADD COLUMN "pupilName" VARCHAR(255),
ADD COLUMN "clearedAt" TIMESTAMP(3);

-- Legacy missing-input / eligibility codes can now be rendered tolerantly
-- with placeholders and retried on the existing batch.
UPDATE "ReportGenerationFailure"
SET
  "stage" = 'VALIDATION',
  "category" = 'MISSING_INPUT',
  "retryable" = true,
  "missingInput" = true
WHERE "code" IN (
  'ATTENDANCE_MISSING',
  'RESULT_MISSING',
  'RESULT_NOT_ACCEPTED',
  'GRADE_SNAPSHOT_MISMATCH',
  'REPORT_CLOSING_DATE_INVALID',
  'REPORT_REOPENING_DATE_MISSING',
  'REPORT_REOPENING_DATE_INVALID'
);

-- Infrastructure failures are retryable technical failures.
UPDATE "ReportGenerationFailure"
SET
  "stage" = 'GENERATION',
  "category" = 'INFRASTRUCTURE',
  "retryable" = true,
  "missingInput" = false
WHERE "code" = 'GENERATION_FAILED';

-- Genuinely invalid/corrupt data requires correction before a retry can work.
UPDATE "ReportGenerationFailure"
SET
  "stage" = 'VALIDATION',
  "category" = 'INVALID_DATA',
  "retryable" = false,
  "missingInput" = false
WHERE "code" IN (
  'SCORE_INVALID',
  'GRADE_NOT_FOUND',
  'SNAPSHOT_MISSING',
  'SNAPSHOT_INVALID',
  'MIXED_GRADING_SCHEMES',
  'ATTENDANCE_INVALID',
  'EARLY_YEARS_CLASSIFICATION_MISSING',
  'RESULTS_INCOMPLETE'
);

-- Any unknown legacy code is treated as invalid data needing correction.
UPDATE "ReportGenerationFailure"
SET
  "stage" = COALESCE("stage", 'VALIDATION'),
  "category" = COALESCE("category", 'INVALID_DATA'),
  "retryable" = false,
  "missingInput" = false
WHERE "category" IS NULL;

UPDATE "ReportGenerationFailure"
SET "lastAttemptAt" = "createdAt"
WHERE "lastAttemptAt" IS NULL;

CREATE INDEX "ReportGenerationFailure_batchId_clearedAt_idx"
ON "ReportGenerationFailure"("batchId", "clearedAt");

CREATE INDEX "ReportGenerationFailure_batchId_pupilId_clearedAt_idx"
ON "ReportGenerationFailure"("batchId", "pupilId", "clearedAt");

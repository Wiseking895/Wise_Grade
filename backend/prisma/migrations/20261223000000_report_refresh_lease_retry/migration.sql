-- Additive migration: bounded refresh-task leasing and retry scheduling.
-- Existing RUNNING rows without a lease are recovered by the worker as stale.
-- NOT applied to production by this change.

ALTER TABLE "ReportRefreshTask" ADD COLUMN IF NOT EXISTS "leaseOwner" VARCHAR(120);
ALTER TABLE "ReportRefreshTask" ADD COLUMN IF NOT EXISTS "leaseExpiresAt" TIMESTAMP(3);
ALTER TABLE "ReportRefreshTask" ADD COLUMN IF NOT EXISTS "nextAttemptAt" TIMESTAMP(3);
ALTER TABLE "ReportRefreshTask" ADD COLUMN IF NOT EXISTS "permanentFailure" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS "ReportRefreshTask_status_nextAttemptAt_idx"
    ON "ReportRefreshTask"("status", "nextAttemptAt");

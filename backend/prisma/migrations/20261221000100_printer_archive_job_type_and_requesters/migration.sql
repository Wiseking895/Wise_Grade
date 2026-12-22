-- Additive follow-up to 20261221000000_durable_printer_archive_and_report_refresh.
--
-- The original migration shipped the durable archive table before bulk print
-- jobs and school-admin requesters existed. Production applied that original
-- version, so this migration must add the new columns/enum/indexes without
-- rewriting or re-running the earlier migration.
--
-- It is written defensively (IF NOT EXISTS / conditional enum creation) so it
-- is also safe on a fresh database that runs both migrations in order.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'PrinterArchiveJobType') THEN
    CREATE TYPE "PrinterArchiveJobType" AS ENUM ('BULK_ZIP_DOWNLOAD', 'BULK_PRINT');
  END IF;
END $$;

ALTER TABLE "PrinterArchiveJob"
  ADD COLUMN IF NOT EXISTS "jobType" "PrinterArchiveJobType" NOT NULL DEFAULT 'BULK_ZIP_DOWNLOAD',
  ADD COLUMN IF NOT EXISTS "requesterKind" VARCHAR(32) NOT NULL DEFAULT 'PRINTER_GRANT',
  ADD COLUMN IF NOT EXISTS "requesterUserId" UUID,
  ADD COLUMN IF NOT EXISTS "requesterMembershipId" UUID,
  ADD COLUMN IF NOT EXISTS "errorCategory" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "failureCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "nextAttemptAt" TIMESTAMP(3);

-- School-admin jobs are not owned by a printer grant or printer session.
ALTER TABLE "PrinterArchiveJob" ALTER COLUMN "grantId" DROP NOT NULL;
ALTER TABLE "PrinterArchiveJob" ALTER COLUMN "sessionId" DROP NOT NULL;

CREATE INDEX IF NOT EXISTS "PrinterArchiveJob_status_nextAttemptAt_idx"
  ON "PrinterArchiveJob"("status", "nextAttemptAt");

-- Replace the grant-only dedupe index with requester- and type-aware partial
-- indexes so a ZIP job and a print job for the same version set never collide,
-- while still preventing duplicate active jobs per requester.
DROP INDEX IF EXISTS "PrinterArchiveJob_active_grant_scope_versionSet_key";

CREATE UNIQUE INDEX IF NOT EXISTS "PrinterArchiveJob_active_grant_scope_versionSet_key"
  ON "PrinterArchiveJob"("grantId", "scopeKey", "jobType", "versionSetHash")
  WHERE "status" IN ('PREPARING', 'COLLECTING', 'COMPRESSING', 'READY', 'DOWNLOADING')
    AND "grantId" IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "PrinterArchiveJob_active_admin_scope_versionSet_key"
  ON "PrinterArchiveJob"("schoolId", "requesterUserId", "scopeKey", "jobType", "versionSetHash")
  WHERE "status" IN ('PREPARING', 'COLLECTING', 'COMPRESSING', 'READY', 'DOWNLOADING')
    AND "requesterKind" = 'SCHOOL_ADMIN'
    AND "requesterUserId" IS NOT NULL;

-- Additive migration: durable printer archive jobs, central stale-report
-- refresh tasks, and released artifact pointer for refreshed versions.
-- NOT applied to production by this change.

ALTER TABLE "ReportCardVersion" ADD COLUMN IF NOT EXISTS "releasedStorageKey" VARCHAR(512);
ALTER TABLE "ReportCardVersion" ADD COLUMN IF NOT EXISTS "releasedChecksum" VARCHAR(64);
ALTER TABLE "ReportCardVersion" ADD COLUMN IF NOT EXISTS "releasedByteSize" INTEGER;

CREATE TYPE "PrinterArchiveStatus" AS ENUM ('PREPARING', 'COLLECTING', 'COMPRESSING', 'READY', 'DOWNLOADING', 'FAILED', 'EXPIRED');

CREATE TYPE "PrinterArchiveJobType" AS ENUM ('BULK_ZIP_DOWNLOAD', 'BULK_PRINT');

CREATE TYPE "ReportRefreshStatus" AS ENUM ('PENDING', 'QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'SUPERSEDED');

CREATE TABLE "PrinterArchiveJob" (
    "id" TEXT NOT NULL,
    "schoolId" UUID NOT NULL,
    "grantId" UUID,
    "sessionId" UUID,
    "jobType" "PrinterArchiveJobType" NOT NULL DEFAULT 'BULK_ZIP_DOWNLOAD',
    "requesterKind" VARCHAR(32) NOT NULL DEFAULT 'PRINTER_GRANT',
    "requesterUserId" UUID,
    "requesterMembershipId" UUID,
    "academicYearId" UUID NOT NULL,
    "academicTermId" UUID NOT NULL,
    "classId" UUID,
    "scopeKey" VARCHAR(160) NOT NULL,
    "status" "PrinterArchiveStatus" NOT NULL DEFAULT 'PREPARING',
    "versionSetHash" VARCHAR(64) NOT NULL,
    "manifest" JSONB NOT NULL,
    "fileName" VARCHAR(200) NOT NULL,
    "totalEntries" INTEGER NOT NULL DEFAULT 0,
    "completedEntries" INTEGER NOT NULL DEFAULT 0,
    "totalBytes" INTEGER NOT NULL DEFAULT 0,
    "completedBytes" INTEGER NOT NULL DEFAULT 0,
    "includedCount" INTEGER NOT NULL DEFAULT 0,
    "excludedCount" INTEGER NOT NULL DEFAULT 0,
    "checksum" VARCHAR(64),
    "byteSize" INTEGER,
    "objectKey" VARCHAR(512),
    "centralKey" VARCHAR(512),
    "error" VARCHAR(1000),
    "errorCategory" VARCHAR(64),
    "failureCount" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "downloadTokenHash" VARCHAR(64),
    "downloadExpiresAt" TIMESTAMP(3),
    "workerLeaseUntil" TIMESTAMP(3),
    "workerOwner" VARCHAR(64),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PrinterArchiveJob_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "PrinterArchiveJob_schoolId_academicTermId_status_idx" ON "PrinterArchiveJob"("schoolId", "academicTermId", "status");
CREATE INDEX "PrinterArchiveJob_schoolId_scopeKey_versionSetHash_status_idx" ON "PrinterArchiveJob"("schoolId", "scopeKey", "versionSetHash", "status");
CREATE INDEX "PrinterArchiveJob_status_nextAttemptAt_idx" ON "PrinterArchiveJob"("status", "nextAttemptAt");
CREATE INDEX "PrinterArchiveJob_expiresAt_idx" ON "PrinterArchiveJob"("expiresAt");
-- Cross-instance dedupe: at most one active job per requester/scope/jobType
-- for one exact immutable version set. FAILED/EXPIRED rows are excluded so
-- retries and newly requested jobs remain possible.
CREATE UNIQUE INDEX "PrinterArchiveJob_active_grant_scope_versionSet_key" ON "PrinterArchiveJob"("grantId", "scopeKey", "jobType", "versionSetHash") WHERE "status" IN ('PREPARING', 'COLLECTING', 'COMPRESSING', 'READY', 'DOWNLOADING') AND "grantId" IS NOT NULL;
CREATE UNIQUE INDEX "PrinterArchiveJob_active_admin_scope_versionSet_key" ON "PrinterArchiveJob"("schoolId", "requesterUserId", "scopeKey", "jobType", "versionSetHash") WHERE "status" IN ('PREPARING', 'COLLECTING', 'COMPRESSING', 'READY', 'DOWNLOADING') AND "requesterKind" = 'SCHOOL_ADMIN' AND "requesterUserId" IS NOT NULL;

CREATE TABLE "ReportRefreshTask" (
    "id" UUID NOT NULL,
    "schoolId" UUID NOT NULL,
    "academicYearId" UUID NOT NULL,
    "academicTermId" UUID NOT NULL,
    "classId" UUID NOT NULL,
    "pupilId" UUID NOT NULL,
    "reportCardId" UUID NOT NULL,
    "batchId" UUID,
    "reason" VARCHAR(200) NOT NULL,
    "dedupeKey" VARCHAR(200) NOT NULL,
    "sourceFingerprint" VARCHAR(64) NOT NULL,
    "previousVersion" INTEGER,
    "newVersion" INTEGER,
    "status" "ReportRefreshStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" VARCHAR(1000),
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ReportRefreshTask_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ReportRefreshTask_dedupeKey_key" ON "ReportRefreshTask"("dedupeKey");
CREATE INDEX "ReportRefreshTask_schoolId_academicTermId_status_idx" ON "ReportRefreshTask"("schoolId", "academicTermId", "status");
CREATE INDEX "ReportRefreshTask_reportCardId_requestedAt_idx" ON "ReportRefreshTask"("reportCardId", "requestedAt");
CREATE INDEX "ReportRefreshTask_status_requestedAt_idx" ON "ReportRefreshTask"("status", "requestedAt");

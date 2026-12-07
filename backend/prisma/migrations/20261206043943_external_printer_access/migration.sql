-- CreateTable
CREATE TABLE "PrinterAccessGrant" (
    "id" UUID NOT NULL,
    "schoolId" UUID NOT NULL,
    "academicYearId" UUID NOT NULL,
    "academicTermId" UUID NOT NULL,
    "createdByUserId" UUID NOT NULL,
    "printerName" VARCHAR(120),
    "accessCodeHash" VARCHAR(64) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "revokedByUserId" UUID,
    "lastAccessedAt" TIMESTAMP(3),
    "accessCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PrinterAccessGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PrinterAccessSession" (
    "id" UUID NOT NULL,
    "grantId" UUID NOT NULL,
    "tokenHash" VARCHAR(64) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ipAddress" VARCHAR(45),
    "userAgent" VARCHAR(512),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PrinterAccessSession_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PrinterAccessGrant_accessCodeHash_key" ON "PrinterAccessGrant"("accessCodeHash");

-- CreateIndex
CREATE INDEX "PrinterAccessGrant_schoolId_academicTermId_revokedAt_idx" ON "PrinterAccessGrant"("schoolId", "academicTermId", "revokedAt");

-- CreateIndex
CREATE INDEX "PrinterAccessGrant_schoolId_expiresAt_idx" ON "PrinterAccessGrant"("schoolId", "expiresAt");

-- CreateIndex
CREATE INDEX "PrinterAccessGrant_academicTermId_idx" ON "PrinterAccessGrant"("academicTermId");

-- CreateIndex
CREATE UNIQUE INDEX "PrinterAccessSession_tokenHash_key" ON "PrinterAccessSession"("tokenHash");

-- CreateIndex
CREATE INDEX "PrinterAccessSession_grantId_revokedAt_idx" ON "PrinterAccessSession"("grantId", "revokedAt");

-- CreateIndex
CREATE INDEX "PrinterAccessSession_expiresAt_idx" ON "PrinterAccessSession"("expiresAt");

-- AddForeignKey
ALTER TABLE "PrinterAccessGrant" ADD CONSTRAINT "PrinterAccessGrant_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrinterAccessGrant" ADD CONSTRAINT "PrinterAccessGrant_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "AcademicYear"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrinterAccessGrant" ADD CONSTRAINT "PrinterAccessGrant_academicTermId_fkey" FOREIGN KEY ("academicTermId") REFERENCES "AcademicTerm"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrinterAccessGrant" ADD CONSTRAINT "PrinterAccessGrant_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrinterAccessGrant" ADD CONSTRAINT "PrinterAccessGrant_revokedByUserId_fkey" FOREIGN KEY ("revokedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrinterAccessSession" ADD CONSTRAINT "PrinterAccessSession_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "PrinterAccessGrant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

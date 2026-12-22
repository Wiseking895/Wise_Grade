/**
 * External Printer Access types shared by the administrator panel and the
 * public printer portal.
 *
 * The access code is only present on create/reissue responses. The list shape
 * never contains it because the server stores only a hash.
 */

export type PrinterGrantStatus = 'active' | 'expired' | 'revoked'

export interface PrinterGrant {
  id: string
  schoolId: string
  academicYearId: string
  academicYearName: string
  academicTermId: string
  academicTermName: string
  createdByUserId: string
  createdByName: string
  printerName: string | null
  expiresAt: string
  revokedAt: string | null
  lastAccessedAt: string | null
  accessCount: number
  createdAt: string
  updatedAt: string
  status: PrinterGrantStatus
}

/** A grant whose raw access code is returned exactly once. */
export interface CreatedPrinterGrant extends PrinterGrant {
  accessCode: string
}

export interface PrinterSession {
  grantId: string
  school: { id: string; name: string; slug: string }
  academicYear: { id: string; name: string }
  academicTerm: { id: string; name: string }
  printerName: string | null
  expiresAt: string
}

export interface PrinterClass {
  id: string
  name: string
}

export interface PrinterPlanItem {
  reportCardId: string
  pupilName: string
  admissionNumber: string
  className: string
  version: number
  pageCount: number
}

export interface PrinterPlanExclusion {
  reportCardId: string
  pupilName: string
  admissionNumber: string
  className: string
  currentVersion: number
  reason: string
}

export interface PrinterPlan {
  academicTermId: string
  classId: string | null
  totalCards: number
  included: PrinterPlanItem[]
  excluded: PrinterPlanExclusion[]
}

export type PrinterArchiveStatus =
  | 'PREPARING'
  | 'COLLECTING'
  | 'COMPRESSING'
  | 'READY'
  | 'DOWNLOADING'
  | 'FAILED'
  | 'EXPIRED'

export type PrinterArchiveJobType = 'BULK_ZIP_DOWNLOAD' | 'BULK_PRINT'

export type PrinterArchiveConstructionStatus =
  | 'NOT_STARTED'
  | 'IN_PROGRESS'
  | 'VERIFYING'
  | 'READY'
  | 'FAILED'
  | 'EXPIRED'

export interface PrinterArchiveJob {
  id: string
  jobType?: PrinterArchiveJobType
  status: PrinterArchiveStatus
  stage: string
  currentStage?: string
  phase?: string
  archiveConstructionStatus?: PrinterArchiveConstructionStatus
  fileName: string
  academicTermId: string
  classId: string | null
  versionSetHash: string
  totalEntries: number
  completedEntries: number
  collectedEntries?: number
  verifiedEntries?: number
  lastProgressAt?: string | null
  progress: number
  includedCount: number
  excludedCount: number
  excluded: PrinterPlanExclusion[]
  totalBytes: number
  completedBytes: number
  error: string | null
  errorCategory?: string | null
  failureCount?: number
  nextAttemptAt?: string | null
  attempts: number
  createdAt: string
  updatedAt: string
  expiresAt: string
  completedAt: string | null
  ready: boolean
  downloadToken: string | null
  downloadExpiresAt: string | null
}

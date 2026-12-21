/**
 * Durable bulk report job persistence contract.
 *
 * A job pins one exact set of released report versions for one school,
 * academic term, optional class filter, job type (ZIP download or print-ready
 * combined PDF) and either a printer grant or a school administrator. Every
 * query is scoped by the owning school/requester; a caller can never widen the
 * scope.
 */

export type PrinterArchiveStatus =
  | 'PREPARING'
  | 'COLLECTING'
  | 'COMPRESSING'
  | 'READY'
  | 'DOWNLOADING'
  | 'FAILED'
  | 'EXPIRED'

export type PrinterArchiveJobType = 'BULK_ZIP_DOWNLOAD' | 'BULK_PRINT'

export type PrinterArchiveRequesterKind = 'PRINTER_GRANT' | 'SCHOOL_ADMIN'

export interface PrinterArchiveManifestEntry {
  reportCardId: string
  pupilId: string
  pupilName: string
  admissionNumber: string
  className: string
  version: number
  pageCount: number
  fileName: string
  /** CRC32 of the PDF bytes, filled once the entry segment is stored. */
  crc32: number
  byteSize: number
  /** Offset of the entry's local header in the concatenated archive. */
  localOffset: number
  /** Exact byte length of the stored local-header + name + PDF segment. */
  localSize: number
  /** Private R2 key of the stored ZIP segment or raw PDF, null until processed. */
  segmentKey: string | null
}

export interface PrinterArchiveManifestExclusion {
  reportCardId: string
  pupilName: string
  admissionNumber: string
  className: string
  reason: string
}

/** Resumable cursor for bounded PDF assembly of a BULK_PRINT job. */
export interface PrinterArchiveAssemblyState {
  assembledEntries: number
  workingKey: string | null
}

export interface PrinterArchiveManifest {
  entries: PrinterArchiveManifestEntry[]
  excluded: PrinterArchiveManifestExclusion[]
  assembly?: PrinterArchiveAssemblyState
}

export interface PrinterArchiveJobRecord {
  id: string
  schoolId: string
  grantId: string | null
  sessionId: string | null
  jobType: PrinterArchiveJobType
  requesterKind: PrinterArchiveRequesterKind
  requesterUserId: string | null
  requesterMembershipId: string | null
  academicYearId: string
  academicTermId: string
  classId: string | null
  scopeKey: string
  status: PrinterArchiveStatus
  versionSetHash: string
  manifest: PrinterArchiveManifest
  fileName: string
  totalEntries: number
  completedEntries: number
  totalBytes: number
  completedBytes: number
  includedCount: number
  excludedCount: number
  checksum: string | null
  byteSize: number | null
  objectKey: string | null
  centralKey: string | null
  error: string | null
  errorCategory: string | null
  failureCount: number
  nextAttemptAt: Date | null
  attempts: number
  downloadTokenHash: string | null
  downloadExpiresAt: Date | null
  workerLeaseUntil: Date | null
  workerOwner: string | null
  expiresAt: Date
  startedAt: Date | null
  completedAt: Date | null
  createdAt: Date
  updatedAt: Date
}

export interface CreatePrinterArchiveJobInput {
  id: string
  schoolId: string
  grantId: string | null
  sessionId: string | null
  jobType?: PrinterArchiveJobType
  requesterKind?: PrinterArchiveRequesterKind
  requesterUserId?: string | null
  requesterMembershipId?: string | null
  academicYearId: string
  academicTermId: string
  classId: string | null
  scopeKey: string
  versionSetHash: string
  manifest: PrinterArchiveManifest
  fileName: string
  totalEntries: number
  includedCount: number
  excludedCount: number
  expiresAt: Date
}

export interface PrinterArchiveJobPatch {
  status?: PrinterArchiveStatus
  manifest?: PrinterArchiveManifest
  completedEntries?: number
  completedBytes?: number
  totalEntries?: number
  totalBytes?: number
  includedCount?: number
  excludedCount?: number
  checksum?: string | null
  byteSize?: number | null
  objectKey?: string | null
  centralKey?: string | null
  error?: string | null
  errorCategory?: string | null
  failureCount?: number
  nextAttemptAt?: Date | null
  attempts?: number
  downloadTokenHash?: string | null
  downloadExpiresAt?: Date | null
  workerLeaseUntil?: Date | null
  workerOwner?: string | null
  startedAt?: Date | null
  completedAt?: Date | null
}

/**
 * Requester identity used to scope dedupe/expiry. Printer jobs default to the
 * legacy PRINTER_GRANT + BULK_ZIP_DOWNLOAD combination so existing callers keep
 * their exact behaviour.
 */
export interface PrinterArchiveScopeInput {
  schoolId: string
  grantId?: string | null
  requesterKind?: PrinterArchiveRequesterKind
  requesterUserId?: string | null
  scopeKey: string
  jobType?: PrinterArchiveJobType
  now: Date
}

export interface PrinterArchiveRepository {
  create(input: CreatePrinterArchiveJobInput): Promise<PrinterArchiveJobRecord>

  find(jobId: string): Promise<PrinterArchiveJobRecord | null>

  /**
   * Finds a reusable job for the exact same owning requester, scope, job type
   * and immutable version set. Only active-processing or READY states are
   * reusable; FAILED and EXPIRED jobs are not.
   */
  findReusable(
    input: PrinterArchiveScopeInput & {
      versionSetHash: string
    },
  ): Promise<PrinterArchiveJobRecord | null>

  /**
   * Expires any other non-terminal job for the same requester/scope/job type
   * whose version set differs, so a changed report version can never be
   * silently mixed or downloaded from an old output.
   */
  expireOtherVersions(
    input: PrinterArchiveScopeInput & {
      keepVersionSetHash: string
    },
  ): Promise<PrinterArchiveJobRecord[]>

  findByDownloadTokenHash(
    tokenHash: string,
  ): Promise<PrinterArchiveJobRecord | null>

  claim(
    jobId: string,
    input: { owner: string; leaseUntil: Date; now: Date },
  ): Promise<PrinterArchiveJobRecord | null>

  update(
    jobId: string,
    patch: PrinterArchiveJobPatch,
  ): Promise<PrinterArchiveJobRecord | null>

  listRunnable(now: Date, limit: number): Promise<PrinterArchiveJobRecord[]>

  listExpired(now: Date, limit: number): Promise<PrinterArchiveJobRecord[]>

  remove(jobId: string): Promise<void>
}

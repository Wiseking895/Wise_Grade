/**
 * Durable central stale-report refresh persistence contract.
 *
 * Tasks are deduplicated by `dedupeKey` (report card + live snapshot
 * fingerprint) so one source change or repeated trigger can never queue the
 * same regeneration twice.
 */

export type ReportRefreshStatus =
  | 'PENDING'
  | 'QUEUED'
  | 'RUNNING'
  | 'COMPLETED'
  | 'FAILED'
  | 'SUPERSEDED'

export type ReportRefreshState =
  | 'QUEUED'
  | 'PROCESSING'
  | 'AWAITING_ACCEPTANCE'
  | 'RETRY_SCHEDULED'
  | 'COMPLETED'
  | 'FAILED'
  | 'SUPERSEDED'

export interface ReportRefreshTaskRecord {
  id: string
  schoolId: string
  academicYearId: string
  academicTermId: string
  classId: string
  pupilId: string
  reportCardId: string
  batchId: string | null
  reason: string
  dedupeKey: string
  sourceFingerprint: string
  previousVersion: number | null
  newVersion: number | null
  status: ReportRefreshStatus
  attempts: number
  lastError: string | null
  leaseOwner: string | null
  leaseExpiresAt: Date | null
  nextAttemptAt: Date | null
  permanentFailure: boolean
  requestedAt: Date
  startedAt: Date | null
  completedAt: Date | null
  updatedAt: Date
}

export interface CreateReportRefreshTaskInput {
  id: string
  schoolId: string
  academicYearId: string
  academicTermId: string
  classId: string
  pupilId: string
  reportCardId: string
  batchId: string | null
  reason: string
  dedupeKey: string
  sourceFingerprint: string
  previousVersion: number | null
  status?: ReportRefreshStatus
  lastError?: string | null
  now: Date
}

export interface ReportRefreshTaskPatch {
  status?: ReportRefreshStatus
  batchId?: string | null
  newVersion?: number | null
  attempts?: number
  lastError?: string | null
  startedAt?: Date | null
  completedAt?: Date | null
  leaseOwner?: string | null
  leaseExpiresAt?: Date | null
  nextAttemptAt?: Date | null
  permanentFailure?: boolean
}

export interface ReportRefreshLeaseClaimInput {
  now: Date
  maxAttempts: number
  /** Unique worker invocation owner; required for valid leases. */
  owner?: string
  leaseTtlMs?: number
}

export interface ReportRefreshTaskRepository {
  createOrGet(
    input: CreateReportRefreshTaskInput,
  ): Promise<{ task: ReportRefreshTaskRecord; created: boolean }>

  findById(id: string): Promise<ReportRefreshTaskRecord | null>

  findByDedupeKey(dedupeKey: string): Promise<ReportRefreshTaskRecord | null>

  /** Reclaims expired RUNNING leases and fails exhausted attempts. */
  recoverExpiredLeases(
    now: Date,
    maxAttempts: number,
  ): Promise<{ recovered: number; exhausted: number }>

  /** Runnable tasks in creation order, respecting lease/retry limits. */
  listRunnable(
    now: Date,
    limit: number,
    maxAttempts: number,
  ): Promise<ReportRefreshTaskRecord[]>

  claim(
    id: string,
    input: ReportRefreshLeaseClaimInput,
  ): Promise<ReportRefreshTaskRecord | null>

  /**
   * Updates a task record. When `leaseOwner` is supplied the update is fenced
   * so a stale worker can never overwrite a lease reclaimed by another worker.
   */
  update(
    id: string,
    patch: ReportRefreshTaskPatch,
    leaseOwner?: string,
  ): Promise<ReportRefreshTaskRecord | null>

  /** Marks older active tasks for a card as superseded by newer live data. */
  supersedeActive(input: {
    reportCardId: string
    keepDedupeKey?: string
    now: Date
  }): Promise<number>

  list(input: {
    schoolId?: string
    academicTermId?: string
    reportCardId?: string
    statuses?: ReportRefreshStatus[]
    limit?: number
  }): Promise<ReportRefreshTaskRecord[]>
}

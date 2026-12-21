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
}

export interface ReportRefreshTaskRepository {
  createOrGet(
    input: CreateReportRefreshTaskInput,
  ): Promise<{ task: ReportRefreshTaskRecord; created: boolean }>

  findById(id: string): Promise<ReportRefreshTaskRecord | null>

  findByDedupeKey(dedupeKey: string): Promise<ReportRefreshTaskRecord | null>

  /** Runnable tasks in creation order, respecting retry limits. */
  listRunnable(
    now: Date,
    limit: number,
    maxAttempts: number,
  ): Promise<ReportRefreshTaskRecord[]>

  claim(
    id: string,
    input: { now: Date; maxAttempts: number },
  ): Promise<ReportRefreshTaskRecord | null>

  update(
    id: string,
    patch: ReportRefreshTaskPatch,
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
